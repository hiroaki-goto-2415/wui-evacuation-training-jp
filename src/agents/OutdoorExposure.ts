import type { WindState } from '../fire/Wind';
import type { TerrainGrid } from '../world/Grid';
import type { FireQuery } from './Movement';

/**
 * 屋外の緊急的な避難場所（港の岸壁）で受ける煙と熱の累積（D-019）。
 * 屋根も壁もないため、近くの炎の熱と、風上の炎からの煙を受け続ける。
 * 建物の避難所では累積しない。
 */
export const OUTDOOR_EXPOSURE = {
  /** 熱を受ける距離 [マス] */
  heatRadius: 3,
  /** 煙が届く距離 [マス]（500 m） */
  smokeRange: 20,
  /** 風下とみなす向きのずれ（cos） */
  downwindCos: 0.75,
  /** 煙の強さが最大になる風上の燃焼マス数 */
  smokeCellsForMax: 15,
  /** 煙だけのときの 1 分あたりの負担（最大） */
  smokeLoadMax: 1,
  /** 炎が離れたときの 1 分あたりの回復 */
  recovery: 0.5,
  /** 段階: 息苦しい／危険／巻き込まれる */
  warn: 4,
  danger: 10,
  lethal: 22,
} as const;

export type OutdoorStage = 'none' | 'warn' | 'danger' | 'lethal';

export class OutdoorExposure {
  private dose = 0;

  /** 1 分間の負担を加え、現在の段階を返す */
  update(grid: TerrainGrid, fire: FireQuery & { burningCells(): Iterable<number> }, wind: WindState, cell: number): OutdoorStage {
    const load = this.loadAt(grid, fire, wind, cell);
    this.dose = load > 0 ? this.dose + load : Math.max(0, this.dose - OUTDOOR_EXPOSURE.recovery);
    if (this.dose >= OUTDOOR_EXPOSURE.lethal) return 'lethal';
    if (this.dose >= OUTDOOR_EXPOSURE.danger) return 'danger';
    if (this.dose >= OUTDOOR_EXPOSURE.warn) return 'warn';
    return 'none';
  }

  get level(): number {
    return this.dose;
  }

  /** 熱（近くの炎）＋煙（風上の炎）の 1 分あたりの負担 */
  private loadAt(grid: TerrainGrid, fire: FireQuery & { burningCells(): Iterable<number> }, wind: WindState, cell: number): number {
    const p = grid.xy(cell);
    let heat = 0;
    let upwind = 0;
    for (const c of fire.burningCells()) {
      const q = grid.xy(c);
      const dx = p.x - q.x;
      const dy = p.y - q.y;
      const d = Math.hypot(dx, dy);
      if (d <= OUTDOOR_EXPOSURE.heatRadius) heat += OUTDOOR_EXPOSURE.heatRadius + 1 - Math.max(1, d);
      if (d > 0 && d <= OUTDOOR_EXPOSURE.smokeRange && (dx * wind.dx + dy * wind.dy) / d >= OUTDOOR_EXPOSURE.downwindCos) upwind++;
    }
    const smoke = OUTDOOR_EXPOSURE.smokeLoadMax * Math.min(1, upwind / OUTDOOR_EXPOSURE.smokeCellsForMax);
    return heat + smoke;
  }
}
