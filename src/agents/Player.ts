import { OutdoorExposure } from './OutdoorExposure';
import { ExposureMeter, PathFollower, SPEED, type Vehicle } from './Movement';
import type { Resident } from './Resident';

export type PlayerMode = 'asleep' | 'idle' | 'busy' | 'moving' | 'sheltered' | 'dead' | 'absent';
export type BusyKind = 'defend' | 'callNeighbors' | 'bringNeighbors' | 'prepare';

export type Destination = { readonly kind: 'shelter'; readonly shelterId: string } | { readonly kind: 'home' };

export interface BusyState {
  readonly kind: BusyKind;
  readonly until: number;
  /** 準備完了後に開始する移動 */
  readonly then: { readonly follower: PathFollower; readonly destination: Destination; readonly vehicle: Vehicle } | null;
}

/** プレイヤー（訓練者）の状態 */
export type DeathCause = 'fire' | 'outdoor';

export class Player {
  mode: PlayerMode;
  /** 立っているマス（自宅内では自宅前ノードのマス） */
  cell: number;
  /** 自宅の中にいる */
  atHome: boolean;
  /** 停止中にいる道路ノード（経路途中で止まっている場合は null） */
  nodeId: string | null;
  /** 現在の移動手段。車を降りたら徒歩のまま */
  vehicle: Vehicle = 'car';
  follower: PathFollower | null = null;
  destination: Destination | null = null;
  busy: BusyState | null = null;
  readonly companions: Resident[] = [];
  readonly exposure = new ExposureMeter();
  deathMinute = -1;
  arrivedMinute = -1;
  shelterId: string | null = null;
  evacuationStartMinute = -1;
  defendCount = 0;
  calledNeighbors = false;
  /** 実際に声かけ・同行できた世帯数（同居家族を除く） */
  assistedHouseholds = 0;
  /** 燃焼中・焼け跡の区間を通過した最初の時刻（-1 は通過していない） */
  hazardPassageMinute = -1;
  /** いた避難先が守りきれなかった時刻（-1 はなし） */
  overrunMinute = -1;
  /** 避難先に到着した回数 */
  shelterArrivals = 0;
  /** 屋外の緊急避難場所（岸壁）で受けた煙・熱（D-019） */
  outdoor = new OutdoorExposure();
  /** 巻き込まれた原因: 炎（移動中・自宅）／屋外で煙と熱を受け続けた */
  deathCause: DeathCause | null = null;
  /** 就寝中に届いた未読の情報 */
  readonly unread: string[] = [];

  constructor(mode: PlayerMode, cell: number, atHome: boolean, nodeId: string | null) {
    this.mode = mode;
    this.cell = cell;
    this.atHome = atHome;
    this.nodeId = nodeId;
  }

  /** 平常時の速度 [マス/分]（渋滞・煙・夜間は Simulation 側で反映） */
  speedFor(vehicle: Vehicle): number {
    if (vehicle === 'car') return SPEED.car;
    return this.companions.length > 0 ? SPEED.walkAssisted : SPEED.walk;
  }

  get alive(): boolean {
    return this.mode !== 'dead';
  }

  get canDecide(): boolean {
    // 避難先に着いた後も、とどまるか二次避難するかを判断できる（D-018）
    return this.mode === 'idle' || this.mode === 'moving' || this.mode === 'sheltered';
  }
}
