import { CellState, type FireModel } from '../fire/FireModel';
import type { WindState } from '../fire/Wind';
import { EYE_HEIGHT_M, SMOKE_MIN_CELLS, flameHeightAt } from '../perception/Visibility';
import { CELL_SIZE_M, Fuel, type TerrainGrid } from '../world/Grid';
import { FUEL_COLOR } from './MapRenderer';
import type { CrewSighting, Mover } from '../game/Simulation';

type Rgb = readonly [number, number, number];

/** 画面の内部解像度（CSS で拡大表示） */
const VIEW_W = 640;
const VIEW_H = 320;
const FOV_DEG = 90;
const HORIZON = Math.round(VIEW_H * 0.56);
const MAX_DIST = 110;
/** 煙の奥行き遮蔽のためのスナップショット距離 [マス] */
const DEPTH_STEPS = [2, 4, 8, 12, 16, 24, 32, 48, 64, 90] as const;

const SKY_DAY: Rgb = [176, 200, 222];
const SKY_NIGHT: Rgb = [14, 18, 34];
const BURNED: Rgb = [42, 36, 32];

export interface ViewState {
  readonly grid: TerrainGrid;
  readonly fire: FireModel;
  readonly wind: WindState;
  /** 視点のマス */
  readonly observer: number;
  /** 移動中の補間位置（マス座標、小数）。省略時はマスの中心 */
  readonly observerXY?: { readonly x: number; readonly y: number };
  /** 視線方位 [度]（北 0、時計回り） */
  readonly headingDeg: number;
  readonly night: boolean;
  readonly asleep: boolean;
  /** 見えている避難中の住民（車・歩く人） */
  readonly movers: readonly Mover[];
  /** 見えている消防（消防車・隊員・ヘリ） */
  readonly crews: readonly CrewSighting[];
  /** 経過時間（夜の赤色灯の点滅用） */
  readonly minute: number;
}

const MOVER_COLORS = ['#c0392b', '#ecf0f1', '#2c3e50', '#95a5a6', '#2e86c1', '#d4ac0d'] as const;

/**
 * 一人称ビュー（Voxel Space 方式の列レイキャスト）。
 * 地形の標高＋樹冠・家屋の高さで遮蔽し、炎の高さは見通し判定と同じ成長則を使う（D-014）。
 */
export class FirstPersonView {
  private readonly ctx: CanvasRenderingContext2D;
  private readonly img: ImageData;
  private readonly ybuf = new Int16Array(VIEW_W);
  /** depthY[k * VIEW_W + x]: DEPTH_STEPS[k] より手前の地形が覆う最上端の y */
  private readonly depthY = new Int16Array(DEPTH_STEPS.length * VIEW_W);

  constructor(canvas: HTMLCanvasElement) {
    canvas.width = VIEW_W;
    canvas.height = VIEW_H;
    const ctx = canvas.getContext('2d');
    if (ctx === null) throw new Error('一人称ビュー: Canvas 2D コンテキストを取得できません');
    this.ctx = ctx;
    this.img = ctx.createImageData(VIEW_W, VIEW_H);
  }

  render(s: ViewState): void {
    if (s.asleep) {
      this.renderAsleep();
      return;
    }
    const g = s.grid;
    const o = g.xy(s.observer);
    const ox = s.observerXY?.x ?? o.x + 0.5;
    const oy = s.observerXY?.y ?? o.y + 0.5;
    const eye = g.elevationAt(s.observer) + EYE_HEIGHT_M;
    const sky = s.night ? SKY_NIGHT : SKY_DAY;
    const focal = VIEW_W / 2 / Math.tan((FOV_DEG * Math.PI) / 360);
    const data = this.img.data;
    const flameCache = new Map<number, number>();
    const flameOf = (c: number): number => {
      let f = flameCache.get(c);
      if (f === undefined) {
        f = flameHeightAt(s.fire, c);
        flameCache.set(c, f);
      }
      return f;
    };
    const glowBearing = s.night ? this.glowBearing(s) : null;

    // 空
    for (let x = 0; x < VIEW_W; x++) {
      const ang = s.headingDeg + ((x / VIEW_W) - 0.5) * FOV_DEG;
      const glow = glowBearing === null ? 0 : Math.max(0, Math.cos(((ang - glowBearing) * Math.PI) / 180)) ** 4;
      for (let y = 0; y < VIEW_H; y++) {
        const up = 1 - y / HORIZON;
        const k = s.night ? 1 : 0.85 + 0.15 * Math.max(0, up);
        const r = sky[0] * k + glow * 120 * Math.max(0, 1 - Math.abs(y - HORIZON) / HORIZON);
        const gg = sky[1] * k + glow * 30 * Math.max(0, 1 - Math.abs(y - HORIZON) / HORIZON);
        const b = sky[2] * k;
        put(data, x, y, r, gg, b);
      }
      this.ybuf[x] = VIEW_H;
    }
    this.depthY.fill(VIEW_H);

    // 地形（手前から奥へ、y バッファで描画）
    for (let x = 0; x < VIEW_W; x++) {
      const ang = ((s.headingDeg + ((x / VIEW_W) - 0.5) * FOV_DEG) * Math.PI) / 180;
      const dirX = Math.sin(ang);
      const dirY = -Math.cos(ang);
      // 視野の端での歪み補正
      const corr = Math.cos(((x / VIEW_W) - 0.5) * FOV_DEG * (Math.PI / 180));
      let d = 0.4;
      let depthIdx = 0;
      while (d < MAX_DIST) {
        while (depthIdx < DEPTH_STEPS.length && d >= (DEPTH_STEPS[depthIdx] ?? Infinity)) {
          this.depthY[depthIdx * VIEW_W + x] = this.ybuf[x] ?? VIEW_H;
          depthIdx++;
        }
        const cx = Math.floor(ox + dirX * d);
        const cy = Math.floor(oy + dirY * d);
        if (!g.inBounds(cx, cy)) break;
        const c = g.index(cx, cy);
        const near = d < 1.5;
        const ground = g.elevationAt(c);
        const state = s.fire.stateAt(c);
        const fuel = g.fuelAt(c);
        let topH = ground + (near ? 0 : g.props(c).occlusionM);
        let flameTop = -Infinity;
        let base: Rgb = FUEL_COLOR[fuel];
        if (state === CellState.Burned) {
          base = BURNED;
          topH = ground + (fuel === Fuel.House ? 2 : 0.5);
        } else if (state === CellState.Burning) {
          const f = flameOf(c);
          // 樹冠より低い地表火は見えない（見通し判定と同じ扱い）
          if (f > topH - ground) {
            flameTop = ground + f;
            topH = flameTop;
            base = [120, 70, 40];
          }
        }
        const distM = d * CELL_SIZE_M * corr;
        const yTop = Math.round(HORIZON - ((topH - eye) / distM) * focal);
        const yb = this.ybuf[x] ?? VIEW_H;
        if (yTop < yb) {
          const fog = Math.min(1, (d / MAX_DIST) ** 1.3 * (s.night ? 0.6 : 1));
          const shade = this.shade(g, cx, cy, s.night);
          const yFlame = flameTop === -Infinity ? VIEW_H : Math.round(HORIZON - ((flameTop - eye) / distM) * focal);
          const yCanopy = flameTop === -Infinity ? VIEW_H : Math.round(HORIZON - ((ground + g.props(c).occlusionM - eye) / distM) * focal);
          for (let y = Math.max(0, yTop); y < yb; y++) {
            let r: number;
            let gg: number;
            let b: number;
            if (flameTop !== -Infinity && y >= yFlame && y < yCanopy) {
              // 炎（上ほど黄色）
              const t = (y - yFlame) / Math.max(1, yCanopy - yFlame);
              r = 255;
              gg = 200 - 130 * t;
              b = 60 - 40 * t;
            } else {
              r = base[0] * shade;
              gg = base[1] * shade;
              b = base[2] * shade;
              if (flameTop !== -Infinity) {
                r = Math.min(255, r + 90);
                gg = Math.min(255, gg + 30);
              }
              r = r + (sky[0] - r) * fog;
              gg = gg + (sky[1] - gg) * fog;
              b = b + (sky[2] - b) * fog;
            }
            put(data, x, y, r, gg, b);
          }
          this.ybuf[x] = Math.max(0, yTop);
        }
        d += 0.12 + d * 0.012;
      }
      for (; depthIdx < DEPTH_STEPS.length; depthIdx++) this.depthY[depthIdx * VIEW_W + x] = this.ybuf[x] ?? VIEW_H;
    }
    this.ctx.putImageData(this.img, 0, 0);
    this.drawMovers(s, ox, oy, eye, focal);
    this.drawCrews(s, ox, oy, eye, focal, false);
    this.drawSmoke(s, ox, oy, eye, focal);
    // ヘリは煙の上を飛ぶ
    this.drawCrews(s, ox, oy, eye, focal, true);
    this.drawHaze(s);
    this.drawCompass(s.headingDeg, s.night);
  }

  /** 地形の陰影（北西からの光）。夜は暗く */
  private shade(g: TerrainGrid, x: number, y: number, night: boolean): number {
    const e = (xx: number, yy: number): number => g.elevationAt(g.index(Math.min(g.width - 1, Math.max(0, xx)), Math.min(g.height - 1, Math.max(0, yy))));
    const sx = e(x + 1, y) - e(x - 1, y);
    const sy = e(x, y + 1) - e(x, y - 1);
    const k = Math.max(0.55, Math.min(1.25, 1 - (sx + sy) * 0.012));
    return night ? k * 0.22 : k;
  }

  /** 夜空が赤く染まる方位（燃焼セルの重心） */
  private glowBearing(s: ViewState): number | null {
    const burning = s.fire.burningCells();
    if (burning.length < 40) return null;
    let sx = 0;
    let sy = 0;
    for (const c of burning) {
      const p = s.grid.xy(c);
      sx += p.x;
      sy += p.y;
    }
    const o = s.grid.xy(s.observer);
    const deg = (Math.atan2(sx / burning.length - o.x, -(sy / burning.length - o.y)) * 180) / Math.PI;
    return (deg + 360) % 360;
  }

  /** 煙柱: 燃焼セルから風下へ流れながら上昇する。手前の地形に隠れる */
  private drawSmoke(s: ViewState, ox: number, oy: number, eye: number, focal: number): void {
    const burning = s.fire.burningCells();
    if (burning.length < SMOKE_MIN_CELLS) return;
    const ctx = this.ctx;
    const stride = Math.max(1, Math.floor(burning.length / 60));
    const g = s.grid;
    const color = s.night ? '70, 40, 30' : '115, 105, 95';
    for (let i = 0; i < burning.length; i += stride) {
      const c = burning[i];
      if (c === undefined) continue;
      const p = g.xy(c);
      const ground = g.elevationAt(c);
      for (let k = 0; k < 9; k++) {
        const px = p.x + 0.5 + s.wind.dx * k * 1.6;
        const py = p.y + 0.5 + s.wind.dy * k * 1.6;
        const h = ground + 25 + k * 28;
        const dx = px - ox;
        const dy = py - oy;
        const dist = Math.hypot(dx, dy);
        if (dist < 1) continue;
        let rel = (Math.atan2(dx, -dy) * 180) / Math.PI - s.headingDeg;
        rel = ((rel + 540) % 360) - 180;
        if (Math.abs(rel) > FOV_DEG / 2 + 10) continue;
        const sxp = (rel / FOV_DEG + 0.5) * VIEW_W;
        const distM = dist * CELL_SIZE_M * Math.cos((rel * Math.PI) / 180);
        const syp = HORIZON - ((h - eye) / distM) * focal;
        const radius = Math.max(2, ((18 + k * 10) / distM) * focal);
        const depthIdx = depthIndex(dist);
        const alpha = Math.min(0.35, 0.12 + burning.length / 900);
        // 列ごとに、手前の地形より上の部分だけ描く
        const x0 = Math.max(0, Math.floor(sxp - radius));
        const x1 = Math.min(VIEW_W - 1, Math.ceil(sxp + radius));
        for (let x = x0; x <= x1; x += 2) {
          const occl = depthIdx < 0 ? VIEW_H : (this.depthY[depthIdx * VIEW_W + x] ?? VIEW_H);
          const half = Math.sqrt(Math.max(0, radius * radius - (x - sxp) ** 2));
          const top = syp - half;
          const bottom = Math.min(syp + half, occl);
          if (bottom <= top) continue;
          ctx.fillStyle = `rgba(${color}, ${alpha})`;
          ctx.fillRect(x, top, 2, bottom - top);
        }
      }
    }
  }

  /** 避難中の車・歩く人。手前の地形に隠れる。夜の車はヘッドライトで見える（D-017） */
  private drawMovers(s: ViewState, ox: number, oy: number, eye: number, focal: number): void {
    const g = s.grid;
    const ctx = this.ctx;
    const items = s.movers
      .map((m) => {
        const p = g.xy(m.cell);
        const dx = p.x + 0.5 - ox;
        const dy = p.y + 0.5 - oy;
        return { m, dx, dy, dist: Math.hypot(dx, dy), ground: g.elevationAt(m.cell) };
      })
      .filter((it) => it.dist >= 0.6)
      .sort((a, b) => b.dist - a.dist); // 奥から描く
    for (const it of items) {
      let rel = (Math.atan2(it.dx, -it.dy) * 180) / Math.PI - s.headingDeg;
      rel = ((rel + 540) % 360) - 180;
      if (Math.abs(rel) > FOV_DEG / 2) continue;
      const car = it.m.vehicle === 'car';
      const distM = it.dist * CELL_SIZE_M * Math.cos((rel * Math.PI) / 180);
      const hM = car ? 1.5 : 1.7;
      const wM = car ? 3.2 : 0.6;
      const sx = (rel / FOV_DEG + 0.5) * VIEW_W;
      const yBottom = HORIZON - ((it.ground - eye) / distM) * focal;
      const yTop = HORIZON - ((it.ground + hM - eye) / distM) * focal;
      const half = Math.max(1, ((wM / distM) * focal) / 2);
      const di = depthIndex(it.dist);
      const col = Math.min(VIEW_W - 1, Math.max(0, Math.round(sx)));
      const occl = di < 0 ? VIEW_H : (this.depthY[di * VIEW_W + col] ?? VIEW_H);
      const bottom = Math.min(yBottom, occl);
      const top = Math.min(yTop, bottom - 2);
      if (bottom <= top || yTop >= occl) continue;
      const h = bottom - top;
      if (car) {
        ctx.fillStyle = s.night ? '#15151a' : (MOVER_COLORS[it.m.id % MOVER_COLORS.length] ?? '#888888');
        ctx.fillRect(sx - half, top, half * 2, h);
        if (s.night) {
          // ヘッドライト・テールランプ
          const r = Math.max(1.5, half * 0.25);
          ctx.fillStyle = 'rgba(255, 240, 170, 0.95)';
          ctx.fillRect(sx - half, bottom - h * 0.55, r * 2, r);
          ctx.fillStyle = 'rgba(255, 60, 40, 0.9)';
          ctx.fillRect(sx + half - r * 2, bottom - h * 0.55, r * 2, r);
        } else {
          ctx.fillStyle = 'rgba(40, 50, 60, 0.75)';
          ctx.fillRect(sx - half * 0.7, top, half * 1.4, h * 0.4);
        }
      } else {
        ctx.fillStyle = s.night ? '#0c0c10' : '#2f2f36';
        ctx.fillRect(sx - half, top + h * 0.18, half * 2, h * 0.82);
        ctx.beginPath();
        ctx.arc(sx, top + h * 0.09, Math.max(1, half * 0.8), 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  /** 地面上の物体を画面に投影する（手前の地形による遮蔽つき）。見えなければ null */
  private project(s: ViewState, ox: number, oy: number, eye: number, focal: number, cell: number, heightM: number, widthM: number, liftM: number): { sx: number; top: number; bottom: number; half: number } | null {
    const g = s.grid;
    const p = g.xy(cell);
    const dx = p.x + 0.5 - ox;
    const dy = p.y + 0.5 - oy;
    const dist = Math.hypot(dx, dy);
    if (dist < 0.6) return null;
    let rel = (Math.atan2(dx, -dy) * 180) / Math.PI - s.headingDeg;
    rel = ((rel + 540) % 360) - 180;
    if (Math.abs(rel) > FOV_DEG / 2) return null;
    const distM = dist * CELL_SIZE_M * Math.cos((rel * Math.PI) / 180);
    const ground = g.elevationAt(cell) + liftM;
    const sx = (rel / FOV_DEG + 0.5) * VIEW_W;
    const yBottom = HORIZON - ((ground - eye) / distM) * focal;
    const yTop = HORIZON - ((ground + heightM - eye) / distM) * focal;
    // 遠くても見分けられるよう最低限の大きさで描く
    const half = Math.max(2, ((widthM / distM) * focal) / 2);
    const di = depthIndex(dist);
    const col = Math.min(VIEW_W - 1, Math.max(0, Math.round(sx)));
    const occl = di < 0 ? VIEW_H : (this.depthY[di * VIEW_W + col] ?? VIEW_H);
    const bottom = Math.min(yBottom, occl);
    const top = Math.min(yTop, bottom - 2);
    if (bottom <= top || yTop >= occl) return null;
    return { sx, top, bottom, half };
  }

  /** 消防車・隊員・ヘリ（D-018）。地図には出ないため、景色で見つけるしかない */
  private drawCrews(s: ViewState, ox: number, oy: number, eye: number, focal: number, air: boolean): void {
    const ctx = this.ctx;
    const blink = s.minute % 2 === 0;
    for (const c of s.crews) {
      if ((c.kind === 'heli') !== air) continue;
      if (c.kind === 'heli') {
        const r = this.project(s, ox, oy, eye, focal, c.cell, 4, 12, 150);
        if (r === null) continue;
        const h = r.bottom - r.top;
        ctx.fillStyle = s.night ? '#101014' : '#e8e8e8';
        ctx.fillRect(r.sx - r.half * 0.6, r.top + h * 0.3, r.half * 1.2, h * 0.6);
        ctx.fillStyle = s.night ? '#101014' : '#c0392b';
        ctx.fillRect(r.sx + r.half * 0.5, r.top + h * 0.45, r.half * 0.6, h * 0.2);
        ctx.fillStyle = '#333';
        ctx.fillRect(r.sx - r.half, r.top + h * 0.15, r.half * 2, Math.max(1, h * 0.08));
        continue;
      }
      if (c.kind === 'crew') {
        const r = this.project(s, ox, oy, eye, focal, c.cell, 1.8, 0.7, 0);
        if (r === null) continue;
        ctx.fillStyle = s.night ? '#1b1b22' : '#1f3a5f';
        ctx.fillRect(r.sx - r.half, r.top, r.half * 2, r.bottom - r.top);
        ctx.fillStyle = '#f5c400';
        ctx.fillRect(r.sx - r.half, r.top + (r.bottom - r.top) * 0.45, r.half * 2, Math.max(1, (r.bottom - r.top) * 0.08));
        continue;
      }
      const r = this.project(s, ox, oy, eye, focal, c.cell, 2.8, 6.5, 0);
      if (r === null) continue;
      const h = r.bottom - r.top;
      ctx.fillStyle = s.night ? '#3a0d0d' : '#c0171d';
      ctx.fillRect(r.sx - r.half, r.top, r.half * 2, h);
      ctx.fillStyle = s.night ? 'rgba(200,200,200,0.4)' : '#f2f2f2';
      ctx.fillRect(r.sx - r.half, r.top + h * 0.55, r.half * 2, Math.max(1, h * 0.1));
      // 赤色灯（夜は点滅して遠くからも分かる）
      ctx.fillStyle = s.night ? (blink ? '#ff2a2a' : '#6a0a0a') : '#ff4040';
      const lamp = Math.max(1.5, r.half * 0.25);
      ctx.fillRect(r.sx - lamp, r.top - lamp, lamp * 2, lamp);
      // 放水
      ctx.strokeStyle = s.night ? 'rgba(180,200,230,0.35)' : 'rgba(230,240,255,0.8)';
      ctx.lineWidth = Math.max(1, r.half * 0.08);
      ctx.beginPath();
      ctx.moveTo(r.sx + r.half * 0.6, r.top);
      ctx.quadraticCurveTo(r.sx + r.half * 1.6, r.top - h * 1.4, r.sx + r.half * 2.6, r.top + h * 0.3);
      ctx.stroke();
    }
  }

  /** 炎のすぐ近くでは煙で視界がかすむ */
  private drawHaze(s: ViewState): void {
    const g = s.grid;
    const o = g.xy(s.observer);
    let nearest = Infinity;
    for (const c of s.fire.burningCells()) {
      const p = g.xy(c);
      nearest = Math.min(nearest, Math.hypot(p.x - o.x, p.y - o.y));
    }
    if (nearest > 8) return;
    const a = Math.min(0.6, (8 - nearest) / 10);
    this.ctx.fillStyle = s.night ? `rgba(60, 20, 10, ${a})` : `rgba(120, 110, 100, ${a})`;
    this.ctx.fillRect(0, 0, VIEW_W, VIEW_H);
  }

  private drawCompass(heading: number, night: boolean): void {
    const ctx = this.ctx;
    const names = ['北', '北東', '東', '南東', '南', '南西', '西', '北西'];
    ctx.font = '13px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = night ? 'rgba(255,255,255,0.75)' : 'rgba(20,20,20,0.75)';
    names.forEach((n, i) => {
      let rel = i * 45 - heading;
      rel = ((rel + 540) % 360) - 180;
      if (Math.abs(rel) > FOV_DEG / 2 - 6) return;
      ctx.fillText(n, (rel / FOV_DEG + 0.5) * VIEW_W, 16);
    });
  }

  private renderAsleep(): void {
    const ctx = this.ctx;
    ctx.fillStyle = '#05060a';
    ctx.fillRect(0, 0, VIEW_W, VIEW_H);
    ctx.fillStyle = 'rgba(255,255,255,0.6)';
    ctx.font = '14px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('眠っています…', VIEW_W / 2, VIEW_H / 2);
  }
}

function put(data: Uint8ClampedArray, x: number, y: number, r: number, g: number, b: number): void {
  const i = (y * VIEW_W + x) * 4;
  data[i] = r;
  data[i + 1] = g;
  data[i + 2] = b;
  data[i + 3] = 255;
}

function depthIndex(dist: number): number {
  let idx = -1;
  for (let k = 0; k < DEPTH_STEPS.length; k++) if ((DEPTH_STEPS[k] ?? Infinity) <= dist) idx = k;
  return idx;
}
