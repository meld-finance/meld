import { randomUUID } from 'node:crypto';
import { and, eq, lt, notExists } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { Db } from '../db/client';
import { chatAttachments, documents, equityGrants, estateDocuments, insurancePolicies } from '../db/schema';
import { HttpError } from '../lib/http';
import type { DocumentStorage } from '../storage';

/** A document no policy, estate document, equity grant, or chat message references. */
const unreferenced = (db: Db) =>
  and(
    notExists(db.select().from(insurancePolicies).where(eq(insurancePolicies.documentId, documents.id))),
    notExists(db.select().from(estateDocuments).where(eq(estateDocuments.documentId, documents.id))),
    notExists(db.select().from(equityGrants).where(eq(equityGrants.documentId, documents.id))),
    notExists(db.select().from(chatAttachments).where(eq(chatAttachments.documentId, documents.id))),
  );

/** Verifies an attached document ID exists when present. */
export async function assertDocumentExists(db: Db, documentId: string | null | undefined): Promise<void> {
  if (!documentId) return;
  const doc = await db.query.documents.findFirst({ where: eq(documents.id, documentId) });
  if (!doc) throw new HttpError(400, 'Attached document not found');
}

/** Removes a document once nothing references it. */
export async function deleteDocumentIfUnused(db: Db, storage: DocumentStorage, documentId: string | null) {
  if (!documentId) return;
  const [doc] = await db
    .delete(documents)
    .where(and(eq(documents.id, documentId), unreferenced(db)))
    .returning({ storageKey: documents.storageKey });
  if (doc) await storage.delete(doc.storageKey);
}

/** Deletes uploads that never became a policy (abandoned drafts), after a grace period. */
export async function pruneOrphanDocuments(db: Db, storage: DocumentStorage, olderThanMs = 24 * 60 * 60 * 1000) {
  const cutoff = new Date(Date.now() - olderThanMs);
  const removed = await db
    .delete(documents)
    .where(and(lt(documents.createdAt, cutoff), unreferenced(db)))
    .returning({ storageKey: documents.storageKey });
  await Promise.all(removed.map((d) => storage.delete(d.storageKey)));
  return removed.length;
}

/** Checks and stores the request's PDF (encrypted by the storage layer). Unattached until saved on a record. */
export async function storeUploadedPdf(req: FastifyRequest, db: Db, storage: DocumentStorage, prefix = 'insurance') {
  const file = await req.file();
  if (!file) throw new HttpError(400, 'Attach a PDF file');
  const data = await file.toBuffer().catch((err: { code?: string }) => {
    if (err.code === 'FST_REQ_FILE_TOO_LARGE') throw new HttpError(413, 'PDFs must be 20 MB or smaller');
    throw err;
  });
  // Check the bytes, not just the client-supplied type.
  if (data.subarray(0, 5).toString('latin1') !== '%PDF-') throw new HttpError(400, 'Only PDF files are supported');

  const filename = file.filename || (prefix === 'insurance' ? 'policy.pdf' : 'document.pdf');
  const storageKey = `${prefix}/${randomUUID()}.pdf`;
  await storage.put(storageKey, data);
  const [doc] = await db
    .insert(documents)
    .values({ filename, mimeType: 'application/pdf', sizeBytes: data.length, storageKey })
    .returning({ id: documents.id });
  return { documentId: doc!.id, filename, data };
}

/** Stores an uploaded PDF, runs AI extraction, and removes the upload on failure. */
export async function extractFromUploadedPdf<TDraft extends Record<string, unknown>>(
  req: FastifyRequest,
  db: Db,
  storage: DocumentStorage,
  prefix: 'insurance' | 'equity',
  extract: (data: Buffer) => Promise<{ draft: TDraft; warnings: string[] }>,
) {
  const { documentId, filename, data } = await storeUploadedPdf(req, db, storage, prefix);
  try {
    const { draft, warnings } = await extract(data);
    return { documentId, filename, draft: { ...draft, documentId }, warnings };
  } catch (err) {
    await deleteDocumentIfUnused(db, storage, documentId);
    throw err;
  }
}
