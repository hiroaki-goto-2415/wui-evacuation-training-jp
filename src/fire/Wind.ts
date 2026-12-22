import { CounterRng, RngChannel } from '../core/rng';

export interface WindShift {
  /** 変化開始 [分] */
  readonly at: number;
  readonly fromDeg: number;
  readonly speed: number;
}

export interface WindSpec {
  /** 風が吹いてくる方位 [度]（0=北, 90=東） */
  readonly fromDeg: number;
  /** 風速 [m/s] */
  readonly speed: number;
  readonly shifts: readonly WindShift[];
}

export interface WindState {
  readonly fromDeg: number;
  readonly speed: number;
  /** 風下方向の単位ベクトル（グリッド座標: x 東, y 南） */
  readonly dx: number;
  readonly dy: number;
}

const SHIFT_MINUTES = 20;

/** 基本風＋予定された風向変化＋決定論的な揺らぎ */
export class WindModel {
  private readonly spec: WindSpec;
  private readonly phases: readonly number[];

  constructor(spec: WindSpec, rng: CounterRng) {
    this.spec = spec;
    this.phases = [0, 1, 2, 3].map((k) => rng.uniform(0, k, RngChannel.Wind) * Math.PI * 2);
  }

  at(minute: number): WindState {
    let from = this.spec.fromDeg;
    let speed = this.spec.speed;
    for (const s of this.spec.shifts) {
      if (minute <= s.at) break;
      const r = Math.min(1, (minute - s.at) / SHIFT_MINUTES);
      const delta = ((((s.fromDeg - from) % 360) + 540) % 360) - 180;
      from = from + delta * r;
      speed = speed + (s.speed - speed) * r;
    }
    const p = this.phases;
    from += 12 * Math.sin(minute / 23 + (p[0] ?? 0)) + 6 * Math.sin(minute / 7 + (p[1] ?? 0));
    speed *= 1 + 0.15 * Math.sin(minute / 11 + (p[2] ?? 0)) + 0.08 * Math.sin(minute / 3 + (p[3] ?? 0));
    from = ((from % 360) + 360) % 360;
    const towardRad = ((from + 180) * Math.PI) / 180;
    return { fromDeg: from, speed: Math.max(0, speed), dx: Math.sin(towardRad), dy: -Math.cos(towardRad) };
  }
}

const COMPASS = ['北', '北北東', '北東', '東北東', '東', '東南東', '南東', '南南東', '南', '南南西', '南西', '西南西', '西', '西北西', '北西', '北北西'] as const;

export function compassName(deg: number): string {
  const i = Math.round((((deg % 360) + 360) % 360) / 22.5) % 16;
  return COMPASS[i] ?? '北';
}

export function windStrengthLabel(speed: number): string {
  if (speed < 4) return '弱い風';
  if (speed < 8) return 'やや強い風';
  if (speed < 12) return '強い風';
  return '非常に強い風';
}
