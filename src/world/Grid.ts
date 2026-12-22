import { SimulationError } from '../core/errors';

/** 1 マスの一辺 [m] */
export const CELL_SIZE_M = 25;

export const Fuel = {
  Water: 0,
  Bare: 1,
  Road: 2,
  Grass: 3,
  Forest: 4,
  House: 5,
  /** 住宅まわりの庭木・生け垣・物置（家から家へ燃え移る経路, D-018） */
  Garden: 6,
} as const;
export type Fuel = (typeof Fuel)[keyof typeof Fuel];

export interface FuelProps {
  readonly label: string;
  readonly combustible: boolean;
  /** Alexandridis et al. (2008) の p_veg に相当する燃えやすさ補正 */
  readonly pVeg: number;
  readonly burnMinutesMin: number;
  readonly burnMinutesMax: number;
  /** 炎の高さ [m]（視認判定用） */
  readonly flameHeightM: number;
  /** 視線を遮る高さ [m]（樹冠・家屋） */
  readonly occlusionM: number;
  /** 飛び火の着火しやすさ */
  readonly spotIgnite: number;
  /** 飛び火の発生しやすさ */
  readonly spotEmit: number;
}

export const FUEL_PROPS: Readonly<Record<Fuel, FuelProps>> = {
  [Fuel.Water]: { label: '海', combustible: false, pVeg: 0, burnMinutesMin: 0, burnMinutesMax: 0, flameHeightM: 0, occlusionM: 0, spotIgnite: 0, spotEmit: 0 },
  [Fuel.Bare]: { label: '裸地', combustible: false, pVeg: 0, burnMinutesMin: 0, burnMinutesMax: 0, flameHeightM: 0, occlusionM: 0, spotIgnite: 0, spotEmit: 0 },
  [Fuel.Road]: { label: '道路', combustible: false, pVeg: 0, burnMinutesMin: 0, burnMinutesMax: 0, flameHeightM: 0, occlusionM: 0, spotIgnite: 0, spotEmit: 0 },
  [Fuel.Grass]: { label: '草地・畑', combustible: true, pVeg: 0.4, burnMinutesMin: 2, burnMinutesMax: 4, flameHeightM: 3, occlusionM: 0, spotIgnite: 0.6, spotEmit: 0.2 },
  [Fuel.Forest]: { label: '森林', combustible: true, pVeg: 0.0, burnMinutesMin: 8, burnMinutesMax: 14, flameHeightM: 20, occlusionM: 15, spotIgnite: 0.45, spotEmit: 0.7 },
  [Fuel.House]: { label: '住宅', combustible: true, pVeg: 0.1, burnMinutesMin: 25, burnMinutesMax: 40, flameHeightM: 10, occlusionM: 7, spotIgnite: 0.35, spotEmit: 0.7 },
  [Fuel.Garden]: { label: '庭木・物置', combustible: true, pVeg: 0.4, burnMinutesMin: 5, burnMinutesMax: 10, flameHeightM: 4, occlusionM: 3, spotIgnite: 0.5, spotEmit: 0.3 },
};

export interface CellXY {
  readonly x: number;
  readonly y: number;
}

/** 地形（標高・燃料）を保持する不変グリッド */
export class TerrainGrid {
  readonly width: number;
  readonly height: number;
  readonly elevation: Float32Array;
  readonly fuel: Uint8Array;

  constructor(width: number, height: number, elevation: Float32Array, fuel: Uint8Array) {
    if (elevation.length !== width * height || fuel.length !== width * height) {
      throw new SimulationError(`TerrainGrid: 配列長が ${width}x${height} と一致しません`);
    }
    this.width = width;
    this.height = height;
    this.elevation = elevation;
    this.fuel = fuel;
  }

  get size(): number {
    return this.width * this.height;
  }

  inBounds(x: number, y: number): boolean {
    return x >= 0 && y >= 0 && x < this.width && y < this.height;
  }

  index(x: number, y: number): number {
    return y * this.width + x;
  }

  xy(index: number): CellXY {
    return { x: index % this.width, y: Math.floor(index / this.width) };
  }

  fuelAt(index: number): Fuel {
    return (this.fuel[index] ?? Fuel.Bare) as Fuel;
  }

  elevationAt(index: number): number {
    return this.elevation[index] ?? 0;
  }

  props(index: number): FuelProps {
    return FUEL_PROPS[this.fuelAt(index)];
  }

  /** 2 点間のマス距離（ユークリッド） */
  distance(a: number, b: number): number {
    const pa = this.xy(a);
    const pb = this.xy(b);
    return Math.hypot(pa.x - pb.x, pa.y - pb.y);
  }
}

/** Bresenham による直線上のマス列（端点を含む） */
export function lineCells(x0: number, y0: number, x1: number, y1: number): CellXY[] {
  const cells: CellXY[] = [];
  let x = x0;
  let y = y0;
  const dx = Math.abs(x1 - x0);
  const dy = -Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  for (;;) {
    cells.push({ x, y });
    if (x === x1 && y === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) {
      err += dy;
      x += sx;
    }
    if (e2 <= dx) {
      err += dx;
      y += sy;
    }
  }
  return cells;
}
