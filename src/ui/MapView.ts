import type { LabelPlacement, MapDefinition } from '../world/MapDefinition';
import { el } from './dom';
import { MapRenderer } from './MapRenderer';

/** 地図の上端からこの割合より上にある避難所は、印を地点の下に下げる */
const TOP_EDGE_RATIO = 0.1;

/**
 * 地図キャンバス＋HTML の文字層（D-021）。
 * キャンバスは縮小表示されるため、地名・避難所の印は HTML で重ね、画面上の大きさを一定に保つ。
 */
export class MapView {
  readonly element: HTMLElement;
  readonly renderer: MapRenderer;

  constructor(map: MapDefinition) {
    const canvas = el('canvas', { className: 'map' });
    this.renderer = new MapRenderer(canvas, map);
    this.element = el('div', { className: 'map-frame' }, [canvas, MapView.labelLayer(map)]);
  }

  private static labelLayer(map: MapDefinition): HTMLElement {
    const g = map.grid;
    const layer = el('div', { className: 'map-labels' });
    const place = (node: HTMLElement, cell: number): HTMLElement => {
      const { x, y } = g.xy(cell);
      node.style.left = `${((x + 0.5) / g.width) * 100}%`;
      node.style.top = `${((y + 0.5) / g.height) * 100}%`;
      return node;
    };
    // 指定がなければ、東側（海沿い）は地図の外へはみ出さないよう名前を印の左に置く
    const sideOf = (cell: number, given: LabelPlacement | undefined): LabelPlacement =>
      given ?? (g.xy(cell).x > g.width * 0.6 ? 'left' : 'right');

    // 印は地点の上に立てるが、地図の上端近くでは地図からはみ出すため下に下げる
    const nearTop = (cell: number): boolean => g.xy(cell).y < g.height * TOP_EDGE_RATIO;

    for (const s of map.shelters) {
      const cell = map.roads.node(s.nodeId).cell;
      const flip = nearTop(cell) ? ' flip' : '';
      layer.append(place(el('div', { className: `map-pin shelter${flip}`, text: '避', title: s.name }), cell));
      layer.append(place(el('div', { className: `map-label ${sideOf(cell, s.labelAt)}${flip}`, text: s.name }), cell));
    }
    layer.append(place(el('div', { className: 'map-label left home', text: '自宅' }), map.playerHomeCell));
    for (const p of map.outingPlaces) {
      if (p.id === 'port') continue; // 港は避難先「港の岸壁」として表示済み
      const cell = map.roads.node(p.nodeId).cell;
      layer.append(place(el('div', { className: `map-label ${sideOf(cell, p.labelAt)} place`, text: p.name }), cell));
    }
    return layer;
  }
}
