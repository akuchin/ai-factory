const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * The merge of configuration layers, as values.yaml in Helm: an object merges key by key, and a list,
 * a scalar, or null replaces the value below it. undefined keeps the value below it.
 */
export function mergeLayers(...layers: unknown[]): unknown {
  return layers.reduce(mergeTwo, undefined);
}

function mergeTwo(base: unknown, over: unknown): unknown {
  if (over === undefined) return base;
  if (!isObject(base) || !isObject(over)) return over;
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = mergeTwo(base[k], v);
  return out;
}
