/** Tempos digitados por pessoas: "42", "42s", "0:42", "1:02:03", "1,5". */
export function parseTime(text: string): number | undefined {
  const value = text.trim().toLowerCase().replace(',', '.').replace(/s$/, '');
  if (!value) return undefined;
  if (/^\d+(\.\d+)?$/.test(value)) return Number(value);
  const parts = value.split(':');
  if (parts.length < 2 || parts.length > 3 || !parts.every(p => /^\d+(\.\d+)?$/.test(p))) return undefined;
  return parts.map(Number).reduce((total, part) => total * 60 + part, 0);
}

export type TimeRange = { start: number; seconds?: number };

/** "0:42" (só o início) ou "0:42-0:47" (início e fim). Devolve undefined se não for um tempo. */
export function parseRange(text: string): TimeRange | undefined {
  const [a, b, ...rest] = text.split('-');
  if (rest.length || a === undefined) return undefined;
  const start = parseTime(a);
  if (start === undefined) return undefined;
  if (b === undefined) return { start };
  const end = parseTime(b);
  if (end === undefined || end <= start) return undefined;
  return { start, seconds: end - start };
}
