import { presetOf, type ScenarioConfig } from '../game/Scenario';
import type { SimulationSummary } from '../game/Simulation';
import type { LatestDeparture } from './BranchAnalyzer';

export type LessonTone = 'critical' | 'warning' | 'info';

export interface Lesson {
  readonly tone: LessonTone;
  readonly title: string;
  readonly body: string;
}

export interface LessonInput {
  readonly config: ScenarioConfig;
  readonly summary: SimulationSummary;
  readonly latestDepartures: readonly LatestDeparture[];
  /** 分→時刻表示 */
  readonly clock: (minute: number) => string;
}

/**
 * 振り返りの教訓メッセージ。無事に避難できても、危険な通過は必ず教訓として残す（D-015, D-019）。
 */
export function buildLessons(input: LessonInput): Lesson[] {
  const { config, summary, latestDepartures, clock } = input;
  const lessons: Lesson[] = [];
  const harmless = presetOf(config).harmless;
  // 緊急的な避難場所（港）を除いた、正規の避難先への最終出発可能時刻
  const latest = latestDepartures.filter((d) => !d.emergency).reduce<number | null>((acc, d) => (d.latestMinute === null ? acc : acc === null ? d.latestMinute : Math.max(acc, d.latestMinute)), null);

  if (summary.outcome === 'dead' && summary.deathCause === 'outdoor') {
    lessons.push({
      tone: 'critical',
      title: '屋外の避難場所で煙と熱に巻き込まれた',
      body: `${clock(summary.playerDeathMinute)} に動けなくなった。港の岸壁は炎から離れられる緊急的な場所だが、屋根も壁もなく、風下になると煙と熱を受け続ける。息苦しさを感じた時点で、逃げ道が残っているうちに建物の避難所へ移る判断が必要だった。`,
    });
  } else if (summary.outcome === 'dead') {
    lessons.push({
      tone: 'critical',
      title: '火に巻き込まれた',
      body: `${clock(summary.playerDeathMinute)} に炎に巻き込まれた。林野火災は見えた時にはすでに近く、風下では短時間で道路が塞がれる。「炎が見えてから」では遅いことが多い。`,
    });
  }

  if (summary.shelterOverrunMinute >= 0) {
    lessons.push({
      tone: 'critical',
      title: '避難先も炎に囲まれた',
      body:
        `${clock(summary.shelterOverrunMinute)} に、いた避難先のすぐそばまで炎が迫り、外へ出る道もすべてふさがれた。消防の力にも限りがある。` +
        '避難先に着いた後も周りの様子に気を配り、逃げ道が残っているうちに、より遠くの避難先（広域避難）へ移る判断が必要だった。',
    });
  } else if (summary.shelterArrivals >= 2) {
    lessons.push({
      tone: 'info',
      title: '避難先からさらに避難した（二次避難）',
      body: '最初の避難先で終わりにせず、状況を見て移動した。どの手がかりで「ここも危ない」と判断したかを振り返ろう。',
    });
  }

  if (summary.hazardPassageMinute >= 0) {
    lessons.push({
      tone: 'critical',
      title: summary.outcome === 'dead' ? '燃えている区間・焼け跡に入ってしまった' : '避難できたのは「運がよかった」だけかもしれない',
      body:
        `${clock(summary.hazardPassageMinute)} 頃、道路の両側が燃えている、または焼け跡になっている区間を通った。` +
        'その時点ですでに火に囲まれかけていたことを意味する。煙で視界が失われる、倒木や車の立ち往生で道が塞がる、車が炎にあおられる——一つでも起きれば助からなかった可能性がある。' +
        (summary.outcome === 'sheltered' ? '無事に着いていても、出発のタイミングと経路を見直してほしい。' : ''),
    });
  }

  if (summary.outcome !== 'dead' && latest !== null && summary.evacuationStartMinute > latest) {
    lessons.push({
      tone: 'warning',
      title: '安全に出発できる時刻を過ぎていた',
      body: `焼け跡を通らずに避難できた最終出発時刻は ${clock(latest)} 頃。実際の出発は ${clock(summary.evacuationStartMinute)}。早めの判断が選択肢を広げる。`,
    });
  }

  if (summary.outcome === 'stayed' && !harmless) {
    lessons.push({
      tone: 'warning',
      title: '避難しなかったが、結果的に無事だった',
      body: '今回は延焼が自宅に届かなかった。しかし同じ判断で助かる保証はない。風向きが変わっていたら、と考えてみてほしい。',
    });
  }

  if (harmless) {
    lessons.push({
      tone: 'info',
      title: '今回は避難の必要がなかった火災',
      body: summary.evacuationStartMinute >= 0
        ? '結果的に空振りだったが、早めの避難は正しい行動。空振りを恐れずに避難する習慣が、本当に危険なときに命を守る。'
        : '今回は延焼が集落に届かなかった。ただし初期の情報だけでは危険な火災と見分けられない。どの情報で「大丈夫」と判断したかを振り返ってほしい。',
    });
  }

  if (summary.outcome === 'sheltered' && summary.hazardPassageMinute < 0 && summary.shelterOverrunMinute < 0) {
    lessons.push({
      tone: 'info',
      title: '燃えている区間を通らずに避難できた',
      body: 'どの情報をきっかけに出発を決めたか、他の人にも共有できるように言葉にしておこう。',
    });
  }
  return lessons;
}
