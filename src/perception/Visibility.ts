import type { FireModel } from '../fire/FireModel';
import type { WindState } from '../fire/Wind';
import type { TimeOfDay } from '../game/Scenario';
import type { TerrainGrid } from '../world/Grid';

export const EYE_HEIGHT_M = 1.6;
const SMOKE_COLUMN_M = 220;
/** 煙柱が遠くから見えるようになる燃焼セル数 */
export const SMOKE_MIN_CELLS = 15;
/** 周囲 (半径 3) の燃焼済み・燃焼中セルがこの数に達すると炎が最大高さ（樹冠火）になる */
const CROWN_FIRE_CELLS = 30;

/** 周囲の火災の広がり（出火直後の小さな地表火は樹冠に隠れて見えない） */
function localAffected(fire: FireModel, cell: number): number {
  const g = fire.grid;
  const { x, y } = g.xy(cell);
  let n = 0;
  for (let dy = -3; dy <= 3; dy++) {
    for (let dx = -3; dx <= 3; dx++) {
      if (g.inBounds(x + dx, y + dy) && fire.stateAt(g.index(x + dx, y + dy)) !== 0) n++;
    }
  }
  return n;
}

/** 炎の見かけの高さ [m]。周囲の燃焼の広がりに応じて成長する（一人称ビューと見通し判定で共通） */
export function flameHeightAt(fire: FireModel, cell: number): number {
  return fire.grid.props(cell).flameHeightM * Math.min(1, localAffected(fire, cell) / CROWN_FIRE_CELLS);
}

/**
 * 地形・樹冠・家屋による視線遮蔽を考慮した見通し判定。
 * WUI の入り組んだ地形では、火が立ち上がる（炎が高い・煙が上がる）まで見えにくいことを表現する。
 */
export function lineOfSight(grid: TerrainGrid, from: number, fromHeight: number, to: number, toHeight: number): boolean {
  const a = grid.xy(from);
  const b = grid.xy(to);
  const dist = Math.hypot(b.x - a.x, b.y - a.y);
  if (dist <= 1.5) return true;
  const h0 = grid.elevationAt(from) + fromHeight;
  const h1 = grid.elevationAt(to) + toHeight;
  const steps = Math.ceil(dist * 2);
  for (let s = 1; s < steps; s++) {
    const t = s / steps;
    const x = Math.round(a.x + (b.x - a.x) * t);
    const y = Math.round(a.y + (b.y - a.y) * t);
    // 観測者の足元周辺と目標セル自身は遮蔽に数えない（目標周囲の樹冠は炎を隠す）
    if (Math.max(Math.abs(x - a.x), Math.abs(y - a.y)) <= 1) continue;
    if (x === b.x && y === b.y) continue;
    const c = grid.index(x, y);
    const terrain = grid.elevationAt(c) + grid.props(c).occlusionM;
    if (terrain > h0 + (h1 - h0) * t) return false;
  }
  return true;
}

export interface Observation {
  /** 今見えている燃焼セル */
  readonly visibleFire: readonly number[];
  /** 見えている炎までの最短距離 [マス]（見えなければ Infinity） */
  readonly nearestVisibleFire: number;
  /** 見えている煙柱の方位 [度]（見えなければ null） */
  readonly smokeBearing: number | null;
  /** 煙の臭いを感じる */
  readonly smell: boolean;
  /** 実際の最短燃焼距離 [マス]（熱・火の粉は見えなくても感じる） */
  readonly nearestFire: number;
  /** 夜空が赤く見える */
  readonly glow: boolean;
}

export function bearingDeg(grid: TerrainGrid, from: number, to: number): number {
  const a = grid.xy(from);
  const b = grid.xy(to);
  const deg = (Math.atan2(b.x - a.x, -(b.y - a.y)) * 180) / Math.PI;
  return (deg + 360) % 360;
}

/** 観測者 1 人分の知覚 */
export class Perception {
  private readonly grid: TerrainGrid;
  private readonly timeOfDay: TimeOfDay;

  constructor(grid: TerrainGrid, timeOfDay: TimeOfDay) {
    this.grid = grid;
    this.timeOfDay = timeOfDay;
  }

  observe(fire: FireModel, observer: number, wind: WindState): Observation {
    const g = this.grid;
    const burning = fire.burningCells();
    const flameRange = this.timeOfDay === 'night' ? 140 : 70;
    const o = g.xy(observer);
    const visible: number[] = [];
    let nearestVisible = Infinity;
    let nearest = Infinity;
    let smell = false;
    // 臭いが届く距離は火災規模とともに伸びる
    const smellRange = Math.min(45, 5 + burning.length * 1.2);
    for (const c of burning) {
      const p = g.xy(c);
      const d = Math.hypot(p.x - o.x, p.y - o.y);
      if (d < nearest) nearest = d;
      if (!smell) smell = this.smells(d, o.x - p.x, o.y - p.y, wind, smellRange);
      if (d > flameRange) continue;
      // 炎の高さは周囲の燃焼の広がりに応じて成長する（地表火は樹冠に隠れ、樹冠火になると見える）
      const flame = flameHeightAt(fire, c);
      if (lineOfSight(g, observer, EYE_HEIGHT_M, c, flame)) {
        visible.push(c);
        if (d < nearestVisible) nearestVisible = d;
      }
    }
    return {
      visibleFire: visible,
      nearestVisibleFire: nearestVisible,
      smokeBearing: this.timeOfDay === 'day' ? this.smokeBearing(burning, observer, wind) : null,
      smell,
      nearestFire: nearest,
      glow: this.timeOfDay === 'night' && burning.length >= 40,
    };
  }

  private smells(d: number, rx: number, ry: number, wind: WindState, range: number): boolean {
    if (d <= Math.min(12, range)) return true;
    if (d > range || wind.speed < 1) return false;
    // 火点→観測者の向きと風下方向がなす角が 30° 以内
    const cos = (rx * wind.dx + ry * wind.dy) / d;
    return cos > Math.cos((30 * Math.PI) / 180);
  }

  private smokeBearing(burning: readonly number[], observer: number, wind: WindState): number | null {
    if (burning.length < SMOKE_MIN_CELLS) return null;
    const g = this.grid;
    const stride = Math.max(1, Math.floor(burning.length / 40));
    for (let i = 0; i < burning.length; i += stride) {
      const c = burning[i];
      if (c === undefined) continue;
      const p = g.xy(c);
      // 煙柱は風下に流されながら上昇する
      const sx = Math.min(g.width - 1, Math.max(0, Math.round(p.x + wind.dx * 4)));
      const sy = Math.min(g.height - 1, Math.max(0, Math.round(p.y + wind.dy * 4)));
      const target = g.index(sx, sy);
      if (lineOfSight(g, observer, EYE_HEIGHT_M, target, SMOKE_COLUMN_M)) return bearingDeg(g, observer, c);
    }
    return null;
  }
}
