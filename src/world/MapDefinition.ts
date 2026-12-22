import type { TerrainGrid } from './Grid';
import type { RoadNetwork } from './RoadNetwork';

export type ResidentKind = 'normal' | 'elderly';

export interface Shelter {
  readonly id: string;
  readonly name: string;
  readonly nodeId: string;
  /** 振り返りで示す補足（例: 港は炎からは安全だが煙にさらされる） */
  readonly note: string;
  /** 緊急的な避難場所（港など）。「安全に出発できた時刻」の判定には使わない */
  readonly emergency: boolean;
  /** 地図上で名前を置く位置（省略時は印の左右の空いている側）（D-021） */
  readonly labelAt?: LabelPlacement;
}

export type LabelPlacement = 'left' | 'right' | 'above' | 'below' | 'below-right';

export interface OutingPlace {
  readonly id: 'farm' | 'port';
  readonly name: string;
  readonly nodeId: string;
  readonly labelAt?: LabelPlacement;
}

export interface HouseSpec {
  readonly cell: number;
  readonly district: string;
  readonly residentKind: ResidentKind;
  readonly persons: number;
  /** プレイヤーが声かけ・同行支援できる近隣世帯 */
  readonly assistable: boolean;
}

export interface MapDefinition {
  readonly name: string;
  readonly grid: TerrainGrid;
  readonly roads: RoadNetwork;
  readonly shelters: readonly Shelter[];
  readonly outingPlaces: readonly OutingPlace[];
  /** プレイヤー宅を除く住宅 */
  readonly houses: readonly HouseSpec[];
  readonly playerHomeCell: number;
  readonly playerHomeNode: string;
  readonly homeDistrict: string;
  /** 消防団詰所 */
  readonly brigadeNode: string;
}
