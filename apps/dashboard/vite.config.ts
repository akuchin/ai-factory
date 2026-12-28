import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import ui from '@nuxt/ui/vite';

const GITHUB_BORDER = 'github:ring-0 github:border github:border-default';

export default defineConfig({
  plugins: [
    vue(),
    ui({
      // The icons go into the bundle, so the dashboard does not load them from the Iconify API at run time.
      // The scan reads .ts files too: src/agent.ts has icon names.
      icon: { clientBundle: { scan: { globInclude: ['**/*.{vue,ts}'] } } },
      // Only the Nuxt UI components are global. The components of src/ stay explicit imports.
      components: {
        dirs: [],
        importPathTransform: (path) =>
          path.replace(/^.*\/node_modules\/@nuxt\/ui\/dist\/runtime\//, '@nuxt/ui/runtime/'),
      },
      autoImport: false,
      // Tailwind generates the classes only for the Nuxt UI components that the dashboard uses.
      experimental: { componentDetection: true },
      ui: {
        colors: {
          primary: 'blue',
          secondary: 'violet',
          neutral: 'zinc',
          success: 'green',
          warning: 'orange',
          error: 'red',
          info: 'indigo',
        },
        // The tabs start at the left edge, as the rest of the page. The default centres them.
        tabs: { slots: { root: 'items-start' } },
        // The default cells (16px padding) made a table with 6 columns wider than the main column of the task page.
        table: { slots: { th: 'px-3 py-2.5 whitespace-nowrap', td: 'px-3 py-2.5' } },
        // The GitHub theme (github: variant in style.css) has the radii of Primer: 6px for a box, 12px for an
        // overlay, a pill for a label. A box has a border, not the ring of Nuxt UI: Chrome loses the straight edges of
        // a 1px box-shadow with rounded corners when the box has fractional coordinates and the screen has a scale
        // of 1.6 or 2, so only the corners showed.
        badge: { slots: { base: 'github:rounded-full' } },
        card: { slots: { root: `github:rounded-md ${GITHUB_BORDER}` } },
        alert: { slots: { root: 'github:rounded-md' } },
        empty: { slots: { root: `github:rounded-md ${GITHUB_BORDER}` } },
        modal: { slots: { content: `github:rounded-xl ${GITHUB_BORDER}` } },
        dropdownMenu: { slots: { content: `github:rounded-xl ${GITHUB_BORDER}` } },
        popover: { slots: { content: `github:rounded-xl ${GITHUB_BORDER}` } },
        // Dark short tooltips. A long text wraps, so the Board shows a full title or error in it.
        tooltip: {
          slots: {
            content:
              'bg-inverted text-inverted ring-0 shadow-md rounded-[4px] github:rounded-md h-auto min-h-6 max-w-sm',
            text: 'whitespace-normal break-words',
          },
        },
      },
    }),
  ],
  server: {
    host: '127.0.0.1',
    port: 5173,
    // In development, the factory API runs in Docker Compose on 127.0.0.1:8080.
    proxy: { '/api': { target: 'http://127.0.0.1:8080', changeOrigin: false } },
  },
});
