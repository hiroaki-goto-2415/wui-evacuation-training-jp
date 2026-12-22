import { CounterRng, RngChannel } from '../core/rng';
import { SimulationError } from '../core/errors';
import { CELL_SIZE_M, Fuel, type TerrainGrid } from '../world/Grid';
import type { WindState } from './Wind';

export const CellState = { Unburned: 0, Burning: 1, Burned: 2 } as const;
export type CellState = (typeof CellState)[keyof typeof CellState];

export interface SuppressionZone {
  readonly x: number;
  readonly y: number;
  readonly radius: number;
  readonly startMinute: number;
  /** 燃焼中セルが 1 分あたり消火される確率 */
  readonly extinguishProb: number;
  /** ゾーン内の着火確率に掛ける係数 */
  readonly ignitionFactor: number;
}

/** 消火活動（消防のモデル）。担当範囲の着火のしにくさと、燃焼中セルの消火を与える */
export interface SuppressionSource {
  ignitionFactor(x: number, y: number, minute: number): number;
  /** u: 一様乱数。消火できたら true */
  tryExtinguish(x: number, y: number, minute: number, u: number): boolean;
}

/**
 * 確率的セルオートマトンによる延焼モデル。
 * 着火確率 p = p0 (1 + p_veg) p_w p_s × 距離係数 × 散水係数（Alexandridis et al., 2008 を簡略化）
 *   p_w = exp(c1 V) exp(V c2 (cosθ − 1))、p_s = exp(a θ_s)
 * 飛び火は風下へ対数正規的な距離で発生する。
 */
export const FIRE_PARAMS = {
  p0: 0.11,
  c1: 0.045,
  c2: 0.131,
  aSlope: 0.078,
  spot0: 0.0008,
  wetFactor: 0.12,
} as const;

interface Offset {
  readonly dx: number;
  readonly dy: number;
  readonly dist: number;
  readonly factor: number;
}

const OFFSETS: readonly Offset[] = (() => {
  const list: Offset[] = [];
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      if (dx === 0 && dy === 0) continue;
      const dist = Math.hypot(dx, dy);
      const factor = dist === 1 ? 1 : dist < 1.5 ? 0.7 : dist === 2 ? 0.18 : dist < 2.3 ? 0.12 : 0.06;
      list.push({ dx, dy, dist, factor });
    }
  }
  return list;
})();

/** 各セルの着火・鎮火時刻（振り返り・分岐比較用） */
export interface FireHistory {
  readonly ignitedAt: Int16Array;
  readonly endedAt: Int16Array;
}

export class FireModel {
  readonly grid: TerrainGrid;
  private readonly rng: CounterRng;
  private readonly zones: readonly SuppressionZone[];
  private readonly state: Uint8Array;
  private readonly burnLeft: Int16Array;
  private readonly ignitedAt: Int16Array;
  private readonly endedAt: Int16Array;
  private readonly wetUntil: Int16Array;
  private burning: number[] = [];
  private source: SuppressionSource | null = null;

  constructor(grid: TerrainGrid, rng: CounterRng, zones: readonly SuppressionZone[]) {
    this.grid = grid;
    this.rng = rng;
    this.zones = zones;
    this.state = new Uint8Array(grid.size);
    this.burnLeft = new Int16Array(grid.size);
    this.ignitedAt = new Int16Array(grid.size).fill(-1);
    this.endedAt = new Int16Array(grid.size).fill(-1);
    this.wetUntil = new Int16Array(grid.size).fill(-1);
  }

  ignite(cell: number, minute: number): void {
    if (!this.grid.props(cell).combustible) {
      throw new SimulationError(`不燃セル ${cell} には着火できません`);
    }
    this.setBurning(cell, minute);
    this.burning.push(cell);
  }

  stateAt(cell: number): CellState {
    return (this.state[cell] ?? 0) as CellState;
  }

  isBurning(cell: number): boolean {
    return this.state[cell] === CellState.Burning;
  }

  isAffected(cell: number): boolean {
    return this.state[cell] !== CellState.Unburned;
  }

  isBurned(cell: number): boolean {
    return this.state[cell] === CellState.Burned;
  }

  burningCells(): readonly number[] {
    return this.burning;
  }

  get active(): boolean {
    return this.burning.length > 0;
  }

  /** 消防のモデルを接続する（D-018） */
  setSuppression(source: SuppressionSource): void {
    this.source = source;
  }

  /** 散水: 指定セルを一定時刻まで燃えにくくする */
  wet(cells: readonly number[], untilMinute: number): void {
    for (const c of cells) this.wetUntil[c] = Math.max(this.wetUntil[c] ?? -1, untilMinute);
  }

  isWet(cell: number, minute: number): boolean {
    return (this.wetUntil[cell] ?? -1) > minute;
  }

  history(): FireHistory {
    return { ignitedAt: this.ignitedAt.slice(), endedAt: this.endedAt.slice() };
  }

  /** 1 分進める */
  step(minute: number, wind: WindState): void {
    const g = this.grid;
    const sources = this.burning;
    const newly: number[] = [];
    const tryIgnite = (cell: number): void => {
      if (this.state[cell] === CellState.Unburned) {
        this.setBurning(cell, minute);
        newly.push(cell);
      }
    };

    for (const src of sources) {
      const sx = src % g.width;
      const sy = (src - sx) / g.width;
      const se = g.elevationAt(src);
      for (let k = 0; k < OFFSETS.length; k++) {
        const o = OFFSETS[k];
        if (o === undefined) continue;
        const nx = sx + o.dx;
        const ny = sy + o.dy;
        if (!g.inBounds(nx, ny)) continue;
        const n = ny * g.width + nx;
        if (this.state[n] !== CellState.Unburned) continue;
        const props = g.props(n);
        if (!props.combustible) continue;
        const cosT = (o.dx * wind.dx + o.dy * wind.dy) / o.dist;
        const pw = Math.exp(FIRE_PARAMS.c1 * wind.speed) * Math.exp(wind.speed * FIRE_PARAMS.c2 * (cosT - 1));
        const slopeDeg = (Math.atan((g.elevationAt(n) - se) / (o.dist * CELL_SIZE_M)) * 180) / Math.PI;
        const ps = Math.exp(FIRE_PARAMS.aSlope * slopeDeg);
        const p = FIRE_PARAMS.p0 * (1 + props.pVeg) * pw * ps * o.factor * this.cellFactor(n, nx, ny, minute);
        if (this.rng.uniform(minute, n, RngChannel.Spread, k) < p) tryIgnite(n);
      }
      this.emitSpot(src, sx, sy, minute, wind, tryIgnite);
    }

    // 燃焼時間の経過と消火
    const still: number[] = [];
    for (const c of sources) {
      const left = (this.burnLeft[c] ?? 0) - 1;
      this.burnLeft[c] = left;
      const x = c % g.width;
      const y = (c - x) / g.width;
      if (left <= 0 || this.suppressed(c, x, y, minute)) {
        this.state[c] = CellState.Burned;
        this.endedAt[c] = minute;
      } else {
        still.push(c);
      }
    }
    this.burning = still.concat(newly);
  }

  private emitSpot(src: number, sx: number, sy: number, minute: number, wind: WindState, tryIgnite: (c: number) => void): void {
    const g = this.grid;
    const pEmit = FIRE_PARAMS.spot0 * wind.speed * g.props(src).spotEmit;
    if (this.rng.uniform(minute, src, RngChannel.SpotEmit) >= pEmit) return;
    const dist = 3 + Math.exp(0.6 * this.rng.normal(minute, src, RngChannel.SpotDist)) * wind.speed * 0.5;
    const baseAngle = Math.atan2(wind.dy, wind.dx);
    const angle = baseAngle + (this.rng.normal(minute, src, RngChannel.SpotAngle) * 20 * Math.PI) / 180;
    const tx = Math.round(sx + Math.cos(angle) * dist);
    const ty = Math.round(sy + Math.sin(angle) * dist);
    if (!g.inBounds(tx, ty)) return;
    const t = ty * g.width + tx;
    const props = g.props(t);
    if (!props.combustible || this.state[t] !== CellState.Unburned) return;
    const p = props.spotIgnite * this.cellFactor(t, tx, ty, minute);
    if (this.rng.uniform(minute, t, RngChannel.SpotIgnite, src) < p) tryIgnite(t);
  }

  private cellFactor(cell: number, x: number, y: number, minute: number): number {
    let f = this.isWet(cell, minute) ? FIRE_PARAMS.wetFactor : 1;
    for (const z of this.zones) {
      if (minute >= z.startMinute && Math.hypot(x - z.x, y - z.y) <= z.radius) f *= z.ignitionFactor;
    }
    if (this.source !== null) f *= this.source.ignitionFactor(x, y, minute);
    return f;
  }

  private suppressed(cell: number, x: number, y: number, minute: number): boolean {
    for (const z of this.zones) {
      if (minute < z.startMinute || Math.hypot(x - z.x, y - z.y) > z.radius) continue;
      if (this.rng.uniform(minute, cell, RngChannel.Suppression) < z.extinguishProb) return true;
    }
    if (this.source !== null && this.source.tryExtinguish(x, y, minute, this.rng.uniform(minute, cell, RngChannel.Suppression, 1))) return true;
    return false;
  }

  private setBurning(cell: number, minute: number): void {
    const props = this.grid.props(cell);
    const span = props.burnMinutesMax - props.burnMinutesMin;
    this.state[cell] = CellState.Burning;
    this.ignitedAt[cell] = minute;
    this.burnLeft[cell] = props.burnMinutesMin + Math.round(this.rng.uniform(0, cell, RngChannel.BurnTime) * span);
  }

  /** 市街地（住宅）の焼損セル数 */
  countBurnedHouses(): number {
    let n = 0;
    for (let i = 0; i < this.grid.size; i++) {
      if (this.grid.fuelAt(i) === Fuel.House && this.state[i] !== CellState.Unburned) n++;
    }
    return n;
  }
}

/** 履歴から任意時刻のセル状態を復元 */
export function stateFromHistory(h: FireHistory, cell: number, minute: number): CellState {
  const ig = h.ignitedAt[cell] ?? -1;
  if (ig < 0 || ig > minute) return CellState.Unburned;
  const end = h.endedAt[cell] ?? -1;
  if (end >= 0 && end <= minute) return CellState.Burned;
  return CellState.Burning;
}
