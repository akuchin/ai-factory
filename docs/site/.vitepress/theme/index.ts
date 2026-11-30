import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/400-italic.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-sans/600.css';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import '@fontsource/ibm-plex-mono/600.css';
import '@fontsource/ibm-plex-sans-condensed/500.css';
import '@fontsource/ibm-plex-sans-condensed/600.css';
import '@fontsource/ibm-plex-sans-condensed/700.css';
import DefaultTheme from 'vitepress/theme-without-fonts';
import { h } from 'vue';
import ArchDiagram from './ArchDiagram.vue';
import AuthorBadge from './AuthorBadge.vue';
import HomePage from './HomePage.vue';
import { useMermaid } from './mermaid';
import './style.css';

export default {
  extends: DefaultTheme,
  Layout: () => h(DefaultTheme.Layout, null, { 'layout-bottom': () => h(AuthorBadge) }),
  enhanceApp({ app }) {
    app.component('ArchDiagram', ArchDiagram);
    app.component('HomePage', HomePage);
  },
  setup() {
    useMermaid();
  },
};
