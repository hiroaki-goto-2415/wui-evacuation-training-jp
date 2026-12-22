import { SimulationError, assertDefined } from '../core/errors';
import { lineCells, type TerrainGrid } from './Grid';

export interface RoadNode {
  readonly id: string;
  readonly name: string;
  readonly cell: number;
}

export interface RoadEdge {
  readonly id: string;
  readonly a: string;
  readonly b: string;
  /** 経路名（「海沿いの県道（北）」など）。選択肢ラベルに使う */
  readonly label: string;
  /** a→b の順のマス列（端点含む） */
  readonly cells: readonly number[];
  /** 長さ [マス] */
  readonly length: number;
  /** 山道（住民は普段使わない） */
  readonly trail: boolean;
}

export interface GraphRoute {
  readonly nodes: readonly string[];
  readonly edges: readonly string[];
  readonly length: number;
}

export interface EdgeSpec {
  readonly a: string;
  readonly b: string;
  readonly label: string;
  readonly trail?: boolean;
  /** 途中の屈曲点（マス座標） */
  readonly via?: readonly (readonly [number, number])[];
}

/** 道路網（無向グラフ）。経路探索は Dijkstra。 */
export class RoadNetwork {
  private readonly nodes = new Map<string, RoadNode>();
  private readonly edges = new Map<string, RoadEdge>();
  private readonly adjacency = new Map<string, string[]>();
  private readonly grid: TerrainGrid;

  constructor(grid: TerrainGrid) {
    this.grid = grid;
  }

  addNode(id: string, name: string, x: number, y: number): void {
    if (this.nodes.has(id)) throw new SimulationError(`道路ノード ${id} が重複しています`);
    if (!this.grid.inBounds(x, y)) throw new SimulationError(`道路ノード ${id} が地図外です (${x},${y})`);
    this.nodes.set(id, { id, name, cell: this.grid.index(x, y) });
    this.adjacency.set(id, []);
  }

  addEdge(spec: EdgeSpec): void {
    const a = this.node(spec.a);
    const b = this.node(spec.b);
    const points: (readonly [number, number])[] = [];
    const pa = this.grid.xy(a.cell);
    const pb = this.grid.xy(b.cell);
    points.push([pa.x, pa.y]);
    for (const v of spec.via ?? []) points.push(v);
    points.push([pb.x, pb.y]);
    const cells: number[] = [];
    for (let i = 0; i + 1 < points.length; i++) {
      const p = assertDefined(points[i], 'edge point');
      const q = assertDefined(points[i + 1], 'edge point');
      const seg = lineCells(p[0], p[1], q[0], q[1]);
      for (let k = i === 0 ? 0 : 1; k < seg.length; k++) {
        const c = assertDefined(seg[k], 'segment cell');
        cells.push(this.grid.index(c.x, c.y));
      }
    }
    const id = `${spec.a}-${spec.b}`;
    const edge: RoadEdge = { id, a: spec.a, b: spec.b, label: spec.label, cells, length: pathLength(this.grid, cells), trail: spec.trail ?? false };
    this.edges.set(id, edge);
    assertDefined(this.adjacency.get(spec.a), `adjacency ${spec.a}`).push(id);
    assertDefined(this.adjacency.get(spec.b), `adjacency ${spec.b}`).push(id);
  }

  node(id: string): RoadNode {
    return assertDefined(this.nodes.get(id), `道路ノード ${id}`);
  }

  edge(id: string): RoadEdge {
    return assertDefined(this.edges.get(id), `道路エッジ ${id}`);
  }

  allNodes(): readonly RoadNode[] {
    return [...this.nodes.values()];
  }

  allEdges(): readonly RoadEdge[] {
    return [...this.edges.values()];
  }

  /** マスが属する道路エッジ（ノード上は最初に登録されたもの）。渋滞の集計に使う */
  edgeAtCell(cell: number): string | null {
    if (this.cellEdge === null) {
      this.cellEdge = new Map();
      for (const e of this.edges.values()) for (const c of e.cells) if (!this.cellEdge.has(c)) this.cellEdge.set(c, e.id);
    }
    return this.cellEdge.get(cell) ?? null;
  }

  private cellEdge: Map<number, string> | null = null;

  /** 指定ノードから最も近いノード */
  nearestNode(cell: number, candidates?: readonly string[]): RoadNode {
    let best: RoadNode | undefined;
    let bestD = Infinity;
    const pool = candidates ? candidates.map((id) => this.node(id)) : this.allNodes();
    for (const n of pool) {
      const d = this.grid.distance(cell, n.cell);
      if (d < bestD) {
        bestD = d;
        best = n;
      }
    }
    return assertDefined(best, '最寄りの道路ノード');
  }

  shortestRoute(from: string, to: string, avoidEdges: ReadonlySet<string> = new Set()): GraphRoute | null {
    const dist = new Map<string, number>([[from, 0]]);
    const prev = new Map<string, { node: string; edge: string }>();
    const open = new Set<string>([from]);
    const closed = new Set<string>();
    while (open.size > 0) {
      let cur: string | undefined;
      let curD = Infinity;
      for (const n of open) {
        const d = dist.get(n) ?? Infinity;
        if (d < curD) {
          curD = d;
          cur = n;
        }
      }
      if (cur === undefined) break;
      open.delete(cur);
      closed.add(cur);
      if (cur === to) break;
      for (const eid of this.adjacency.get(cur) ?? []) {
        if (avoidEdges.has(eid)) continue;
        const e = this.edge(eid);
        const other = e.a === cur ? e.b : e.a;
        if (closed.has(other)) continue;
        const nd = curD + e.length;
        if (nd < (dist.get(other) ?? Infinity)) {
          dist.set(other, nd);
          prev.set(other, { node: cur, edge: eid });
          open.add(other);
        }
      }
    }
    if (!dist.has(to) || !closed.has(to)) return null;
    const nodes: string[] = [to];
    const edges: string[] = [];
    let cur = to;
    while (cur !== from) {
      const p = assertDefined(prev.get(cur), `経路復元 ${cur}`);
      edges.unshift(p.edge);
      nodes.unshift(p.node);
      cur = p.node;
    }
    return { nodes, edges, length: assertDefined(dist.get(to), 'route length') };
  }

  /** ノード列に沿ったマス列（連続、重複なし） */
  routeCells(route: GraphRoute): number[] {
    const cells: number[] = [];
    for (let i = 0; i < route.edges.length; i++) {
      const e = this.edge(assertDefined(route.edges[i], 'route edge'));
      const fromNode = assertDefined(route.nodes[i], 'route node');
      const seq = e.a === fromNode ? e.cells : [...e.cells].reverse();
      for (let k = cells.length === 0 ? 0 : 1; k < seq.length; k++) {
        cells.push(assertDefined(seq[k], 'edge cell'));
      }
    }
    if (cells.length === 0) {
      cells.push(this.node(assertDefined(route.nodes[0], 'route start')).cell);
    }
    return cells;
  }

  /** 経路が通る道路名（重複除去、順序保持） */
  routeLabels(route: GraphRoute): string[] {
    const labels: string[] = [];
    for (const eid of route.edges) {
      const l = this.edge(eid).label;
      if (!labels.includes(l)) labels.push(l);
    }
    return labels;
  }
}

/** マス列の長さ [マス]（斜め移動は √2） */
export function pathLength(grid: TerrainGrid, cells: readonly number[]): number {
  let len = 0;
  for (let i = 0; i + 1 < cells.length; i++) {
    len += grid.distance(assertDefined(cells[i], 'cell'), assertDefined(cells[i + 1], 'cell'));
  }
  return len;
}
