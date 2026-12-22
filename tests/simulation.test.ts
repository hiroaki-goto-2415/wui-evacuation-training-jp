import { describe, expect, test } from 'vitest';
import { ACTION_MINUTES, NIGHT_MULTIPLIERS, type DecisionOption } from '../src/actions/Choice';
import { GameSession } from '../src/game/GameSession';
import { Simulation, TRAVEL_CHECK_MINUTES } from '../src/game/Simulation';
import { FIRE_PATTERNS, resolveScenario, type ScenarioChoice } from '../src/game/Scenario';
import { buildSanrikuVillage } from '../src/world/maps/sanrikuVillage';

const map = buildSanrikuVillage();

/** 代表的な火災パターン（D-019）: 北の尾根・北西風へ変化／南の尾根・南西風へ変化／避難不要 */
const NORTH = 6;
const SOUTH = 20;
const HARMLESS = 27;

function choice(overrides: Partial<ScenarioChoice>): ScenarioChoice {
  return { seedText: '42', firePattern: NORTH, timeOfDay: 'day', channel: 'indoor', orderTiming: 'normal', location: 'home', family: 'none', ...overrides };
}

/** 方針: 最初に選べる選択肢を pick で選ぶ */
function play(session: GameSession, pick: (opts: readonly DecisionOption[], minute: number) => DecisionOption): void {
  let guard = 0;
  while (!session.finished) {
    const prompt = session.advance(1000);
    if (prompt !== null) session.choose(pick(prompt.options, prompt.minute));
    if (++guard > 500) throw new Error('終わらない');
  }
}

describe('Simulation', () => {
  test('最初の判断で避難すれば巻き込まれない', () => {
    const s = new GameSession(map, resolveScenario(choice({})));
    play(s, (opts) => opts.find((o) => o.group === 'evacuate' && o.id.includes('shelterS')) ?? opts[0]!);
    const d = s.debrief();
    expect(d.summary.outcome).toBe('sheltered');
    expect(d.narrative.tone).not.toBe('critical');
  });

  test('同じ seed なら結果は同一（決定論）', () => {
    const run = (): string => {
      const s = new GameSession(map, resolveScenario(choice({ firePattern: SOUTH, seedText: 'abc' })));
      play(s, (opts) => opts[0]!);
      return JSON.stringify(s.debrief().summary);
    };
    expect(run()).toBe(run());
  });

  test('ずっと様子を見る方針は基準シミュレーションと延焼結果が一致する', () => {
    const s = new GameSession(map, resolveScenario(choice({ firePattern: SOUTH })));
    play(s, (opts) => opts.find((o) => o.group === 'stay') ?? opts[0]!);
    const d = s.debrief();
    expect(d.summary.burnedHouses).toBe(d.baseline.burnedHouses);
    expect(d.narrative.community.some((t) => t.includes('散水'))).toBe(false);
  });

  test('避難の必要がなかった火災では留まっても無事', () => {
    const s = new GameSession(map, resolveScenario(choice({ firePattern: HARMLESS })));
    play(s, (opts) => opts.find((o) => o.group === 'stay') ?? opts[0]!);
    const d = s.debrief();
    expect(d.summary.outcome).toBe('stayed');
    expect(d.summary.burnedHouses).toBe(0);
    // D-019: 点数の代わりに状況を記述する
    expect(d.narrative.tone).toBe('info');
  });

  test('夜間・外出先指定は自宅に補正される', () => {
    const cfg = resolveScenario(choice({ timeOfDay: 'night', location: 'farm' }));
    expect(cfg.location).toBe('home');
  });

  test('夜間は就寝中で、何らかの手がかりで目を覚ます', () => {
    for (const channel of ['indoor', 'outdoor', 'sns'] as const) {
      const s = new GameSession(map, resolveScenario(choice({ timeOfDay: 'night', channel, firePattern: NORTH })));
      expect(s.simulation.player.mode).toBe('asleep');
      const prompt = s.advance(1000);
      expect(prompt).not.toBeNull();
      expect(s.simulation.log.some((c) => c.source === '目が覚めた')).toBe(true);
    }
  });

  test('支援できた相手がいなければ、支援の効果は記述しない', () => {
    const s = new GameSession(map, resolveScenario(choice({ firePattern: NORTH })));
    play(s, (opts) => opts.find((o) => o.group === 'defend') ?? opts.find((o) => o.id.includes('port')) ?? opts[0]!);
    const d = s.debrief();
    if (s.simulation.player.assistedHouseholds === 0) expect(d.narrative.community.some((t) => t.includes('声かけ'))).toBe(false);
  });

  test('外出先からも判断ができ、振り返りが生成される', () => {
    const s = new GameSession(map, resolveScenario(choice({ location: 'farm', channel: 'outdoor', orderTiming: 'delayed', family: 'care' })));
    play(s, (opts) => opts.find((o) => o.id === 'goHome') ?? opts.find((o) => o.group === 'evacuate') ?? opts[0]!);
    const d = s.debrief();
    expect(d.branches.length).toBe(s.simulation.decisions.length);
    expect(d.latestDepartures.length).toBe(map.shelters.length);
  });
});

describe('夜間補正（D-014/D-015）', () => {
  test('夜は散水などの行動時間が NIGHT_MULTIPLIERS.action 倍になる', () => {
    const day = new GameSession(map, resolveScenario(choice({ firePattern: HARMLESS })));
    const night = new GameSession(map, resolveScenario(choice({ firePattern: HARMLESS, timeOfDay: 'night' })));
    expect(night.simulation.actionMinutes(ACTION_MINUTES.defend)).toBe(Math.round(ACTION_MINUTES.defend * NIGHT_MULTIPLIERS.action));
    expect(day.simulation.actionMinutes(ACTION_MINUTES.defend)).toBe(ACTION_MINUTES.defend);
  });
});

describe('広域避難・車窓（D-017）', () => {
  test('尾根を二つ越えた隣町の避難所へ車で到着できる', () => {
    for (const id of ['townN', 'townS', 'townW']) {
      const s = new GameSession(map, resolveScenario(choice({ firePattern: HARMLESS })));
      play(s, (opts) => opts.find((o) => o.choice.type === 'continue') ?? opts.find((o) => o.id.startsWith(`evac:${id}:`)) ?? opts[0]!);
      const d = s.debrief();
      expect(d.summary.outcome).toBe('sheltered');
      expect(d.summary.shelterId).toBe(id);
    }
  });

  test('移動中は一定時間ごとに止まって周りの様子を確かめられる', () => {
    const s = new GameSession(map, resolveScenario(choice({ firePattern: HARMLESS })));
    const movingPrompts: number[] = [];
    let guard = 0;
    while (!s.finished && guard++ < 500) {
      const prompt = s.advance(1000);
      if (prompt === null) continue;
      const cont = prompt.options.find((o) => o.choice.type === 'continue');
      if (cont !== undefined) movingPrompts.push(prompt.minute);
      s.choose(cont ?? prompt.options.find((o) => o.id.startsWith('evac:townW:')) ?? prompt.options[0]!);
    }
    expect(movingPrompts.length).toBeGreaterThan(0);
    for (let i = 1; i < movingPrompts.length; i++) {
      expect(movingPrompts[i]! - movingPrompts[i - 1]!).toBeLessThanOrEqual(TRAVEL_CHECK_MINUTES);
    }
  });
});

describe('消防・避難先の包囲（D-018）', () => {
  test('30 のどの火災パターンでも、守りきれる避難先が少なくとも一つある', () => {
    for (const p of FIRE_PATTERNS) {
      const sim = new Simulation(map, resolveScenario(choice({ firePattern: p.id, seedText: '1' })), 'passive');
      sim.runUntilDecision(10000);
      const held = map.shelters.filter((s) => !s.emergency && !sim.shelterOverrun.has(s.id));
      expect(held.length, `パターン ${p.id}`).toBeGreaterThan(0);
    }
  }, 120000);

  test('「実は避難の必要がなかった」パターンでは住宅が一棟も焼けない', () => {
    const harmless = FIRE_PATTERNS.filter((p) => p.harmless);
    expect(harmless.length).toBeGreaterThanOrEqual(3);
    for (const p of harmless) {
      for (const seedText of ['1', '2']) {
        const sim = new Simulation(map, resolveScenario(choice({ firePattern: p.id, seedText })), 'passive');
        sim.runUntilDecision(10000);
        expect(sim.fire.countBurnedHouses(), `パターン ${p.id}/${seedText}`).toBe(0);
      }
    }
  }, 120000);

  test('消防の部隊は時間とともに増える', () => {
    const sim = new Simulation(map, resolveScenario(choice({ firePattern: SOUTH, seedText: '1' })), 'passive');
    const dispatch = sim.preset.dispatchMinute;
    const counts: number[] = [];
    for (const t of [dispatch + 10, dispatch + 100]) {
      while (sim.minute < t && !sim.isEnded) sim.runUntilDecision(1);
      counts.push(sim.firefighting.crews.length);
    }
    expect(counts[1]!).toBeGreaterThan(counts[0]!);
  });

  test('避難先に着いた後も判断を求められ、二次避難できる', () => {
    // 西の峠から強い西風: 内陸の体育館に炎が迫る
    const s = new GameSession(map, resolveScenario(choice({ firePattern: 12, seedText: '1' })));
    let shelteredPrompt = false;
    play(s, (opts) => {
      const p = s.simulation.player;
      if (p.mode === 'sheltered') {
        shelteredPrompt = true;
        return opts.find((o) => o.id.startsWith('evac:townS:')) ?? opts[0]!;
      }
      return opts.find((o) => o.choice.type === 'continue') ?? opts.find((o) => o.id.startsWith('evac:shelterI:')) ?? opts[0]!;
    });
    const d = s.debrief();
    expect(shelteredPrompt).toBe(true);
    expect(d.summary.shelterId).toBe('townS');
    expect(d.summary.shelterArrivals).toBe(2);
  });
});

describe('火災パターン・地図（D-019）', () => {
  test('火災パターンは 20 以上あり、seed で決まる', () => {
    const unfixed = (seedText: string): ScenarioChoice => ({ seedText, timeOfDay: 'day', channel: 'indoor', orderTiming: 'normal', location: 'home', family: 'none' });
    expect(FIRE_PATTERNS.length).toBeGreaterThanOrEqual(20);
    const ids = new Set(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((t) => resolveScenario(unfixed(t)).firePattern));
    expect(ids.size).toBeGreaterThan(1);
    expect(resolveScenario(unfixed('x')).hidden).toContain('firePattern');
  });

  test('地区の間（北浜・南浜・内陸の体育館）は平常時に車で 5 分以上かかる', () => {
    for (const id of ['shelterN', 'shelterS', 'shelterI']) {
      const r = map.roads.shortestRoute('home', id, new Set());
      expect(r, id).not.toBeNull();
      expect(r!.length / 16, id).toBeGreaterThanOrEqual(5);
    }
  });

  test('港の岸壁にとどまり続けると、煙と熱で巻き込まれるパターンがある', () => {
    const s = new GameSession(map, resolveScenario(choice({ firePattern: 9, seedText: '1' })));
    play(s, (opts) => opts.find((o) => o.choice.type === 'wait' || o.choice.type === 'continue') && s.simulation.player.mode !== 'idle'
      ? opts.find((o) => o.choice.type === 'wait' || o.choice.type === 'continue')!
      : opts.find((o) => o.id.startsWith('evac:port:')) ?? opts[0]!);
    const sm = s.debrief().summary;
    expect(sm.outcome).toBe('dead');
    expect(sm.deathCause).toBe('outdoor');
    expect(s.simulation.log.some((c) => c.text.includes('息が苦しい'))).toBe(true);
  });
});
