import { describe, expect, test } from 'vitest';
import { CounterRng, RngChannel, seedFromText } from '../src/core/rng';
import { FireModel } from '../src/fire/FireModel';
import { WindModel } from '../src/fire/Wind';
import { lineOfSight } from '../src/perception/Visibility';
import { buildNarrative, type NarrativeInput } from '../src/scoring/OutcomeNarrative';
import type { SimulationSummary } from '../src/game/Simulation';
import { Fuel, TerrainGrid } from '../src/world/Grid';
import { buildSanrikuVillage, cellAt } from '../src/world/maps/sanrikuVillage';
import { buildLessons } from '../src/scoring/Lessons';
import { resolveScenario } from '../src/game/Scenario';
import { congestionFactor } from '../src/actions/Choice';
import { PathFollower, SPEED } from '../src/agents/Movement';
import { pathLength } from '../src/world/RoadNetwork';

describe('CounterRng', () => {
  test('同じ引数なら同じ値、[0,1) に収まる', () => {
    const a = new CounterRng(7);
    const b = new CounterRng(7);
    for (let i = 0; i < 100; i++) {
      const v = a.uniform(i, i * 3, RngChannel.Spread);
      expect(v).toBe(b.uniform(i, i * 3, RngChannel.Spread));
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  test('文字列 seed は安定して数値化される', () => {
    expect(seedFromText('hayashi-01')).toBe(seedFromText('hayashi-01'));
    expect(seedFromText('123')).toBe(123);
    expect(() => seedFromText('  ')).toThrow();
  });
});

describe('FireModel', () => {
  function flatForest(): TerrainGrid {
    const w = 61;
    return new TerrainGrid(w, w, new Float32Array(w * w), new Uint8Array(w * w).fill(Fuel.Forest));
  }

  test('風下側へ速く延焼する', () => {
    const g = flatForest();
    let downwind = 0;
    let upwind = 0;
    for (const seed of [1, 2, 3, 4, 5]) {
      const rng = new CounterRng(seed);
      const fire = new FireModel(g, rng, []);
      const wind = new WindModel({ fromDeg: 270, speed: 10, shifts: [] }, rng); // 西風 → 東へ
      fire.ignite(g.index(30, 30), 0);
      for (let t = 1; t <= 25; t++) fire.step(t, wind.at(t));
      for (let x = 31; x < 61; x++) if (fire.stateAt(g.index(x, 30)) !== 0) downwind++;
      for (let x = 0; x < 30; x++) if (fire.stateAt(g.index(x, 30)) !== 0) upwind++;
    }
    expect(downwind).toBeGreaterThan(upwind * 2);
  });

  test('散水したセルは燃えにくい', () => {
    const g = flatForest();
    const rng = new CounterRng(9);
    const wind = new WindModel({ fromDeg: 270, speed: 8, shifts: [] }, rng);
    const wetCells: number[] = [];
    for (let y = 0; y < 61; y++) for (let x = 34; x <= 38; x++) wetCells.push(g.index(x, y));
    const run = (wet: boolean): number => {
      const fire = new FireModel(g, rng, []);
      if (wet) fire.wet(wetCells, 1000);
      for (let y = 20; y <= 40; y++) fire.ignite(g.index(30, y), 0);
      for (let t = 1; t <= 30; t++) fire.step(t, wind.at(t));
      let n = 0;
      for (let y = 0; y < 61; y++) for (let x = 39; x < 61; x++) if (fire.stateAt(g.index(x, y)) !== 0) n++;
      return n;
    };
    expect(run(true)).toBeLessThan(run(false));
  });
});

describe('Visibility', () => {
  test('尾根の向こうの谷は見えない', () => {
    const map = buildSanrikuVillage();
    const g = map.grid;
    // 本郷の谷底から、北の尾根を越えた北浜の入り江（低地）は見通せない
    expect(lineOfSight(g, cellAt(g, 240, 130), 1.6, cellAt(g, 262, 68), 2)).toBe(false);
    // 谷底同士は見通せる
    expect(lineOfSight(g, cellAt(g, 240, 130), 1.6, cellAt(g, 252, 130), 2)).toBe(true);
  });
});

const base: SimulationSummary = { outcome: 'sheltered', playerDeathMinute: -1, playerArrivedMinute: 30, shelterId: 'shelterS', burnedHouses: 10, residentDeaths: 4, endMinute: 240, hazardPassageMinute: -1, evacuationStartMinute: 10, shelterOverrunMinute: -1, shelterArrivals: 1, deathCause: null };
const config = resolveScenario({ seedText: '1', firePattern: 5, timeOfDay: 'day', channel: 'indoor', orderTiming: 'normal', location: 'home', family: 'none' });
const narrate = (over: Partial<NarrativeInput>) => buildNarrative({ summary: base, baseline: base, decisions: [], log: [], harmlessFire: false, defended: false, assisted: false, shelterName: (id) => id, ...over });

// 採点・合否は廃止し、状況の記述に置き換えた（D-019）
describe('OutcomeNarrative', () => {
  test('巻き込まれたら、その状況を記述する', () => {
    const n = narrate({ summary: { ...base, outcome: 'dead', playerDeathMinute: 50 } });
    expect(n.tone).toBe('critical');
    expect(n.headline).toContain('炎に巻き込まれ');
  });

  test('散水・支援の効果を「しなかった場合」との違いで記述する', () => {
    const n = narrate({ summary: { ...base, burnedHouses: 5, residentDeaths: 2 }, defended: true, assisted: true });
    expect(n.community.some((t) => t.includes('5 棟少なかった'))).toBe(true);
    expect(n.community.some((t) => t.includes('2 人少なかった'))).toBe(true);
  });

  test('避難せず無事だった場合は「結果的に」と記述する', () => {
    const n = narrate({ summary: { ...base, outcome: 'stayed', shelterId: null } });
    expect(n.tone).toBe('warning');
    expect(n.headline).toContain('結果的に無事');
  });

  test('避難不要の火災で様子を見た場合', () => {
    const n = narrate({ summary: { ...base, outcome: 'stayed', shelterId: null }, harmlessFire: true });
    expect(n.tone).toBe('info');
  });

  test('焼け跡を通った避難は、無事でもそのことを記述する', () => {
    const n = narrate({ summary: { ...base, hazardPassageMinute: 25 } });
    expect(n.tone).toBe('warning');
    expect(n.headline).toContain('焼け跡');
    expect(n.timeline.some((e) => e.minute === 25)).toBe(true);
  });
});

describe('Lessons', () => {
  test('無事に避難できても危険な通過の教訓を必ず出す', () => {
    const summary = { ...base, hazardPassageMinute: 25 };
    const lessons = buildLessons({ config, summary, latestDepartures: [], clock: (m) => String(m) });
    expect(lessons.some((l) => l.tone === 'critical' && l.body.includes('焼け跡'))).toBe(true);
  });

  test('岸壁で煙と熱に巻き込まれた場合の教訓', () => {
    const summary = { ...base, outcome: 'dead' as const, shelterId: 'port', deathCause: 'outdoor' as const, playerDeathMinute: 120 };
    const lessons = buildLessons({ config, summary, latestDepartures: [], clock: (m) => String(m) });
    expect(lessons.some((l) => l.title === '屋外の避難場所で煙と熱に巻き込まれた')).toBe(true);
    expect(narrate({ summary, shelterName: () => '港の岸壁' }).headline).toContain('煙と熱');
  });
});

describe('Movement', () => {
  test('渋滞: 3 台までは影響なし、それ以上で低下', () => {
    expect(congestionFactor(3)).toBe(1);
    expect(congestionFactor(7)).toBe(0.5);
  });

  test('車は徒歩より速く、1 分間に通過したマスを返す', () => {
    const map = buildSanrikuVillage();
    const route = map.roads.shortestRoute('home', 'capeS', new Set());
    if (route === null) throw new Error('経路なし');
    const cells = map.roads.routeCells(route);
    const path = { cells, nodeMarks: [], length: pathLength(map.grid, cells) };
    const noFire = { isBurning: () => false, isAffected: () => false };
    const car = new PathFollower(path).step(map.grid, noFire, SPEED.car, 'car');
    const foot = new PathFollower(path).step(map.grid, noFire, SPEED.walk, 'foot');
    expect(car.passed.length).toBeGreaterThan(foot.passed.length * 4);
  });
});

describe('避難先の包囲（D-018）', () => {
  test('避難先が守りきれなかったら、その状況と教訓を示す', () => {
    const actual = { ...base, shelterOverrunMinute: 90 };
    const n = narrate({ summary: actual, shelterName: () => '南浜小学校' });
    expect(n.tone).toBe('critical');
    expect(n.headline).toContain('守りきれなかった');
    const lessons = buildLessons({ config, summary: actual, latestDepartures: [], clock: (m) => `${m}` });
    expect(lessons.some((l) => l.title === '避難先も炎に囲まれた')).toBe(true);
  });
});
