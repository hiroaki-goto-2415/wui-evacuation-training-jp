import { assertDefined } from '../core/errors';
import type { TerrainGrid } from '../world/Grid';

/** 移動速度 [マス/分]（1 マス 25 m） */
export const SPEED = {
  /** 健常者の徒歩 約 60 m/分 */
  walk: 2.4,
  /** 高齢者単独の徒歩 約 22 m/分 */
  walkElderly: 0.9,
  /** 要配慮者・高齢者を連れての徒歩 約 30 m/分 */
  walkAssisted: 1.2,
  /** 車（平常時の平均 約 24 km/h） */
  car: 16,
} as const;

export type Vehicle = 'car' | 'foot';

/** 煙の中での速度低下（車は視界不良の影響が大きい） */
const SMOKE_SPEED_FACTOR: Readonly<Record<Vehicle, number>> = { car: 0.4, foot: 0.6 };
/** 炎に隣接した状態の累積で死亡とみなす閾値（車内はやや遮蔽される） */
export const LETHAL_EXPOSURE: Readonly<Record<Vehicle, number>> = { car: 6, foot: 4 };

/** 延焼状態の問い合わせ（実シミュレーションと履歴の両方で使う） */
export interface FireQuery {
  isBurning(cell: number): boolean;
  /** 燃焼中または焼損済み */
  isAffected(cell: number): boolean;
}

export function burningNeighbors(grid: TerrainGrid, fire: FireQuery, cell: number, radius: number): number {
  const { x, y } = grid.xy(cell);
  let n = 0;
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      if (dx === 0 && dy === 0) continue;
      const nx = x + dx;
      const ny = y + dy;
      if (grid.inBounds(nx, ny) && fire.isBurning(grid.index(nx, ny))) n++;
    }
  }
  return n;
}

/** 道路の両脇（半径 1）が燃焼中または焼け跡か */
export function isFireAffectedSection(grid: TerrainGrid, fire: FireQuery, cell: number): boolean {
  const { x, y } = grid.xy(cell);
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (grid.inBounds(x + dx, y + dy) && fire.isAffected(grid.index(x + dx, y + dy))) return true;
    }
  }
  return false;
}

/** 炎への曝露。戻り値 true で死亡 */
export class ExposureMeter {
  private value = 0;

  /** 1 分間に通過したマス列について判定する（車は 1 分で何マスも進むため） */
  update(grid: TerrainGrid, fire: FireQuery, cells: readonly number[], vehicle: Vehicle): boolean {
    let worst = 0;
    for (const c of cells) {
      if (fire.isBurning(c)) return true;
      worst = Math.max(worst, burningNeighbors(grid, fire, c, 1));
    }
    this.value = worst > 0 ? this.value + worst : Math.max(0, this.value - 1);
    return this.value >= LETHAL_EXPOSURE[vehicle];
  }

  get level(): number {
    return this.value;
  }
}

/** 経路上の位置と、そこに含まれる道路ノード */
export interface PlannedPath {
  readonly cells: readonly number[];
  readonly nodeMarks: readonly { readonly index: number; readonly nodeId: string }[];
  readonly length: number;
}

export type StepResult = 'moving' | 'arrived' | 'blocked';

export interface StepOutcome {
  readonly result: StepResult;
  /** この 1 分間にいたマス（開始位置を含む） */
  readonly passed: readonly number[];
}

/** 経路追従（1 分単位） */
export class PathFollower {
  readonly path: PlannedPath;
  private index = 0;
  private carry = 0;

  constructor(path: PlannedPath) {
    this.path = path;
  }

  get cell(): number {
    return assertDefined(this.path.cells[this.index], '経路上の現在位置');
  }

  get position(): number {
    return this.index;
  }

  get arrived(): boolean {
    return this.index >= this.path.cells.length - 1;
  }

  /** 次に進むマスが炎に面していれば通れない */
  isBlockedAhead(grid: TerrainGrid, fire: FireQuery): boolean {
    const next = this.path.cells[this.index + 1];
    if (next === undefined) return false;
    return fire.isBurning(next) || burningNeighbors(grid, fire, next, 1) > 0;
  }

  /** speed は渋滞・夜間などを反映済みの速度 [マス/分] */
  step(grid: TerrainGrid, fire: FireQuery, speed: number, vehicle: Vehicle): StepOutcome {
    const passed: number[] = [this.cell];
    if (this.arrived) return { result: 'arrived', passed };
    const smoky = burningNeighbors(grid, fire, this.cell, 3) > 0;
    let budget = this.carry + speed * (smoky ? SMOKE_SPEED_FACTOR[vehicle] : 1);
    while (!this.arrived) {
      if (this.isBlockedAhead(grid, fire)) {
        this.carry = 0;
        return { result: 'blocked', passed };
      }
      const next = assertDefined(this.path.cells[this.index + 1], '次のマス');
      const cost = grid.distance(this.cell, next);
      if (budget < cost) break;
      budget -= cost;
      this.index++;
      passed.push(this.cell);
    }
    this.carry = this.arrived ? 0 : budget;
    return { result: this.arrived ? 'arrived' : 'moving', passed };
  }

  /** 現在位置から前後の最寄りノードへのアンカー（経路変更用） */
  anchors(): { nodeId: string; prefix: number[] }[] {
    const result: { nodeId: string; prefix: number[] }[] = [];
    const marks = this.path.nodeMarks;
    let back: { index: number; nodeId: string } | undefined;
    let fwd: { index: number; nodeId: string } | undefined;
    for (const m of marks) {
      if (m.index <= this.index) back = m;
      else if (fwd === undefined) fwd = m;
    }
    const cells = this.path.cells;
    if (back !== undefined) {
      const prefix: number[] = [];
      for (let i = this.index; i >= back.index; i--) prefix.push(assertDefined(cells[i], 'prefix'));
      result.push({ nodeId: back.nodeId, prefix });
    }
    if (fwd !== undefined) {
      const prefix: number[] = [];
      for (let i = this.index; i <= fwd.index; i++) prefix.push(assertDefined(cells[i], 'prefix'));
      result.push({ nodeId: fwd.nodeId, prefix });
    }
    return result;
  }
}
