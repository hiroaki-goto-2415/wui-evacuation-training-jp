import { CellState, stateFromHistory, type FireHistory } from '../fire/FireModel';
import { Fuel, type TerrainGrid } from '../world/Grid';
import type { MapDefinition } from '../world/MapDefinition';

export const CELL_PX = 8;

export const FUEL_COLOR: Readonly<Record<Fuel, readonly [number, number, number]>> = {
  [Fuel.Water]: [70, 120, 170],
  [Fuel.Bare]: [214, 205, 178],
  [Fuel.Road]: [150, 146, 138],
  [Fuel.Grass]: [196, 208, 128],
  [Fuel.Forest]: [72, 116, 64],
  [Fuel.House]: [176, 112, 64],
  [Fuel.Garden]: [120, 150, 80],
};

export interface FireLayer {
  /** 0: なし, 1: 燃焼中, 2: 焼損, 3: 以前に炎を見た（プレイ中のみ） */
  stateAt(cell: number): number;
}

export interface Marker {
  readonly cell: number;
  readonly kind: 'player' | 'resident' | 'dead' | 'companion';
}

export interface RenderOptions {
  readonly fire: FireLayer;
  readonly markers: readonly Marker[];
  readonly track?: readonly number[];
  readonly night: boolean;
  readonly smokeBearing?: number | null;
  readonly highlightCells?: readonly number[];
}

/** 地図描画（地形は事前にオフスクリーンへ描いてキャッシュ） */
export class MapRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly map: MapDefinition;
  private readonly base: HTMLCanvasElement;

  constructor(canvas: HTMLCanvasElement, map: MapDefinition) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (ctx === null) throw new Error('Canvas 2D コンテキストを取得できません');
    this.ctx = ctx;
    this.map = map;
    canvas.width = map.grid.width * CELL_PX;
    canvas.height = map.grid.height * CELL_PX;
    this.base = this.renderBase();
  }

  private renderBase(): HTMLCanvasElement {
    const g = this.map.grid;
    const c = document.createElement('canvas');
    c.width = g.width * CELL_PX;
    c.height = g.height * CELL_PX;
    const ctx = c.getContext('2d');
    if (ctx === null) throw new Error('オフスクリーン Canvas を作れません');
    const img = ctx.createImageData(g.width, g.height);
    for (let y = 0; y < g.height; y++) {
      for (let x = 0; x < g.width; x++) {
        const i = g.index(x, y);
        const [r, gg, b] = FUEL_COLOR[g.fuelAt(i)];
        const shade = hillshade(g, x, y);
        const contour = isContour(g, x, y) ? 0.82 : 1;
        const k = shade * contour;
        img.data.set([clamp(r * k), clamp(gg * k), clamp(b * k), 255], i * 4);
      }
    }
    const tmp = document.createElement('canvas');
    tmp.width = g.width;
    tmp.height = g.height;
    const tctx = tmp.getContext('2d');
    if (tctx === null) throw new Error('一時 Canvas を作れません');
    tctx.putImageData(img, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(tmp, 0, 0, c.width, c.height);

    // 住宅
    ctx.fillStyle = '#7a3f1c';
    for (let i = 0; i < g.size; i++) {
      if (g.fuelAt(i) !== Fuel.House) continue;
      const { x, y } = g.xy(i);
      ctx.fillRect(x * CELL_PX + 1, y * CELL_PX + 1, CELL_PX - 2, CELL_PX - 2);
    }
    // 自宅
    const home = g.xy(this.map.playerHomeCell);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.strokeRect(home.x * CELL_PX, home.y * CELL_PX, CELL_PX, CELL_PX);
    // 避難先
    ctx.font = 'bold 12px sans-serif';
    for (const s of this.map.shelters) {
      const n = g.xy(this.map.roads.node(s.nodeId).cell);
      ctx.fillStyle = '#1f6feb';
      ctx.beginPath();
      ctx.arc(n.x * CELL_PX + CELL_PX / 2, n.y * CELL_PX + CELL_PX / 2, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.fillText('避', n.x * CELL_PX - 2, n.y * CELL_PX + 9);
      drawLabel(ctx, s.name, n.x * CELL_PX + 10, n.y * CELL_PX + 4, n.x > g.width * 0.6 ? 'right' : 'left');
    }
    drawLabel(ctx, '自宅', home.x * CELL_PX - 4, home.y * CELL_PX - 4, 'right');
    for (const p of this.map.outingPlaces) {
      if (p.id === 'port') continue;
      const n = g.xy(this.map.roads.node(p.nodeId).cell);
      drawLabel(ctx, p.name, n.x * CELL_PX + 6, n.y * CELL_PX + 14, 'left');
    }
    return c;
  }

  render(opts: RenderOptions): void {
    const ctx = this.ctx;
    const g = this.map.grid;
    ctx.drawImage(this.base, 0, 0);

    for (let i = 0; i < g.size; i++) {
      const s = opts.fire.stateAt(i);
      if (s === 0) continue;
      const { x, y } = g.xy(i);
      ctx.fillStyle = s === 1 ? (((x + y) & 1) === 0 ? '#ff5a1f' : '#ffb020') : s === 2 ? 'rgba(40,30,30,0.75)' : 'rgba(220,60,30,0.45)';
      ctx.fillRect(x * CELL_PX, y * CELL_PX, CELL_PX, CELL_PX);
    }

    if (opts.highlightCells !== undefined) {
      ctx.fillStyle = 'rgba(255,255,255,0.35)';
      for (const c of opts.highlightCells) {
        const { x, y } = g.xy(c);
        ctx.fillRect(x * CELL_PX, y * CELL_PX, CELL_PX, CELL_PX);
      }
    }

    if (opts.night) {
      ctx.fillStyle = 'rgba(10,20,60,0.45)';
      ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    }

    if (opts.track !== undefined && opts.track.length > 1) {
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 3;
      ctx.beginPath();
      opts.track.forEach((c, k) => {
        const { x, y } = g.xy(c);
        const px = x * CELL_PX + CELL_PX / 2;
        const py = y * CELL_PX + CELL_PX / 2;
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
    }

    const player = opts.markers.find((m) => m.kind === 'player');
    if (player !== undefined && opts.smokeBearing !== undefined && opts.smokeBearing !== null) {
      const { x, y } = g.xy(player.cell);
      const rad = (opts.smokeBearing * Math.PI) / 180;
      ctx.strokeStyle = 'rgba(90,90,90,0.8)';
      ctx.setLineDash([6, 6]);
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(x * CELL_PX + 4, y * CELL_PX + 4);
      ctx.lineTo(x * CELL_PX + 4 + Math.sin(rad) * 140, y * CELL_PX + 4 - Math.cos(rad) * 140);
      ctx.stroke();
      ctx.setLineDash([]);
      drawLabel(ctx, '煙', x * CELL_PX + Math.sin(rad) * 150, y * CELL_PX - Math.cos(rad) * 150, 'left');
    }

    for (const m of opts.markers) {
      const { x, y } = g.xy(m.cell);
      const px = x * CELL_PX + CELL_PX / 2;
      const py = y * CELL_PX + CELL_PX / 2;
      if (m.kind === 'dead') {
        ctx.strokeStyle = '#111';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(px - 4, py - 4);
        ctx.lineTo(px + 4, py + 4);
        ctx.moveTo(px + 4, py - 4);
        ctx.lineTo(px - 4, py + 4);
        ctx.stroke();
        continue;
      }
      ctx.fillStyle = m.kind === 'player' ? '#e11d48' : m.kind === 'companion' ? '#f59e0b' : '#facc15';
      ctx.strokeStyle = '#111';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(px, py, m.kind === 'player' ? 6 : 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }
}

/** 延焼履歴を描画レイヤとして使う（振り返り用） */
export function historyLayer(h: FireHistory, minute: number): FireLayer {
  return {
    stateAt: (cell) => {
      const s = stateFromHistory(h, cell, minute);
      return s === CellState.Burning ? 1 : s === CellState.Burned ? 2 : 0;
    },
  };
}

function hillshade(g: TerrainGrid, x: number, y: number): number {
  const e = (xx: number, yy: number): number => g.elevationAt(g.index(Math.min(g.width - 1, Math.max(0, xx)), Math.min(g.height - 1, Math.max(0, yy))));
  const d = e(x - 1, y - 1) - e(x + 1, y + 1);
  return Math.min(1.25, Math.max(0.65, 1 + d / 60));
}

function isContour(g: TerrainGrid, x: number, y: number): boolean {
  if (x + 1 >= g.width || y + 1 >= g.height) return false;
  const band = (i: number): number => Math.floor(g.elevationAt(i) / 25);
  const i = g.index(x, y);
  return band(i) !== band(g.index(x + 1, y)) || band(i) !== band(g.index(x, y + 1));
}

function clamp(v: number): number {
  return Math.max(0, Math.min(255, Math.round(v)));
}

function drawLabel(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, align: 'left' | 'right'): void {
  ctx.font = 'bold 12px sans-serif';
  const w = ctx.measureText(text).width;
  const lx = align === 'right' ? x - w - 6 : x;
  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  ctx.fillRect(lx - 2, y - 11, w + 6, 15);
  ctx.fillStyle = '#111';
  ctx.fillText(text, lx + 1, y);
}
