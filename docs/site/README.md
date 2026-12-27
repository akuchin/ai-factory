# Documentation site

The site of AI Factory: a landing page, the architecture diagrams, and the documents of `docs/`. It uses VitePress.

```bash
pnpm docs:dev      # http://localhost:5173, reloads on each change
pnpm docs:build    # .vitepress/dist
DOCS_BASE=/docs/ pnpm docs:build    # for a site under /docs/ behind a proxy
```

The pages in `guide/`, `reference/`, and `architecture/details.md` include the files of `docs/` and the root `README.md`. Edit those files, not the pages.

## Image

The workflow `.github/workflows/docs.yml` pushes the image `ghcr.io/akuchin/ai-factory/docs` on each change of the documents in `master`. The image is nginx with the site under `/docs/` on port 80, so a proxy can send the path `/docs` of the factory host to it. To start it with the factory, add a service to `compose.override.yaml`:

```yaml
services:
  docs:
    image: ghcr.io/akuchin/ai-factory/docs:latest
    ports:
      - "127.0.0.1:8081:80"
    restart: unless-stopped
```

Each new image must come to the host. The deploy script of the host in `infra/` does this. With no script, run `docker compose pull docs && docker compose up -d --no-deps docs`.

To build the image on this computer:

```bash
DOCS_BASE=/docs/ pnpm docs:build
docker build -t ai-factory-docs docs/site
```

## Diagrams

`diagrams/<name>.ts` is the source of a diagram. `<ArchDiagram name="<name>" alt="..." />` shows it on a page. The site draws the SVG from the source, so there are no generated files. `pnpm docs:dev` shows each change at once.

```ts
export const example: Diagram = {
  nodes: {
    code: { row: 0, col: 0, kind: 'agent', title: 'Code', lines: ['commits'] },
    push: { row: 1, col: 1, kind: 'github', title: 'Push' },
  },
  edges: [{ from: 'code.right', to: 'push.top', style: 'main', label: 'no blockers' }],
};
```

- `nodes`: `row` and `col` give the place, from 0. `kind` gives the color: `agent`, `person`, `factory`, or `github`. `lines` is the small text, `tag` is a last line in the color of the node, and `stack: true` means "there can be many of these".
- `edges`: `from` and `to` are `<node>.<side>`, with an optional shift in pixels: `code.top+20`. `style` is `main`, `person`, or `dashed`. Use `\n` in a long `label`.
- `channel`: moves the middle part of an arrow. Between two equal sides, it is the distance from the nodes. Between two opposite sides, it is the shift from the center.
- `around`: for an arrow between two bottom sides with a node in the way. The arrow goes up on the left side of the target node, at this distance from it.
- `frames`: a frame around some nodes.
- `grid`: the sizes, if the default sizes do not fit. Keep the width near 770 pixels: a wider diagram gets smaller text on the page.
- `legend`: a different text for a color.

Add a new diagram to `diagrams/index.ts`.

### Checks

The arrows do not go around the nodes, and the labels do not make space for each other. An unknown diagram, node, or side stops `pnpm docs:build` with an error. The build also calculates the geometry of all diagrams of `diagrams/index.ts`, also of a diagram that no page shows. It stops and lists all these overlaps:

- an arrow goes through a node or along its side, also its own start or end node;
- a label covers a node, a different label, a different arrow, or the head of its own arrow;
- two arrows use the same line for a part of their path, also near a common start or end point;
- a label goes out of the drawing.

These are not overlaps: two arrows cross at a right angle, an arrow touches its own node at the connection point, an arrow crosses a frame, and a label is on the line of its own arrow.

`pnpm docs:dev` shows a diagram with overlaps and writes them to the browser console. It writes only the diagrams of the open page. No setting turns off the check.

The build does not check these things. Look at the page for them:

- text that is wider than its node or its label;
- the titles of the frames;
- the extra outlines of `stack: true`;
- an arrow that goes out of the drawing;
- an arrow that is near an element but does not touch it;
- the Mermaid diagrams.
