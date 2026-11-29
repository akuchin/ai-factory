import { autocompletion, type CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import { lintGutter, linter } from '@codemirror/lint';
import type { Extension } from '@codemirror/state';
import { hoverTooltip } from '@codemirror/view';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import {
  hoverText,
  keyCompletions,
  schemaDiagnostics,
  valueCompletions,
  type Schema,
  type Validator,
} from './yaml-schema';

function compile(schema: Schema): Validator {
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  (addFormats as unknown as (a: Ajv2020) => void)(ajv);
  return ajv.compile(schema) as unknown as Validator;
}

export function yamlSchema(schema: Schema): Extension {
  const validate = compile(schema);
  const source = (context: CompletionContext): CompletionResult | null => {
    const text = context.state.doc.toString();
    const values = valueCompletions(schema, text, context.pos);
    if (values) return { from: values.from, options: values.options };
    const keys = keyCompletions(schema, text, context.pos);
    if (!keys) return null;
    return {
      from: keys.from,
      options: keys.options.map((o) => ({
        label: o.label,
        apply: o.apply,
        ...(o.info ? { info: o.info } : {}),
      })),
    };
  };
  return [
    linter((view) =>
      schemaDiagnostics(validate, view.state.doc.toString()).map((d) => ({ ...d, severity: 'error' as const })),
    ),
    lintGutter(),
    autocompletion({ override: [source] }),
    hoverTooltip((view, pos) => {
      const hover = hoverText(schema, view.state.doc.toString(), pos);
      if (!hover) return null;
      return {
        pos: hover.from,
        end: hover.to,
        above: true,
        create() {
          const dom = document.createElement('div');
          dom.className = 'cm-tooltip-yaml-schema';
          dom.style.cssText = 'padding:4px 8px;max-width:28rem;white-space:pre-wrap';
          dom.textContent = hover.text;
          return { dom };
        },
      };
    }),
  ];
}
