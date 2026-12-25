import { nextTick, onMounted, watch } from 'vue';
import { useData, useRoute } from 'vitepress';

const LIGHT = {
  background: '#f4f5f8',
  primaryColor: '#e4ebff',
  primaryBorderColor: '#2563eb',
  primaryTextColor: '#151823',
  secondaryColor: '#ffffff',
  secondaryBorderColor: '#b9becb',
  tertiaryColor: '#f4f5f8',
  clusterBkg: '#f4f5f8',
  clusterBorder: '#b9becb',
  tertiaryBorderColor: '#b9becb',
  lineColor: '#565d6e',
  textColor: '#151823',
  noteBkgColor: '#ffffff',
  noteBorderColor: '#b9becb',
  edgeLabelBackground: '#f4f5f8',
};

const DARK = {
  background: '#151823',
  primaryColor: '#1f2746',
  primaryBorderColor: '#7aa2ff',
  primaryTextColor: '#e7e9f0',
  secondaryColor: '#0e1018',
  secondaryBorderColor: '#3a4050',
  tertiaryColor: '#151823',
  clusterBkg: '#151823',
  clusterBorder: '#3a4050',
  tertiaryBorderColor: '#3a4050',
  lineColor: '#9aa0b2',
  textColor: '#e7e9f0',
  noteBkgColor: '#0e1018',
  noteTextColor: '#e7e9f0',
  noteBorderColor: '#3a4050',
  edgeLabelBackground: '#151823',
};

let counter = 0;

async function renderAll(dark: boolean) {
  const nodes = document.querySelectorAll<HTMLElement>('.mermaid-diagram[data-source]');
  if (nodes.length === 0) {
    return;
  }
  const { default: mermaid } = await import('mermaid');
  await document.fonts.ready;
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    theme: 'base',
    fontFamily: getComputedStyle(document.documentElement).getPropertyValue('--vp-font-family-base'),
    themeVariables: {
      fontSize: '15px',
      darkMode: dark,
      useGradient: false,
      dropShadow: 'none',
      ...(dark ? DARK : LIGHT),
    },
    htmlLabels: false,
    flowchart: { htmlLabels: false },
  });
  const sandbox = document.createElement('div');
  sandbox.className = 'mermaid-sandbox';
  document.body.append(sandbox);
  for (const node of nodes) {
    const source = node.dataset.source ?? '';
    counter += 1;
    try {
      const { svg } = await mermaid.render(`mermaid-${counter}`, source, sandbox);
      node.innerHTML = svg;
      node.classList.remove('is-error', 'is-expanded');
      const image = node.querySelector('svg');
      const fits = image !== null && image.getBoundingClientRect().width >= Number.parseFloat(image.style.maxWidth);
      node.classList.toggle('is-wide', !fits);
      node.title = fits ? '' : 'Click to see the full size';
    } catch (error) {
      node.textContent = source;
      node.classList.add('is-error');
      console.error(error);
    }
  }
  sandbox.remove();
}

function toggleSize(event: MouseEvent) {
  const node = (event.target as Element | null)?.closest<HTMLElement>('.mermaid-diagram.is-wide');
  if (node === null || node === undefined) {
    return;
  }
  const expanded = node.classList.toggle('is-expanded');
  const image = node.querySelector('svg');
  if (image !== null) {
    image.style.width = expanded ? image.style.maxWidth : '';
  }
  node.title = expanded ? 'Click to fit the width' : 'Click to see the full size';
}

export function useMermaid() {
  const route = useRoute();
  const { isDark } = useData();
  const run = () => nextTick(() => renderAll(isDark.value));
  onMounted(() => {
    document.addEventListener('click', toggleSize);
    run();
  });
  watch(() => route.path, run);
  watch(isDark, run);
}
