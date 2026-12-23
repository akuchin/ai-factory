import ui from '@nuxt/ui/vite';
import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      { test: { name: 'node', environment: 'node', include: ['test/*.test.ts'] } },
      {
        plugins: [vue(), ui({ autoImport: { dts: false }, components: { dirs: [], dts: false } })],
        test: {
          name: 'components',
          environment: 'jsdom',
          include: ['test/components/**/*.test.ts'],
          setupFiles: ['test/components/setup.ts'],
          server: { deps: { inline: [/@nuxt\/ui/] } },
        },
      },
    ],
  },
});
