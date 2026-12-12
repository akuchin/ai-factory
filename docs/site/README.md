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

The diagrams use [Archify](https://github.com/tt-a1i/archify).

- `diagrams/<name>.<type>.json`: the source. Edit this file.
- `public/arch/<name>.svg` and `<name>.dark.svg`: the images on the pages.
- `public/arch/<name>.html`: the interactive view.

To make the files again after a change of a source, run this (Archify needs Node.js and Chrome):

```bash
pnpm docs:diagrams
ARCHIFY=/path/to/archify/bin pnpm docs:diagrams    # if Archify is not in ~/.claude/skills/archify/bin
```

The script `scripts/build-diagrams.sh` builds each diagram with Archify and then runs the three scripts below.

Archify cannot show "there can be many of these" on a component. `scripts/stack-nodes.mjs` draws the given components of a diagram as a stack of cards. You can run it again on the same files.

Archify has no palette setting and draws a "person decides" node (type `security`) in red. On this site red does not mean "a person decides". `scripts/recolor.mjs` draws these nodes and their arrows in blue, and the dashed arrows in grey. You can run it again on the same files.

The Archify router finds no clean path for some arrows. `diagrams/<name>.reroute.json` gives fixed points and a label position for these arrows, and `scripts/reroute.mjs` draws them in the HTML before the SVG export. The script removes the delivery receipt of Archify (`public/arch/<name>.delivery.json`) after the reroute, because the receipt holds the hash of the HTML before the change. Then `archify check` does the showcase check again on the changed HTML: no crossed arrows, no shared corridors, labels clear of the arrows. Each point is in the coordinates of the built diagram. If a change of the source moves a node, the script stops with an error: open `public/arch/<name>.html`, measure the nodes again, and correct the points. In `pr-round`, the script draws the arrow "final PR of an epic" from Request changes to Sync epic branch. In `task-lifecycle`, the script draws "specApproval" from Spec into the top of Approve spec, and "change spec" from Spec is wrong below the lanes back to Spec.
