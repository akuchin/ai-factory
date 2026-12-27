import { type Diagram, layoutDiagram } from './diagram-layout';

type Point = { x: number; y: number };
type Box = { left: number; top: number; right: number; bottom: number };

const TOLERANCE = 0.01;

const boxAround = (points: Point[]): Box => ({
  left: Math.min(...points.map((p) => p.x)),
  top: Math.min(...points.map((p) => p.y)),
  right: Math.max(...points.map((p) => p.x)),
  bottom: Math.max(...points.map((p) => p.y)),
});

const boxAt = (x: number, y: number, width: number, height: number): Box => ({
  left: x,
  top: y,
  right: x + width,
  bottom: y + height,
});

const sharedWidth = (a: Box, b: Box) => Math.min(a.right, b.right) - Math.max(a.left, b.left);
const sharedHeight = (a: Box, b: Box) => Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);

const isHorizontal = (segment: Box) => segment.right - segment.left > TOLERANCE;
const isVertical = (segment: Box) => segment.bottom - segment.top > TOLERANCE;

const covers = (a: Box, b: Box) => sharedWidth(a, b) > TOLERANCE && sharedHeight(a, b) > TOLERANCE;

function goesThrough(segment: Box, node: Box) {
  const inOrAlong = (shared: number) => shared >= -TOLERANCE;
  return (
    (isHorizontal(segment) && sharedWidth(segment, node) > TOLERANCE && inOrAlong(sharedHeight(segment, node))) ||
    (isVertical(segment) && sharedHeight(segment, node) > TOLERANCE && inOrAlong(sharedWidth(segment, node)))
  );
}

function crossesInside(segment: Box, box: Box) {
  const inside = (value: number, low: number, high: number) => value > low + TOLERANCE && value < high - TOLERANCE;
  return (
    (isHorizontal(segment) && sharedWidth(segment, box) > TOLERANCE && inside(segment.top, box.top, box.bottom)) ||
    (isVertical(segment) && sharedHeight(segment, box) > TOLERANCE && inside(segment.left, box.left, box.right))
  );
}

const shareLine = (a: Box, b: Box) =>
  (isHorizontal(a) && isHorizontal(b) && Math.abs(a.top - b.top) <= TOLERANCE && sharedWidth(a, b) > TOLERANCE) ||
  (isVertical(a) && isVertical(b) && Math.abs(a.left - b.left) <= TOLERANCE && sharedHeight(a, b) > TOLERANCE);

export function findOverlaps(name: string, diagram: Diagram): string[] {
  const layout = layoutDiagram(diagram);
  const { nodeWidth, nodeHeight } = layout.grid;
  const drawing = boxAt(0, 0, layout.width, layout.height);
  const nodes = layout.nodes.map((node) => ({ id: node.id, box: boxAt(node.x, node.y, nodeWidth, nodeHeight) }));
  const arrows = layout.edges.map((edge, i) => ({
    name: `arrow "${diagram.edges[i].from} → ${diagram.edges[i].to}"`,
    segments: edge.points.slice(1).map((end, j) => boxAround([edge.points[j], end])),
    head: boxAround(
      edge.head.split(' ').map((pair) => {
        const [x, y] = pair.split(',').map(Number);
        return { x, y };
      }),
    ),
    label: edge.label && boxAt(edge.label.x, edge.label.y, edge.label.width, edge.label.height),
  }));

  const found: string[] = [];
  const report = (first: string, type: string, second: string) => found.push(`${name}: ${first} ${type} ${second}`);

  arrows.forEach((arrow, i) => {
    for (const node of nodes) {
      if (arrow.segments.some((segment) => goesThrough(segment, node.box))) {
        report(arrow.name, 'goes through', `node "${node.id}"`);
      }
    }
    for (const other of arrows.slice(i + 1)) {
      if (arrow.segments.some((segment) => other.segments.some((s) => shareLine(segment, s)))) {
        report(arrow.name, 'shares a line with', other.name);
      }
    }

    const { label } = arrow;
    if (!label) {
      return;
    }
    const subject = `label of ${arrow.name}`;
    for (const node of nodes) {
      if (covers(label, node.box)) {
        report(subject, 'covers', `node "${node.id}"`);
      }
    }
    arrows.forEach((other, j) => {
      if (j > i && other.label && covers(label, other.label)) {
        report(subject, 'covers', `label of ${other.name}`);
      }
      if (j !== i && (covers(label, other.head) || other.segments.some((s) => crossesInside(s, label)))) {
        report(subject, 'covers', other.name);
      }
    });
    if (covers(label, arrow.head)) {
      report(subject, 'covers', `the head of its own ${arrow.name}`);
    }
    if (
      label.left < drawing.left - TOLERANCE ||
      label.top < drawing.top - TOLERANCE ||
      label.right > drawing.right + TOLERANCE ||
      label.bottom > drawing.bottom + TOLERANCE
    ) {
      report(subject, 'goes out of', 'the drawing');
    }
  });

  return found;
}

export function assertNoOverlaps(diagrams: Record<string, Diagram>): void {
  const found = Object.entries(diagrams).flatMap(([name, diagram]) => findOverlaps(name, diagram));
  if (found.length > 0) {
    throw new Error(`Diagram overlaps:\n${found.join('\n')}`);
  }
}
