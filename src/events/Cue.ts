/** 判断のきっかけとなる手がかり（PADM の環境・社会的手がかり・警報に対応） */
export type CueKind = 'official' | 'social' | 'environmental' | 'media' | 'time' | 'situation';

export const CUE_KIND_LABEL: Readonly<Record<CueKind, string>> = {
  official: '行政・消防',
  social: '周りの人',
  environmental: '身の回り',
  media: '報道',
  time: '時間経過',
  situation: '状況',
};

export interface Cue {
  readonly minute: number;
  readonly kind: CueKind;
  /** 情報源（「屋内戸別受信機」「知人からの電話」など） */
  readonly source: string;
  readonly text: string;
  /** プレイヤーの判断を求めるか */
  readonly prompts: boolean;
}

/** 情報の伝わり方 */
export type Delivery = 'siren' | 'indoorRadio' | 'outdoorSpeaker' | 'sns' | 'phone' | 'news' | 'doorKnock';
