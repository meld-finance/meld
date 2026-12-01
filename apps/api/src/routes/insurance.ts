import { InsurancePolicyInput, maskPolicyNumber, type PolicyExtraction, type UploadedDocument } from '@meld/shared';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { requireAI } from '../ai/provider';
import type { Db } from '../db/client';
import { documents, insurancePolicies } from '../db/schema';
import { encrypt } from '../lib/crypto';
import { HttpError, IdParams, parse } from '../lib/http';
import type { RouteDeps } from '../server';
import {
  assertDocumentExists,
  deleteDocumentIfUnused,
  extractFromUploadedPdf,
  storeUploadedPdf,
} from '../services/documents';
import { listPolicies } from '../services/insurance';

export async function registerInsuranceRoutes(app: FastifyInstance, { ai, env, storage, runtime }: RouteDeps) {
  const { getDb } = runtime;

  async function getPolicy(db: Db, id: string) {
    const [policy] = await listPolicies(db, eq(insurancePolicies.id, id));
    if (!policy) throw new HttpError(404, 'Policy not found');
    return policy;
  }

  async function parsePolicyInput(db: Db, body: unknown) {
    const input = parse(InsurancePolicyInput, body);
    await assertDocumentExists(db, input.documentId);
    const { policyNumber, ...rest } = input;
    return {
      ...rest,
      // Belt and braces: the mask column only ever holds the last 4 characters.
      policyNumberMask: maskPolicyNumber(policyNumber ?? input.policyNumberMask),
      // Left out, the saved number stays as it is.
      ...(policyNumber !== undefined && { policyNumberEnc: policyNumber && encrypt(policyNumber, env.ENCRYPTION_KEY) }),
    };
  }

  const deleteIfUnused = (db: Db, documentId: string | null) => deleteDocumentIfUnused(db, storage, documentId);

  app.get('/insurance', () => listPolicies(getDb()));

  app.get('/insurance/:id', async (req) => getPolicy(getDb(), parse(IdParams, req.params).id));

  app.post('/insurance', async (req) => {
    const db = getDb();
    const input = await parsePolicyInput(db, req.body);
    const [row] = await db.insert(insurancePolicies).values(input).returning({ id: insurancePolicies.id });
    return getPolicy(db, row!.id);
  });

  app.put('/insurance/:id', async (req) => {
    const db = getDb();
    const { id } = parse(IdParams, req.params);
    const input = await parsePolicyInput(db, req.body);
    const before = await getPolicy(db, id);
    await db.update(insurancePolicies).set(input).where(eq(insurancePolicies.id, id));
    if (before.documentId !== input.documentId) await deleteIfUnused(db, before.documentId);
    return getPolicy(db, id);
  });

  app.delete('/insurance/:id', async (req) => {
    const db = getDb();
    const { id } = parse(IdParams, req.params);
    const [row] = await db
      .delete(insurancePolicies)
      .where(eq(insurancePolicies.id, id))
      .returning({ documentId: insurancePolicies.documentId });
    if (!row) throw new HttpError(404, 'Policy not found');
    await deleteIfUnused(db, row.documentId);
    return { ok: true };
  });

  /** Upload a PDF to keep with a policy, estate document, or RSU grant; no AI involved. Unsaved uploads are cleaned up after a day. */
  app.post('/documents', async (req): Promise<UploadedDocument> => {
    const { documentId, filename } = await storeUploadedPdf(req, getDb(), storage, 'insurance');
    return { documentId, filename };
  });

  /** Upload a policy PDF and get a draft back. Nothing is saved as a policy until the user confirms. */
  app.post('/insurance/extract', async (req): Promise<PolicyExtraction> => {
    const provider = requireAI(ai);
    return extractFromUploadedPdf(req, getDb(), storage, 'insurance', (data) => provider.extractInsurancePolicy(data));
  });

  app.get('/documents/:id', async (req, reply) => {
    const { id } = parse(IdParams, req.params);
    const doc = await getDb().query.documents.findFirst({ where: eq(documents.id, id) });
    if (!doc) throw new HttpError(404, 'Document not found');
    const data = await storage.get(doc.storageKey);
    return reply
      .type(doc.mimeType)
      .header('Content-Disposition', `inline; filename="${encodeURIComponent(doc.filename)}"`)
      .header('Cache-Control', 'private, no-store')
      .send(data);
  });

  /** Discards an upload whose draft was cancelled. Documents attached to a policy or estate document are kept. */
  app.delete('/documents/:id', async (req) => {
    const { id } = parse(IdParams, req.params);
    await deleteIfUnused(getDb(), id);
    return { ok: true };
  });
}
