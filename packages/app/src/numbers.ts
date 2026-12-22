// Numbers as people write them. Pure.
/** a number above 0 (at most 1e6), with a point or a comma before the decimals; null: not one */
export const positive = (text: string): number | null => {
  const t = text.trim();
  const v = Number(t.replace(',', '.'));
  return t && Number.isFinite(v) && v > 0 && v <= 1e6 ? v : null;
};
/** "1,200" is 1200 for some and 1.2 for others: both readings, or null when there is one */
export const twoWays = (text: string): [string, string] | null => {
  const m = text.trim().match(/^([1-9]\d{0,2}),(\d{3})$/);
  return m ? [m[1]! + m[2]!, String(Number(`${m[1]}.${m[2]}`))] : null;
};
