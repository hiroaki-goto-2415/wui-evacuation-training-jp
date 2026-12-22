import type { DecisionOption, DecisionPrompt, OptionGroup } from '../actions/Choice';
import { compassName, windStrengthLabel } from '../fire/Wind';
import { CUE_KIND_LABEL, type Cue } from '../events/Cue';
import type { GameSession } from '../game/GameSession';
import type { CrewSighting, Mover } from '../game/Simulation';
import { el, clockText } from './dom';
import { assertDefined } from '../core/errors';
import { FirstPersonView } from './FirstPersonView';
import type { MapRenderer, FireLayer, Marker } from './MapRenderer';
import { MapView } from './MapView';
import { startHourOf } from '../game/Scenario';

const GROUP_TITLE: Readonly<Record<OptionGroup, string>> = {
  stay: 'とどまる',
  move: '移動',
  evacuate: '避難する（避難先と経路）',
  defend: '延焼防止',
  assist: '避難支援',
};
const GROUP_ORDER: readonly OptionGroup[] = ['stay', 'move', 'evacuate', 'defend', 'assist'];

/** ms: 1 分あたりの表示時間（待機中）、moveMs: 移動中の 1 分あたりの表示時間（車窓が流れる。0 は省略） */
const SPEEDS = [{ label: '標準', ms: 70, moveMs: 900 }, { label: '速く', ms: 20, moveMs: 300 }, { label: '最速', ms: 0, moveMs: 0 }] as const;
/** 移動中の 1 分を何コマに分けて描くか */
const MOVE_FRAMES = 8;
/** 視線の回転速度 [度/ms]（90° を約 0.4 秒で回る, D-019） */
const TURN_DEG_PER_MS = 0.225;
/** 視線の回転のコマ間隔 [ms] */
const TURN_FRAME_MS = 33;
/** 進行方向を決めるときに見る経路の先 [マス] */
const LOOK_AHEAD_CELLS = 8;

interface Interp {
  readonly cell: number;
  readonly x: number;
  readonly y: number;
  readonly heading: number | null;
}

/** 風下へ向かう矢印（北が上） */
const ARROWS = ['↓', '↙', '←', '↖', '↑', '↗', '→', '↘'] as const;
function windArrow(fromDeg: number): string {
  return ARROWS[Math.round((((fromDeg % 360) + 360) % 360) / 45) % 8] ?? '→';
}

/** a から b への最短の回転角 [-180, 180) */
function angleDiff(a: number, b: number): number {
  return ((((b - a) % 360) + 540) % 360) - 180;
}

/** 避難の選択肢の避難先 ID */
function shelterOf(o: DecisionOption): string {
  if (o.choice.type !== 'evacuate') throw new Error(`避難の選択肢ではありません: ${o.id}`);
  return o.choice.shelterId;
}

const HEADINGS = [{ label: '北', deg: 0 }, { label: '東', deg: 90 }, { label: '南', deg: 180 }, { label: '西', deg: 270 }] as const;

/** プレイ画面: 一人称ビュー（主画面）＋地図アプリ（火災は表示しない）＋判断パネル＋情報ログ（D-014） */
export class PlayView {
  private readonly root: HTMLElement;
  private readonly session: GameSession;
  private readonly onFinish: () => void;
  private readonly startHour: number;
  private renderer: MapRenderer | null = null;
  private view: FirstPersonView | null = null;
  private headingBar: HTMLElement | null = null;
  private mapOverlay: HTMLElement | null = null;
  private currentPrompt: DecisionPrompt | null = null;
  /** 2 段階選択: 選んだ避難先（null は避難先の一覧） */
  private evacShelter: string | null = null;
  /** 避難先の一覧を開いているか（移動中・避難先では閉じておく） */
  private evacExpanded = true;
  /** 視線方位。null は進行方向 */
  private heading: number | null = 270;
  /** 画面に表示中の視線（目標の向きへ少しずつ回る） */
  private shownHeading: number | null = null;
  private targetHeading = 270;
  private turnFrame: number | null = null;
  private lastTurnTs = 0;
  private lastInterp: Interp | undefined = undefined;
  private panel: HTMLElement | null = null;
  private logBox: HTMLElement | null = null;
  private speedIndex = 0;
  private timer: number | null = null;

  constructor(root: HTMLElement, session: GameSession, onFinish: () => void) {
    this.root = root;
    this.session = session;
    this.onFinish = onFinish;
    this.startHour = startHourOf(session.simulation.config);
  }

  start(): void {
    const mapView = new MapView(this.session.simulation.map);
    const fpv = el('canvas', { className: 'fpv' });
    this.headingBar = el('div', { className: 'heading-bar' });
    this.panel = el('div', { className: 'panel' });
    this.logBox = el('div', { className: 'log' });
    this.root.replaceChildren(
      el('section', { className: 'play' }, [
        el('div', { className: 'map-wrap' }, [fpv, this.headingBar]),
        el('div', { className: 'side' }, [this.panel, el('h3', { text: '情報の記録' }), this.logBox]),
      ]),
      this.buildMapOverlay(mapView.element),
    );
    this.renderer = mapView.renderer;
    this.view = new FirstPersonView(fpv);
    this.renderHeadingBar();
    this.draw();
    this.renderIntro();
  }

  /** 地図アプリ（重ね表示）。火災の情報は表示しない */
  private buildMapOverlay(mapFrame: HTMLElement): HTMLElement {
    const overlay = el('div', { className: 'map-overlay hidden' }, [
      el('div', { className: 'sheet' }, [
        el('div', { className: 'sheet-head' }, [
          el('h3', { text: '地図アプリ（火災の情報は表示されません）' }),
          el('button', { className: 'btn tiny', text: '閉じる（Esc）', onClick: () => this.closeMap() }),
        ]),
        mapFrame,
        this.legend(),
      ]),
    ]);
    // 背景（地図の外側）をクリックしても閉じる
    overlay.addEventListener('click', (e) => { if (e.target === overlay) this.closeMap(); });
    this.mapOverlay = overlay;
    return overlay;
  }

  private readonly onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') this.closeMap();
  };

  private openMap(): void {
    this.mapOverlay?.classList.remove('hidden');
    window.addEventListener('keydown', this.onKey);
    this.draw();
  }

  private closeMap(): void {
    this.mapOverlay?.classList.add('hidden');
    window.removeEventListener('keydown', this.onKey);
  }

  private legend(): HTMLElement {
    return el('div', { className: 'legend' }, [
      el('span', { className: 'lg lg-player', text: 'あなた' }),
      el('span', { className: 'lg lg-shelter', text: '避難所' }),
      el('span', { className: 'lg lg-home', text: '自宅' }),
      el('span', { className: 'note', text: '※ 火災の様子は景色（あなたの目に見える範囲）でしか分かりません' }),
    ]);
  }

  /** 視線方向ボタン（北／東／南／西、移動中は進行方向も） */
  private renderHeadingBar(): void {
    const bar = this.headingBar;
    if (bar === null) return;
    const p = this.session.simulation.player;
    const moving = p.follower !== null && p.mode === 'moving';
    // 出発準備中（準備後に移動する）は進行方向のままにする。止まったら、今見ている向きに近い方位へ
    const departing = p.mode === 'busy' && (p.busy?.then ?? null) !== null;
    if (!moving && !departing && this.heading === null) this.heading = Math.round((this.shownHeading ?? this.currentHeading()) / 90) % 4 * 90;
    const buttons = HEADINGS.map((h) =>
      el('button', { className: `btn tiny ${this.heading === h.deg ? 'selected' : ''}`, text: h.label, onClick: () => { this.heading = h.deg; this.renderHeadingBar(); this.draw(); } }),
    );
    if (moving) buttons.push(el('button', { className: `btn tiny ${this.heading === null ? 'selected' : ''}`, text: '進行方向', onClick: () => { this.heading = null; this.renderHeadingBar(); this.draw(); } }));
    bar.replaceChildren(
      el('span', { className: 'note', text: '見る方向：' }),
      ...buttons,
      el('button', { className: 'btn tiny map-btn', text: '🗺 地図を開く', onClick: () => this.openMap() }),
    );
  }

  private renderIntro(): void {
    const sim = this.session.simulation;
    const p = sim.player;
    const where = p.atHome ? '自宅' : sim.statusText();
    const text = p.mode === 'asleep'
      ? '深夜2時。あなたは自宅で眠っています。'
      : `午後2時。あなたは${where}にいます。乾燥した風の強い日です。`;
    const family = sim.config.family === 'care' ? '同居する家族は歩行に介助が必要です。' : '';
    this.setPanel([
      this.header(),
      el('p', { className: 'lead', text: `${text}${family}` }),
      el('button', { className: 'btn primary big', text: '時間を進める', onClick: () => this.advance() }),
    ]);
  }

  private header(): HTMLElement {
    const sim = this.session.simulation;
    const w = sim.wind;
    return el('div', { className: 'clock' }, [
      el('span', { className: 'time', text: clockText(this.startHour, sim.minute) }),
      el('span', { className: 'wind' }, [
        // 矢印は風が吹いていく向き（風下）
        el('span', { className: 'wind-arrow', text: windArrow(w.fromDeg) }),
        el('span', { text: `${compassName(w.fromDeg)}からの${windStrengthLabel(w.speed)}` }),
      ]),
      el('span', { className: 'status', text: `現在地：${sim.statusText()}` }),
      this.moversText(),
      el('div', { className: 'speed' }, SPEEDS.map((s, i) =>
        el('button', { className: `btn tiny ${i === this.speedIndex ? 'selected' : ''}`, text: s.label, onClick: () => { this.speedIndex = i; this.refreshHeader(); } }),
      )),
    ]);
  }

  /** 見える範囲で避難している車・人の数（一人称ビューの形と併記, D-017） */
  private moversText(): HTMLElement {
    const movers = this.visibleMovers(this.observerCell());
    const cars = movers.filter((m) => m.vehicle === 'car').length;
    const walkers = movers.length - cars;
    const crews = this.visibleCrews(this.observerCell());
    const engines = crews.filter((c) => c.kind !== 'heli').length;
    const heli = crews.some((c) => c.kind === 'heli');
    const fire = engines + (heli ? 1 : 0) === 0 ? '' : `／消防${engines > 0 ? `車・隊 ${engines}` : ''}${heli ? '（ヘリ飛行中）' : ''}`;
    const text = this.session.simulation.player.mode === 'asleep' ? '' : movers.length === 0 ? '周囲：避難している人は見えない' : `周囲：避難中の車 ${cars} 台・歩く人 ${walkers} 人が見える`;
    return el('span', { className: 'status movers', text: text === '' ? text : text + fire });
  }

  private observerCell(): number {
    const sim = this.session.simulation;
    const p = sim.player;
    return p.atHome ? sim.map.roads.node(sim.map.playerHomeNode).cell : p.cell;
  }

  private visibleCrews(observer: number): readonly CrewSighting[] {
    const p = this.session.simulation.player;
    if (p.mode === 'asleep' || p.mode === 'dead') return [];
    return this.session.simulation.visibleCrews(observer);
  }

  private visibleMovers(observer: number): readonly Mover[] {
    const p = this.session.simulation.player;
    if (p.mode === 'asleep' || p.mode === 'dead') return [];
    return this.session.simulation.visibleMovers(observer);
  }

  private refreshHeader(): void {
    const h = this.panel?.querySelector('.clock');
    if (h !== null && h !== undefined) h.replaceWith(this.header());
  }

  private advance(): void {
    this.setPanel([this.header(), el('p', { className: 'running', text: '時間が進んでいます…' })]);
    const tick = (): void => {
      const ms = SPEEDS[this.speedIndex]?.ms ?? 70;
      const resolved = this.session.simulation.player.mode === 'dead' || this.session.simulation.player.mode === 'sheltered';
      const perTick = resolved ? 10 : ms === 0 ? 30 : 1;
      const before = this.session.simulation.player.follower;
      const pos0 = before?.position ?? 0;
      const prompt = this.session.advance(perTick, () => undefined);
      const moveMs = SPEEDS[this.speedIndex]?.moveMs ?? 0;
      if (before !== null && before.position !== pos0 && moveMs > 0 && perTick === 1) {
        // 車窓が流れるように、通過したマスを補間して描く
        this.animateMove(before.path.cells, pos0, before.position, moveMs, () => this.afterTick(prompt, tick));
        return;
      }
      this.afterTick(prompt, tick);
    };
    tick();
  }

  private animateMove(cells: readonly number[], from: number, to: number, totalMs: number, done: () => void): void {
    const g = this.session.simulation.map.grid;
    let k = 1;
    const frame = (): void => {
      const idx = from + ((to - from) * k) / MOVE_FRAMES;
      const i0 = Math.floor(idx);
      const c0 = cells[i0];
      const c1 = cells[Math.min(cells.length - 1, i0 + 1)];
      if (c0 !== undefined && c1 !== undefined) {
        const a = g.xy(c0);
        const b = g.xy(c1);
        const t = idx - i0;
        const heading = this.pathHeading(cells, i0);
        this.draw({ cell: c0, x: a.x + 0.5 + (b.x - a.x) * t, y: a.y + 0.5 + (b.y - a.y) * t, heading });
      }
      if (++k > MOVE_FRAMES) {
        done();
        return;
      }
      this.timer = window.setTimeout(frame, totalMs / MOVE_FRAMES);
    };
    frame();
  }

  private afterTick(prompt: DecisionPrompt | null, tick: () => void): void {
    {
      const ms = SPEEDS[this.speedIndex]?.ms ?? 70;
      this.renderHeadingBar();
      this.draw();
      this.refreshHeader();
      this.appendLog();
      if (prompt !== null) {
        this.showPrompt(prompt);
        return;
      }
      const p = this.session.simulation.player;
      if (this.session.finished) {
        this.showEnd();
        return;
      }
      if (p.mode === 'dead' || p.mode === 'sheltered') {
        this.showResolved();
      }
      this.timer = window.setTimeout(tick, p.mode === 'dead' || p.mode === 'sheltered' ? 0 : ms);
    }
  }

  private showResolved(): void {
    if (this.panel?.querySelector('.resolved') !== null) return;
    const p = this.session.simulation.player;
    this.setPanel([
      this.header(),
      el('p', { className: `resolved ${p.mode === 'dead' ? 'bad' : 'good'}`, text: p.mode === 'dead' ? '炎に巻き込まれてしまいました。' : '避難先に到着しました。' }),
      el('p', { className: 'running', text: p.mode === 'dead' ? '地域全体の結果が出るまで早送りしています…' : '避難先で様子を見ています（周りの様子が変われば、判断を求めます）…' }),
    ]);
  }

  private showEnd(): void {
    if (this.timer !== null) window.clearTimeout(this.timer);
    const p = this.session.simulation.player;
    const msg = p.mode === 'dead' ? '炎に巻き込まれてしまいました。' : p.mode === 'sheltered' ? '避難先に到着し、火災は収まりました。' : '火災は収まりました。';
    this.setPanel([
      this.header(),
      el('p', { className: `resolved ${p.mode === 'dead' ? 'bad' : 'good'}`, text: msg }),
      el('button', { className: 'btn primary big', text: '振り返りを見る', onClick: () => this.onFinish() }),
    ]);
  }

  private showPrompt(prompt: DecisionPrompt): void {
    this.currentPrompt = prompt;
    this.evacShelter = null;
    // 移動中・避難先では「行き先を変える」を押したときだけ避難先を並べる
    const p = this.session.simulation.player;
    this.evacExpanded = !(p.mode === 'moving' || p.mode === 'sheltered');
    this.renderPrompt();
  }

  private renderPrompt(): void {
    const prompt = this.currentPrompt;
    if (prompt === null) return;
    const groups = new Map<OptionGroup, DecisionOption[]>();
    for (const o of prompt.options) {
      const list = groups.get(o.group) ?? [];
      list.push(o);
      groups.set(o.group, list);
    }
    this.setPanel([
      this.header(),
      el('div', { className: 'cues' }, prompt.cues.map((c) => this.cueItem(c))),
      el('h3', { text: 'どうしますか？' }),
      ...GROUP_ORDER.filter((g) => groups.has(g)).map((g) =>
        el('div', { className: `option-group og-${g}` }, [
          el('div', { className: 'og-title', text: GROUP_TITLE[g] }),
          ...(g === 'evacuate' ? this.evacuateButtons(groups.get(g) ?? []) : (groups.get(g) ?? []).map((o) => this.optionButton(o, o.label))),
        ]),
      ),
    ]);
  }

  private optionButton(o: DecisionOption, label: string): HTMLElement {
    return el('button', { className: 'btn option', onClick: () => this.choose(o) }, [
      el('span', { className: 'opt-label', text: label }),
      el('span', { className: 'opt-detail', text: o.detail }),
      o.warning !== null ? el('span', { className: 'opt-warn', text: `⚠ ${o.warning}` }) : null,
    ]);
  }

  /** 避難先 → 経路の 2 段階で選ぶ（D-018） */
  private evacuateButtons(options: readonly DecisionOption[]): HTMLElement[] {
    const sim = this.session.simulation;
    if (!this.evacExpanded) {
      return [el('button', { className: 'btn option', onClick: () => { this.evacExpanded = true; this.renderPrompt(); } }, [
        el('span', { className: 'opt-label', text: '行き先を変える（避難先を選ぶ）…' }),
        el('span', { className: 'opt-detail', text: `選べる避難先 ${new Set(options.map(shelterOf)).size} か所` }),
      ])];
    }
    const byShelter = new Map<string, DecisionOption[]>();
    for (const o of options) {
      const id = shelterOf(o);
      byShelter.set(id, [...(byShelter.get(id) ?? []), o]);
    }
    const selected = this.evacShelter;
    if (selected !== null) {
      const name = sim.shelter(selected).name;
      const routes = byShelter.get(selected) ?? [];
      return [
        el('div', { className: 'stage-title', text: `${name}への経路を選ぶ` }),
        ...routes.map((o) => this.optionButton(o, o.label.replace(`${name}へ避難`, '経路').replace(/^経路（(.*)）$/, '経路：$1'))),
        el('button', { className: 'btn tiny', text: '← 避難先の選択に戻る', onClick: () => { this.evacShelter = null; this.renderPrompt(); } }),
      ];
    }
    return [...byShelter.entries()].map(([id, routes]) => {
      const s = sim.shelter(id);
      // 概要は車で行ける経路（なければ最短）で示す
      const first = routes.find((r) => r.choice.type === 'evacuate' && r.choice.vehicle === 'car') ?? assertDefined(routes[0], `避難先 ${id} の経路`);
      const warned = routes.filter((r) => r.warning !== null).length;
      const warning = warned === 0 ? null : warned === routes.length ? first.warning : '一部の経路は炎を見た場所の近くを通る';
      return el('button', { className: 'btn option', onClick: () => { this.evacShelter = id; this.renderPrompt(); } }, [
        el('span', { className: 'opt-label', text: `${s.name}${s.emergency ? '（緊急的な避難場所）' : ''} ›` }),
        el('span', { className: 'opt-detail', text: `${first.detail.split('。')[0] ?? ''}。経路 ${routes.length} 通り` }),
        warning !== null ? el('span', { className: 'opt-warn', text: `⚠ ${warning}` }) : null,
      ]);
    });
  }

  private choose(o: DecisionOption): void {
    // 移動を始めたら視線を進行方向に合わせる
    if (o.choice.type === 'evacuate' || o.choice.type === 'goHome') this.heading = null;
    this.session.choose(o);
    this.advance();
  }

  private cueItem(c: Cue): HTMLElement {
    return el('div', { className: `cue cue-${c.kind}` }, [
      el('span', { className: 'cue-kind', text: CUE_KIND_LABEL[c.kind] }),
      el('span', { className: 'cue-source', text: c.source }),
      el('div', { className: 'cue-text', text: c.text }),
    ]);
  }

  private logged = 0;

  private appendLog(): void {
    const box = this.logBox;
    if (box === null) return;
    const log = this.session.simulation.log;
    for (; this.logged < log.length; this.logged++) {
      const c = log[this.logged];
      if (c === undefined) continue;
      box.prepend(el('div', { className: `log-item cue-${c.kind}` }, [
        el('span', { className: 'log-time', text: clockText(this.startHour, c.minute) }),
        el('span', { text: ` ${c.text}` }),
      ]));
    }
  }

  private setPanel(children: readonly HTMLElement[]): void {
    this.panel?.replaceChildren(...children);
  }

  /** interp: 移動中の補間位置（車窓アニメーション用） */
  private draw(interp?: Interp): void {
    this.lastInterp = interp;
    this.targetHeading = this.heading ?? interp?.heading ?? this.currentHeading();
    this.shownHeading ??= this.targetHeading;
    this.renderView();
    this.renderMap();
    // 視線は急に切り替えず、目標の向きへ回転させる（D-019）
    if (this.turnFrame === null && Math.abs(angleDiff(this.shownHeading, this.targetHeading)) > 0.5) {
      this.lastTurnTs = performance.now();
      this.turnFrame = window.setTimeout(() => this.turnStep(performance.now()), TURN_FRAME_MS);
    }
  }

  private turnStep(ts: number): void {
    const shown = this.shownHeading ?? this.targetHeading;
    const dt = Math.max(0, Math.min(100, ts - this.lastTurnTs));
    this.lastTurnTs = ts;
    const diff = angleDiff(shown, this.targetHeading);
    const step = TURN_DEG_PER_MS * dt;
    this.shownHeading = Math.abs(diff) <= step ? this.targetHeading : (shown + Math.sign(diff) * step + 360) % 360;
    this.renderView();
    if (this.shownHeading === this.targetHeading || !this.root.isConnected) {
      this.turnFrame = null;
      return;
    }
    // requestAnimationFrame は背景のタブで止まるため、タイマーで回す
    this.turnFrame = window.setTimeout(() => this.turnStep(performance.now()), TURN_FRAME_MS);
  }

  /** 経路の i 番目から先 LOOK_AHEAD_CELLS マスの平均の向き（カーブで少しずつ向きが変わる） */
  private pathHeading(cells: readonly number[], i: number): number | null {
    const g = this.session.simulation.map.grid;
    let vx = 0;
    let vy = 0;
    for (let k = 1; k <= LOOK_AHEAD_CELLS; k++) {
      const a = cells[Math.min(cells.length - 1, i + k - 1)];
      const b = cells[Math.min(cells.length - 1, i + k)];
      if (a === undefined || b === undefined || a === b) continue;
      const pa = g.xy(a);
      const pb = g.xy(b);
      // 近いマスほど重く
      const w = LOOK_AHEAD_CELLS + 1 - k;
      vx += (pb.x - pa.x) * w;
      vy += (pb.y - pa.y) * w;
    }
    if (vx === 0 && vy === 0) return null;
    return ((Math.atan2(vx, -vy) * 180) / Math.PI + 360) % 360;
  }

  private renderView(): void {
    const sim = this.session.simulation;
    const p = sim.player;
    const interp = this.lastInterp;
    // 自宅にいるときは家の前（道路側の庭先）から見る
    const observer = interp?.cell ?? this.observerCell();
    const heading = this.shownHeading ?? this.targetHeading;
    this.view?.render({
      grid: sim.map.grid,
      fire: sim.fire,
      wind: sim.wind,
      observer,
      ...(interp !== undefined ? { observerXY: { x: interp.x, y: interp.y } } : {}),
      headingDeg: heading,
      movers: this.visibleMovers(observer),
      crews: this.visibleCrews(observer),
      minute: sim.minute,
      night: sim.config.timeOfDay === 'night',
      asleep: p.mode === 'asleep',
    });
  }

  private renderMap(): void {
    const sim = this.session.simulation;
    const p = sim.player;
    if (this.mapOverlay?.classList.contains('hidden') !== false) return;
    // 地図アプリには火災を描かない（自分の位置と経路のみ）
    const noFire: FireLayer = { stateAt: () => 0 };
    const markers: Marker[] = [{ cell: p.atHome ? sim.map.playerHomeCell : p.cell, kind: p.mode === 'dead' ? 'dead' : 'player' }];
    this.renderer?.render({
      fire: noFire,
      markers,
      night: false,
      highlightCells: p.follower !== null ? p.follower.path.cells.slice(p.follower.position) : [],
    });
  }

  /** 進行方向モードでは数マス先の経路上の点を向く */
  private currentHeading(): number {
    if (this.heading !== null) return this.heading;
    const sim = this.session.simulation;
    // 出発準備中は、これから進む経路の向きを見る
    const f = sim.player.follower ?? sim.player.busy?.then?.follower ?? null;
    if (f === null) return this.shownHeading ?? 0;
    // 終点付近では最後の区間の向きを使う
    const from = Math.max(0, Math.min(f.position, f.path.cells.length - 1 - LOOK_AHEAD_CELLS));
    return this.pathHeading(f.path.cells, from) ?? this.shownHeading ?? 0;
  }
}
