import type { PlannedPath, Vehicle } from '../agents/Movement';
import type { Cue } from '../events/Cue';

/** プレイヤーが選べる行動 */
export type Choice =
  | { readonly type: 'wait' }
  | { readonly type: 'continue' }
  | { readonly type: 'evacuate'; readonly shelterId: string; readonly path: PlannedPath; readonly routeLabel: string; readonly vehicle: Vehicle }
  | { readonly type: 'goHome'; readonly path: PlannedPath; readonly vehicle: Vehicle }
  | { readonly type: 'leaveCar' }
  | { readonly type: 'defend' }
  | { readonly type: 'callNeighbors' }
  | { readonly type: 'bringNeighbors' };

export type OptionGroup = 'stay' | 'evacuate' | 'defend' | 'assist' | 'move';

export interface DecisionOption {
  readonly id: string;
  readonly group: OptionGroup;
  readonly label: string;
  readonly detail: string;
  /** 既に炎を見た付近を通る経路などの注意 */
  readonly warning: string | null;
  readonly choice: Choice;
}

export interface DecisionPrompt {
  readonly minute: number;
  readonly cues: readonly Cue[];
  readonly status: string;
  readonly options: readonly DecisionOption[];
}

/** 行動に要する時間 [分] */
export const ACTION_MINUTES = {
  defend: 20,
  callNeighbors: 15,
  bringNeighbors: 25,
  prepare: 5,
  prepareWithCare: 15,
  /** 散水の効果が続く時間 */
  wetDuration: 60,
} as const;

export const DEFEND_RADIUS = 2;

/**
 * 夜間の補正（D-014/D-015）。画面には表示せず、ここで調整する。
 * action: 準備・散水・声かけ・同行準備にかかる時間の倍率 / speed: 移動速度の倍率
 */
export const NIGHT_MULTIPLIERS = {
  action: 1.5,
  speed: 0.8,
} as const;

/** 渋滞: 同じ道路エッジ上の車がこの台数を超えると、1 台ごとに速度が低下する */
export const CONGESTION = {
  freeFlowVehicles: 3,
  slowdownPerVehicle: 0.25,
} as const;

export function congestionFactor(vehiclesOnEdge: number): number {
  return 1 / (1 + Math.max(0, vehiclesOnEdge - CONGESTION.freeFlowVehicles) * CONGESTION.slowdownPerVehicle);
}
