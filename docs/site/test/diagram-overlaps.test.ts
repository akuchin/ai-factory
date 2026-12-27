import { describe, expect, it } from 'vitest';
import type { Diagram, DiagramEdge, DiagramNode } from '../.vitepress/theme/diagram-layout';
import { assertNoOverlaps, findOverlaps } from '../.vitepress/theme/diagram-overlaps';
import { taskLifecycle } from '../diagrams/task-lifecycle';

const node = (row: number, col: number): DiagramNode => ({ row, col, kind: 'agent', title: 'Node' });

const diagramOf = (
  nodes: Record<string, [number, number]>,
  edges: DiagramEdge[],
  rest: Partial<Diagram> = {},
): Diagram => ({
  nodes: Object.fromEntries(Object.entries(nodes).map(([id, [row, col]]) => [id, node(row, col)])),
  edges,
  ...rest,
});

type Case = {
  overlap: string;
  diagram: Diagram;
  type: string;
  elements: [string, string];
};

const errors: Case[] = [
  {
    overlap: 'an arrow through a different node',
    diagram: diagramOf({ a: [0, 0], b: [0, 1], c: [0, 2] }, [{ from: 'a.right', to: 'c.left' }]),
    type: 'goes through',
    elements: ['arrow "a.right → c.left"', 'node "b"'],
  },
  {
    overlap: 'an arrow through its own node',
    diagram: diagramOf({ a: [1, 1], b: [2, 0] }, [{ from: 'a.right', to: 'b.top' }]),
    type: 'goes through',
    elements: ['arrow "a.right → b.top"', 'node "a"'],
  },
  {
    overlap: 'a label on a node',
    diagram: diagramOf({ a: [0, 1], b: [1, 0], c: [2, 1], d: [0, 2] }, [
      { from: 'a.bottom', to: 'c.top', label: 'x'.repeat(46) },
    ]),
    type: 'covers',
    elements: ['label of arrow "a.bottom → c.top"', 'node "b"'],
  },
  {
    overlap: 'a label on a label',
    diagram: diagramOf({ a: [0, 0], b: [1, 0] }, [
      { from: 'a.bottom-20', to: 'b.top-20', label: 'one' },
      { from: 'a.bottom+20', to: 'b.top+20', label: 'x'.repeat(9) },
    ]),
    type: 'covers',
    elements: ['label of arrow "a.bottom-20 → b.top-20"', 'label of arrow "a.bottom+20 → b.top+20"'],
  },
  {
    overlap: 'a label on a segment of a different arrow',
    diagram: diagramOf({ a: [0, 0], b: [2, 0] }, [
      { from: 'a.bottom', to: 'b.top', label: 'one' },
      { from: 'a.bottom+10', to: 'b.top+10' },
    ]),
    type: 'covers',
    elements: ['label of arrow "a.bottom → b.top"', 'arrow "a.bottom+10 → b.top+10"'],
  },
  {
    overlap: 'a label on the head of a different arrow',
    diagram: diagramOf({ a: [0, 0], b: [1, 1], c: [2, 2], d: [0, 1] }, [
      { from: 'a.bottom', to: 'c.top', label: 'x'.repeat(8), channel: -41 },
      { from: 'd.bottom+32', to: 'b.top+32' },
    ]),
    type: 'covers',
    elements: ['label of arrow "a.bottom → c.top"', 'arrow "d.bottom+32 → b.top+32"'],
  },
  {
    overlap: 'a label on the head of its own arrow',
    diagram: diagramOf({ a: [0, 0], b: [1, 0] }, [{ from: 'a.bottom', to: 'b.top', label: 'a\nb\nc\nd' }]),
    type: 'covers',
    elements: ['label of arrow "a.bottom → b.top"', 'the head of its own arrow "a.bottom → b.top"'],
  },
  {
    overlap: 'two arrows on one line',
    diagram: diagramOf({ a: [0, 0], b: [0, 1] }, [
      { from: 'a.bottom', to: 'b.bottom' },
      { from: 'a.bottom+30', to: 'b.bottom+30' },
    ]),
    type: 'shares a line with',
    elements: ['arrow "a.bottom → b.bottom"', 'arrow "a.bottom+30 → b.bottom+30"'],
  },
  {
    overlap: 'a label out of the drawing',
    diagram: diagramOf({ a: [0, 0], b: [1, 0] }, [{ from: 'a.left', to: 'b.left', label: 'long long', channel: 60 }]),
    type: 'goes out of',
    elements: ['label of arrow "a.left → b.left"', 'the drawing'],
  },
];

const permitted: { contact: string; diagram: Diagram }[] = [
  {
    contact: 'two arrows that cross at a right angle',
    diagram: diagramOf({ left: [1, 0], right: [1, 2], up: [0, 1], down: [2, 1] }, [
      { from: 'left.right', to: 'right.left' },
      { from: 'up.bottom', to: 'down.top' },
    ]),
  },
  {
    contact: 'an arrow at the connection points of its own nodes',
    diagram: diagramOf({ a: [0, 0], b: [1, 1] }, [{ from: 'a.right', to: 'b.top' }]),
  },
  {
    contact: 'an arrow that crosses a frame',
    diagram: diagramOf({ a: [0, 0], b: [1, 0] }, [{ from: 'a.bottom', to: 'b.top' }], {
      frames: [{ title: 'Frame', nodes: ['b'] }],
    }),
  },
  {
    contact: 'a label on the line of its own arrow',
    diagram: diagramOf({ a: [0, 0], b: [1, 0] }, [{ from: 'a.bottom', to: 'b.top', label: 'one' }]),
  },
];

describe('findOverlaps', () => {
  it.each(errors)('reports $overlap', ({ diagram, type, elements: [first, second] }) => {
    const found = findOverlaps('example', diagram);

    expect(found).toEqual([expect.stringContaining(`example: ${first} ${type} ${second}`)]);
  });

  it.each(permitted)('permits $contact', ({ diagram }) => {
    expect(findOverlaps('example', diagram)).toEqual([]);
  });

  it('reports the arrow through a node when it does not go around it', () => {
    const edges = taskLifecycle.edges.map((edge) =>
      edge.from === 'wrongSpec.bottom' ? { ...edge, around: undefined } : edge,
    );

    expect(findOverlaps('task-lifecycle', { ...taskLifecycle, edges })).toEqual([
      expect.stringMatching(/"wrongSpec\.bottom → spec\.bottom-22" goes through node "approveSpec"/),
    ]);
  });
});

describe('assertNoOverlaps', () => {
  it('puts all overlaps of all diagrams in one error', () => {
    const through = diagramOf({ a: [0, 0], b: [0, 1], c: [0, 2], d: [0, 3] }, [{ from: 'a.right', to: 'd.left' }]);
    const outside = diagramOf({ a: [0, 0], b: [1, 0] }, [
      { from: 'a.left', to: 'b.left', label: 'long long', channel: 60 },
    ]);

    expect(() => assertNoOverlaps({ first: through, second: outside })).toThrow(
      /first: .*"a\.right → d\.left".*node "b"\nfirst: .*"a\.right → d\.left".*node "c"\nsecond: .*"a\.left → b\.left".*the drawing/,
    );
  });
});
