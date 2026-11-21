import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import ui from '@nuxt/ui/vite';

export default defineConfig({
  plugins: [
    vue(),
    ui({
      // The icons go into the bundle, so the dashboard does not load them from the Iconify API at run time.
      icon: { clientBundle: { scan: true } },
      // Only the Nuxt UI components are global. The components of src/ stay explicit imports.
      components: { dirs: [] },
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
        // Dark short tooltips. A long text wraps, so the Board shows a full title or error in it.
        // The tabs start at the left edge, as the rest of the page. The default centres them.
        tabs: { slots: { root: 'items-start' } },
        tooltip: {
          slots: {
            content: 'bg-inverted text-inverted ring-0 shadow-md rounded-[4px] h-auto min-h-6 max-w-sm',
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
