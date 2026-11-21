import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';
import type { EditorView } from 'codemirror';

// The colors are the Nuxt UI tokens (--ui-*), so the editor follows the page theme with no reconfiguration.
// The default style of basicSetup has fixed colors for a white background.
export function yamlEditorTheme(view: typeof EditorView) {
  return [
    view.theme({
      '&': {
        color: 'var(--ui-text)',
        backgroundColor: 'var(--ui-bg)',
        border: '1px solid var(--ui-border)',
        maxHeight: '70vh',
      },
      '.cm-scroller': { overflow: 'auto' },
      '.cm-content': { caretColor: 'var(--ui-text)' },
      '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--ui-text)' },
      '.cm-gutters': {
        color: 'var(--ui-text-muted)',
        backgroundColor: 'var(--ui-bg-muted)',
        borderRight: '1px solid var(--ui-border)',
      },
      '.cm-activeLine': { backgroundColor: 'color-mix(in srgb, var(--ui-bg-elevated) 50%, transparent)' },
      '.cm-activeLineGutter': { color: 'var(--ui-text)', backgroundColor: 'var(--ui-bg-elevated)' },
      '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground': {
        backgroundColor: 'color-mix(in srgb, var(--ui-primary) 20%, transparent)',
      },
      '.cm-selectionMatch': { backgroundColor: 'var(--ui-bg-elevated)' },
      '&.cm-focused .cm-matchingBracket': {
        backgroundColor: 'color-mix(in srgb, var(--ui-primary) 20%, transparent)',
        outline: 'none',
      },
      '.cm-searchMatch': {
        backgroundColor: 'color-mix(in srgb, var(--ui-warning) 20%, transparent)',
        outline: '1px solid var(--ui-warning)',
      },
      '.cm-foldPlaceholder': {
        color: 'var(--ui-text-muted)',
        backgroundColor: 'var(--ui-bg-elevated)',
        border: 'none',
      },
      '.cm-panels': { color: 'var(--ui-text)', backgroundColor: 'var(--ui-bg-muted)' },
      '.cm-panels.cm-panels-top': { borderBottom: '1px solid var(--ui-border)' },
      '.cm-panels.cm-panels-bottom': { borderTop: '1px solid var(--ui-border)' },
      '.cm-tooltip': { color: 'var(--ui-text)', backgroundColor: 'var(--ui-bg)', border: '1px solid var(--ui-border)' },
      '.cm-tooltip-autocomplete > ul > li[aria-selected]': {
        color: 'var(--ui-text-inverted)',
        backgroundColor: 'var(--ui-primary)',
      },
    }),
    syntaxHighlighting(
      HighlightStyle.define([
        { tag: t.definition(t.propertyName), color: 'var(--ui-primary)' },
        { tag: [t.string, t.special(t.string)], color: 'var(--ui-success)' },
        { tag: t.lineComment, color: 'var(--ui-text-muted)', fontStyle: 'italic' },
        { tag: [t.labelName, t.typeName], color: 'var(--ui-secondary)' },
        { tag: [t.keyword, t.meta], color: 'var(--ui-info)' },
      ]),
    ),
  ];
}
