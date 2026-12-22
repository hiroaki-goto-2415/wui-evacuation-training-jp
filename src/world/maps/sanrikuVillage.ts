import { Fuel, TerrainGrid } from '../Grid';
import type { HouseSpec, MapDefinition, OutingPlace, Shelter } from '../MapDefinition';
import { RoadNetwork } from '../RoadNetwork';

/**
 * 架空の三陸型集落「本郷地区」とその周辺（D-003, D-017, D-019）。
 * 東が海、東西に谷が走り、北と南は森林に覆われた尾根。谷底に集落、北・南の入り江に避難先。
 * 地区の間は約 2 km（車で 5〜6 分）、広域避難先の隣町は 4 km 前後。
 * 300 x 260 マス（1 マス 25 m、約 7.5 km x 6.5 km）。座標は格子座標（x 東, y 南）。
 */
export const MAP_WIDTH = 300;
export const MAP_HEIGHT = 260;
/** 本郷の谷の中心線 y */
export const VALLEY_Y = 130;

/** 格子座標のセル番号（テスト・シナリオ用） */
export function cellAt(grid: TerrainGrid, x: number, y: number): number {
  return grid.index(x, y);
}

export function coastX(y: number): number {
  return 268 + 3 * Math.sin(y / 6);
}

/** 谷の半幅 [マス]（集落側ほど広い。内陸では体育館・峠の盆地・内陸の町で広がる） */
export function valleyHalfWidth(x: number): number {
  if (x >= 150) return 4 + (6 * (x - 150)) / 118;
  return 3 + 3 * Math.exp(-((x - 150) ** 2) / 80) + 7 * Math.exp(-((x - 90) ** 2) / 150) + 9 * Math.exp(-((x - 30) ** 2) / 150);
}

function smoothstep(e0: number, e1: number, v: number): number {
  const t = Math.min(1, Math.max(0, (v - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/** 入り江（避難先の小集落・隣町）の中心 y */
const COVES = [VALLEY_Y - 118, VALLEY_Y - 62, VALLEY_Y + 62, VALLEY_Y + 118] as const;
/** 内陸の峠（尾根）の中心 x */
const WEST_RIDGES = [120, 60] as const;

function elevationAt(x: number, y: number): number {
  if (x >= coastX(y)) return 0;
  const d = Math.abs(y - VALLEY_Y);
  const w = valleyHalfWidth(x);
  const floor = 4 + (coastX(y) - x) * 0.5;
  const ridge = 200 * smoothstep(w, w + 22, d);
  // 尾根の起伏・沢筋（視界を遮る入り組んだ地形）
  const gully = 16 * Math.sin(x * 0.3 + y * 0.15) * Math.sin(y * 0.4) * smoothstep(w, w + 8, d);
  let coves = 0;
  for (const cy of COVES) coves += 190 * Math.exp(-((x - 262) ** 2) / 250 - ((y - cy) ** 2) / 60);
  // 海に近いほど尾根は低くなる
  const coastFade = 1 - 0.45 * smoothstep(220, 268, x);
  // 内陸の峠: 谷を横切る尾根。道の通る鞍部は低い
  let wall = 0;
  for (const rx of WEST_RIDGES) wall += 170 * Math.exp(-((x - rx) ** 2) / 60);
  const saddle = wall * (1 - 0.5 * Math.exp(-(d * d) / 60));
  return Math.max(3, floor + Math.max(ridge * coastFade, saddle) + gully - coves);
}

function fuelFor(x: number, y: number, e: number): Fuel {
  if (x >= coastX(y)) return Fuel.Water;
  const inValley = Math.abs(y - VALLEY_Y) <= valleyHalfWidth(x);
  if (inValley && x >= 160 && x <= 215) return Fuel.Grass; // 谷の畑
  if (inValley && x >= 140) return Fuel.Bare; // 集落内・体育館周辺の空地
  if (inValley && Math.abs(x - 90) <= 10) return Fuel.Grass; // 峠の盆地の畑
  if (inValley && x <= 42) return Fuel.Bare; // 内陸の町
  if (inValley) return Fuel.Forest; // 峠道沿いの林
  if (e < 25 && Math.abs(y - VALLEY_Y) > 14 && x > 245) return Fuel.Bare; // 入り江の平地
  return Fuel.Forest;
}

export function buildSanrikuVillage(): MapDefinition {
  const W = MAP_WIDTH;
  const H = MAP_HEIGHT;
  const elevation = new Float32Array(W * H);
  const fuel = new Uint8Array(W * H);

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const e = elevationAt(x, y);
      elevation[i] = e;
      fuel[i] = fuelFor(x, y, e);
    }
  }

  const grid = new TerrainGrid(W, H, elevation, fuel);
  const setFuel = (x: number, y: number, f: Fuel): void => {
    if (grid.inBounds(x, y) && fuel[grid.index(x, y)] !== Fuel.Water) fuel[grid.index(x, y)] = f;
  };
  const clearYard = (cx: number, cy: number, r: number): void => {
    for (let y = cy - r; y <= cy + r; y++) for (let x = cx - r; x <= cx + r; x++) setFuel(x, y, Fuel.Bare);
  };

  // 港の岸壁: 谷の出口の南端。背後は林の斜面がすぐ迫る（D-019）
  for (let y = 135; y <= 138; y++) for (let x = 265; x < 274; x++) setFuel(x, y, Fuel.Bare);

  const roads = new RoadNetwork(grid);
  const node = (id: string, name: string, x: number, y: number): void => {
    roads.addNode(id, name, x, y);
  };
  const edge = (a: string, b: string, label: string, via: readonly (readonly [number, number])[] = [], trail = false): void => {
    roads.addEdge({ a, b, label, trail, via });
  };

  node('home', '自宅前', 228, 126);
  node('center', '集落中心（消防団詰所）', 242, 130);
  node('coast', '海沿いの交差点', 262, 130);
  node('port', '港の岸壁', 268, 137);
  node('capeN', '北の岬の峠', 264, 100);
  node('shelterN', '北浜公民館', 262, 68);
  node('capeN2', '北の二つ目の峠', 264, 40);
  node('townN', '北隣の町', 262, 12);
  node('capeS', '南の岬の峠', 264, 160);
  node('shelterS', '南浜小学校', 262, 192);
  node('capeS2', '南の二つ目の峠', 264, 220);
  node('townS', '南隣の町', 262, 248);
  node('valley1', '谷の中ほど', 205, 130);
  node('valley2', '谷の奥', 175, 130);
  node('shelterI', '内陸の体育館', 150, 130);
  node('passW1', '西の峠', 120, 130);
  node('basin', '峠の盆地', 90, 130);
  node('passW2', '西の二つ目の峠', 60, 130);
  node('townW', '内陸の町', 30, 130);
  node('farm', '畑', 195, 135);
  node('pass', '裏山の峠', 226, 96);

  edge('home', 'center', '集落内の道', [[236, 127]]);
  edge('center', 'coast', '集落内の道');
  edge('coast', 'port', '港への道', [[265, 133]]);
  edge('coast', 'capeN', '海沿いの県道（北）', [[265, 118], [263, 108]]);
  edge('capeN', 'shelterN', '海沿いの県道（北）', [[265, 88], [263, 78]]);
  edge('shelterN', 'capeN2', '海沿いの県道（北）', [[265, 58], [263, 48]]);
  edge('capeN2', 'townN', '海沿いの県道（北）', [[265, 30], [263, 20]]);
  edge('coast', 'capeS', '海沿いの県道（南）', [[265, 142], [263, 152]]);
  edge('capeS', 'shelterS', '海沿いの県道（南）', [[265, 172], [263, 182]]);
  edge('shelterS', 'capeS2', '海沿いの県道（南）', [[265, 202], [263, 212]]);
  edge('capeS2', 'townS', '海沿いの県道（南）', [[265, 230], [263, 240]]);
  edge('center', 'valley1', '谷沿いの市道', [[225, 131]]);
  edge('valley1', 'valley2', '谷沿いの市道');
  edge('valley2', 'shelterI', '谷沿いの市道');
  edge('shelterI', 'passW1', '内陸への峠道');
  edge('passW1', 'basin', '内陸への峠道');
  edge('basin', 'passW2', '内陸への峠道');
  edge('passW2', 'townW', '内陸への峠道');
  edge('valley1', 'farm', '畑への農道');
  edge('home', 'pass', '裏山の山道', [[224, 112]], true);
  edge('pass', 'shelterN', '裏山の山道', [[240, 84], [252, 74]], true);

  for (const e of roads.allEdges()) for (const c of e.cells) if (fuel[c] !== Fuel.Water) fuel[c] = Fuel.Road;

  // 避難先は不燃の敷地（校庭・駐車場）
  clearYard(262, 68, 2);
  clearYard(262, 192, 2);
  clearYard(150, 130, 2);
  clearYard(262, 12, 3);
  clearYard(262, 248, 3);
  clearYard(30, 130, 3);

  // 住宅
  const houses: HouseSpec[] = [];
  const playerHome = { x: 228, y: 125 };
  const addHouse = (x: number, y: number, district: string, idx: number, assistable = false): void => {
    if (!grid.inBounds(x, y)) return;
    const i = grid.index(x, y);
    if (fuel[i] === Fuel.Road || fuel[i] === Fuel.Water) return;
    if (x === playerHome.x && y === playerHome.y) return;
    fuel[i] = Fuel.House;
    const elderly = assistable || idx % 3 === 1;
    houses.push({ cell: i, district, residentKind: elderly ? 'elderly' : 'normal', persons: elderly ? 1 : 2, assistable });
  };

  const HOME_ROWS = [VALLEY_Y - 7, VALLEY_Y - 5, VALLEY_Y - 3, VALLEY_Y + 3, VALLEY_Y + 5, VALLEY_Y + 7] as const;
  let idx = 0;
  for (const y of HOME_ROWS) {
    for (let x = 222; x <= 258; x += 3) {
      if (Math.abs(y - VALLEY_Y) > valleyHalfWidth(x)) continue;
      const neighbor = (x === 225 || x === 231) && y === VALLEY_Y - 5;
      addHouse(x, y, '本郷地区', idx++, neighbor);
    }
  }
  // 港の背後の家（斜面の下）
  for (const [x, y] of [[262, 136], [264, 139], [261, 139]] as const) addHouse(x, y, '本郷地区', idx++);
  // 谷地区（内陸の散居）
  for (const [x, y] of [[200, 127], [196, 134], [175, 126], [172, 135]] as const) addHouse(x, y, '谷地区', idx++);
  // 北浜・南浜（入り江の小集落）
  for (const [x, y] of [[257, 64], [259, 72], [255, 69], [257, 188], [259, 196], [255, 193]] as const) addHouse(x, y, y < VALLEY_Y ? '北浜地区' : '南浜地区', idx++);
  // 峠の盆地と隣町（広域避難先の周辺）
  for (const [x, y] of [[88, 125], [93, 136]] as const) addHouse(x, y, '峠の盆地', idx++);
  for (const [x, y] of [[257, 9], [259, 16], [255, 14]] as const) addHouse(x, y, '北隣の町', idx++);
  for (const [x, y] of [[257, 245], [259, 252], [255, 250]] as const) addHouse(x, y, '南隣の町', idx++);
  for (const [x, y] of [[26, 125], [34, 135], [27, 136]] as const) addHouse(x, y, '内陸の町', idx++);

  fuel[grid.index(playerHome.x, playerHome.y)] = Fuel.House;

  // 住宅の間の庭木・生け垣・物置（燃える）。本郷地区の各列と港の背後（D-018）
  const garden = (x: number, y: number): void => {
    if (!grid.inBounds(x, y)) return;
    const i = grid.index(x, y);
    if (fuel[i] === Fuel.Bare) fuel[i] = Fuel.Garden;
  };
  for (const y of HOME_ROWS) {
    for (let x = 221; x <= 259; x++) if (Math.abs(y - VALLEY_Y) <= valleyHalfWidth(x)) garden(x, y);
  }
  for (const [x, y] of [[263, 136], [263, 139], [262, 138], [265, 139]] as const) garden(x, y);

  const wide = '（広域避難）';
  const shelters: Shelter[] = [
    { id: 'shelterN', name: '北浜公民館', nodeId: 'shelterN', note: '北の入り江。県道（北）か裏山の山道で向かう', emergency: false },
    { id: 'shelterS', name: '南浜小学校', nodeId: 'shelterS', note: '南の入り江。県道（南）で向かう', emergency: false },
    { id: 'shelterI', name: '内陸の体育館', nodeId: 'shelterI', note: '谷の奥。谷底の畑沿いを進む', emergency: false, labelAt: 'above' },
    { id: 'townN', name: '北隣の町の中学校', nodeId: 'townN', note: `尾根を二つ越えた北隣の町${wide}。県道（北）を北浜のさらに先へ`, emergency: false },
    { id: 'townS', name: '南隣の町の体育館', nodeId: 'townS', note: `尾根を二つ越えた南隣の町${wide}。県道（南）を南浜のさらに先へ`, emergency: false },
    { id: 'townW', name: '内陸の町の市民センター', nodeId: 'townW', note: `峠を二つ越えた内陸の町${wide}。谷沿いの市道から峠道へ`, emergency: false, labelAt: 'below-right' },
    { id: 'port', name: '港の岸壁', nodeId: 'port', note: '屋外の緊急的な避難場所。背後に林の斜面があり、煙や熱にさらされることがある', emergency: true, labelAt: 'below' },
  ];
  const outingPlaces: OutingPlace[] = [
    { id: 'farm', name: '谷の畑', nodeId: 'farm', labelAt: 'below' },
    { id: 'port', name: '港', nodeId: 'port' },
  ];

  return {
    name: '本郷地区（架空）',
    grid,
    roads,
    shelters,
    outingPlaces,
    houses,
    playerHomeCell: grid.index(playerHome.x, playerHome.y),
    playerHomeNode: 'home',
    homeDistrict: '本郷地区',
    brigadeNode: 'center',
  };
}
