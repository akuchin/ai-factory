/**
 * The period filter of the reports. One edge of the period is a date, a date and time, or a time before now:
 *
 * - empty or "now": now;
 * - "today": the start of today ("from") or now ("to");
 * - "2026-11-01": the start of the day ("from") or the end of the day ("to"), in the local time zone;
 * - "2026-11-01T14:30": that time;
 * - "-14 days", "-2 months", "-3w", "-1y", "-12h": a time before now. The minus sign is optional.
 *
 * Units: h, hour(s), d, day(s), w, week(s), mo, month(s), y, year(s). "m" is not a unit, because it can mean minutes or
 * months.
 */
export type PeriodEdge = 'from' | 'to';

const UNITS: Record<string, 'hour' | 'day' | 'week' | 'month' | 'year'> = {
  h: 'hour',
  hour: 'hour',
  hours: 'hour',
  d: 'day',
  day: 'day',
  days: 'day',
  w: 'week',
  week: 'week',
  weeks: 'week',
  mo: 'month',
  month: 'month',
  months: 'month',
  y: 'year',
  year: 'year',
  years: 'year',
};

const RELATIVE = /^-?\s*(\d{1,4})\s*([a-z]+)$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Returns the time of one edge of the period, or null if the text is not correct. */
export function parsePeriodEdge(text: string, edge: PeriodEdge, now: Date = new Date()): Date | null {
  const t = text.trim().toLowerCase();
  if (t === '' || t === 'now') return new Date(now);
  if (t === 'today') return edge === 'to' ? new Date(now) : startOfDay(now);

  const rel = RELATIVE.exec(t);
  if (rel) {
    const n = Number(rel[1]);
    const unit = UNITS[rel[2]!];
    if (!unit) return null;
    const d = new Date(now);
    if (unit === 'hour') d.setHours(d.getHours() - n);
    else if (unit === 'day') d.setDate(d.getDate() - n);
    else if (unit === 'week') d.setDate(d.getDate() - 7 * n);
    else if (unit === 'month') d.setMonth(d.getMonth() - n);
    else d.setFullYear(d.getFullYear() - n);
    return d;
  }

  const date = DATE.exec(t);
  if (date) {
    const [y, m, day] = [Number(date[1]), Number(date[2]), Number(date[3])];
    const d = new Date(y, m - 1, day);
    // new Date() moves a wrong day, for example 2026-02-31, to the next month.
    if (d.getFullYear() !== y || d.getMonth() !== m - 1 || d.getDate() !== day) return null;
    if (edge === 'to') d.setHours(23, 59, 59, 999);
    return d;
  }

  if (/^\d{4}-\d{2}-\d{2}t\d{2}:\d{2}/.test(t)) {
    const ms = Date.parse(text.trim());
    return Number.isNaN(ms) ? null : new Date(ms);
  }
  return null;
}

/** Both edges. Returns an error text if one edge is not correct or "from" is after "to". */
export function parsePeriod(
  from: string,
  to: string,
  now: Date = new Date(),
): { ok: true; from: Date; to: Date } | { ok: false; error: string } {
  const f = parsePeriodEdge(from, 'from', now);
  if (!f) return { ok: false, error: `"${from}" is not a date. Use 2026-11-01, -14 days, or -2 months.` };
  const t = parsePeriodEdge(to, 'to', now);
  if (!t) return { ok: false, error: `"${to}" is not a date. Use 2026-11-01, -14 days, or -2 months.` };
  if (f > t) return { ok: false, error: 'The start of the period is after its end.' };
  return { ok: true, from: f, to: t };
}

function startOfDay(d: Date): Date {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}
