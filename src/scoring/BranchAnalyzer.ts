import { ACTION_MINUTES, NIGHT_MULTIPLIERS, congestionFactor } from '../actions/Choice';
import { ExposureMeter, PathFollower, SPEED, isFireAffectedSection, type FireQuery, type Vehicle } from '../agents/Movement';
import { RoutePlanner, type Anchor } from '../agents/RoutePlanner';
import { CellState, stateFromHistory, type FireHistory } from '../fire/FireModel';
import type { MapDefinition, Shelter } from '../world/MapDefinition';

/** 延焼履歴を「ある時刻の火災状態」として参照する */
class HistoryFire implements FireQuery {
  minute = 0;
  private readonly history: FireHistory;

  constructor(history: FireHistory) {
    this.history = history;
  }

  isBurning(cell: number): boolean {
    return stateFromHistory(this.history, cell, this.minute) === CellState.Burning;
  }

  isAffected(cell: number): boolean {
    return stateFromHistory(this.history, cell, this.minute) !== CellState.Unburned;
  }
}

export interface EvacuationTrial {
  readonly shelterId: string;
  readonly routeLabel: string;
  readonly success: boolean;
  readonly arrivalMinute: number;
  readonly deathMinute: number;
  /** 燃焼中・焼け跡の区間を通った */
  readonly hazardPassage: boolean;
  /** 到着したが、その後避難先が炎に囲まれ守りきれなかった（D-018） */
  readonly overrun: boolean;
}

export interface BranchRow {
  readonly decisionMinute: number;
  readonly actualChoice: string;
  /** 各避難先へ「この時点で」向かっていた場合の最良結果 */
  readonly trials: readonly EvacuationTrial[];
  /** 自宅にとどまった場合（自宅にいたときのみ） */
  readonly stayAtHome: { readonly survived: boolean; readonly deathMinute: number } | null;
}

export interface LatestDeparture {
  readonly shelterId: string;
  readonly emergency: boolean;
  /** この時刻までに自宅を出れば（焼け跡を通らずに）到着できた（null は最初から不可） */
  readonly latestMinute: number | null;
}

export interface BranchContext {
  readonly night: boolean;
  /** 分ごとの道路エッジ別の車の台数（実プレイの記録） */
  readonly vehicleLog: readonly (ReadonlyMap<string, number> | undefined)[];
  /** 避難先ごとの「守りきれなかった」最初の時刻（実プレイの記録） */
  readonly shelterOverrun: ReadonlyMap<string, number>;
}

/**
 * 反実仮想の分岐比較（D-008）。実際のプレイの延焼履歴と渋滞の記録を使い、
 * 「この判断時点で避難していたら」をプレイヤーの移動だけ再計算する。
 * 避難トリガー（Cova et al., 2005）の考え方で「最終出発可能時刻」も求める。
 */
export class BranchAnalyzer {
  private readonly map: MapDefinition;
  private readonly fire: HistoryFire;
  private readonly planner: RoutePlanner;
  private readonly endMinute: number;
  private readonly ctx: BranchContext;

  constructor(map: MapDefinition, history: FireHistory, endMinute: number, ctx: BranchContext) {
    this.map = map;
    this.fire = new HistoryFire(history);
    this.planner = new RoutePlanner(map.grid, map.roads);
    this.endMinute = endMinute;
    this.ctx = ctx;
  }

  bestTrial(anchors: readonly Anchor[], shelter: Shelter, startMinute: number, vehicle: Vehicle, withCompanions: boolean): EvacuationTrial {
    const variants = this.planner.options(anchors, shelter.nodeId, 3);
    let best: EvacuationTrial | null = null;
    for (const v of variants) {
      const veh: Vehicle = v.usesTrail ? 'foot' : vehicle;
      const trial = this.walk(new PathFollower(v.path), startMinute, veh, withCompanions, shelter.id, v.labels.join(' → '));
      if (best === null || score(trial) > score(best)) best = trial;
    }
    return best ?? { shelterId: shelter.id, routeLabel: '経路なし', success: false, arrivalMinute: -1, deathMinute: -1, hazardPassage: false, overrun: false };
  }

  stayAtHome(startMinute: number): { survived: boolean; deathMinute: number } {
    for (let m = startMinute; m <= this.endMinute; m++) {
      this.fire.minute = m;
      if (this.fire.isBurning(this.map.playerHomeCell)) return { survived: false, deathMinute: m };
    }
    return { survived: true, deathMinute: -1 };
  }

  analyzeDecision(minute: number, actualChoice: string, anchors: readonly Anchor[], atHome: boolean, withCompanions: boolean, familyCare: boolean, vehicle: Vehicle): BranchRow {
    const prep = atHome ? this.prep(familyCare ? ACTION_MINUTES.prepareWithCare : ACTION_MINUTES.prepare) : 0;
    const trials = this.map.shelters.map((s) => this.bestTrial(anchors, s, minute + prep, vehicle, withCompanions));
    return { decisionMinute: minute, actualChoice, trials, stayAtHome: atHome ? this.stayAtHome(minute) : null };
  }

  /** 自宅から 5 分刻みで出発時刻をずらし、焼け跡を通らずに連続して到着できる最後の出発時刻を求める */
  latestDepartures(familyCare: boolean): LatestDeparture[] {
    const anchors = RoutePlanner.atNode(this.map.roads, this.map.playerHomeNode);
    const prep = this.prep(familyCare ? ACTION_MINUTES.prepareWithCare : ACTION_MINUTES.prepare);
    return this.map.shelters.map((s) => {
      let latest: number | null = null;
      for (let m = 0; m <= this.endMinute; m += 5) {
        const t = this.bestTrial(anchors, s, m + prep, 'car', familyCare);
        if (!t.success || t.hazardPassage || t.overrun) break;
        latest = m;
      }
      return { shelterId: s.id, emergency: s.emergency, latestMinute: latest };
    });
  }

  private prep(base: number): number {
    return Math.round(base * (this.ctx.night ? NIGHT_MULTIPLIERS.action : 1));
  }

  private speed(vehicle: Vehicle, withCompanions: boolean, minute: number, cell: number): number {
    const night = this.ctx.night ? NIGHT_MULTIPLIERS.speed : 1;
    if (vehicle === 'foot') return (withCompanions ? SPEED.walkAssisted : SPEED.walk) * night;
    const edge = this.map.roads.edgeAtCell(cell);
    const n = edge === null ? 0 : (this.ctx.vehicleLog[minute]?.get(edge) ?? 0);
    return SPEED.car * night * congestionFactor(n);
  }

  private walk(f: PathFollower, startMinute: number, vehicle: Vehicle, withCompanions: boolean, shelterId: string, routeLabel: string): EvacuationTrial {
    const exposure = new ExposureMeter();
    const g = this.map.grid;
    let hazard = false;
    for (let m = startMinute; m <= this.endMinute; m++) {
      this.fire.minute = m;
      const out = f.step(g, this.fire, this.speed(vehicle, withCompanions, m, f.cell), vehicle);
      if (!hazard && out.passed.some((c) => isFireAffectedSection(g, this.fire, c))) hazard = true;
      if (exposure.update(g, this.fire, out.passed, vehicle)) return { shelterId, routeLabel, success: false, arrivalMinute: -1, deathMinute: m, hazardPassage: hazard, overrun: false };
      if (out.result === 'arrived') {
        // 到着後に避難先が守りきれなくなるなら成功としない
        const overrunAt = this.ctx.shelterOverrun.get(shelterId);
        const overrun = overrunAt !== undefined && overrunAt >= m;
        return { shelterId, routeLabel, success: !overrun, arrivalMinute: m, deathMinute: -1, hazardPassage: hazard, overrun };
      }
    }
    return { shelterId, routeLabel, success: false, arrivalMinute: -1, deathMinute: -1, hazardPassage: hazard, overrun: false };
  }
}

function score(t: EvacuationTrial): number {
  if (t.success) return (t.hazardPassage ? 5000 : 10000) - t.arrivalMinute;
  if (t.deathMinute < 0) return 0; // 立ち往生（時間切れ）
  return -1;
}
