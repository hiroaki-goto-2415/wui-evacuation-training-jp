import type { FireModel } from '../fire/FireModel';
import type { FirePreset, ScenarioConfig, WarningChannel } from '../game/Scenario';
import type { MapDefinition } from '../world/MapDefinition';
import { Fuel } from '../world/Grid';
import type { CueKind, Delivery } from './Cue';

export interface ScheduledEvent {
  readonly tag: string;
  readonly kind: CueKind;
  readonly delivery: Delivery;
  readonly source: string;
  readonly text: string;
  /** 周辺住民のリスク認知への加算量 */
  readonly npcRisk: number;
}

const CHANNEL_SOURCE: Readonly<Record<WarningChannel, string>> = {
  indoor: '屋内戸別受信機（防災行政無線）',
  outdoor: '屋外スピーカー（防災行政無線）',
  sns: '防災メール・SNS',
};

const CHANNEL_DELIVERY: Readonly<Record<WarningChannel, Delivery>> = {
  indoor: 'indoorRadio',
  outdoor: 'outdoorSpeaker',
  sns: 'sns',
};

const HA_PER_CELL = 0.0625;

/**
 * 行政・消防団・知人・報道の情報発信タイムライン。
 * 発令遅れパターンでは、本郷地区への避難指示は「火が地区に迫る」か「通常より 45 分後」に出る。
 */
export class EventScheduler {
  private readonly config: ScenarioConfig;
  private readonly preset: FirePreset;
  private readonly map: MapDefinition;
  private homeOrderMinute: number | null;
  private readonly fired = new Set<string>();
  private readonly villageHouses: readonly number[];

  constructor(config: ScenarioConfig, preset: FirePreset, map: MapDefinition) {
    this.config = config;
    this.preset = preset;
    this.map = map;
    this.homeOrderMinute = config.orderTiming === 'normal' ? preset.orderMinute : null;
    this.villageHouses = map.houses.filter((h) => h.district === map.homeDistrict).map((h) => h.cell);
  }

  /** 本郷地区への避難指示の発令時刻（未定なら null） */
  get homeOrderAt(): number | null {
    return this.homeOrderMinute;
  }

  /** 消防団が戸別に呼びかけて回る時刻 */
  knockMinute(cell: number): number | null {
    if (this.homeOrderMinute === null) return null;
    const d = this.map.grid.distance(cell, this.map.roads.node(this.map.brigadeNode).cell);
    return this.homeOrderMinute + 5 + Math.round(d / 1.2);
  }

  eventsAt(minute: number, fire: FireModel): ScheduledEvent[] {
    const p = this.preset;
    const out: ScheduledEvent[] = [];
    const emit = (tag: string, at: number | null, make: () => ScheduledEvent): void => {
      if (at !== null && minute === at && !this.fired.has(tag)) {
        this.fired.add(tag);
        out.push(make());
      }
    };
    this.updateDelayedOrder(minute, fire);

    const ch = this.config.channel;
    const src = CHANNEL_SOURCE[ch];
    const del = CHANNEL_DELIVERY[ch];
    const home = this.map.homeDistrict;
    const shelters = '北浜公民館・南浜小学校・内陸の体育館';

    emit('siren', p.dispatchMinute, () => ({
      tag: 'siren', kind: 'official', delivery: 'siren', source: '消防団のサイレン',
      text: 'サイレンが鳴っている。消防団が出動したようだ。どこかで火事らしい。', npcRisk: 0.15,
    }));
    emit('dispatchInfo', p.dispatchMinute + 4, () => ({
      tag: 'dispatchInfo', kind: 'official', delivery: del, source: src,
      text: `こちらは防災本郷です。${p.originText}で林野火災が発生しました。消防団が出動しています。付近の方は今後の情報に注意してください。`,
      npcRisk: 0.2,
    }));
    if (ch === 'sns') {
      emit('rumor1', p.dispatchMinute + 8, () => ({
        tag: 'rumor1', kind: 'social', delivery: 'sns', source: 'SNS の投稿',
        text: '「山の方から白い煙。野焼きかな？」という投稿が流れてきた。', npcRisk: 0.05,
      }));
      emit('rumor2', p.orderMinute + 12, () => ({
        tag: 'rumor2', kind: 'social', delivery: 'sns', source: 'SNS の投稿（真偽不明）',
        text: p.harmless ? '「消防のヘリが来てる。山向こうで消火してるみたい」という投稿。' : '「火はもう消し止められたらしい」という投稿。発信元は分からない。',
        npcRisk: p.harmless ? 0 : -0.2,
      }));
    }
    if (this.config.orderTiming === 'delayed') {
      emit('firstOrder', p.orderMinute, () => ({
        tag: 'firstOrder', kind: 'official', delivery: del, source: src,
        text: `こちらは防災本郷です。${p.firstOrderDistrict}に避難指示を発令しました。${home}の方は、今後の情報に注意してください。`,
        npcRisk: 0.25,
      }));
    }
    emit('homeOrder', this.homeOrderMinute, () => ({
      tag: 'homeOrder', kind: 'official', delivery: del, source: src,
      text: `【緊急】こちらは防災本郷です。${home}に避難指示を発令しました。ただちに${shelters}などへ避難してください。`,
      npcRisk: 0.7,
    }));
    const callAt = this.config.orderTiming === 'delayed' ? p.orderMinute + 6 : p.orderMinute - 6;
    emit('friendCall', callAt, () => ({
      tag: 'friendCall', kind: 'social', delivery: 'phone', source: '知人からの電話',
      text: this.config.orderTiming === 'delayed'
        ? `知人から電話：「${p.firstOrderDistrict}に避難指示が出たって。そっちも危ないんじゃない？」`
        : '知人から電話：「山の方の煙がすごいよ。早めに逃げたほうがいいんじゃない？」',
      npcRisk: 0,
    }));
    emit('playerKnock', this.knockMinute(this.map.playerHomeCell), () => ({
      tag: 'playerKnock', kind: 'social', delivery: 'doorKnock', source: '消防団員の呼びかけ',
      text: '消防団員が玄関先で「避難指示が出ています！すぐ避難してください！」と叫んでいる。', npcRisk: 0,
    }));
    for (const [i, offset] of [30, 75, 125].entries()) {
      emit(`news${i}`, p.dispatchMinute + offset, () => ({
        tag: `news${i}`, kind: 'media', delivery: 'news', source: 'テレビ・ネットのニュース',
        text: this.newsText(i, fire), npcRisk: 0.15,
      }));
    }
    if (p.liftMinute !== undefined) {
      emit('lift', p.liftMinute, () => ({
        tag: 'lift', kind: 'official', delivery: del, source: src,
        text: `こちらは防災本郷です。${p.originText}の火災は鎮圧されました。${home}の避難指示を解除します。`,
        npcRisk: -1,
      }));
    }
    return out;
  }

  private newsText(i: number, fire: FireModel): string {
    const burnedCells = countAffected(fire);
    const ha = Math.max(1, Math.round(burnedCells * HA_PER_CELL));
    const houses = fire.countBurnedHouses();
    const p = this.preset;
    if (i === 0) return `ニュース：「${p.originText}で林野火災。現在も延焼中で、焼損面積は調査中です」`;
    if (p.harmless) return `ニュース：「${p.originText}の林野火災は、焼損約${ha}ヘクタール。消防は延焼の拡大は止まりつつあるとしています」`;
    if (i === 1) return `ニュース：「${p.originText}の火災は強風にあおられ拡大。焼損は約${ha}ヘクタールにのぼり、${this.map.homeDistrict}周辺に迫っています」`;
    return houses > 0
      ? `ニュース：「${this.map.homeDistrict}で住宅への延焼が確認されました。少なくとも${houses}棟が被害を受けた模様です」`
      : `ニュース：「火災は約${ha}ヘクタールに拡大。消防は住宅地への延焼阻止に全力をあげています」`;
  }

  private updateDelayedOrder(minute: number, fire: FireModel): void {
    if (this.homeOrderMinute !== null) return;
    const p = this.preset;
    if (minute >= p.orderMinute + 45) {
      this.homeOrderMinute = minute;
      return;
    }
    if (minute < p.orderMinute + 10) return;
    const g = this.map.grid;
    for (const c of fire.burningCells()) {
      for (const h of this.villageHouses) {
        if (g.distance(c, h) <= 14) {
          this.homeOrderMinute = minute;
          return;
        }
      }
    }
  }
}

function countAffected(fire: FireModel): number {
  let n = 0;
  for (let i = 0; i < fire.grid.size; i++) if (fire.stateAt(i) !== 0 && fire.grid.fuelAt(i) !== Fuel.Water) n++;
  return n;
}
