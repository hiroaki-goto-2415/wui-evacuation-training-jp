import { assertDefined } from '../core/errors';
import { Fuel } from '../world/Grid';
import type { MapDefinition } from '../world/MapDefinition';
import type { FireModel, SuppressionSource } from './FireModel';
import type { WindState } from './Wind';

export type CrewKind = 'brigade' | 'department' | 'heli' | 'neighbor' | 'wideArea';

interface CrewWave {
  readonly kind: CrewKind;
  readonly count: number;
  /** 出動（覚知）からの到着時間 [分] */
  readonly offset: number;
  readonly label: string;
  /** 昼のみ活動（ヘリ） */
  readonly dayOnly: boolean;
}

/** 部隊の到着スケジュール（D-018） */
export const CREW_SCHEDULE: readonly CrewWave[] = [
  { kind: 'brigade', count: 2, offset: 0, label: '地元の消防団', dayOnly: false },
  { kind: 'department', count: 2, offset: 30, label: '消防署の部隊', dayOnly: false },
  { kind: 'heli', count: 1, offset: 60, label: '防災ヘリ', dayOnly: true },
  { kind: 'neighbor', count: 3, offset: 90, label: '近隣市町の応援隊', dayOnly: false },
  { kind: 'wideArea', count: 4, offset: 180, label: '広域応援の部隊', dayOnly: false },
];

/** 1 隊あたりの消火能力 */
export const CREW_PARAMS = {
  /** 消火範囲 [マス]（約 100 m） */
  radius: 4,
  heliRadius: 3,
  /** 燃焼中セルを 1 分で消す確率（無風時） */
  extinguish: 0.15,
  heliExtinguish: 0.3,
  /** 1 隊が 1 分に消せるセル数の上限 */
  capacity: 3,
  heliCapacity: 5,
  /** 担当範囲の着火確率の低減率（無風時） */
  ignitionCut: 0.6,
  /** 風による効率低下: 1 / (1 + 風速 / windRef) */
  windRef: 10,
  /** 配置を見直す間隔 [分] */
  reassignEvery: 5,
  /** 隊どうしの最小間隔 [マス] */
  spacing: 6,
} as const;

export interface FirefightingSpec {
  /** 消防力の強さ（1 が標準。早期に鎮圧できた火災は大きい） */
  readonly strength: number;
  /** 部隊数の倍率（早期に多数の部隊が集中した火災は大きい） */
  readonly crewMultiplier: number;
}

export interface Crew {
  readonly id: number;
  readonly kind: CrewKind;
  readonly label: string;
  /** 消火活動の中心（格子座標） */
  x: number;
  y: number;
  /** 景色に描く位置（消防車は道路上、ヘリは上空） */
  viewCell: number;
  assigned: boolean;
  usedMinute: number;
  used: number;
}

export interface CrewArrival {
  readonly minute: number;
  readonly kind: CrewKind;
  readonly label: string;
  readonly count: number;
}

interface Candidate {
  readonly priority: number;
  readonly tx: number;
  readonly ty: number;
  readonly fx: number;
  readonly fy: number;
  readonly dist: number;
}

/**
 * 消防のモデル（D-018）。
 * 時間とともに部隊が増え、人がいる避難先 → 住宅 → 住宅に近い延焼の縁 の優先順で配置する。
 * 1 隊の消火範囲・能力には限りがあり、風が強いほど消しにくい。
 */
export class FirefightingModel implements SuppressionSource {
  readonly crews: Crew[] = [];
  private readonly map: MapDefinition;
  private readonly spec: FirefightingSpec;
  private readonly dispatchMinute: number;
  private readonly night: boolean;
  private readonly roadCells: readonly number[];
  private windSpeed = 0;
  private nextId = 0;

  constructor(map: MapDefinition, spec: FirefightingSpec, dispatchMinute: number, night: boolean) {
    this.map = map;
    this.spec = spec;
    this.dispatchMinute = dispatchMinute;
    this.night = night;
    const g = map.grid;
    const roads: number[] = [];
    for (let i = 0; i < g.size; i++) if (g.fuelAt(i) === Fuel.Road) roads.push(i);
    this.roadCells = roads;
  }

  /** 1 分ごとに呼ぶ。新たに到着した部隊を返す */
  update(minute: number, fire: FireModel, wind: WindState, occupiedShelterCells: readonly number[]): CrewArrival[] {
    this.windSpeed = wind.speed;
    const arrivals: CrewArrival[] = [];
    for (const w of CREW_SCHEDULE) {
      if (minute !== this.dispatchMinute + w.offset) continue;
      if (w.dayOnly && this.night) continue;
      const count = Math.round(w.count * this.spec.crewMultiplier);
      for (let i = 0; i < count; i++) {
        this.crews.push({ id: this.nextId++, kind: w.kind, label: w.label, x: -1, y: -1, viewCell: -1, assigned: false, usedMinute: -1, used: 0 });
      }
      arrivals.push({ minute, kind: w.kind, label: w.label, count });
    }
    if (this.crews.length > 0 && (arrivals.length > 0 || (minute - this.dispatchMinute) % CREW_PARAMS.reassignEvery === 0)) {
      this.assign(fire, occupiedShelterCells);
    }
    return arrivals;
  }

  /** 担当範囲では燃え移りにくい */
  ignitionFactor(x: number, y: number): number {
    let f = 1;
    const eff = this.windEfficiency();
    for (const c of this.crews) {
      if (!c.assigned || c.kind === 'heli') continue;
      if (Math.hypot(x - c.x, y - c.y) <= CREW_PARAMS.radius) f *= 1 - Math.min(0.9, CREW_PARAMS.ignitionCut * eff * this.spec.strength);
    }
    return f;
  }

  /** 燃焼中セルを消せたか（u は一様乱数）。1 隊が 1 分に消せる数には上限がある */
  tryExtinguish(x: number, y: number, minute: number, u: number): boolean {
    const eff = this.windEfficiency() * this.spec.strength;
    for (const c of this.crews) {
      if (!c.assigned) continue;
      const heli = c.kind === 'heli';
      if (Math.hypot(x - c.x, y - c.y) > (heli ? CREW_PARAMS.heliRadius : CREW_PARAMS.radius)) continue;
      if (c.usedMinute !== minute) {
        c.usedMinute = minute;
        c.used = 0;
      }
      if (c.used >= (heli ? CREW_PARAMS.heliCapacity : CREW_PARAMS.capacity)) continue;
      if (u < Math.min(0.95, (heli ? CREW_PARAMS.heliExtinguish : CREW_PARAMS.extinguish) * eff)) {
        c.used++;
        return true;
      }
    }
    return false;
  }

  private windEfficiency(): number {
    return 1 / (1 + this.windSpeed / CREW_PARAMS.windRef);
  }

  /** 優先順に配置し直す */
  private assign(fire: FireModel, occupiedShelterCells: readonly number[]): void {
    const g = this.map.grid;
    const burning = fire.burningCells();
    for (const c of this.crews) c.assigned = false;
    if (burning.length === 0) return;
    const nearestFire = (cell: number): { dist: number; fx: number; fy: number } => {
      const p = g.xy(cell);
      let best = Infinity;
      let fx = p.x;
      let fy = p.y;
      for (const b of burning) {
        const q = g.xy(b);
        const d = Math.hypot(q.x - p.x, q.y - p.y);
        if (d < best) {
          best = d;
          fx = q.x;
          fy = q.y;
        }
      }
      return { dist: best, fx, fy };
    };
    const candidates: Candidate[] = [];
    const add = (target: number, base: number, maxDist: number): void => {
      const n = nearestFire(target);
      if (n.dist > maxDist) return;
      const t = g.xy(target);
      candidates.push({ priority: base - n.dist, tx: t.x, ty: t.y, fx: n.fx, fy: n.fy, dist: n.dist });
    };
    for (const s of occupiedShelterCells) add(s, 3000, 24);
    for (const h of this.map.houses) add(h.cell, 2000, 12);
    // 住宅に最も近い延焼の縁（初期消火・延焼阻止）
    const houseCells = this.map.houses.map((h) => h.cell);
    const stride = Math.max(1, Math.floor(burning.length / 200));
    for (let i = 0; i < burning.length; i += stride) {
      const b = assertDefined(burning[i], '燃焼セル');
      const p = g.xy(b);
      let d = Infinity;
      for (const h of houseCells) {
        const q = g.xy(h);
        d = Math.min(d, Math.hypot(q.x - p.x, q.y - p.y));
      }
      candidates.push({ priority: 1000 - d, tx: p.x, ty: p.y, fx: p.x, fy: p.y, dist: 0 });
    }
    candidates.sort((a, b) => b.priority - a.priority);

    const placed: { x: number; y: number }[] = [];
    const crews = [...this.crews].sort((a, b) => (a.kind === 'heli' ? 1 : 0) - (b.kind === 'heli' ? 1 : 0));
    for (const crew of crews) {
      for (const cand of candidates) {
        // 守る対象から炎の方向へ最大 4 マス進んだ位置で活動する
        const step = Math.min(cand.dist, CREW_PARAMS.radius);
        const k = cand.dist > 0 ? step / cand.dist : 0;
        const x = Math.round(cand.tx + (cand.fx - cand.tx) * k);
        const y = Math.round(cand.ty + (cand.fy - cand.ty) * k);
        if (placed.some((p) => Math.hypot(p.x - x, p.y - y) < CREW_PARAMS.spacing)) continue;
        crew.x = crew.kind === 'heli' ? cand.fx : x;
        crew.y = crew.kind === 'heli' ? cand.fy : y;
        crew.assigned = true;
        crew.viewCell = crew.kind === 'heli' ? g.index(crew.x, crew.y) : this.nearestRoad(x, y);
        placed.push({ x, y });
        break;
      }
    }
  }

  /** 消防車を置く道路のマス（近くに道路がなければ活動位置そのもの＝徒歩の隊員） */
  private nearestRoad(x: number, y: number): number {
    const g = this.map.grid;
    let best = g.index(x, y);
    let bestD = 6;
    for (const r of this.roadCells) {
      const p = g.xy(r);
      const d = Math.hypot(p.x - x, p.y - y);
      if (d < bestD) {
        bestD = d;
        best = r;
      }
    }
    return best;
  }
}
