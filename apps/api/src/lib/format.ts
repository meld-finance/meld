/** Rounds a number to two decimal places (cents). */
export const round2 = (n: number): number => Math.round(n * 100) / 100;

/** Median of a numeric array. */
export function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Whole-dollar formatting (e.g. `$1,234`). */
export const dollars = (n: number): string => `$${Math.round(n).toLocaleString('en-US')}`;

/** Short UTC month/day label for a `YYYY-MM-DD` date (e.g. `Dec 31`). */
export const shortDate = (date: string): string =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' });

/** Appends `item` to `map.get(key)`, initializing the bucket in O(1) amortized time. */
export function pushMap<K, V>(map: Map<K, V[]>, key: K, item: V): void {
  const list = map.get(key);
  if (list) list.push(item);
  else map.set(key, [item]);
}
