export const NEVER = 'never';

export interface LifetimeItem {
  label: string;
  value: string;
}

export function lifetimeItems(dayChoices: number[], neverExpires: boolean): LifetimeItem[] {
  const items = dayChoices.map((d) => ({ label: `${d} days`, value: String(d) }));
  return neverExpires ? [...items, { label: 'Never', value: NEVER }] : items;
}

export const lifetimeDays = (value: string): number | null => (value === NEVER ? null : Number(value));
