import { CounterRng, RngChannel, seedFromText } from '../core/rng';
import { FIRE_PATTERNS, firePattern, type FirePreset } from './FirePatterns';

export { FIRE_PATTERNS, firePattern, type FirePreset };

export type TimeOfDay = 'day' | 'night';
export type WarningChannel = 'indoor' | 'outdoor' | 'sns';
export type OrderTiming = 'normal' | 'delayed';
export type StartLocation = 'home' | 'farm' | 'port';
export type Family = 'none' | 'care';

export interface ScenarioConfig {
  readonly seedText: string;
  readonly seed: number;
  /** 火災パターン番号（D-019。常に seed で決まり、振り返りまで伏せる） */
  readonly firePattern: number;
  readonly timeOfDay: TimeOfDay;
  readonly channel: WarningChannel;
  readonly orderTiming: OrderTiming;
  readonly location: StartLocation;
  readonly family: Family;
  /** 「おまかせ」で決まり、プレイ中は伏せる項目 */
  readonly hidden: readonly ScenarioAxis[];
}

export type ScenarioAxis = 'firePattern' | 'timeOfDay' | 'channel' | 'orderTiming' | 'location' | 'family';

export interface ScenarioChoice {
  readonly seedText: string;
  /** テスト・検証用に火災パターンを固定する（画面からは選ばない） */
  readonly firePattern?: number;
  readonly timeOfDay: TimeOfDay | 'random';
  readonly channel: WarningChannel | 'random';
  readonly orderTiming: OrderTiming | 'random';
  readonly location: StartLocation | 'random';
  readonly family: Family | 'random';
}

function pick<T>(rng: CounterRng, axisIndex: number, values: readonly T[]): T {
  const v = values[Math.floor(rng.uniform(0, axisIndex, RngChannel.Scenario) * values.length)];
  if (v === undefined) throw new Error('シナリオ候補が空です');
  return v;
}

/** 画面での選択（おまかせ含む）を確定したシナリオへ。おまかせは seed から決定論的に決める */
export function resolveScenario(choice: ScenarioChoice): ScenarioConfig {
  const seed = seedFromText(choice.seedText);
  const rng = new CounterRng(seed);
  const hidden: ScenarioAxis[] = [];
  const resolve = <T>(axis: ScenarioAxis, idx: number, v: T | 'random', values: readonly T[]): T => {
    if (v !== 'random') return v;
    hidden.push(axis);
    return pick(rng, idx, values);
  };
  hidden.push('firePattern');
  const firePattern = choice.firePattern ?? 1 + Math.floor(rng.uniform(0, 0, RngChannel.Scenario) * FIRE_PATTERNS.length);
  const timeOfDay = resolve<TimeOfDay>('timeOfDay', 1, choice.timeOfDay, ['day', 'night']);
  const channel = resolve<WarningChannel>('channel', 2, choice.channel, ['indoor', 'outdoor', 'sns']);
  const orderTiming = resolve<OrderTiming>('orderTiming', 3, choice.orderTiming, ['normal', 'delayed']);
  let location = resolve<StartLocation>('location', 4, choice.location, ['home', 'home', 'farm', 'port']);
  // 夜間は外出先を選べない（D-011）
  if (timeOfDay === 'night') location = 'home';
  const family = resolve<Family>('family', 5, choice.family, ['none', 'care']);
  return { seedText: choice.seedText, seed, firePattern, timeOfDay, channel, orderTiming, location, family, hidden };
}

export const LABELS = {
  timeOfDay: { day: '昼', night: '夜（就寝中）' },
  channel: { indoor: '屋内戸別受信機', outdoor: '屋外スピーカー', sns: 'SNS・防災メール' },
  orderTiming: { normal: '通常', delayed: '発令遅れ' },
  location: { home: '自宅', farm: '外出先（谷の畑）', port: '外出先（港）' },
  family: { none: '同居家族なし', care: '要配慮の家族と同居' },
} as const;

/** シナリオの火災パターン */
export function presetOf(config: ScenarioConfig): FirePreset {
  return firePattern(config.firePattern);
}

/** シナリオ開始時刻（時）。昼 14 時、夜 2 時 */
export function startHourOf(config: ScenarioConfig): number {
  return config.timeOfDay === 'night' ? 2 : 14;
}
