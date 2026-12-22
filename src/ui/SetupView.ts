import type { ScenarioChoice } from '../game/Scenario';
import { el } from './dom';

interface AxisDef<K extends keyof Omit<ScenarioChoice, 'seedText' | 'firePattern'>> {
  readonly key: K;
  readonly title: string;
  readonly options: readonly { readonly value: ScenarioChoice[K]; readonly label: string }[];
}

type AnyAxis =
  | AxisDef<'timeOfDay'>
  | AxisDef<'channel'>
  | AxisDef<'orderTiming'>
  | AxisDef<'location'>
  | AxisDef<'family'>;

const AXES: readonly AnyAxis[] = [
  { key: 'timeOfDay', title: '時間帯', options: [
    { value: 'day', label: '昼（14時）' }, { value: 'night', label: '夜（2時・就寝中）' }, { value: 'random', label: 'おまかせ' },
  ] },
  { key: 'channel', title: '避難指示の伝わり方', options: [
    { value: 'indoor', label: '屋内戸別受信機' }, { value: 'outdoor', label: '屋外スピーカー' }, { value: 'sns', label: 'SNS・防災メール' }, { value: 'random', label: 'おまかせ' },
  ] },
  { key: 'orderTiming', title: '避難指示の発令', options: [
    { value: 'normal', label: '通常' }, { value: 'delayed', label: '発令が遅れる' }, { value: 'random', label: 'おまかせ' },
  ] },
  { key: 'location', title: 'あなたの居場所（夜は自宅）', options: [
    { value: 'home', label: '自宅' }, { value: 'farm', label: '外出先（谷の畑）' }, { value: 'port', label: '外出先（港）' }, { value: 'random', label: 'おまかせ' },
  ] },
  { key: 'family', title: '同居家族', options: [
    { value: 'none', label: 'なし' }, { value: 'care', label: '要配慮の家族（歩行に介助が必要）' }, { value: 'random', label: 'おまかせ' },
  ] },
];

const SEED_WORDS = ['hongo', 'sanriku', 'yamakaji', 'kaze', 'tobihi', 'kemuri', 'hinan'] as const;

function randomSeedText(): string {
  const w = SEED_WORDS[Math.floor(Math.random() * SEED_WORDS.length)] ?? 'hongo';
  return `${w}-${Math.floor(Math.random() * 900 + 100)}`;
}

/** シナリオ条件の選択画面（全てボタンで選択, D-011） */
export class SetupView {
  private readonly root: HTMLElement;
  private choice: ScenarioChoice;
  private readonly onStart: (choice: ScenarioChoice) => void;

  constructor(root: HTMLElement, initial: ScenarioChoice | null, onStart: (choice: ScenarioChoice) => void) {
    this.root = root;
    this.onStart = onStart;
    this.choice = initial ?? {
      seedText: randomSeedText(),
      timeOfDay: 'random', channel: 'random', orderTiming: 'random', location: 'random', family: 'random',
    };
  }

  render(): void {
    this.root.replaceChildren(
      el('section', { className: 'setup' }, [
        el('h2', { text: '訓練の条件を選ぶ' }),
        el('p', { className: 'lead', text: 'あなたは三陸の架空の集落「本郷地区」の住民です。山林火災が起きたとき、限られた情報の中で、いつ・どこへ・どう避難するか、自宅を守るか、近所の人を助けるかを判断します。' }),
        ...AXES.map((axis) => this.axisRow(axis)),
        this.seedRow(),
        el('div', { className: 'setup-actions' }, [
          el('button', { className: 'btn primary big', text: '訓練を始める', onClick: () => this.onStart(this.choice) }),
          el('button', { className: 'btn', text: 'すべておまかせにする', onClick: () => this.setAllRandom() }),
        ]),
        el('p', { className: 'note', text: '火災の出火場所と風（30 パターン）は seed で決まり、振り返りまで伏せられます。同じ seed と条件を入力すれば、講習の参加者全員が同じ火災・情報の流れで訓練できます。「おまかせ」の条件も振り返りまで伏せられます。' }),
      ]),
    );
  }

  private axisRow(axis: AnyAxis): HTMLElement {
    const current = this.choice[axis.key];
    return el('div', { className: 'axis' }, [
      el('div', { className: 'axis-title', text: axis.title }),
      el('div', { className: 'btn-row' }, axis.options.map((o) =>
        el('button', {
          className: `btn choice ${o.value === current ? 'selected' : ''}`,
          text: o.label,
          onClick: () => {
            this.choice = { ...this.choice, [axis.key]: o.value };
            this.render();
          },
        }),
      )),
    ]);
  }

  private seedRow(): HTMLElement {
    const input = el('input', { className: 'seed-input' });
    input.value = this.choice.seedText;
    input.addEventListener('input', () => {
      this.choice = { ...this.choice, seedText: input.value };
    });
    return el('div', { className: 'axis' }, [
      el('div', { className: 'axis-title', text: 'seed（乱数の種：講習で共有）' }),
      el('div', { className: 'btn-row' }, [
        input,
        el('button', { className: 'btn', text: '新しい seed', onClick: () => { this.choice = { ...this.choice, seedText: randomSeedText() }; this.render(); } }),
      ]),
    ]);
  }

  private setAllRandom(): void {
    this.choice = { ...this.choice, timeOfDay: 'random', channel: 'random', orderTiming: 'random', location: 'random', family: 'random' };
    this.render();
  }
}
