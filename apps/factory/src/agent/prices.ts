/**
 * Model prices in USD for 1 million tokens. Source: the Anthropic price list, 2026-11-03.
 * The factory uses them only for an estimate during a run. The exact cost comes from
 * Claude Code at the end of the run and replaces the estimate.
 */
export interface ModelPrice {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

const price = (input: number, output: number, cacheRead: number): ModelPrice => ({
  input,
  output,
  cacheRead,
  // A 5-minute cache write costs 1.25 times the input price.
  cacheWrite: input * 1.25,
});

/** The keys are model ID prefixes. The longest match wins. */
const PRICES: Record<string, ModelPrice> = {
  'claude-fable-5-2': price(8, 40, 0.2),
  'claude-mythos-5-2': price(8, 40, 0.2),
  'claude-fable-5': price(10, 50, 1),
  'claude-opus-5-5': price(4, 20, 0.2),
  'claude-opus-5': price(5, 25, 0.5),
  'claude-opus-4': price(5, 25, 0.5),
  'claude-sonnet-5-5': price(2, 10, 0.1),
  'claude-sonnet-5': price(2, 10, 0.2),
  'claude-sonnet-4': price(3, 15, 0.3),
  'claude-haiku-5-5': price(0.1, 0.5, 0.01),
  'claude-haiku-4': price(1, 5, 0.1),
};

export function priceFor(model: string | null): ModelPrice | null {
  if (!model) return null;
  const key = Object.keys(PRICES)
    .filter((k) => model.startsWith(k))
    .sort((a, b) => b.length - a.length)[0];
  return key ? PRICES[key]! : null;
}

export interface TokenCounts {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

/** The estimated cost in USD, or 0 for an unknown model. */
export function estimateCost(model: string | null, t: TokenCounts): number {
  const p = priceFor(model);
  if (!p) return 0;
  const usd = (t.input * p.input + t.output * p.output + t.cacheRead * p.cacheRead + t.cacheWrite * p.cacheWrite) / 1e6;
  return Math.round(usd * 10000) / 10000;
}
