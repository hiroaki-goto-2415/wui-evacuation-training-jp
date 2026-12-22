import type { FirefightingSpec } from '../fire/Firefighting';
import type { WindSpec } from '../fire/Wind';

/**
 * 火災パターン（D-019）: 出火場所 8 か所 × 風 10 種の組み合わせから 30 通り。
 * 訓練では seed で選ばれ（おまかせのみ）、内容は振り返りで公開する。
 */
export interface FirePreset {
  /** パターン番号 1〜 */
  readonly id: number;
  readonly title: string;
  readonly description: string;
  readonly ignitions: readonly (readonly [number, number])[];
  readonly wind: WindSpec;
  readonly windTitle: string;
  /** 消防力（D-018） */
  readonly firefighting: FirefightingSpec;
  /** 出火に関する最初の 119 通報・消防団出動 [分] */
  readonly dispatchMinute: number;
  /** 通常時の本郷地区への避難指示 [分] */
  readonly orderMinute: number;
  /** 遅れパターンで先に避難指示が出る地区 */
  readonly firstOrderDistrict: string;
  /** 避難指示の解除 [分]（必要がなかったシナリオのみ） */
  readonly liftMinute?: number;
  readonly durationMinutes: number;
  /** 出火地点の説明（報道文に使う） */
  readonly originText: string;
  /** 「避難の必要がなかった」シナリオ */
  readonly harmless: boolean;
}

interface IgnitionSite {
  readonly title: string;
  readonly description: string;
  readonly cell: readonly [number, number];
  readonly originText: string;
  readonly firstOrderDistrict: string;
  readonly dispatchMinute: number;
  readonly orderMinute: number;
}

interface WindPattern {
  readonly title: string;
  readonly description: string;
  readonly spec: WindSpec;
  /** 弱い風では延焼が遅く、避難指示も遅れがち */
  readonly orderDelay: number;
}

const SITES = {
  NW: { title: '北西の尾根', description: '本郷地区の北西の尾根で出火。', cell: [198, 116], originText: '本郷地区北西の山林', firstOrderDistrict: '谷地区', dispatchMinute: 11, orderMinute: 35 },
  N: { title: '北の尾根', description: '自宅裏の北の尾根で出火。', cell: [218, 113], originText: '本郷地区北側の山林', firstOrderDistrict: '北浜地区', dispatchMinute: 10, orderMinute: 33 },
  VALLEY: { title: '谷の奥の畑', description: '谷の奥の畑で野焼きの火が燃え広がった。', cell: [170, 133], originText: '谷地区の畑', firstOrderDistrict: '谷地区', dispatchMinute: 8, orderMinute: 28 },
  PASS: { title: '西の峠', description: '内陸へ向かう峠道の近くの山林で出火。', cell: [124, 124], originText: '西の峠付近の山林', firstOrderDistrict: '峠の盆地', dispatchMinute: 12, orderMinute: 45 },
  SW: { title: '南西の尾根', description: '本郷地区の南西の尾根で出火。', cell: [198, 144], originText: '本郷地区南西の山林', firstOrderDistrict: '谷地区', dispatchMinute: 11, orderMinute: 38 },
  S: { title: '南の尾根', description: '本郷地区の南の尾根で出火。', cell: [220, 147], originText: '本郷地区南側の山林', firstOrderDistrict: '南浜地区', dispatchMinute: 10, orderMinute: 36 },
  NCOVE: { title: '北浜の裏山', description: '北浜地区の裏山で出火。県道（北）と裏山の山道に近い。', cell: [240, 80], originText: '北浜地区の裏山', firstOrderDistrict: '北浜地区', dispatchMinute: 10, orderMinute: 34 },
  PORT: { title: '港の背後の斜面', description: '港の南側の斜面で出火。斜面の下には港の岸壁と家がある。', cell: [246, 150], originText: '港の南側の斜面', firstOrderDistrict: '南浜地区', dispatchMinute: 9, orderMinute: 30 },
} as const satisfies Record<string, IgnitionSite>;

const WINDS = {
  W_STRONG: { title: '強い西風', description: '一日中、強い西風が吹き続けた。', spec: { fromDeg: 270, speed: 13, shifts: [] }, orderDelay: 0 },
  NW_SHIFT: { title: '西風が北西風に変わる', description: '西風が約70分後に強い北西風に変わり、炎が南東へ向きを変えた。', spec: { fromDeg: 280, speed: 11, shifts: [{ at: 70, fromDeg: 315, speed: 14 }] }, orderDelay: 0 },
  SW_SHIFT: { title: '西北西の風が西南西に変わる', description: '西北西の風が約70分後に西南西の風に変わり、炎が北東へ向きを変えた。', spec: { fromDeg: 290, speed: 11, shifts: [{ at: 70, fromDeg: 245, speed: 13 }] }, orderDelay: 0 },
  FRONT: { title: '前線の通過で急変', description: 'はじめは南寄りの風だったが、約60分後に前線が通過し、非常に強い北西風に急変した。', spec: { fromDeg: 190, speed: 9, shifts: [{ at: 60, fromDeg: 300, speed: 15 }] }, orderDelay: 0 },
  SEA_BREEZE: { title: '弱い東風（海風）', description: '海から弱い東風が吹き、火は内陸側へゆっくり広がった。', spec: { fromDeg: 100, speed: 4, shifts: [] }, orderDelay: 10 },
  GUSTY: { title: '風向が定まらない突風', description: '西寄りの風が向きを何度も変えながら突風を伴って吹いた。炎の進む向きが読みにくい。', spec: { fromDeg: 260, speed: 10, shifts: [{ at: 40, fromDeg: 300, speed: 13 }, { at: 80, fromDeg: 240, speed: 12 }, { at: 120, fromDeg: 290, speed: 14 }] }, orderDelay: 0 },
  RISING: { title: '次第に強まる西風', description: 'はじめは弱かった西風が、午後にかけて次第に強まった。', spec: { fromDeg: 265, speed: 5, shifts: [{ at: 40, fromDeg: 270, speed: 9 }, { at: 90, fromDeg: 275, speed: 15 }] }, orderDelay: 5 },
  NORTH: { title: '強い北風', description: '強い北風で、炎は尾根から谷へ、南へ向かって下った。', spec: { fromDeg: 0, speed: 11, shifts: [] }, orderDelay: 0 },
  SOUTH: { title: '強い南風', description: '強い南風で、炎は尾根から谷へ、北へ向かって下った。', spec: { fromDeg: 185, speed: 11, shifts: [] }, orderDelay: 0 },
  CALM: { title: '弱い風', description: '風は弱く、火はゆっくりとしか広がらなかった。', spec: { fromDeg: 250, speed: 3, shifts: [] }, orderDelay: 10 },
} as const satisfies Record<string, WindPattern>;

type SiteId = keyof typeof SITES;
type WindId = keyof typeof WINDS;

/** [出火場所, 風, 避難不要か] */
const COMBOS: readonly (readonly [SiteId, WindId, boolean])[] = [
  ['NW', 'W_STRONG', false],
  ['NW', 'NW_SHIFT', false],
  ['NW', 'GUSTY', false],
  ['NW', 'NORTH', false],
  ['N', 'W_STRONG', false],
  ['N', 'NW_SHIFT', false],
  ['N', 'NORTH', false],
  ['N', 'FRONT', false],
  ['VALLEY', 'W_STRONG', false],
  ['VALLEY', 'RISING', false],
  ['VALLEY', 'GUSTY', false],
  ['PASS', 'W_STRONG', false],
  ['PASS', 'RISING', false],
  ['PASS', 'FRONT', false],
  ['SW', 'W_STRONG', false],
  ['SW', 'SW_SHIFT', false],
  ['SW', 'SOUTH', false],
  ['SW', 'FRONT', false],
  ['S', 'W_STRONG', false],
  ['S', 'SW_SHIFT', false],
  ['S', 'SOUTH', false],
  ['NCOVE', 'W_STRONG', false],
  ['NCOVE', 'NORTH', false],
  ['PORT', 'W_STRONG', false],
  ['PORT', 'SW_SHIFT', false],
  ['PORT', 'GUSTY', false],
  ['NW', 'SEA_BREEZE', true],
  ['PASS', 'CALM', true],
  ['S', 'SEA_BREEZE', true],
  ['N', 'CALM', true],
];

const NORMAL_FIREFIGHTING: FirefightingSpec = { strength: 1, crewMultiplier: 1 };
/** 早期に部隊が集中して鎮圧した火災 */
const EARLY_SUPPRESSION: FirefightingSpec = { strength: 2, crewMultiplier: 3 };

function buildPattern(id: number, siteId: SiteId, windId: WindId, harmless: boolean): FirePreset {
  const site = SITES[siteId];
  const wind = WINDS[windId];
  return {
    id,
    title: `${site.title}から（${wind.title}）`,
    description: `${site.description}${wind.description}${harmless ? '消防の早い消火で鎮圧され、結果として避難の必要はなかった。' : ''}`,
    ignitions: [site.cell],
    wind: wind.spec,
    windTitle: wind.title,
    firefighting: harmless ? EARLY_SUPPRESSION : NORMAL_FIREFIGHTING,
    dispatchMinute: site.dispatchMinute,
    orderMinute: site.orderMinute + wind.orderDelay,
    firstOrderDistrict: site.firstOrderDistrict,
    ...(harmless ? { liftMinute: 150 } : {}),
    durationMinutes: harmless ? 180 : 240,
    originText: site.originText,
    harmless,
  };
}

export const FIRE_PATTERNS: readonly FirePreset[] = COMBOS.map(([s, w, h], i) => buildPattern(i + 1, s, w, h));

export function firePattern(id: number): FirePreset {
  const p = FIRE_PATTERNS[id - 1];
  if (p === undefined) throw new Error(`火災パターン ${id} はありません（1〜${FIRE_PATTERNS.length}）`);
  return p;
}
