import { ValuationSource } from '@meld/shared';
import { z } from 'zod';

/** Shared raw estimate entry schema for property and vehicle web-search lookups. */
export const EstimateItemSchema = z.object({
  source: z.string(),
  value: z.number(),
  url: z.string().nullable(),
});
export type RawEstimateItem = z.infer<typeof EstimateItemSchema>;

export const safeUrl = (url: string | null): string | null =>
  url && /^https?:\/\//.test(url) && z.url().safeParse(url).success ? url : null;

/** Deduplicates, filters implausible estimates, and validates direct valuation sources. */
export function normalizeDirectEstimates(
  rawEstimates: readonly RawEstimateItem[],
  plausible: (value: number) => boolean,
): ValuationSource[] {
  const seen = new Set<string>();
  return rawEstimates.flatMap((e) => {
    const name = e.source.trim();
    if (!name || !plausible(e.value) || seen.has(name.toLowerCase())) return [];
    seen.add(name.toLowerCase());
    const source = ValuationSource.safeParse({ name, value: Math.round(e.value), url: safeUrl(e.url) });
    return source.success ? [source.data] : [];
  });
}
