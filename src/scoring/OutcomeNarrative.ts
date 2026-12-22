import type { Cue } from '../events/Cue';
import type { DecisionRecord, SimulationSummary } from '../game/Simulation';

/**
 * 振り返りの状況記述（D-019）。点数・合否は付けず、起きたことを文章で示す。
 */
export type NarrativeTone = 'critical' | 'warning' | 'info';

export interface TimelineEntry {
  readonly minute: number;
  readonly text: string;
}

export interface OutcomeNarrative {
  /** 結果の一文 */
  readonly headline: string;
  /** 文字色の目安（評価ではなく、危険の大きさ） */
  readonly tone: NarrativeTone;
  /** あなたの経過（時系列） */
  readonly timeline: readonly TimelineEntry[];
  /** 地域への影響（何もしなかった場合との違い） */
  readonly community: readonly string[];
}

export interface NarrativeInput {
  readonly summary: SimulationSummary;
  /** 同じ seed でプレイヤーが散水・支援をしなかった世界 */
  readonly baseline: SimulationSummary;
  readonly decisions: readonly DecisionRecord[];
  readonly log: readonly Cue[];
  readonly harmlessFire: boolean;
  readonly defended: boolean;
  readonly assisted: boolean;
  readonly shelterName: (id: string) => string;
}

/** 経過に載せる出来事（移動・到着・避難先の変化・結果） */
const EVENT_SOURCES = new Set(['移動', '行動', '進路', '避難先', '結果']);

export function buildNarrative(input: NarrativeInput): OutcomeNarrative {
  return { ...headlineOf(input), timeline: timelineOf(input), community: communityOf(input) };
}

function headlineOf(input: NarrativeInput): { headline: string; tone: NarrativeTone } {
  const s = input.summary;
  const shelter = s.shelterId === null ? null : input.shelterName(s.shelterId);
  const hazard = s.hazardPassageMinute >= 0 ? '途中、燃えている区間・焼け跡を通った。' : '';
  const secondary = s.shelterArrivals >= 2 ? '（避難先からさらに避難した）' : '';
  if (s.outcome === 'dead') {
    if (s.deathCause === 'outdoor' && shelter !== null) {
      return { tone: 'critical', headline: `${shelter}にとどまったが、煙と熱を浴び続け、動けなくなってしまった。` };
    }
    return { tone: 'critical', headline: `炎に巻き込まれてしまった。${hazard}` };
  }
  if (s.shelterOverrunMinute >= 0 && shelter !== null) {
    return { tone: 'critical', headline: `${shelter}に避難したが、炎に囲まれて外へ出る道もふさがれ、消防も守りきれなかった。` };
  }
  if (s.outcome === 'sheltered' && shelter !== null) {
    return { tone: hazard === '' ? 'info' : 'warning', headline: `${shelter}に避難し、無事だった${secondary}。${hazard}` };
  }
  if (input.harmlessFire) {
    return { tone: 'info', headline: '避難せずに様子を見た。今回の火災は集落まで届かなかった。' };
  }
  return { tone: 'warning', headline: `避難しなかったが、結果的に無事だった。${hazard}` };
}

function timelineOf(input: NarrativeInput): TimelineEntry[] {
  const entries: TimelineEntry[] = [];
  for (const d of input.decisions) {
    const cue = d.cues[0];
    entries.push({ minute: d.minute, text: cue === undefined ? `「${d.optionLabel}」を選んだ。` : `${cue.text} →「${d.optionLabel}」を選んだ。` });
  }
  const decided = new Set(input.decisions.flatMap((d) => d.cues.map((c) => c.text)));
  for (const c of input.log) {
    if (!EVENT_SOURCES.has(c.source) || decided.has(c.text)) continue;
    entries.push({ minute: c.minute, text: c.text });
  }
  if (input.summary.hazardPassageMinute >= 0) {
    entries.push({ minute: input.summary.hazardPassageMinute, text: '道路の両側が燃えている、または焼け跡になっている区間を通った。' });
  }
  return entries.sort((a, b) => a.minute - b.minute);
}

function communityOf(input: NarrativeInput): string[] {
  const { summary: s, baseline: b } = input;
  const lines: string[] = [];
  const savedHouses = b.burnedHouses - s.burnedHouses;
  if (input.defended && savedHouses > 0) {
    lines.push(`あなたが散水したことで、焼けた住宅は ${savedHouses} 棟少なかった（散水しなかった場合 ${b.burnedHouses} 棟 → 実際 ${s.burnedHouses} 棟）。`);
  } else if (input.defended) {
    lines.push(`散水したが、焼けた住宅の数は減らなかった（${s.burnedHouses} 棟が焼けた）。`);
  } else {
    lines.push(s.burnedHouses === 0 ? '住宅は一棟も焼けなかった。' : `地域全体で住宅 ${s.burnedHouses} 棟が焼けた。`);
  }
  const savedLives = b.residentDeaths - s.residentDeaths;
  if (input.assisted && savedLives > 0) {
    lines.push(`あなたの声かけ・同行によって、犠牲になった住民は ${savedLives} 人少なかった（しなかった場合 ${b.residentDeaths} 人 → 実際 ${s.residentDeaths} 人）。`);
  } else if (input.assisted) {
    lines.push(s.residentDeaths === 0 ? '近所の人の避難を手伝った。犠牲になった住民はいなかった。' : `近所の人の避難を手伝ったが、地域では ${s.residentDeaths} 人が犠牲になった。`);
  } else {
    lines.push(s.residentDeaths === 0 ? '犠牲になった住民はいなかった。' : `地域では ${s.residentDeaths} 人が犠牲になった。`);
  }
  return lines;
}
