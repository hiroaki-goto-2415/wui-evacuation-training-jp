import type { CounterRng } from '../core/rng';
import { RngChannel } from '../core/rng';
import type { HouseSpec, ResidentKind } from '../world/MapDefinition';
import { ExposureMeter, PathFollower, SPEED, type FireQuery, type Vehicle } from './Movement';
import type { TerrainGrid } from '../world/Grid';

export type ResidentState = 'home' | 'preparing' | 'moving' | 'withPlayer' | 'sheltered' | 'dead';

/** 高齢者のうち自分で車を運転できる人の割合（D-015: だいたいの人は運転できる） */
export const ELDERLY_DRIVER_RATE = 0.7;

/**
 * 周辺住民（世帯単位）。PADM（Lindell & Perry, 2012）を簡略化し、
 * 警報・社会的手がかり・環境手がかりでリスク認知が蓄積し、閾値を超えると避難準備を始める。
 */
export class Resident {
  readonly id: number;
  readonly house: HouseSpec;
  readonly kind: ResidentKind;
  readonly persons: number;
  /** プレイヤーの同居家族（要配慮者） */
  readonly isFamily: boolean;
  readonly threshold: number;
  /** 自分で車を運転して避難できる */
  readonly vehicle: Vehicle;
  state: ResidentState = 'home';
  risk = 0;
  prepLeft = 0;
  follower: PathFollower | null = null;
  deathMinute = -1;
  arrivedMinute = -1;
  /** 到着した避難先 */
  shelterId: string | null = null;
  /** 避難開始のきっかけ（振り返り用） */
  trigger = '';
  private readonly exposure = new ExposureMeter();

  constructor(id: number, house: HouseSpec, rng: CounterRng, isFamily = false) {
    this.id = id;
    this.house = house;
    this.kind = house.residentKind;
    this.persons = house.persons;
    this.isFamily = isFamily;
    const base = this.kind === 'elderly' ? 1.7 : 1.0;
    this.threshold = base + 0.25 * rng.normal(0, id, RngChannel.Npc);
    const drives = !isFamily && (this.kind === 'normal' || rng.uniform(0, id, RngChannel.Npc, 9) < ELDERLY_DRIVER_RATE);
    this.vehicle = drives ? 'car' : 'foot';
  }

  /** 平常時の移動速度（渋滞・煙・夜間は Simulation 側で反映） */
  get baseSpeed(): number {
    if (this.vehicle === 'car') return SPEED.car;
    return this.kind === 'elderly' ? SPEED.walkElderly : SPEED.walk;
  }

  get prepMinutes(): number {
    return this.kind === 'elderly' ? 20 : 8;
  }

  get alive(): boolean {
    return this.state !== 'dead';
  }

  get resolved(): boolean {
    return this.state === 'sheltered' || this.state === 'dead';
  }

  /** 現在いるマス（自宅内なら住宅セル） */
  get cell(): number {
    if (this.state === 'moving' && this.follower !== null) return this.follower.cell;
    return this.house.cell;
  }

  /** リスク認知の加算。閾値を超えたら避難準備に入る */
  addRisk(amount: number, reason: string, prepFactor: number): void {
    if (this.state !== 'home') return;
    this.risk += amount;
    if (this.risk >= this.threshold) {
      this.state = 'preparing';
      this.prepLeft = Math.round(this.prepMinutes * prepFactor);
      this.trigger = reason;
    }
  }

  /** 支援者に促されて準備を始める（準備時間は短縮） */
  prompted(reason: string, prepMinutes: number): void {
    if (this.state !== 'home') return;
    this.state = 'preparing';
    this.prepLeft = prepMinutes;
    this.trigger = reason;
  }

  /** 炎の影響を判定。moving のときは passed（この 1 分間に通過したマス）で判定する */
  checkHazard(grid: TerrainGrid, fire: FireQuery, minute: number, passed: readonly number[]): void {
    if (this.resolved || this.state === 'withPlayer') return;
    const dead = this.state === 'moving' ? this.exposure.update(grid, fire, passed, this.vehicle) : fire.isBurning(this.house.cell);
    if (dead) {
      this.state = 'dead';
      this.deathMinute = minute;
    }
  }

  kill(minute: number): void {
    if (this.resolved) return;
    this.state = 'dead';
    this.deathMinute = minute;
  }
}
