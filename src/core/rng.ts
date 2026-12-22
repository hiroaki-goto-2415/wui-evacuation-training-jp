/**
 * カウンタベースの決定論的乱数。
 * (seed, 時刻, 対象インデックス, チャネル) から一意に [0,1) を返すため、
 * プレイヤーの行動によって乱数列がずれず、反実仮想シミュレーション（基準比較・分岐比較）が公平になる。
 */
export const RngChannel = {
  Spread: 1,
  SpotEmit: 2,
  SpotDist: 3,
  SpotAngle: 4,
  SpotIgnite: 5,
  Wind: 6,
  Suppression: 7,
  Hearing: 8,
  Npc: 9,
  BurnTime: 10,
  Scenario: 11,
} as const;
export type RngChannel = (typeof RngChannel)[keyof typeof RngChannel];

function mix32(input: number): number {
  let h = input >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

export class CounterRng {
  readonly seed: number;

  constructor(seed: number) {
    if (!Number.isFinite(seed)) {
      throw new Error(`CounterRng: seed が数値ではありません (${String(seed)})`);
    }
    this.seed = seed >>> 0;
  }

  /** [0,1) の一様乱数 */
  uniform(step: number, index: number, channel: RngChannel, sub = 0): number {
    let h = mix32(this.seed ^ 0x9e3779b9);
    h = mix32(h ^ Math.imul(step + 1, 0x27d4eb2d));
    h = mix32(h ^ Math.imul(index + 1, 0x165667b1));
    h = mix32(h ^ Math.imul(channel, 0xd3a2646c));
    h = mix32(h ^ Math.imul(sub + 1, 0xfd7046c5));
    return h / 4294967296;
  }

  /** 標準正規乱数（Box-Muller） */
  normal(step: number, index: number, channel: RngChannel, sub = 0): number {
    const u1 = Math.max(this.uniform(step, index, channel, sub * 2), 1e-12);
    const u2 = this.uniform(step, index, channel, sub * 2 + 1);
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  }
}

/** 文字列 seed を数値へ変換（講習で「hayashi-01」などを共有できるように） */
export function seedFromText(text: string): number {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    throw new Error('seed が空です');
  }
  if (/^\d+$/.test(trimmed)) {
    return Number(trimmed) >>> 0;
  }
  let h = 2166136261;
  for (let i = 0; i < trimmed.length; i++) {
    h = Math.imul(h ^ trimmed.charCodeAt(i), 16777619);
  }
  return h >>> 0;
}
