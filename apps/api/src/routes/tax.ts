import { ChecklistDone, RealizedGainsImportRequest, RealizedGainsPreviewRequest, TaxSettings } from '@meld/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { IdParams, parse } from '../lib/http';
import { localDate } from '../lib/networth';
import type { RouteDeps } from '../server';
import {
  deleteRealizedGainsImport,
  getTaxPlan,
  getTaxSettings,
  importRealizedGainsCsv,
  previewRealizedGainsCsv,
  saveTaxSettings,
  setChecklistDone,
} from '../services/tax';

/** The tax year; this year when left out. */
const YearQuery = z.object({ year: z.coerce.number().int().min(2000).max(2100).optional() });
const yearOf = (query: unknown) => parse(YearQuery, query).year ?? Number(localDate().slice(0, 4));
const CSV_BODY_LIMIT = 6 * 1024 * 1024;

export async function registerTaxRoutes(app: FastifyInstance, { runtime }: RouteDeps) {
  const { getDb } = runtime;
  app.get('/tax', (req) => getTaxPlan(getDb(), yearOf(req.query)));
  app.get('/tax/settings', (req) => getTaxSettings(getDb(), yearOf(req.query)));
  app.put('/tax/settings', (req) => saveTaxSettings(getDb(), yearOf(req.query), parse(TaxSettings, req.body)));
  app.put('/tax/checklist', async (req) => {
    const { id, done } = parse(ChecklistDone, req.body);
    return { done: await setChecklistDone(getDb(), yearOf(req.query), id, done) };
  });
  app.post('/tax/realized-gains/preview', { bodyLimit: CSV_BODY_LIMIT }, (req) =>
    previewRealizedGainsCsv(getDb(), yearOf(req.query), parse(RealizedGainsPreviewRequest, req.body)),
  );
  app.post('/tax/realized-gains/import', { bodyLimit: CSV_BODY_LIMIT }, (req) =>
    importRealizedGainsCsv(getDb(), yearOf(req.query), parse(RealizedGainsImportRequest, req.body)),
  );
  app.delete('/tax/realized-gains/imports/:id', async (req) => {
    const { id } = parse(IdParams, req.params);
    await deleteRealizedGainsImport(getDb(), id);
    return { ok: true };
  });
}
