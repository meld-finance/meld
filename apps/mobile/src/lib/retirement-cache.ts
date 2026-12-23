import {
  projectRetirement,
  resolvePlan,
  retirementCashFlow,
  type DetailedStrategyComparison,
  type ResolvedPlan,
  type RetirementCashFlowYear,
  type RetirementInputs,
  type RetirementLevers,
  type RetirementModelComparison,
  type RetirementPlan,
  type RetirementProjection,
  type RetirementSummary,
  type SimulationResult,
  type SimulationSettings,
} from '@meld/shared';
import { useEffect, useRef, useState } from 'react';

type CacheEntry<V> = { hit: true; value: V } | { hit: false };

/** Bounded LRU cache keyed by serialized inputs so tab switches & scenario toggles reuse prior work. */
export class LruCache<V> {
  private readonly map = new Map<string, V>();

  constructor(private readonly maxEntries: number) {}

  /** Pure read-only lookup safe to call during React render. */
  peek(key: string): CacheEntry<V> {
    if (!this.map.has(key)) return { hit: false };
    return { hit: true, value: this.map.get(key)! };
  }

  /** Lookup that marks `key` as most-recently used. */
  get(key: string): CacheEntry<V> {
    if (!this.map.has(key)) return { hit: false };
    const value = this.map.get(key)!;
    this.map.delete(key);
    this.map.set(key, value);
    return { hit: true, value };
  }

  set(key: string, value: V): void {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, value);
    if (this.map.size > this.maxEntries) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
  }

  get size(): number {
    return this.map.size;
  }

  clear(): void {
    this.map.clear();
  }
}

export type CachedLeversEntry = {
  inputs: RetirementInputs;
  levers: RetirementLevers;
};

export type CachedProjectionEntry = {
  resolved: ResolvedPlan;
  projection: RetirementProjection | null;
  cashFlow: RetirementCashFlowYear[] | null;
};

export const projectionCache = new LruCache<CachedProjectionEntry>(32);
export const simulationCache = new LruCache<SimulationResult>(64);
export const leversCache = new LruCache<CachedLeversEntry>(64);
export const modelCompareCache = new LruCache<RetirementModelComparison | null>(32);
export const strategyCompareCache = new LruCache<DetailedStrategyComparison | null>(32);

const summaryKeyMap = new WeakMap<object, string>();

/** Stable serialized key for the summary data that affects retirement math, cached per summary object. */
export function summarySnapshotKey(
  summary: Pick<RetirementSummary, 'defaults' | 'accounts' | 'properties' | 'mortgages'>,
): string {
  const existing = summaryKeyMap.get(summary);
  if (existing !== undefined) return existing;
  const key = JSON.stringify({
    defaults: summary.defaults,
    accounts: summary.accounts,
    properties: summary.properties,
    mortgages: summary.mortgages,
  });
  summaryKeyMap.set(summary, key);
  return key;
}

export function resolveAndProjectCached(draft: RetirementPlan, summary: RetirementSummary): CachedProjectionEntry {
  const key = `${summarySnapshotKey(summary)}|${JSON.stringify(draft)}`;
  return getOrCompute(projectionCache, key, () => {
    const resolved = resolvePlan(draft, summary);
    return {
      resolved,
      projection: resolved.inputs ? projectRetirement(resolved.inputs) : null,
      cashFlow: resolved.inputs ? retirementCashFlow(resolved.inputs) : null,
    };
  });
}

export function simulationCacheKey(inputs: RetirementInputs, settings: SimulationSettings): string {
  return JSON.stringify({ inputs, settings });
}

export function getOrCompute<V>(cache: LruCache<V>, key: string, compute: () => V): V {
  const existing = cache.get(key);
  if (existing.hit) return existing.value;
  const value = compute();
  cache.set(key, value);
  return value;
}

export function clearRetirementCaches(): void {
  projectionCache.clear();
  simulationCache.clear();
  leversCache.clear();
  modelCompareCache.clear();
  strategyCompareCache.clear();
}

/**
 * Returns a cached result synchronously on hit (0ms across remounts), or defers computation off the
 * render path via `setTimeout` on a miss so tab switches paint immediately.
 */
export function useCachedCompute<T>(
  cache: LruCache<T>,
  key: string | null,
  compute: () => T,
  delayMs = 0,
): { value: T | null; isPending: boolean } {
  const computeRef = useRef(compute);
  useEffect(() => {
    computeRef.current = compute;
  });

  const [computed, setComputed] = useState<{ key: string; value: T } | null>(() => {
    if (key === null) return null;
    const initial = cache.peek(key);
    return initial.hit ? { key, value: initial.value } : null;
  });

  const peeked = key !== null ? cache.peek(key) : null;
  const hit = peeked?.hit === true;

  useEffect(() => {
    if (key === null) return;
    if (hit) {
      // Refresh LRU recency outside render.
      cache.get(key);
      return;
    }
    const id = setTimeout(() => {
      const existing = cache.get(key);
      const value = existing.hit ? existing.value : computeRef.current();
      if (!existing.hit) cache.set(key, value);
      setComputed({ key, value });
    }, delayMs);
    return () => clearTimeout(id);
  }, [cache, key, hit, delayMs]);

  if (key === null) return { value: null, isPending: false };
  if (hit) return { value: peeked.value, isPending: false };
  return { value: computed?.value ?? null, isPending: true };
}
