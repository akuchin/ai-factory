export type Kind = 'agent' | 'person' | 'factory' | 'github';
export type Side = 'left' | 'right' | 'top' | 'bottom';
export type Port = `${string}.${Side}${'' | `+${number}` | `-${number}`}`;

export type DiagramNode = {
  row: number;
  col: number;
  kind: Kind;
  title: string;
  lines?: string[];
  tag?: string;
  stack?: boolean;
};

export type DiagramEdge = {
  from: Port;
  to: Port;
  style?: 'main' | 'person' | 'dashed';
  label?: string;
  channel?: number;
  around?: number;
};

export type Grid = {
  nodeWidth: number;
  nodeHeight: number;
  colStep: number;
  rowGap: number;
  top: number;
  marginRight: number;
};

export type Diagram = {
  grid?: Partial<Grid>;
  nodes: Record<string, DiagramNode>;
  frames?: { title: string; nodes: string[] }[];
  edges: DiagramEdge[];
  legend?: Partial<Record<Kind, string>>;
};

type Point = { x: number; y: number };
type Anchor = Point & { node: string; side: Side };

const DEFAULT_GRID: Grid = {
  nodeWidth: 128,
  nodeHeight: 60,
  colStep: 212,
  rowGap: 72,
  top: 1,
  marginRight: 0,
};

const LEGEND: Record<Kind, string> = {
  agent: 'Agent in a container',
  person: 'A person decides (HITL)',
  factory: 'Factory',
  github: 'GitHub',
};

const PADDING = 2;
const CORNER = 8;
const ARROW_LENGTH = 9;
const ARROW_HALF_WIDTH = 5;
const LINE_HEIGHT = 16;
const LABEL_CHAR = 6.6;

const isVertical = (side: Side) => side === 'top' || side === 'bottom';
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const middle = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

function toward(from: Point, to: Point, length: number): Point {
  const ratio = length / distance(from, to);
  return { x: from.x + (to.x - from.x) * ratio, y: from.y + (to.y - from.y) * ratio };
}

function route(from: Anchor, to: Anchor, { channel, around }: DiagramEdge, colGap: number, nodeWidth: number): Point[] {
  const viaY = (y: number) => [from, { x: from.x, y }, { x: to.x, y }, to];
  const viaX = (x: number) => [from, { x, y: from.y }, { x, y: to.y }, to];
  const center = middle(from, to);

  if (from.side === to.side) {
    const lift = channel ?? 20;
    switch (from.side) {
      case 'top':
        return viaY(Math.min(from.y, to.y) - lift);
      case 'bottom': {
        const low = Math.max(from.y, to.y) + lift;
        if (around === undefined) {
          return viaY(low);
        }
        const x = to.x - nodeWidth / 2 - around;
        const y = to.y + colGap / 4;
        return [from, { x: from.x, y: low }, { x, y: low }, { x, y }, { x: to.x, y }, to];
      }
      case 'left':
        return viaX(Math.min(from.x, to.x) - lift);
      case 'right':
        return viaX(Math.max(from.x, to.x) + lift);
    }
  }
  if (isVertical(from.side) && isVertical(to.side)) {
    return from.x === to.x ? [from, to] : viaY(center.y + (channel ?? 0));
  }
  if (!isVertical(from.side) && !isVertical(to.side)) {
    return from.y === to.y ? [from, to] : viaX(center.x + (channel ?? 0));
  }
  if (isVertical(from.side)) {
    return [from, { x: from.x, y: to.y }, to];
  }
  if (channel === undefined) {
    return [from, { x: to.x, y: from.y }, to];
  }
  const x = from.x + (from.side === 'right' ? colGap / 2 : -colGap / 2);
  const y = to.y + (to.side === 'bottom' ? channel : -channel);
  return [from, { x, y: from.y }, { x, y }, { x: to.x, y }, to];
}

function roundedPath(points: Point[]): string {
  const at = (p: Point) => `${p.x} ${p.y}`;
  const corners = points.slice(1, -1).map((corner, i) => {
    const radius = (next: Point) => Math.min(CORNER, distance(corner, next) / 2);
    const start = toward(corner, points[i], radius(points[i]));
    const end = toward(corner, points[i + 2], radius(points[i + 2]));
    return `L${at(start)}Q${at(corner)} ${at(end)}`;
  });
  return `M${at(points[0])}${corners.join('')}L${at(points[points.length - 1])}`;
}

function arrow(points: Point[]) {
  const tip = points[points.length - 1];
  const base = toward(tip, points[points.length - 2], ARROW_LENGTH);
  const dx = ((tip.x - base.x) / ARROW_LENGTH) * ARROW_HALF_WIDTH;
  const dy = ((tip.y - base.y) / ARROW_LENGTH) * ARROW_HALF_WIDTH;
  return {
    path: roundedPath([...points.slice(0, -1), base]),
    head: `${tip.x},${tip.y} ${base.x - dy},${base.y + dx} ${base.x + dy},${base.y - dx}`,
  };
}

function placeLabel(text: string, points: Point[]) {
  const lines = text.split('\n');
  const width = Math.max(...lines.map((line) => line.length)) * LABEL_CHAR + 8;
  const height = 4 + lines.length * 16;
  const segments = points.slice(1).map((end, i) => ({ start: points[i], end, length: distance(points[i], end) }));
  const longest = segments.reduce((best, segment) => (segment.length > best.length ? segment : best));
  const { x, y } = middle(longest.start, longest.end);
  const hidesArrow = segments.length === 1 && longest.start.y === longest.end.y && longest.length < width + 44;
  const centerY = hidesArrow ? y - height / 2 - 6 : y;
  return {
    x: x - width / 2,
    y: centerY - height / 2,
    width,
    height,
    lines: lines.map((line, i) => ({ text: line, x, y: centerY + 4.5 + (i - (lines.length - 1) / 2) * 16 })),
  };
}

export function layoutDiagram(diagram: Diagram) {
  const grid = { ...DEFAULT_GRID, ...diagram.grid };
  const { nodeWidth, nodeHeight, colStep, rowGap } = grid;
  const entries = Object.entries(diagram.nodes);
  const cols = Math.max(...entries.map(([, node]) => node.col)) + 1;
  const width = PADDING * 2 + (cols - 1) * colStep + nodeWidth + grid.marginRight;

  const origin = (id: string): Point => {
    const node = diagram.nodes[id];
    if (!node) {
      throw new Error(`Diagram: unknown node "${id}"`);
    }
    return { x: PADDING + node.col * colStep, y: grid.top + node.row * (nodeHeight + rowGap) };
  };

  const anchor = (port: Port): Anchor => {
    const match = /^(.+)\.(left|right|top|bottom)([+-]\d+)?$/.exec(port);
    if (!match) {
      throw new Error(`Diagram: bad port "${port}"`);
    }
    const node = match[1];
    const side = match[2] as Side;
    const shift = Number(match[3] ?? 0);
    const { x, y } = origin(node);
    if (isVertical(side)) {
      return { node, side, x: x + nodeWidth / 2 + shift, y: side === 'top' ? y : y + nodeHeight };
    }
    return { node, side, x: side === 'left' ? x : x + nodeWidth, y: y + nodeHeight / 2 + shift };
  };

  const nodes = entries.map(([id, node]) => {
    const { x, y } = origin(id);
    const lines = [
      ...(node.lines ?? []).map((text) => ({ text, tag: false })),
      ...(node.tag ? [{ text: node.tag, tag: true }] : []),
    ];
    const titleY = y + nodeHeight / 2 + 5 - lines.length * 8;
    return {
      id,
      kind: node.kind,
      stack: node.stack ?? false,
      x,
      y,
      textX: x + nodeWidth / 2,
      title: node.title,
      titleY,
      lines: lines.map((line, i) => ({ ...line, y: titleY + 17 + i * LINE_HEIGHT })),
    };
  });

  const edges = diagram.edges.map((edge) => {
    const from = anchor(edge.from);
    const to = anchor(edge.to);
    const points = route(from, to, edge, colStep - nodeWidth, nodeWidth);
    return {
      key: `${edge.from} ${edge.to}`,
      from: from.node,
      to: to.node,
      style: edge.style ?? 'plain',
      points: points.map(({ x, y }) => ({ x, y })),
      bottom: Math.max(...points.map((point) => point.y)),
      ...arrow(points),
      label: edge.label ? placeLabel(edge.label, points) : undefined,
    };
  });

  const frames = (diagram.frames ?? []).map((frame) => {
    const corners = frame.nodes.map(origin);
    const x = Math.min(...corners.map((c) => c.x)) - 10;
    const y = Math.min(...corners.map((c) => c.y)) - 23;
    return {
      title: frame.title,
      x,
      y,
      width: Math.max(...corners.map((c) => c.x)) + nodeWidth + 10 - x,
      height: Math.max(...corners.map((c) => c.y)) + nodeHeight + 10 - y,
    };
  });

  const lowestNode = Math.max(...nodes.map((node) => node.y)) + nodeHeight;
  const lowestEdge = Math.max(
    ...edges.map((edge) => Math.max(edge.bottom, edge.label ? edge.label.y + edge.label.height : 0)),
  );
  const lowestFrame = Math.max(0, ...frames.map((frame) => frame.y + frame.height));
  const legend = (Object.keys(LEGEND) as Kind[])
    .filter((kind) => entries.some(([, node]) => node.kind === kind))
    .map((kind) => ({ kind, text: diagram.legend?.[kind] ?? LEGEND[kind] }));

  return { width, height: Math.max(lowestNode, lowestEdge, lowestFrame) + 2, grid, frames, nodes, edges, legend };
}
