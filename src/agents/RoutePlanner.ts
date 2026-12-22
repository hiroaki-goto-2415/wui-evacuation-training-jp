import { assertDefined } from '../core/errors';
import type { TerrainGrid } from '../world/Grid';
import type { GraphRoute, RoadNetwork } from '../world/RoadNetwork';
import { pathLength } from '../world/RoadNetwork';
import type { PlannedPath } from './Movement';

export interface Anchor {
  readonly nodeId: string;
  /** 現在位置からアンカーノードまでのマス列（現在位置・ノードを含む） */
  readonly prefix: readonly number[];
}

export interface RouteOption {
  readonly destinationNode: string;
  readonly labels: readonly string[];
  readonly path: PlannedPath;
  /** 道路ではない山道を含む（徒歩のみ） */
  readonly usesTrail: boolean;
}

/** 現在位置から目的ノードへの候補経路（最短＋代替）を列挙する */
export class RoutePlanner {
  private readonly grid: TerrainGrid;
  private readonly roads: RoadNetwork;

  constructor(grid: TerrainGrid, roads: RoadNetwork) {
    this.grid = grid;
    this.roads = roads;
  }

  /** 最短経路と、ラベル（通る道）が異なる代替経路を最大 maxVariants 本 */
  options(anchors: readonly Anchor[], destination: string, maxVariants = 2, avoid: ReadonlySet<string> = new Set()): RouteOption[] {
    const found: RouteOption[] = [];
    const tryAdd = (opt: RouteOption | null): void => {
      if (opt === null) return;
      const key = opt.labels.join('>');
      if (found.some((f) => f.labels.join('>') === key)) return;
      found.push(opt);
    };
    const best = this.bestFromAnchors(anchors, destination, avoid);
    tryAdd(best);
    if (best !== null && maxVariants > 1) {
      const route = best.route;
      const alts: RouteOption[] = [];
      for (const e of route.edges) {
        const alt = this.bestFromAnchors(anchors, destination, new Set([...avoid, e]));
        if (alt !== null && alt.path.length <= best.path.length * 1.6) alts.push(alt);
      }
      alts.sort((a, b) => a.path.length - b.path.length);
      for (const a of alts) {
        if (found.length >= maxVariants) break;
        tryAdd(a);
      }
    }
    return found;
  }

  private bestFromAnchors(anchors: readonly Anchor[], destination: string, avoid: ReadonlySet<string>): (RouteOption & { route: GraphRoute }) | null {
    let best: (RouteOption & { route: GraphRoute }) | null = null;
    for (const a of anchors) {
      const route = this.roads.shortestRoute(a.nodeId, destination, avoid);
      if (route === null) continue;
      const opt = this.compose(a, route);
      if (best === null || opt.path.length < best.path.length) best = { ...opt, route };
    }
    return best;
  }

  private compose(anchor: Anchor, route: GraphRoute): RouteOption {
    const routeCells = this.roads.routeCells(route);
    const cells: number[] = [...anchor.prefix];
    if (cells.length === 0) cells.push(assertDefined(routeCells[0], 'route start'));
    const nodeMarks: { index: number; nodeId: string }[] = [];
    // 接続点（アンカーノード）
    nodeMarks.push({ index: cells.length - 1, nodeId: anchor.nodeId });
    for (let k = 1; k < routeCells.length; k++) cells.push(assertDefined(routeCells[k], 'route cell'));
    // 経路上の各ノード位置を記録
    for (const nid of route.nodes.slice(1)) {
      const nodeCell = this.roads.node(nid).cell;
      const idx = cells.lastIndexOf(nodeCell);
      if (idx >= 0) nodeMarks.push({ index: idx, nodeId: nid });
    }
    nodeMarks.sort((p, q) => p.index - q.index);
    return {
      destinationNode: assertDefined(route.nodes[route.nodes.length - 1], 'destination'),
      labels: this.roads.routeLabels(route),
      path: { cells, nodeMarks, length: pathLength(this.grid, cells) },
      usesTrail: route.edges.some((e) => this.roads.edge(e).trail),
    };
  }

  /** ノードに立っているときのアンカー */
  static atNode(roads: RoadNetwork, nodeId: string): Anchor[] {
    return [{ nodeId, prefix: [roads.node(nodeId).cell] }];
  }
}
