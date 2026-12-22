import type { DecisionOption, DecisionPrompt } from '../actions/Choice';
import { BranchAnalyzer, type BranchRow, type LatestDeparture } from '../scoring/BranchAnalyzer';
import { buildLessons, type Lesson } from '../scoring/Lessons';
import { buildNarrative, type OutcomeNarrative } from '../scoring/OutcomeNarrative';
import { clockText } from '../ui/dom';
import type { MapDefinition } from '../world/MapDefinition';
import type { FireHistory } from '../fire/FireModel';
import { presetOf, startHourOf, type ScenarioConfig } from './Scenario';
import { Simulation, type SimulationSummary } from './Simulation';

export interface Debrief {
  readonly config: ScenarioConfig;
  readonly summary: SimulationSummary;
  readonly baseline: SimulationSummary;
  readonly narrative: OutcomeNarrative;
  readonly branches: readonly BranchRow[];
  readonly latestDepartures: readonly LatestDeparture[];
  readonly lessons: readonly Lesson[];
  readonly history: FireHistory;
  readonly simulation: Simulation;
}

/** 1 プレイ分の進行（実プレイ＋基準シミュレーション＋振り返り生成） */
export class GameSession {
  readonly simulation: Simulation;
  private readonly map: MapDefinition;
  private readonly config: ScenarioConfig;
  private debriefCache: Debrief | null = null;

  constructor(map: MapDefinition, config: ScenarioConfig) {
    this.map = map;
    this.config = config;
    this.simulation = new Simulation(map, config, 'player');
  }

  advance(maxMinutes: number, onMinute?: () => void): DecisionPrompt | null {
    const sim = this.simulation;
    if (sim.player.mode === 'dead') {
      // 本人が巻き込まれたら、地域全体の結果が出るまで早送り（避難先にいる間は判断を続ける, D-018）
      let n = 0;
      while (!sim.isEnded && n < maxMinutes) {
        sim.runUntilDecision(1);
        n++;
        onMinute?.();
      }
      return null;
    }
    return sim.runUntilDecision(maxMinutes, onMinute);
  }

  choose(option: DecisionOption): void {
    this.simulation.apply(option);
  }

  get finished(): boolean {
    return this.simulation.isEnded;
  }

  debrief(): Debrief {
    if (this.debriefCache !== null) return this.debriefCache;
    const sim = this.simulation;
    if (!sim.isEnded) throw new Error('シミュレーションが終了していないため振り返りを作れません');
    const baselineSim = new Simulation(this.map, this.config, 'passive');
    baselineSim.runToEnd();
    const summary = sim.summary();
    const baseline = baselineSim.summary();
    const p = sim.player;
    const narrative = buildNarrative({
      summary,
      baseline,
      decisions: sim.decisions,
      log: sim.log,
      harmlessFire: presetOf(this.config).harmless,
      defended: p.defendCount > 0,
      // 実際に誰かを支援できた場合のみ（同居家族を連れて避難した場合を含む）
      assisted: p.assistedHouseholds > 0 || p.companions.some((c) => c.isFamily),
      shelterName: (id) => sim.shelter(id).name,
    });
    const history = sim.fireHistory();
    const analyzer = new BranchAnalyzer(this.map, history, sim.minute, { night: this.config.timeOfDay === 'night', vehicleLog: sim.vehicleLog, shelterOverrun: sim.shelterOverrun });
    const familyCare = this.config.family === 'care';
    const branches = sim.decisions.map((d) =>
      analyzer.analyzeDecision(d.minute, d.optionLabel, d.anchors, d.atHome, d.withCompanions, familyCare && d.atHome && d.withCompanions, d.vehicle),
    );
    const latestDepartures = analyzer.latestDepartures(familyCare);
    const startHour = startHourOf(this.config);
    const lessons = buildLessons({ config: this.config, summary, latestDepartures, clock: (m) => clockText(startHour, m) });
    this.debriefCache = {
      config: this.config,
      summary,
      baseline,
      narrative,
      branches,
      latestDepartures,
      lessons,
      history,
      simulation: sim,
    };
    return this.debriefCache;
  }
}
