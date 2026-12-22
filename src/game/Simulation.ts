import { ACTION_MINUTES, CONGESTION, DEFEND_RADIUS, NIGHT_MULTIPLIERS, congestionFactor, type Choice, type DecisionOption, type DecisionPrompt } from '../actions/Choice';
import { PathFollower, SPEED, burningNeighbors, isFireAffectedSection, type PlannedPath, type Vehicle } from '../agents/Movement';
import { OutdoorExposure } from '../agents/OutdoorExposure';
import { Player, type DeathCause, type Destination } from '../agents/Player';
import { Resident } from '../agents/Resident';
import { RoutePlanner, type Anchor } from '../agents/RoutePlanner';
import { SimulationError, assertDefined } from '../core/errors';
import { CounterRng, RngChannel } from '../core/rng';
import type { Cue } from '../events/Cue';
import { EventScheduler, type ScheduledEvent } from '../events/EventScheduler';
import { FireModel, type FireHistory } from '../fire/FireModel';
import { FirefightingModel, type CrewArrival, type CrewKind } from '../fire/Firefighting';
import { WindModel, compassName, type WindState } from '../fire/Wind';
import { EYE_HEIGHT_M, Perception, bearingDeg, lineOfSight, type Observation } from '../perception/Visibility';
import { CELL_SIZE_M, Fuel, lineCells } from '../world/Grid';
import type { MapDefinition, Shelter } from '../world/MapDefinition';
import { presetOf, type FirePreset, type ScenarioConfig } from './Scenario';

export type SimulationMode = 'player' | 'passive';
export type PlayerOutcome = 'dead' | 'sheltered' | 'stayed';

export interface Frame {
  readonly minute: number;
  readonly playerCell: number;
  readonly playerMode: Player['mode'];
  /** 住民の位置（死亡・避難完了は -1） */
  readonly residentCells: Int32Array;
}

/** 一人称ビューに描く、避難中の住民（D-017） */
export interface Mover {
  readonly id: number;
  readonly cell: number;
  readonly vehicle: Vehicle;
  readonly persons: number;
}

/** 消防車・隊員が見分けられる距離 [マス]（750 m） */
const CREW_VIEW_CELLS = 30;
/** ヘリが見える距離 [マス]（2.75 km） */
const HELI_VIEW_CELLS = 110;

/** 一人称ビューに描く消防（地図には表示しない, D-018） */
export interface CrewSighting {
  readonly id: number;
  readonly cell: number;
  /** engine: 道路上の消防車、crew: 道のない所の隊員、heli: ヘリ */
  readonly kind: 'engine' | 'crew' | 'heli';
}

/** 避難中の住民が見える最大距離 [マス]（夜の徒歩は近くのみ） */
const MOVER_VIEW_CELLS = 60;
const MOVER_VIEW_CELLS_NIGHT_FOOT = 6;

export interface DecisionRecord {
  readonly minute: number;
  readonly cues: readonly Cue[];
  readonly optionLabel: string;
  readonly choice: Choice;
  /** 分岐比較用: 判断時点のプレイヤー位置 */
  readonly anchors: readonly Anchor[];
  readonly atHome: boolean;
  readonly withCompanions: boolean;
  readonly vehicle: Vehicle;
}

/** 状況の説明用に使う集計 */
export interface SimulationSummary {
  readonly outcome: PlayerOutcome;
  readonly playerDeathMinute: number;
  readonly playerArrivedMinute: number;
  readonly shelterId: string | null;
  readonly burnedHouses: number;
  readonly residentDeaths: number;
  readonly endMinute: number;
  /** 燃焼中・焼け跡の区間を通過した最初の時刻（-1 は通過なし） */
  readonly hazardPassageMinute: number;
  readonly evacuationStartMinute: number;
  /** いた避難先が炎に囲まれ守りきれなかった時刻（-1 はなし, D-018） */
  readonly shelterOverrunMinute: number;
  /** 避難先に到着した回数（2 以上は二次避難） */
  readonly shelterArrivals: number;
  /** 巻き込まれた原因（無事なら null） */
  readonly deathCause: DeathCause | null;
}

const NEAR_FIRE_CELLS = 16;
const HEAT_CELLS = 5;
const QUIET_PROMPT_MINUTES = 30;
/** 避難先から 100 m 以内まで炎が来たら「守りきれなかった」候補（D-018） */
const SHELTER_OVERRUN_CELLS = 4;
/** 避難先にいるとき、炎の接近を知らせる距離 [マス]（600 m） */
const SHELTER_THREAT_CELLS = 24;
/** 移動中、車窓（周囲の様子）を確かめるために止まる間隔 [分]（D-017） */
export const TRAVEL_CHECK_MINUTES = 3;

/** 方位を 8 方位の区分に丸める（同じ方角の手がかりを繰り返さないため） */
function sector8(deg: number): number {
  return Math.round(deg / 45) % 8;
}

/**
 * 1 回分のシミュレーション。1 分刻みで延焼・情報発信・住民・プレイヤーを更新し、
 * プレイヤーの判断が必要になった時点で停止する（イベント駆動ターン制, D-004）。
 */
export class Simulation {
  readonly map: MapDefinition;
  readonly config: ScenarioConfig;
  readonly preset: FirePreset;
  readonly mode: SimulationMode;
  readonly fire: FireModel;
  /** 消防（地図には表示しない。景色と情報でのみ分かる, D-018） */
  readonly firefighting: FirefightingModel;
  readonly residents: Resident[] = [];
  readonly player: Player;
  readonly log: Cue[] = [];
  readonly decisions: DecisionRecord[] = [];
  readonly frames: Frame[] = [];
  /** プレイヤーが最後に炎を見た時刻（セルごと、-1 は未確認） */
  readonly seenFire: Int16Array;
  minute = 0;
  wind: WindState;
  lastObservation: Observation | null = null;

  private readonly rng: CounterRng;
  private readonly windModel: WindModel;
  private readonly scheduler: EventScheduler;
  private readonly perception: Perception;
  private readonly planner: RoutePlanner;
  private readonly pendingCues: Cue[] = [];
  private readonly envFlags = new Set<string>();
  private lastPromptMinute = 0;
  private prompt: DecisionPrompt | null = null;
  private ended = false;
  /** 避難先ごとの「守りきれなかった」最初の時刻（D-018） */
  readonly shelterOverrun = new Map<string, number>();
  private readonly overrunNow = new Set<string>();
  /** 分ごとの道路エッジ別の車両台数（渋滞。分岐比較でも使う） */
  readonly vehicleLog: Map<string, number>[] = [];
  private vehiclesNow = new Map<string, number>();

  constructor(map: MapDefinition, config: ScenarioConfig, mode: SimulationMode) {
    this.map = map;
    this.config = config;
    this.preset = presetOf(config);
    this.mode = mode;
    this.rng = new CounterRng(config.seed);
    this.windModel = new WindModel(this.preset.wind, this.rng);
    this.wind = this.windModel.at(0);
    this.fire = new FireModel(map.grid, this.rng, []);
    this.firefighting = new FirefightingModel(map, this.preset.firefighting, this.preset.dispatchMinute, config.timeOfDay === 'night');
    this.fire.setSuppression(this.firefighting);
    // 出火点と周囲（燃えるマス）に着火する。単一セルだと出火直後に自然鎮火することがあるため
    for (const [x, y] of this.preset.ignitions) {
      for (const [dx, dy] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const c = map.grid.index(x + dx, y + dy);
        if (map.grid.props(c).combustible && !this.fire.isAffected(c)) this.fire.ignite(c, 0);
      }
    }
    this.scheduler = new EventScheduler(config, this.preset, map);
    this.perception = new Perception(map.grid, config.timeOfDay);
    this.planner = new RoutePlanner(map.grid, map.roads);
    this.seenFire = new Int16Array(map.grid.size).fill(-1);

    map.houses.forEach((h, i) => this.residents.push(new Resident(i, h, this.rng)));
    this.player = this.createPlayer();
    if (config.family === 'care') {
      const family = new Resident(
        this.residents.length,
        { cell: map.playerHomeCell, district: map.homeDistrict, residentKind: 'elderly', persons: 1, assistable: false },
        this.rng,
        true,
      );
      this.residents.push(family);
      if (mode === 'player' && this.player.atHome) {
        family.state = 'withPlayer';
        this.player.companions.push(family);
      }
    }
    this.recordFrame();
  }

  private createPlayer(): Player {
    const roads = this.map.roads;
    if (this.mode === 'passive') return new Player('absent', this.map.playerHomeCell, false, null);
    if (this.config.location === 'home') {
      return new Player(this.config.timeOfDay === 'night' ? 'asleep' : 'idle', roads.node(this.map.playerHomeNode).cell, true, this.map.playerHomeNode);
    }
    const place = assertDefined(this.map.outingPlaces.find((p) => p.id === this.config.location), `外出先 ${this.config.location}`);
    return new Player('idle', roads.node(place.nodeId).cell, false, place.nodeId);
  }

  get isEnded(): boolean {
    return this.ended;
  }

  get currentPrompt(): DecisionPrompt | null {
    return this.prompt;
  }

  /** 判断が必要になるか終了するまで進める。onMinute は 1 分ごとの描画用コールバック */
  runUntilDecision(maxMinutes = Infinity, onMinute?: () => void): DecisionPrompt | null {
    let n = 0;
    while (!this.ended && this.prompt === null && n < maxMinutes) {
      this.stepMinute();
      n++;
      onMinute?.();
    }
    return this.prompt;
  }

  runToEnd(): void {
    while (!this.ended) {
      if (this.prompt !== null) throw new SimulationError('判断待ちのまま最後まで進めることはできません');
      this.stepMinute();
    }
  }

  // ---------------------------------------------------------------- 1 分の更新

  private stepMinute(): void {
    const t = ++this.minute;
    this.wind = this.windModel.at(t);
    const arrivals = this.firefighting.update(t, this.fire, this.wind, this.occupiedShelterCells());
    this.fire.step(t, this.wind);
    if (this.mode === 'player') for (const a of arrivals) this.announceCrews(a, t);

    for (const ev of this.scheduler.eventsAt(t, this.fire)) this.broadcast(ev, t);
    this.countVehicles();
    this.updateResidents(t);
    this.updateShelterSafety(t);
    if (this.mode === 'player') this.updatePlayer(t);
    this.recordFrame();
    this.checkEnd(t);
    if (!this.ended && this.mode === 'player') this.maybePrompt(t);
  }

  private shelterAtCell(cell: number): string | null {
    return this.map.shelters.find((s) => this.map.roads.node(s.nodeId).cell === cell)?.id ?? null;
  }

  /** 人がいる避難先（消防が優先して守る） */
  private occupiedShelterCells(): number[] {
    const ids = new Set<string>();
    for (const r of this.residents) {
      if (r.state === 'sheltered' && r.shelterId !== null) ids.add(r.shelterId);
    }
    if (this.player.mode === 'sheltered' && this.player.shelterId !== null) ids.add(this.player.shelterId);
    return [...ids].map((id) => this.map.roads.node(this.shelter(id).nodeId).cell);
  }

  /** 部隊の到着は SNS・報道でのみ伝わる */
  private announceCrews(a: CrewArrival, t: number): void {
    if (!this.isAwake()) return;
    const text: Partial<Record<CrewKind, string>> = {
      department: '消防署の部隊が現地に到着し、消火活動を始めたと報じられている。',
      heli: '防災ヘリが空中消火を始めたと SNS に投稿されている。',
      neighbor: '近隣の市町から応援の消防隊が到着したと報じられている。',
      wideArea: '県外からの広域応援の消防部隊が到着したと報じられている。',
    };
    const msg = text[a.kind];
    if (msg !== undefined) this.pushCue({ minute: t, kind: 'media', source: a.kind === 'heli' ? 'SNS' : '報道', text: msg, prompts: false });
  }

  private checkEnd(t: number): void {
    if (t >= this.preset.durationMinutes) {
      this.ended = true;
      return;
    }
    if (this.fire.active) return;
    const p = this.player;
    if (p.mode === 'moving' || p.mode === 'busy') return;
    if (this.residents.some((r) => r.state === 'moving' || r.state === 'preparing')) return;
    this.ended = true;
  }

  // ---------------------------------------------------------------- 情報発信

  private broadcast(ev: ScheduledEvent, t: number): void {
    const hearProb = Math.min(1, Math.max(0.3, 1 - this.wind.speed / 22));
    for (const r of this.residents) {
      if (r.state !== 'home') continue;
      let reach = false;
      switch (ev.delivery) {
        case 'siren': reach = true; break;
        case 'indoorRadio': reach = true; break;
        case 'outdoorSpeaker': reach = this.rng.uniform(t, r.id, RngChannel.Hearing) < hearProb * 0.7; break;
        case 'sns': reach = r.kind === 'normal' && (this.config.timeOfDay === 'day' || this.rng.uniform(t, r.id, RngChannel.Hearing) < 0.5); break;
        case 'news': reach = this.config.timeOfDay === 'day'; break;
        case 'phone':
        case 'doorKnock': reach = false; break;
      }
      if (reach) {
        if (ev.npcRisk < 0) r.risk = Math.max(0, r.risk + ev.npcRisk);
        else r.addRisk(ev.npcRisk, ev.source, this.actionFactor);
      }
    }
    if (this.mode === 'player') this.deliverToPlayer(ev, t, hearProb);
  }

  private deliverToPlayer(ev: ScheduledEvent, t: number, hearProb: number): void {
    const p = this.player;
    if (p.mode === 'dead' || p.mode === 'sheltered') return;
    const asleep = p.mode === 'asleep';
    const u = this.rng.uniform(t, 100000, RngChannel.Hearing);
    let received = false;
    let wakes = false;
    let text = ev.text;
    switch (ev.delivery) {
      case 'siren':
        received = !asleep || u < 0.3;
        wakes = received;
        break;
      case 'indoorRadio':
        received = p.atHome;
        wakes = received;
        break;
      case 'outdoorSpeaker':
        received = u < (p.atHome ? hearProb * 0.7 : hearProb) && (!asleep || u < 0.4);
        wakes = received;
        text = this.garble(ev.text, t);
        break;
      case 'sns':
        if (asleep) p.unread.push(`${ev.source}：${ev.text}`);
        else received = true;
        break;
      case 'phone':
        received = !asleep || u < 0.85;
        wakes = received;
        if (!received) p.unread.push(`${ev.source}から不在着信があった`);
        break;
      case 'news':
        received = !asleep;
        break;
      case 'doorKnock':
        received = p.atHome;
        wakes = received;
        break;
    }
    if (!received) return;
    if (wakes && asleep) this.wake(t);
    this.pushCue({ minute: t, kind: ev.kind, source: ev.source, text, prompts: true });
  }

  private garble(text: string, t: number): string {
    const lossProb = Math.min(0.6, 0.12 + this.wind.speed / 30);
    return text
      .split('。')
      .map((sentence, i) =>
        sentence
          .split('、')
          .map((chunk, k) => (chunk.length > 0 && this.rng.uniform(t, i * 31 + k, RngChannel.Hearing, 7) < lossProb ? '■■■' : chunk))
          .join('、'),
      )
      .join('。') + '（風の音で聞き取りにくい）';
  }

  private wake(t: number): void {
    const p = this.player;
    if (p.mode !== 'asleep') return;
    p.mode = 'idle';
    this.pushCue({ minute: t, kind: 'situation', source: '目が覚めた', text: '目が覚めた。', prompts: true });
    for (const u of p.unread.splice(0)) this.pushCue({ minute: t, kind: 'situation', source: 'スマホの未読', text: u, prompts: true });
  }

  private pushCue(cue: Cue): void {
    this.pendingCues.push(cue);
    this.log.push(cue);
  }

  // ---------------------------------------------------------------- 住民

  private blockedEdges(): Set<string> {
    const blocked = new Set<string>();
    const g = this.map.grid;
    for (const e of this.map.roads.allEdges()) {
      for (const c of e.cells) {
        const { x, y } = g.xy(c);
        let hit = false;
        for (let dy = -1; dy <= 1 && !hit; dy++) {
          for (let dx = -1; dx <= 1 && !hit; dx++) {
            if (g.inBounds(x + dx, y + dy) && this.fire.isBurning(g.index(x + dx, y + dy))) hit = true;
          }
        }
        if (hit) {
          blocked.add(e.id);
          break;
        }
      }
    }
    return blocked;
  }

  private residentAnchors(r: Resident): Anchor[] {
    const g = this.map.grid;
    if (r.follower !== null) return r.follower.anchors();
    const node = this.map.roads.nearestNode(r.house.cell);
    const a = g.xy(r.house.cell);
    const b = g.xy(node.cell);
    return [{ nodeId: node.id, prefix: lineCells(a.x, a.y, b.x, b.y).map((c) => g.index(c.x, c.y)) }];
  }

  /** 燃焼セルから radius マス以内を通る道路エッジ */
  private edgesNearFire(radius: number): Set<string> {
    const g = this.map.grid;
    const near = new Uint8Array(g.size);
    for (const c of this.fire.burningCells()) {
      const { x, y } = g.xy(c);
      for (let dy = -radius; dy <= radius; dy++) {
        for (let dx = -radius; dx <= radius; dx++) if (g.inBounds(x + dx, y + dy)) near[g.index(x + dx, y + dy)] = 1;
      }
    }
    const result = new Set<string>();
    for (const e of this.map.roads.allEdges()) if (e.cells.some((c) => near[c] === 1)) result.add(e.id);
    return result;
  }

  /**
   * 住民の経路選択: 火に近い道・山道を避けた最短の避難先 → 炎で塞がれた道だけ避ける → 港（緊急）の順に探す。
   * 経路途中で塞がれた場合は引き返す（後方アンカーのみ）。
   */
  private planResidentRoute(r: Resident, turnBack: boolean): PlannedPath | null {
    const anchorsAll = this.residentAnchors(r);
    const anchors = turnBack && anchorsAll.length > 1 ? anchorsAll.slice(0, 1) : anchorsAll;
    const trails = new Set(this.map.roads.allEdges().filter((e) => e.trail).map((e) => e.id));
    const farDanger = this.edgesNearFire(15);
    const danger = this.edgesNearFire(8);
    const blocked = this.blockedEdges();
    const avoidSets = [new Set([...farDanger, ...trails]), new Set([...danger, ...trails]), new Set([...blocked, ...trails]), blocked];
    const regular = this.map.shelters.filter((s) => s.id !== 'port');
    for (const avoid of avoidSets) {
      for (const pool of [regular, this.map.shelters]) {
        let best: PlannedPath | null = null;
        for (const s of pool) {
          const opt = this.planner.options(anchors, s.nodeId, 1, avoid)[0];
          if (opt !== undefined && (best === null || opt.path.length < best.length)) best = opt.path;
        }
        if (best !== null) return best;
      }
    }
    return null;
  }

  private updateResidents(t: number): void {
    const g = this.map.grid;
    const burning = this.fire.burningCells();

    for (const r of this.residents) {
      if (r.resolved || r.state === 'withPlayer') continue;
      let passed: readonly number[] = [];
      if (r.state === 'home') {
        const knock = r.house.district === this.map.homeDistrict ? this.scheduler.knockMinute(r.house.cell) : null;
        if (knock === t) r.addRisk(0.9, '消防団の呼びかけ', this.actionFactor);
        let nearest = Infinity;
        for (const c of burning) {
          const d = g.distance(c, r.house.cell);
          if (d < nearest) nearest = d;
        }
        if (nearest < 8) r.addRisk(0.5, '目の前の炎', this.actionFactor);
        else if (nearest < 20) r.addRisk(0.06, '煙・臭い', this.actionFactor);
      } else if (r.state === 'preparing') {
        r.prepLeft--;
        if (r.prepLeft <= 0) {
          const path = this.planResidentRoute(r, false);
          if (path !== null) {
            r.follower = new PathFollower(path);
            r.state = 'moving';
          }
        }
      } else if (r.state === 'moving' && r.follower !== null) {
        // 前方の道沿いに炎が迫っていれば引き返して別の避難先を探す
        const ahead = r.follower.path.cells[Math.min(r.follower.path.cells.length - 1, r.follower.position + 6)];
        if (ahead !== undefined && burningNeighbors(g, this.fire, ahead, 3) > 0) {
          const path = this.planResidentRoute(r, true);
          if (path !== null && path.cells[1] !== r.follower.path.cells[r.follower.position + 1]) r.follower = new PathFollower(path);
        }
        const out = r.follower.step(g, this.fire, this.moveSpeed(r.vehicle, r.baseSpeed, r.follower.cell), r.vehicle);
        passed = out.passed;
        if (out.result === 'arrived') {
          r.state = 'sheltered';
          r.arrivedMinute = t;
          r.shelterId = this.shelterAtCell(r.follower.cell);
        } else if (out.result === 'blocked') {
          const path = this.planResidentRoute(r, true);
          if (path !== null && path.cells[1] !== r.follower.path.cells[r.follower.position + 1]) r.follower = new PathFollower(path);
        }
      }
      r.checkHazard(g, this.fire, t, passed);
    }
  }

  /** 夜間の行動時間倍率 */
  private get actionFactor(): number {
    return this.config.timeOfDay === 'night' ? NIGHT_MULTIPLIERS.action : 1;
  }

  actionMinutes(base: number): number {
    return Math.round(base * this.actionFactor);
  }

  /** 移動速度 = 平常時速度 × 夜間補正 × 渋滞（車のみ） */
  private moveSpeed(vehicle: Vehicle, base: number, cell: number): number {
    const night = this.config.timeOfDay === 'night' ? NIGHT_MULTIPLIERS.speed : 1;
    if (vehicle !== 'car') return base * night;
    const edge = this.map.roads.edgeAtCell(cell);
    const n = edge === null ? 0 : (this.vehiclesNow.get(edge) ?? 0);
    return base * night * congestionFactor(n);
  }

  /** 道路エッジ別の走行中の車の台数を数える */
  private countVehicles(): void {
    const counts = new Map<string, number>();
    const add = (cell: number): void => {
      const e = this.map.roads.edgeAtCell(cell);
      if (e !== null) counts.set(e, (counts.get(e) ?? 0) + 1);
    };
    for (const r of this.residents) if (r.state === 'moving' && r.vehicle === 'car' && r.follower !== null) add(r.follower.cell);
    const p = this.player;
    if (p.mode === 'moving' && p.vehicle === 'car' && p.follower !== null) add(p.follower.cell);
    this.vehiclesNow = counts;
    this.vehicleLog[this.minute] = counts;
  }

  // ---------------------------------------------------------------- 避難先の包囲（D-018）

  /** 燃焼中または焼け跡に面した道路エッジ（通れば危険な区間） */
  private affectedEdges(): Set<string> {
    const g = this.map.grid;
    const result = new Set<string>();
    for (const e of this.map.roads.allEdges()) {
      if (e.cells.some((c) => isFireAffectedSection(g, this.fire, c))) result.add(e.id);
    }
    return result;
  }

  /** 燃焼セルまでの最短距離 [マス] と方角 */
  private nearestBurning(cell: number): { dist: number; bearing: number } {
    const g = this.map.grid;
    let dist = Infinity;
    let bearing = 0;
    for (const c of this.fire.burningCells()) {
      const d = g.distance(c, cell);
      if (d < dist) {
        dist = d;
        bearing = bearingDeg(g, cell, c);
      }
    }
    return { dist, bearing };
  }

  /** この避難先から、焼け跡・炎を通らずに行ける他の避難先 */
  private reachableShelters(shelterId: string, affected: ReadonlySet<string>): Shelter[] {
    const from = this.shelter(shelterId).nodeId;
    return this.map.shelters.filter((s) => s.id !== shelterId && this.map.roads.shortestRoute(from, s.nodeId, affected) !== null);
  }

  /**
   * 各避難先が「守りきれなかった」か判定する: 逃げ道（他の避難先への道）がすべて断たれ、
   * 消防も守りきれず避難先から 100 m（4 マス）以内まで炎が来た状態。
   */
  private updateShelterSafety(t: number): void {
    let affected: Set<string> | null = null;
    this.overrunNow.clear();
    for (const s of this.map.shelters) {
      const cell = this.map.roads.node(s.nodeId).cell;
      if (this.nearestBurning(cell).dist > SHELTER_OVERRUN_CELLS) continue;
      affected ??= this.affectedEdges();
      if (this.reachableShelters(s.id, affected).length > 0) continue;
      this.overrunNow.add(s.id);
      if (!this.shelterOverrun.has(s.id)) this.shelterOverrun.set(s.id, t);
    }
  }

  /** 屋外の緊急避難場所で煙と熱を受ける（D-019）。巻き込まれたら true */
  private exposeOutdoors(t: number, name: string, cell: number): boolean {
    const p = this.player;
    const stage = p.outdoor.update(this.map.grid, this.fire, this.wind, cell);
    if (stage === 'lethal') {
      this.killPlayer(t, 'outdoor');
      return true;
    }
    if (stage === 'warn' && !this.envFlags.has('outdoorWarn')) {
      this.envFlags.add('outdoorWarn');
      this.pushCue({ minute: t, kind: 'environmental', source: '避難先', text: `${name}に煙が流れてきて、息が苦しい。目も痛い。屋根も壁もなく、逃げ込む場所がない。`, prompts: true });
    }
    if (stage === 'danger' && !this.envFlags.has('outdoorDanger')) {
      this.envFlags.add('outdoorDanger');
      this.pushCue({ minute: t, kind: 'situation', source: '避難先', text: `煙と熱がひどく、これ以上${name}にとどまるのは危険だ。`, prompts: true });
    }
    return false;
  }

  /** 避難先にいるときの周囲の変化（炎の接近・逃げ道の遮断）を知らせる */
  private watchShelter(t: number): void {
    const p = this.player;
    const id = p.shelterId;
    if (id === null) return;
    const s = this.shelter(id);
    const cell = this.map.roads.node(s.nodeId).cell;
    // 避難先でも目の前の消防の活動は見える
    this.observeCrews(t, cell);
    if (this.overrunNow.has(id) && p.overrunMinute < 0) {
      p.overrunMinute = t;
      this.pushCue({ minute: t, kind: 'situation', source: '避難先', text: `${s.name}のすぐそばまで炎が迫り、外へ出る道もすべてふさがれた。消防も守りきれていない…`, prompts: false });
      return;
    }
    if (s.emergency && this.exposeOutdoors(t, s.name, cell)) return;
    const near = this.nearestBurning(cell);
    if (near.dist <= SHELTER_THREAT_CELLS) {
      const flag = `shelterThreat:${id}`;
      if (!this.envFlags.has(flag)) {
        this.envFlags.add(flag);
        const m = Math.round((near.dist * CELL_SIZE_M) / 50) * 50;
        this.pushCue({ minute: t, kind: 'environmental', source: '避難先', text: `${s.name}の近くまで炎が迫ってきた（${compassName(near.bearing)}の方角、およそ${m}m）。`, prompts: true });
      }
      const reachable = this.reachableShelters(id, this.affectedEdges());
      const cutFlag = `shelterCut:${id}:${reachable.length}`;
      const others = this.map.shelters.length - 1;
      if (reachable.length < others && !this.envFlags.has(cutFlag)) {
        this.envFlags.add(cutFlag);
        const text = reachable.length === 0
          ? `${s.name}から外へ出る道が、すべて炎や焼け跡でふさがれた。`
          : `${s.name}から出る道の一部が炎でふさがれた。まだ通れるのは ${reachable.map((r) => r.name).join('・')} への道。`;
        this.pushCue({ minute: t, kind: 'situation', source: '避難先', text, prompts: true });
      }
    }
  }

  // ---------------------------------------------------------------- プレイヤー

  private updatePlayer(t: number): void {
    const p = this.player;
    if (p.mode === 'dead') return;
    if (p.mode === 'sheltered') {
      this.watchShelter(t);
      return;
    }
    const g = this.map.grid;

    if (p.mode === 'busy' && p.busy !== null && t >= p.busy.until) this.finishBusy(t);

    let passed: readonly number[] = [p.cell];
    if (p.mode === 'moving' && p.follower !== null) {
      const out = p.follower.step(g, this.fire, this.moveSpeed(p.vehicle, p.speedFor(p.vehicle), p.follower.cell), p.vehicle);
      passed = out.passed;
      p.cell = p.follower.cell;
      p.nodeId = null;
      if (p.hazardPassageMinute < 0 && passed.some((c) => isFireAffectedSection(g, this.fire, c))) {
        p.hazardPassageMinute = t;
        this.pushCue({ minute: t, kind: 'situation', source: '進路', text: '道の両側が焼け焦げている。炎の中や焼け跡を通り抜けている。', prompts: false });
      }
      if (out.result === 'arrived') this.arrive(t);
      else if (out.result === 'blocked' && !this.envFlags.has(`blocked@${p.follower.position}`)) {
        this.envFlags.add(`blocked@${p.follower.position}`);
        this.pushCue({ minute: t, kind: 'situation', source: '進路', text: '前方の道路沿いが燃えていて先へ進めない！', prompts: true });
      }
    }

    // 避難先に到着していれば安全（arrive() で mode が変わるためメソッド経由で再確認する）
    if (this.playerSheltered()) return;
    // 炎の影響（屋内では自宅の燃焼で、屋外では通過したマスでの炎への曝露の累積で死亡）
    const dead = p.atHome ? this.fire.isBurning(this.map.playerHomeCell) : p.exposure.update(g, this.fire, passed, p.vehicle);
    if (dead) {
      this.killPlayer(t);
      return;
    }
    this.observe(t);
  }

  private isAwake(): boolean {
    return this.player.mode !== 'asleep';
  }

  private playerSheltered(): boolean {
    return this.player.mode === 'sheltered';
  }

  private killPlayer(t: number, cause: DeathCause = 'fire'): void {
    const p = this.player;
    p.mode = 'dead';
    p.deathMinute = t;
    p.deathCause = cause;
    p.follower = null;
    p.busy = null;
    for (const c of p.companions) c.kill(t);
    this.pushCue({ minute: t, kind: 'situation', source: '結果', text: cause === 'outdoor' ? '煙と熱を浴び続け、動けなくなってしまった…' : '炎に巻き込まれてしまった…', prompts: false });
    this.prompt = null;
  }

  private arrive(t: number): void {
    const p = this.player;
    const dest = p.destination;
    p.follower = null;
    if (dest?.kind === 'home') {
      p.mode = 'idle';
      p.atHome = true;
      p.nodeId = this.map.playerHomeNode;
      p.cell = this.map.roads.node(this.map.playerHomeNode).cell;
      const family = this.residents.find((r) => r.isFamily && (r.state === 'home' || r.state === 'preparing'));
      if (family !== undefined) {
        family.state = 'withPlayer';
        p.companions.push(family);
      }
      this.pushCue({ minute: t, kind: 'situation', source: '移動', text: '自宅に着いた。', prompts: true });
      return;
    }
    if (dest?.kind === 'shelter') {
      p.mode = 'sheltered';
      p.shelterArrivals++;
      p.shelterId = dest.shelterId;
      p.outdoor = new OutdoorExposure();
      p.arrivedMinute = t;
      for (const c of p.companions) {
        c.state = 'sheltered';
        c.arrivedMinute = t;
        c.shelterId = dest.shelterId;
      }
      const name = this.shelter(dest.shelterId).name;
      this.pushCue({ minute: t, kind: 'situation', source: '結果', text: `${name}に到着した。`, prompts: false });
    }
  }

  private finishBusy(t: number): void {
    const p = this.player;
    const busy = assertDefined(p.busy, 'busy state');
    p.busy = null;
    switch (busy.kind) {
      case 'prepare': {
        const then = assertDefined(busy.then, '準備後の移動');
        this.startMoving(then.follower, then.destination, t, then.vehicle);
        this.pushCue({ minute: t, kind: 'situation', source: '行動', text: then.vehicle === 'car' ? '準備ができた。車で出発する。' : '準備ができた。歩いて出発する。', prompts: false });
        return;
      }
      case 'defend':
        p.mode = 'idle';
        this.pushCue({ minute: t, kind: 'situation', source: '行動', text: '自宅まわりへの散水を終えた。', prompts: true });
        return;
      case 'callNeighbors': {
        p.mode = 'idle';
        p.calledNeighbors = true;
        const n = this.assistable().filter((r) => r.state === 'home');
        for (const r of n) r.prompted('プレイヤーの呼びかけ', this.actionMinutes(10));
        p.assistedHouseholds += n.length;
        this.pushCue({ minute: t, kind: 'situation', source: '行動', text: n.length > 0 ? `近所の高齢者 ${n.length} 世帯に避難を呼びかけた。準備を始めてくれた。` : '近所を回ったが、すでに皆出かけていた。', prompts: true });
        return;
      }
      case 'bringNeighbors': {
        p.mode = 'idle';
        const n = this.assistable().filter((r) => r.state === 'home' || r.state === 'preparing');
        for (const r of n) {
          r.state = 'withPlayer';
          p.companions.push(r);
        }
        p.assistedHouseholds += n.length;
        this.pushCue({ minute: t, kind: 'situation', source: '行動', text: n.length > 0 ? `近所の高齢者 ${n.length} 人が一緒に避難する準備を整えた。車なら同乗できるが、歩く場合は移動が遅くなる。` : '近所を回ったが、すでに皆避難していた。', prompts: true });
        return;
      }
    }
  }

  private startMoving(follower: PathFollower, destination: Destination, t: number, vehicle: Vehicle): void {
    const p = this.player;
    if (p.mode === 'sheltered') {
      // 二次避難: 同行者も一緒に避難先を出る
      for (const c of p.companions) {
        c.state = 'withPlayer';
        c.shelterId = null;
      }
      p.shelterId = null;
      this.pushCue({ minute: t, kind: 'situation', source: '行動', text: '避難先を出て、さらに別の避難先へ向かう。', prompts: false });
    }
    p.vehicle = vehicle;
    p.mode = 'moving';
    p.follower = follower;
    p.destination = destination;
    p.atHome = false;
    p.nodeId = null;
    p.cell = follower.cell;
    if (destination.kind === 'shelter' && p.evacuationStartMinute < 0) p.evacuationStartMinute = t;
    if (follower.arrived) this.arrive(t);
  }

  private assistable(): Resident[] {
    return this.residents.filter((r) => r.house.assistable && !r.isFamily);
  }

  private observe(t: number): void {
    const p = this.player;
    if (p.mode === 'absent' || p.mode === 'dead') return;
    const g = this.map.grid;
    const eye = p.atHome ? this.map.playerHomeCell : p.cell;
    const obs = this.perception.observe(this.fire, eye, this.wind);
    this.lastObservation = obs;
    const once = (flag: string, cond: boolean, text: string, source: string, wakes: boolean): void => {
      if (!cond || this.envFlags.has(flag)) return;
      // 就寝中は臭い・熱など目を覚ます手がかり以外は気づかない（途中で目覚めたら以降は気づく）
      const asleep = p.mode === 'asleep';
      if (asleep && !wakes) return;
      this.envFlags.add(flag);
      if (asleep) this.wake(t);
      this.pushCue({ minute: t, kind: 'environmental', source, text, prompts: true });
    };
    if (obs.smokeBearing !== null) {
      once('smoke', true, `${compassName(obs.smokeBearing)}の方角の山の向こうに煙が立ち上っている。`, '煙', false);
    }
    once('smell', obs.smell, '焦げ臭いにおいがする。', '臭い', obs.nearestFire < 20);
    once('glow', obs.glow && obs.visibleFire.length === 0, '窓の外、山の稜線の向こうの空が赤い。', '夜空', false);
    if (obs.visibleFire.length > 0) {
      const nearestVisible = obs.visibleFire.reduce((best, c) => (g.distance(eye, c) < g.distance(eye, best) ? c : best));
      const dir = compassName(bearingDeg(g, eye, nearestVisible));
      const m = Math.round((obs.nearestVisibleFire * CELL_SIZE_M) / 50) * 50;
      once('flames', true, `${dir}の方角に炎が見えた（およそ${m}m先）。`, '炎', false);
      once('flamesNear', obs.nearestVisibleFire <= NEAR_FIRE_CELLS, `${dir}の方角、すぐ近くで炎が上がっている（およそ${m}m）。`, '炎', false);
    }
    once('heat', obs.nearestFire <= HEAT_CELLS, '火の粉が降ってきて、熱気を感じる！', '熱・火の粉', true);
    if (this.isAwake()) for (const c of obs.visibleFire) this.seenFire[c] = t;
    if (this.isAwake()) this.observeMovers(t, p.atHome ? this.map.roads.node(this.map.playerHomeNode).cell : eye);
    if (this.isAwake()) this.observeCrews(t, p.atHome ? this.map.roads.node(this.map.playerHomeNode).cell : eye);
    if (p.mode === 'moving' && p.follower !== null) {
      this.checkTravelScene(t, obs, eye);
      this.checkRouteAhead(t, obs);
    }
  }

  /** 移動中に景色が変わったら止まって判断する（新しい方角の炎・煙、渋滞）（D-017） */
  private checkTravelScene(t: number, obs: Observation, eye: number): void {
    const p = this.player;
    const g = this.map.grid;
    const firstTime = (flag: string): boolean => {
      if (this.envFlags.has(flag)) return false;
      this.envFlags.add(flag);
      return true;
    };
    // 同じ分にすでに炎・煙の手がかりが出ていれば、重複して知らせない（方角だけ記録する）
    const envCueNow = this.pendingCues.some((c) => c.minute === t && c.kind === 'environmental');
    if (obs.visibleFire.length > 0) {
      const nearest = obs.visibleFire.reduce((best, c) => (g.distance(eye, c) < g.distance(eye, best) ? c : best));
      const bearing = bearingDeg(g, eye, nearest);
      const dir = compassName(bearing);
      const m = Math.round((obs.nearestVisibleFire * CELL_SIZE_M) / 50) * 50;
      if (firstTime(`travelFire:${sector8(bearing)}`) && !envCueNow) this.pushCue({ minute: t, kind: 'environmental', source: '車窓', text: `${dir}の方角に炎が見える（およそ${m}m先）。`, prompts: true });
    }
    if (obs.smokeBearing !== null) {
      const dir = compassName(obs.smokeBearing);
      if (firstTime(`travelSmoke:${sector8(obs.smokeBearing)}`) && !envCueNow) this.pushCue({ minute: t, kind: 'environmental', source: '車窓', text: `${dir}の方角に煙が見える。`, prompts: true });
    }
    if (p.vehicle === 'car') {
      const edge = this.map.roads.edgeAtCell(p.cell);
      const n = edge === null ? 0 : (this.vehiclesNow.get(edge) ?? 0);
      if (edge !== null && n > CONGESTION.freeFlowVehicles && firstTime(`jam:${edge}`)) {
        this.pushCue({ minute: t, kind: 'situation', source: '車窓', text: `前の車が詰まって、ゆっくりとしか進めない（この区間に車が約${n}台）。`, prompts: true });
      }
    }
  }

  /** 避難中（移動中）の住民のうち、eye から見えるもの */
  visibleMovers(eye: number): Mover[] {
    const g = this.map.grid;
    const night = this.config.timeOfDay === 'night';
    const out: Mover[] = [];
    for (const r of this.residents) {
      if (r.state !== 'moving' || r.follower === null) continue;
      const c = r.follower.cell;
      const d = g.distance(eye, c);
      if (d > (night && r.vehicle === 'foot' ? MOVER_VIEW_CELLS_NIGHT_FOOT : MOVER_VIEW_CELLS)) continue;
      if (!lineOfSight(g, eye, EYE_HEIGHT_M, c, 1.5)) continue;
      out.push({ id: r.id, cell: c, vehicle: r.vehicle, persons: r.persons });
    }
    return out;
  }

  /** eye から見える消防（消防車・隊員・ヘリ） */
  visibleCrews(eye: number): CrewSighting[] {
    const g = this.map.grid;
    const out: CrewSighting[] = [];
    for (const c of this.firefighting.crews) {
      if (!c.assigned || c.viewCell < 0) continue;
      const heli = c.kind === 'heli';
      if (g.distance(eye, c.viewCell) > (heli ? HELI_VIEW_CELLS : CREW_VIEW_CELLS)) continue;
      if (!lineOfSight(g, eye, EYE_HEIGHT_M, c.viewCell, heli ? 150 : 3)) continue;
      out.push({ id: c.id, cell: c.viewCell, kind: heli ? 'heli' : g.fuelAt(c.viewCell) === Fuel.Road ? 'engine' : 'crew' });
    }
    return out;
  }

  /** 消防の活動は目の前に見えたときだけ分かる */
  private observeCrews(t: number, eye: number): void {
    const g = this.map.grid;
    for (const c of this.visibleCrews(eye)) {
      const dir = compassName(bearingDeg(g, eye, c.cell));
      if (c.kind === 'heli') {
        if (!this.envFlags.has('crewHeli')) {
          this.envFlags.add('crewHeli');
          this.pushCue({ minute: t, kind: 'environmental', source: '周囲の様子', text: `${dir}の上空でヘリコプターが水を投下している。`, prompts: false });
        }
      } else if (!this.envFlags.has('crewSeen')) {
        this.envFlags.add('crewSeen');
        this.pushCue({ minute: t, kind: 'environmental', source: '周囲の様子', text: `${dir}の方角で、消防車が止まって放水している。`, prompts: false });
      }
    }
  }

  /** 周りの住民が避難していく様子を手がかりとして知らせる（PADM の社会的手がかり） */
  private observeMovers(t: number, eye: number): void {
    const movers = this.visibleMovers(eye);
    if (movers.length === 0) return;
    const cars = movers.filter((m) => m.vehicle === 'car').length;
    const walkers = movers.length - cars;
    if (!this.envFlags.has('movers1')) {
      this.envFlags.add('movers1');
      this.pushCue({ minute: t, kind: 'social', source: '周囲の様子', text: cars > 0 ? '近所の車が避難していくのが見える。' : '近所の人が歩いて避難していくのが見える。', prompts: true });
    } else if (movers.length >= 5 && !this.envFlags.has('movers5')) {
      this.envFlags.add('movers5');
      this.pushCue({ minute: t, kind: 'social', source: '周囲の様子', text: `周りの車や人が次々と避難していく（見える範囲で車${cars}台・歩く人${walkers}人）。`, prompts: false });
    }
  }

  private checkRouteAhead(t: number, obs: Observation): void {
    const p = this.player;
    const f = assertDefined(p.follower, 'follower');
    const g = this.map.grid;
    const ahead = f.path.cells.slice(f.position + 1, f.position + 16);
    const visible = new Set(obs.visibleFire);
    for (const c of ahead) {
      const { x, y } = g.xy(c);
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          if (!g.inBounds(x + dx, y + dy)) continue;
          if (visible.has(g.index(x + dx, y + dy))) {
            const flag = `ahead@${f.path.cells[0]}-${Math.floor(f.position / 8)}`;
            if (!this.envFlags.has(flag)) {
              this.envFlags.add(flag);
              this.pushCue({ minute: t, kind: 'environmental', source: '進路', text: 'この先の道沿いに炎が見える。', prompts: true });
            }
            return;
          }
        }
      }
    }
  }

  // ---------------------------------------------------------------- 判断

  private maybePrompt(t: number): void {
    const p = this.player;
    if (!p.canDecide) return;
    if (p.mode === 'idle' && t - this.lastPromptMinute >= QUIET_PROMPT_MINUTES && this.lastPromptMinute > 0) {
      this.pushCue({ minute: t, kind: 'time', source: '時間経過', text: `前回の判断から${QUIET_PROMPT_MINUTES}分が経過した。`, prompts: true });
    }
    if (p.mode === 'moving' && t - this.lastPromptMinute >= 3 && p.follower?.isBlockedAhead(this.map.grid, this.fire) === true) {
      this.pushCue({ minute: t, kind: 'situation', source: '進路', text: 'まだ前方の炎で進めない。熱が強くなってきた。', prompts: true });
    } else if (p.mode === 'moving' && t - this.lastPromptMinute >= TRAVEL_CHECK_MINUTES && !this.pendingCues.some((c) => c.prompts)) {
      this.pushCue({ minute: t, kind: 'time', source: '車窓', text: p.vehicle === 'car' ? '車を走らせながら、周りの様子を確かめる。' : '歩きながら、周りの様子を確かめる。', prompts: true });
    }
    const cues = this.pendingCues.filter((c) => c.prompts);
    if (cues.length === 0) return;
    this.pendingCues.length = 0;
    this.prompt = { minute: t, cues, status: this.statusText(), options: this.buildOptions() };
  }

  /** 判断を適用し、次の判断まで進める準備をする */
  apply(option: DecisionOption): void {
    const prompt = this.prompt;
    if (prompt === null) throw new SimulationError('判断待ちではありません');
    if (!prompt.options.some((o) => o.id === option.id)) throw new SimulationError(`選択肢 ${option.id} はこの時点では選べません`);
    const p = this.player;
    const t = this.minute;
    this.decisions.push({
      minute: t,
      cues: prompt.cues,
      optionLabel: option.label,
      choice: option.choice,
      anchors: this.playerAnchors(),
      atHome: p.atHome,
      withCompanions: p.companions.length > 0,
      vehicle: p.vehicle,
    });
    this.prompt = null;
    this.lastPromptMinute = t;
    const c = option.choice;
    switch (c.type) {
      case 'wait':
      case 'continue':
        // 経路がふさがれている場合、PathFollower は通れるようになるまでその場にとどまる
        return;
      case 'evacuate': {
        const follower = new PathFollower(c.path);
        const dest: Destination = { kind: 'shelter', shelterId: c.shelterId };
        if (p.atHome && p.mode === 'idle') {
          const prep = this.actionMinutes(p.companions.some((r) => r.isFamily) ? ACTION_MINUTES.prepareWithCare : ACTION_MINUTES.prepare);
          p.mode = 'busy';
          p.busy = { kind: 'prepare', until: t + prep, then: { follower, destination: dest, vehicle: c.vehicle } };
          p.evacuationStartMinute = t;
        } else {
          this.startMoving(follower, dest, t, c.vehicle);
        }
        return;
      }
      case 'goHome':
        this.startMoving(new PathFollower(c.path), { kind: 'home' }, t, c.vehicle);
        return;
      case 'leaveCar':
        p.vehicle = 'foot';
        this.pushCue({ minute: t, kind: 'situation', source: '行動', text: '車を道端に置いて、歩いて進む。', prompts: false });
        return;
      case 'defend': {
        const g = this.map.grid;
        const { x, y } = g.xy(this.map.playerHomeCell);
        const cells: number[] = [];
        for (let dy = -DEFEND_RADIUS; dy <= DEFEND_RADIUS; dy++) {
          for (let dx = -DEFEND_RADIUS; dx <= DEFEND_RADIUS; dx++) if (g.inBounds(x + dx, y + dy)) cells.push(g.index(x + dx, y + dy));
        }
        this.fire.wet(cells, t + ACTION_MINUTES.wetDuration);
        p.defendCount++;
        p.mode = 'busy';
        p.busy = { kind: 'defend', until: t + this.actionMinutes(ACTION_MINUTES.defend), then: null };
        return;
      }
      case 'callNeighbors':
        p.mode = 'busy';
        p.busy = { kind: 'callNeighbors', until: t + this.actionMinutes(ACTION_MINUTES.callNeighbors), then: null };
        return;
      case 'bringNeighbors':
        p.mode = 'busy';
        p.busy = { kind: 'bringNeighbors', until: t + this.actionMinutes(ACTION_MINUTES.bringNeighbors), then: null };
        return;
    }
  }

  playerAnchors(): Anchor[] {
    const p = this.player;
    if (p.follower !== null) return p.follower.anchors();
    if (p.nodeId !== null) return RoutePlanner.atNode(this.map.roads, p.nodeId);
    return [{ nodeId: this.map.roads.nearestNode(p.cell).id, prefix: [p.cell] }];
  }

  private buildOptions(): DecisionOption[] {
    const p = this.player;
    const opts: DecisionOption[] = [];
    const anchors = this.playerAnchors();
    const moving = p.mode === 'moving' && p.follower !== null;
    const blocked = moving && p.follower?.isBlockedAhead(this.map.grid, this.fire) === true;

    if (moving) {
      const destName = p.destination?.kind === 'shelter' ? this.shelter(p.destination.shelterId).name : '自宅';
      opts.push(blocked
        ? { id: 'wait', group: 'stay', label: 'その場で炎が弱まるのを待つ', detail: '道がふさがれている。待つ間も熱にさらされる', warning: '炎に近い', choice: { type: 'wait' } }
        : { id: 'continue', group: 'move', label: `このまま${destName}へ進む`, detail: '今の経路を進み続ける', warning: null, choice: { type: 'continue' } });
    } else {
      const sheltered = p.mode === 'sheltered';
      opts.push(sheltered
        ? { id: 'wait', group: 'stay', label: 'この避難先にとどまる', detail: '消防が守ってくれることに期待し、様子を見る', warning: null, choice: { type: 'wait' } }
        : { id: 'wait', group: 'stay', label: p.atHome ? '家で様子を見る' : 'この場で様子を見る', detail: '次の情報が入るまで待つ', warning: null, choice: { type: 'wait' } });
    }

    if (moving && p.vehicle === 'car') {
      opts.push({ id: 'leaveCar', group: 'move', label: '車を降りて歩く', detail: '渋滞や煙で進めないとき。以後は徒歩で移動する', warning: null, choice: { type: 'leaveCar' } });
    }

    for (const s of this.map.shelters) {
      if (p.mode === 'sheltered' && p.shelterId === s.id) continue;
      if (moving && p.destination?.kind === 'shelter' && p.destination.shelterId === s.id && !blocked) {
        // 現在向かっている避難先の最短経路は「このまま進む」と同じなので代替経路のみ
        const variants = this.planner.options(anchors, s.nodeId, 2).slice(1);
        for (const v of variants) opts.push(this.evacuateOption(s, v.path, v.labels, v.usesTrail));
        continue;
      }
      for (const v of this.planner.options(anchors, s.nodeId, 2)) opts.push(this.evacuateOption(s, v.path, v.labels, v.usesTrail));
    }

    if (!p.atHome && p.mode !== 'sheltered' && !(moving && p.destination?.kind === 'home')) {
      const v = this.planner.options(anchors, this.map.playerHomeNode, 1)[0];
      if (v !== undefined) {
        const vehicle = this.vehicleFor(v.usesTrail);
        opts.push({ id: 'goHome', group: 'move', label: '自宅に戻る', detail: `${this.distanceText(v.path, v.usesTrail)}。${this.config.family === 'care' ? '家には要配慮の家族がいる。' : '家の様子を確かめる。'}`, warning: this.routeWarning(v.path), choice: { type: 'goHome', path: v.path, vehicle } });
      }
    }

    if (p.atHome && p.mode === 'idle') {
      opts.push({ id: 'defend', group: 'defend', label: `自宅まわりに水をかける（約${this.actionMinutes(ACTION_MINUTES.defend)}分）`, detail: '自宅と隣家・庭木を湿らせ、約1時間延焼しにくくする', warning: null, choice: { type: 'defend' } });
      const neighbors = this.assistable().filter((r) => r.state === 'home' || r.state === 'preparing');
      if (neighbors.length > 0) {
        if (!p.calledNeighbors && neighbors.some((r) => r.state === 'home')) {
          opts.push({ id: 'call', group: 'assist', label: `近所の高齢者に避難を呼びかける（約${this.actionMinutes(ACTION_MINUTES.callNeighbors)}分）`, detail: '声をかけて回る。避難は各自で行う（車を運転できない人は歩いて避難する）', warning: null, choice: { type: 'callNeighbors' } });
        }
        opts.push({ id: 'bring', group: 'assist', label: `近所の高齢者と一緒に避難する準備をする（約${this.actionMinutes(ACTION_MINUTES.bringNeighbors)}分）`, detail: 'あなたの車に同乗させて一緒に避難する（歩く場合は移動が遅くなる）', warning: null, choice: { type: 'bringNeighbors' } });
      }
    }
    return opts;
  }

  /** 山道（道路でない所）は徒歩のみ。車を降りた後は徒歩 */
  private vehicleFor(usesTrail: boolean): Vehicle {
    return usesTrail ? 'foot' : this.player.vehicle;
  }

  private evacuateOption(s: Shelter, path: PlannedPath, labels: readonly string[], usesTrail: boolean): DecisionOption {
    const routeLabel = labels.length > 0 ? labels.join(' → ') : 'その場';
    const vehicle = this.vehicleFor(usesTrail);
    const how = usesTrail && this.player.vehicle === 'car' ? '・車を置いて山道を歩く' : vehicle === 'foot' ? '・徒歩' : '';
    return {
      id: `evac:${s.id}:${routeLabel}`,
      group: 'evacuate',
      label: path.length < 1 ? `${s.name}にとどまる（避難完了）` : `${s.name}へ避難（${routeLabel}${how}）`,
      detail: path.length < 1 ? s.note : `${this.distanceText(path, usesTrail)}。${s.note}`,
      warning: this.routeWarning(path),
      choice: { type: 'evacuate', shelterId: s.id, path, routeLabel, vehicle },
    };
  }

  /** 距離と平常時の所要時間（車・徒歩） */
  private distanceText(path: PlannedPath, usesTrail: boolean): string {
    const m = Math.round((path.length * CELL_SIZE_M) / 50) * 50;
    const walk = Math.max(1, Math.round(path.length / this.player.speedFor('foot')));
    const walkText = `徒歩 約${walk}分${this.player.companions.length > 0 ? '（同行者の歩調）' : ''}`;
    if (usesTrail || this.player.vehicle === 'foot') return `約${m}m・平常時 ${walkText}${usesTrail ? '（山道は車で通れない）' : ''}`;
    const car = Math.max(1, Math.round(path.length / SPEED.car));
    return `約${m}m・平常時 車 約${car}分／${walkText}（煙・渋滞があるとさらにかかる）`;
  }

  /** 最近 30 分以内に炎を見た場所の近くを通るか */
  private routeWarning(path: PlannedPath): string | null {
    const g = this.map.grid;
    for (const c of path.cells) {
      const { x, y } = g.xy(c);
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          if (!g.inBounds(x + dx, y + dy)) continue;
          const seen = this.seenFire[g.index(x + dx, y + dy)] ?? -1;
          if (seen >= 0 && this.minute - seen <= 30) return '炎を見た場所の近くを通る';
        }
      }
    }
    return null;
  }

  statusText(): string {
    const p = this.player;
    if (p.mode === 'sheltered' && p.shelterId !== null) return `${this.shelter(p.shelterId).name}（避難完了）`;
    if (p.mode === 'dead') return '―';
    const where = p.atHome ? '自宅' : p.mode === 'moving' ? '移動中' : p.nodeId !== null ? this.map.roads.node(p.nodeId).name : '路上';
    const comp = p.companions.length > 0 ? `／同行 ${p.companions.reduce((s, r) => s + r.persons, 0)} 人` : '';
    return `${where}${comp}`;
  }

  shelter(id: string): Shelter {
    return assertDefined(this.map.shelters.find((s) => s.id === id), `避難先 ${id}`);
  }

  // ---------------------------------------------------------------- 記録・集計

  private recordFrame(): void {
    const cells = new Int32Array(this.residents.length);
    this.residents.forEach((r, i) => {
      cells[i] = r.state === 'dead' || r.state === 'sheltered' ? -1 : r.state === 'withPlayer' ? this.player.cell : r.cell;
    });
    this.frames.push({ minute: this.minute, playerCell: this.player.cell, playerMode: this.player.mode, residentCells: cells });
  }

  fireHistory(): FireHistory {
    return this.fire.history();
  }

  summary(): SimulationSummary {
    const p = this.player;
    const outcome: PlayerOutcome = p.mode === 'dead' ? 'dead' : p.mode === 'sheltered' ? 'sheltered' : 'stayed';
    return {
      outcome,
      playerDeathMinute: p.deathMinute,
      playerArrivedMinute: p.arrivedMinute,
      shelterId: p.shelterId,
      burnedHouses: this.fire.countBurnedHouses(),
      residentDeaths: this.residents.filter((r) => r.state === 'dead').reduce((s, r) => s + r.persons, 0),
      endMinute: this.minute,
      hazardPassageMinute: p.hazardPassageMinute,
      shelterOverrunMinute: p.overrunMinute,
      shelterArrivals: p.shelterArrivals,
      deathCause: p.deathCause,
      evacuationStartMinute: p.evacuationStartMinute,
    };
  }
}
