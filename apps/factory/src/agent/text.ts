export const MAX_TEXT = 4000;
export const MAX_TOOL_OUTPUT = 2000;
const MAX_TOOL_INPUT = 1000;
export const MAX_ERROR_TEXT = 500;
export const MAX_SUMMARY = 300;

export function clip(text: string, max = MAX_TEXT): string {
  return text.length > max ? `${text.slice(0, max)}\n… (${text.length - max} more characters)` : text;
}

export const toolOutput = (text: string) => ({ output: clip(text, MAX_TOOL_OUTPUT), outputChars: text.length });

export const isImageBlock = (block: unknown): boolean =>
  !!block && typeof block === 'object' && (block as { type?: unknown }).type === 'image';

export function toolResultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((c) => {
        if (isImageBlock(c)) return '[image]';
        return c && typeof c === 'object' && 'text' in c ? String((c as { text: unknown }).text) : '';
      })
      .filter(Boolean)
      .join('\n');
  }
  return content == null ? '' : JSON.stringify(content);
}

export function describeToolInput(input: unknown): string {
  if (!input || typeof input !== 'object') return clip(String(input ?? ''), MAX_TOOL_INPUT);
  const o = input as Record<string, unknown>;
  const pick = (k: string) => (typeof o[k] === 'string' ? (o[k] as string) : undefined);
  const main =
    pick('command') ?? pick('file_path') ?? pick('path') ?? pick('pattern') ?? pick('url') ?? pick('description');
  return clip(main ?? JSON.stringify(o), MAX_TOOL_INPUT);
}

export const roundUsd = (n: number) => Math.round(n * 10000) / 10000;
