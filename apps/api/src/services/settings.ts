import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/client';

/** Loads and merges a singleton (`id = 1`) JSONB settings table against `defaults`, falling back safely. */
export async function getSingletonSettings<T, TTable extends { id: unknown; settings: unknown }>(
  table: TTable,
  schema: z.ZodType<T>,
  defaults: T,
  findFirst: () => Promise<{ settings: unknown } | undefined>,
  safeFallback = false,
): Promise<T> {
  const row = await findFirst();
  const raw = { ...defaults, ...((row?.settings as Record<string, unknown> | undefined) ?? {}) };
  if (!safeFallback) return schema.parse(raw);
  const parsed = schema.safeParse(raw);
  return parsed.success ? parsed.data : defaults;
}

/** Upserts a singleton (`id = 1`) JSONB settings row. */
export async function saveSingletonSettings<T extends Record<string, unknown>>(
  db: Db,
  table: { id: any; settings: any },
  settings: T,
  extraSet?: Record<string, unknown>,
): Promise<void> {
  await db
    .insert(table as never)
    .values({ id: 1, settings } as never)
    .onConflictDoUpdate({
      target: table.id,
      set: { settings, ...extraSet } as never,
    });
}
