import '@fontsource/public-sans/400.css';
import '@fontsource/public-sans/400-italic.css';
import '@fontsource/public-sans/500.css';
import '@fontsource/public-sans/600.css';
import '@fontsource/public-sans/700.css';
import DefaultTheme from 'vitepress/theme-without-fonts';
import { h } from 'vue';
import ArchDiagram from './ArchDiagram.vue';
import AuthorBadge from './AuthorBadge.vue';
import HomePage from './HomePage.vue';
import { useMermaid } from './mermaid';
import SiteFooter from './SiteFooter.vue';
import './style.css';

export default {
  extends: DefaultTheme,
  Layout: () =>
    h(DefaultTheme.Layout, null, { 'doc-after': () => h(SiteFooter), 'layout-bottom': () => h(AuthorBadge) }),
  enhanceApp({ app }) {
    // why: Vue only logs a render error in production, so the build of a broken page would pass.
    app.config.throwUnhandledErrorInProduction = import.meta.env.SSR;
    app.component('ArchDiagram', ArchDiagram);
    app.component('HomePage', HomePage);
  },
  setup() {
    useMermaid();
  },
};
