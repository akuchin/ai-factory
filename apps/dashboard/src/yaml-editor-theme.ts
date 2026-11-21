import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';
import type { EditorView } from 'codemirror';

// The colors are the CSS variables of style.css, so the editor follows the page theme with no reconfiguration.
// The default style of basicSetup has fixed colors for a white background.
export function yamlEditorTheme(view: typeof EditorView) {
  return [
    view.theme({
      '&': { color: 'var(--text)', backgroundColor: 'var(--surface)' },
      '.cm-content': { caretColor: 'var(--text)' },
      '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--text)' },
      '.cm-gutters': { color: 'var(--muted)', backgroundColor: 'var(--bg)', borderRight: '1px solid var(--border)' },
      '.cm-activeLine': { backgroundColor: 'color-mix(in srgb, var(--surface-2) 50%, transparent)' },
      '.cm-activeLineGutter': { color: 'var(--text)', backgroundColor: 'var(--surface-2)' },
      '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground': {
        backgroundColor: 'var(--accent-soft)',
      },
      '.cm-selectionMatch': { backgroundColor: 'var(--surface-2)' },
      '&.cm-focused .cm-matchingBracket': { backgroundColor: 'var(--accent-soft)', outline: 'none' },
      '.cm-searchMatch': { backgroundColor: 'var(--warn-soft)', outline: '1px solid var(--warn)' },
      '.cm-foldPlaceholder': { color: 'var(--muted)', backgroundColor: 'var(--surface-2)', border: 'none' },
      '.cm-panels': { color: 'var(--text)', backgroundColor: 'var(--bg)' },
      '.cm-panels.cm-panels-top': { borderBottom: '1px solid var(--border)' },
      '.cm-panels.cm-panels-bottom': { borderTop: '1px solid var(--border)' },
      '.cm-tooltip': { color: 'var(--text)', backgroundColor: 'var(--surface)', border: '1px solid var(--border)' },
      '.cm-tooltip-autocomplete > ul > li[aria-selected]': {
        color: 'var(--on-accent)',
        backgroundColor: 'var(--accent)',
      },
    }),
    syntaxHighlighting(
      HighlightStyle.define([
        { tag: t.definition(t.propertyName), color: 'var(--accent)' },
        { tag: [t.string, t.special(t.string)], color: 'var(--ok)' },
        { tag: t.lineComment, color: 'var(--muted)', fontStyle: 'italic' },
        { tag: [t.labelName, t.typeName], color: 'var(--epic)' },
        { tag: [t.keyword, t.meta], color: 'var(--info)' },
      ]),
    ),
  ];
}
