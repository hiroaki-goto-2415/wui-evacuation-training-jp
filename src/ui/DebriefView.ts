import { CUE_KIND_LABEL } from '../events/Cue';
import type { Debrief } from '../game/GameSession';
import { LABELS, presetOf, startHourOf, type ScenarioAxis } from '../game/Scenario';
import type { EvacuationTrial } from '../scoring/BranchAnalyzer';
import type { MapDefinition } from '../world/MapDefinition';
import { clockText, el } from './dom';
import { historyLayer, type MapRenderer, type Marker } from './MapRenderer';
import { MapView } from './MapView';

/** 振り返り画面: 状況の記述・条件の公開・タイムラプス・分岐比較（D-008, D-019） */
export class DebriefView {
  private readonly root: HTMLElement;
  private readonly d: Debrief;
  private readonly map: MapDefinition;
  private readonly startHour: number;
  private readonly onRetrySame: () => void;
  private readonly onNew: () => void;
  private renderer: MapRenderer | null = null;
  private minute = 0;
  private playing: number | null = null;
  private slider: HTMLInputElement | null = null;
  private timeLabel: HTMLElement | null = null;

  constructor(root: HTMLElement, d: Debrief, onRetrySame: () => void, onNew: () => void) {
    this.root = root;
    this.d = d;
    this.map = d.simulation.map;
    this.startHour = startHourOf(d.config);
    this.onRetrySame = onRetrySame;
    this.onNew = onNew;
  }

  render(): void {
    const mapView = new MapView(this.map);
    this.root.replaceChildren(
      el('section', { className: 'debrief' }, [
        el('h2', { text: '振り返り' }),
        el('div', { className: 'debrief-grid' }, [
          el('div', {}, [this.outcomeCard(), this.communityCard(), this.scenarioCard()]),
          el('div', {}, [mapView.element, this.replayControls(), this.replayLegend()]),
        ]),
        this.timelineCard(),
        this.lessonsCard(),
        this.departureCard(),
        this.branchTable(),
        this.discussionCard(),
        el('div', { className: 'setup-actions' }, [
          el('button', { className: 'btn primary', text: '同じ条件でもう一度', onClick: () => { this.stop(); this.onRetrySame(); } }),
          el('button', { className: 'btn', text: '条件を変えて訓練する', onClick: () => { this.stop(); this.onNew(); } }),
        ]),
      ]),
    );
    this.renderer = mapView.renderer;
    this.seek(this.d.summary.endMinute);
  }

  private outcomeCard(): HTMLElement {
    const n = this.d.narrative;
    return el('div', { className: `card outcome ${n.tone}` }, [
      el('h3', { text: 'あなたの結果' }),
      el('p', { className: 'outcome-headline', text: n.headline }),
    ]);
  }

  private communityCard(): HTMLElement {
    return el('div', { className: 'card' }, [
      el('h3', { text: '地域への影響' }),
      el('ul', {}, this.d.narrative.community.map((t) => el('li', { text: t }))),
      el('p', { className: 'note', text: '「しなかった場合」は、同じ火災・同じ情報の流れで、あなたが散水・声かけ・同行をしなかった世界のシミュレーションです。' }),
    ]);
  }

  private timelineCard(): HTMLElement {
    return el('div', { className: 'card wide timeline' }, [
      el('h3', { text: 'あなたの経過' }),
      el('ol', {}, this.d.narrative.timeline.map((e) => el('li', {}, [
        el('button', { className: 'btn tiny', text: clockText(this.startHour, e.minute), onClick: () => { this.stop(); this.seek(e.minute); } }),
        el('span', { text: e.text }),
      ]))),
    ]);
  }

  private lessonsCard(): HTMLElement {
    return el('div', { className: 'card lessons' }, [
      el('h3', { text: '今回の教訓' }),
      ...this.d.lessons.map((l) => el('div', { className: `lesson ${l.tone}` }, [el('strong', { text: l.title }), el('p', { text: l.body })])),
    ]);
  }

  private scenarioCard(): HTMLElement {
    const c = this.d.config;
    const preset = presetOf(c);
    const hidden = (axis: ScenarioAxis): string => (c.hidden.includes(axis) ? '（おまかせ）' : '');
    return el('div', { className: 'card' }, [
      el('h3', { text: '今回の条件' }),
      el('table', { className: 'score-table' }, [
        row(`火災パターン ${c.firePattern}`, preset.title),
        row('', preset.description),
        row(`時間帯${hidden('timeOfDay')}`, LABELS.timeOfDay[c.timeOfDay]),
        row(`避難指示の伝達${hidden('channel')}`, LABELS.channel[c.channel]),
        row(`発令${hidden('orderTiming')}`, LABELS.orderTiming[c.orderTiming]),
        row(`居場所${hidden('location')}`, LABELS.location[c.location]),
        row(`同居家族${hidden('family')}`, LABELS.family[c.family]),
        row('seed', c.seedText),
      ]),
    ]);
  }

  private departureCard(): HTMLElement {
    const sim = this.d.simulation;
    const start = sim.player.evacuationStartMinute;
    return el('div', { className: 'card' }, [
      el('h3', { text: '自宅から各避難先へ「いつまでに出発すれば間に合ったか」' }),
      el('p', { className: 'note', text: '今回の火災の広がりで、自宅から出発時刻を5分ずつずらして計算した結果です（避難トリガーの考え方：Cova et al., 2005）。' }),
      el('ul', {}, this.d.latestDepartures.map((l) => {
        const name = sim.shelter(l.shelterId).name;
        return el('li', { text: l.latestMinute === null ? `${name}：最初から到着できなかった` : `${name}：${clockText(this.startHour, l.latestMinute)} までに出発すれば到着できた` });
      })),
      el('p', { text: start >= 0 ? `あなたが避難を始めた時刻：${clockText(this.startHour, start)}` : 'あなたは避難を始めませんでした。' }),
    ]);
  }

  private branchTable(): HTMLElement {
    const sim = this.d.simulation;
    const shelters = this.map.shelters;
    const cell = (t: EvacuationTrial): HTMLElement => el('td', {
      className: t.success ? 'ok' : 'ng',
      text: t.success ? `${t.hazardPassage ? '△' : '○'} ${clockText(this.startHour, t.arrivalMinute)}着${t.hazardPassage ? '（焼け跡を通過）' : ''}` : t.overrun ? `× ${clockText(this.startHour, t.arrivalMinute)}着・その後囲まれた` : t.deathMinute >= 0 ? '× 巻き込まれる' : '× 立ち往生',
      title: t.routeLabel,
    });
    const rows = this.d.branches.map((b, i) => {
      const rec = sim.decisions[i];
      const cue = rec?.cues[0];
      return el('tr', {}, [
        el('td', {}, [
          el('button', { className: 'btn tiny', text: clockText(this.startHour, b.decisionMinute), onClick: () => this.seek(b.decisionMinute) }),
        ]),
        el('td', { className: 'cue-cell', text: cue !== undefined ? `[${CUE_KIND_LABEL[cue.kind]}] ${cue.text}` : '' }),
        el('td', { className: 'actual', text: b.actualChoice }),
        ...b.trials.map(cell),
        el('td', {
          className: b.stayAtHome === null ? '' : b.stayAtHome.survived ? 'ok' : 'ng',
          text: b.stayAtHome === null ? '―' : b.stayAtHome.survived ? '○ 無事' : `× ${clockText(this.startHour, b.stayAtHome.deathMinute)}に自宅が延焼`,
        }),
      ]);
    });
    return el('div', { className: 'card wide' }, [
      el('h3', { text: '判断ごとの分岐比較：「この時点で避難していたら」' }),
      el('p', { className: 'note', text: '各判断の時点で、その場から各避難先へ（最も条件のよい経路で）向かっていた場合の結果です。延焼の広がりは実際のプレイと同じと仮定しています。時刻ボタンで地図がその時点に移動します。' }),
      el('div', { className: 'table-scroll' }, [
        el('table', { className: 'branch' }, [
          el('thead', {}, [el('tr', {}, [
            el('th', { text: '時刻' }), el('th', { text: 'きっかけ' }), el('th', { text: 'あなたの選択' }),
            ...shelters.map((s) => el('th', { text: `${s.name}へ` })),
            el('th', { text: '自宅にとどまる' }),
          ])]),
          el('tbody', {}, rows),
        ]),
      ]),
    ]);
  }

  private discussionCard(): HTMLElement {
    const preset = presetOf(this.d.config);
    const qs = [
      '最初に「おかしい」と感じたのはどの情報でしたか？ そのとき、なぜ避難しなかった（した）のでしょうか。',
      '避難指示が届かない・聞き取れない・遅れる場合、あなたはどの手がかりで判断しますか。',
      '自宅を守ること・近所の人を助けることと、自分が逃げ遅れるリスクを、どう両立させますか。',
      preset.harmless ? '今回は結果的に避難の必要がありませんでした。それでも避難したことは「無駄」だったでしょうか。' : '山道や海沿いの県道など、火に囲まれやすい経路をどう見分けますか。',
    ];
    return el('div', { className: 'card wide' }, [
      el('h3', { text: '話し合ってみよう' }),
      el('ol', {}, qs.map((q) => el('li', { text: q }))),
    ]);
  }

  private replayControls(): HTMLElement {
    const end = this.d.summary.endMinute;
    const slider = el('input', { className: 'slider' });
    slider.type = 'range';
    slider.min = '0';
    slider.max = String(end);
    slider.value = String(end);
    slider.addEventListener('input', () => { this.stop(); this.seek(Number(slider.value)); });
    this.slider = slider;
    this.timeLabel = el('span', { className: 'time' });
    const marks = el('div', { className: 'marks' }, this.d.simulation.decisions.map((dec) =>
      el('button', { className: 'btn tiny', text: clockText(this.startHour, dec.minute), title: dec.optionLabel, onClick: () => { this.stop(); this.seek(dec.minute); } }),
    ));
    return el('div', { className: 'replay' }, [
      el('div', { className: 'btn-row' }, [
        el('button', { className: 'btn', text: '▶ 最初から再生', onClick: () => this.play() }),
        el('button', { className: 'btn', text: '■ 停止', onClick: () => this.stop() }),
        this.timeLabel,
      ]),
      slider,
      el('div', { className: 'note', text: '判断した時刻：' }),
      marks,
    ]);
  }

  private replayLegend(): HTMLElement {
    return el('div', { className: 'legend' }, [
      el('span', { className: 'lg lg-player', text: 'あなた（白線は移動の軌跡）' }),
      el('span', { className: 'lg lg-shelter', text: '避難所' }),
      el('span', { className: 'lg lg-home', text: '自宅' }),
      el('span', { className: 'lg lg-resident', text: '住民' }),
      el('span', { className: 'lg lg-fire', text: '燃焼中' }),
      el('span', { className: 'lg lg-burned', text: '焼損' }),
      el('span', { text: '× 犠牲者' }),
    ]);
  }

  private play(): void {
    this.stop();
    this.seek(0);
    this.playing = window.setInterval(() => {
      if (this.minute >= this.d.summary.endMinute) {
        this.stop();
        return;
      }
      this.seek(this.minute + 1);
    }, 60);
  }

  private stop(): void {
    if (this.playing !== null) window.clearInterval(this.playing);
    this.playing = null;
  }

  private seek(minute: number): void {
    const sim = this.d.simulation;
    const frames = sim.frames;
    this.minute = Math.max(0, Math.min(minute, frames.length - 1));
    const f = frames[this.minute];
    if (f === undefined) return;
    if (this.slider !== null) this.slider.value = String(this.minute);
    if (this.timeLabel !== null) this.timeLabel.textContent = `${clockText(this.startHour, this.minute)}（発生から${this.minute}分）`;
    const markers: Marker[] = [];
    sim.residents.forEach((r, i) => {
      const c = f.residentCells[i] ?? -1;
      if (c >= 0) markers.push({ cell: c, kind: r.state === 'withPlayer' || (r.arrivedMinute >= 0 && r.arrivedMinute === sim.player.arrivedMinute && sim.player.companions.includes(r)) ? 'companion' : 'resident' });
      if (r.deathMinute >= 0 && r.deathMinute <= this.minute) {
        const before = frames[Math.max(0, r.deathMinute - 1)]?.residentCells[i] ?? r.house.cell;
        markers.push({ cell: before >= 0 ? before : r.house.cell, kind: 'dead' });
      }
    });
    const pd = sim.player.deathMinute;
    markers.push({ cell: f.playerCell, kind: pd >= 0 && pd <= this.minute ? 'dead' : 'player' });
    const track = frames.slice(0, this.minute + 1).map((fr) => fr.playerCell);
    this.renderer?.render({ fire: historyLayer(this.d.history, this.minute), markers, track, night: false });
  }
}

function row(k: string, v: string): HTMLElement {
  return el('tr', {}, [el('th', { text: k }), el('td', { text: v })]);
}
