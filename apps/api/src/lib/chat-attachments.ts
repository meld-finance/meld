import path from 'node:path';
import {
  isChatImageMimeType,
  MAX_CHAT_IMAGE_BYTES,
  MAX_CHAT_PDF_BYTES,
  MAX_CHAT_TEXT_BYTES,
  type ChatAttachment,
  type ChatAttachmentMimeType,
} from '@meld/shared';
import type { LoadedChatAttachment } from '../ai/provider';
import { HttpError } from './http';

export const DEFAULT_ATTACHMENT_PROMPT =
  'Please review what I attached and highlight anything notable or relevant to my finances.';

const ALLOWED_TEXT_EXTS = new Set(['.csv', '.tsv', '.txt', '.md', '.markdown', '.json']);
const ALLOWED_TEXT_MIMES = new Set(['text/csv', 'text/tab-separated-values', 'text/plain', 'text/markdown', 'application/json']);
const BLOCKED_EXTS = new Set(['.html', '.htm', '.svg', '.xhtml']);
const BLOCKED_MIMES = new Set(['text/html', 'image/svg+xml']);

const UNSUPPORTED_TYPE_ERROR =
  'Unsupported file type. Attach a PNG, JPEG, WebP, GIF, PDF, CSV, JSON, Markdown, or plain text file.';

const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

function matchesBytes(buf: Buffer, bytes: number[], offset = 0): boolean {
  if (buf.length < offset + bytes.length) return false;
  return bytes.every((b, i) => buf[offset + i] === b);
}

/**
 * Verifies attachment bytes against supported magic signatures (PDF, PNG, JPEG, WebP, GIF)
 * or strict UTF-8 text matching an allowed text MIME type / extension.
 */
export function detectChatAttachmentType(
  data: Buffer,
  filename?: string,
  clientMime?: string,
): { mimeType: ChatAttachmentMimeType; ext: string } {
  if (data.length === 0) throw new HttpError(400, 'File is empty');

  if (data.subarray(0, 5).toString('latin1') === '%PDF-') {
    return { mimeType: 'application/pdf', ext: 'pdf' };
  }
  if (matchesBytes(data, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return { mimeType: 'image/png', ext: 'png' };
  }
  if (matchesBytes(data, [0xff, 0xd8, 0xff])) {
    return { mimeType: 'image/jpeg', ext: 'jpg' };
  }
  if (
    data.length >= 12 &&
    data.subarray(0, 4).toString('latin1') === 'RIFF' &&
    data.subarray(8, 12).toString('latin1') === 'WEBP'
  ) {
    return { mimeType: 'image/webp', ext: 'webp' };
  }
  const head6 = data.subarray(0, 6).toString('latin1');
  if (head6 === 'GIF87a' || head6 === 'GIF89a') {
    return { mimeType: 'image/gif', ext: 'gif' };
  }

  const rawExt = path.extname((filename ?? '').replaceAll('\\', '/')).toLowerCase();
  const normMime = (clientMime ?? '').split(';')[0]!.trim().toLowerCase();
  if (BLOCKED_EXTS.has(rawExt) || BLOCKED_MIMES.has(normMime)) {
    throw new HttpError(400, UNSUPPORTED_TYPE_ERROR);
  }
  if (!ALLOWED_TEXT_EXTS.has(rawExt) && !ALLOWED_TEXT_MIMES.has(normMime)) {
    throw new HttpError(400, UNSUPPORTED_TYPE_ERROR);
  }
  if (data.includes(0)) {
    throw new HttpError(400, UNSUPPORTED_TYPE_ERROR);
  }
  try {
    utf8Decoder.decode(data);
  } catch {
    throw new HttpError(400, 'Text attachments must be valid UTF-8.');
  }

  if (rawExt === '.csv' || normMime === 'text/csv') return { mimeType: 'text/csv', ext: 'csv' };
  if (rawExt === '.md' || rawExt === '.markdown' || normMime === 'text/markdown') {
    return { mimeType: 'text/markdown', ext: 'md' };
  }
  if (rawExt === '.json' || normMime === 'application/json') {
    return { mimeType: 'application/json', ext: 'json' };
  }
  return { mimeType: 'text/plain', ext: 'txt' };
}

/** Enforces per-type upload byte limits matching model provider limits. */
export function validateChatAttachmentSize(mimeType: ChatAttachmentMimeType, sizeBytes: number): void {
  if (isChatImageMimeType(mimeType)) {
    if (sizeBytes > MAX_CHAT_IMAGE_BYTES) throw new HttpError(413, 'Images must be 5 MB or smaller');
    return;
  }
  if (mimeType === 'application/pdf') {
    if (sizeBytes > MAX_CHAT_PDF_BYTES) throw new HttpError(413, 'PDFs must be 20 MB or smaller');
    return;
  }
  if (sizeBytes > MAX_CHAT_TEXT_BYTES) {
    throw new HttpError(413, 'Text files must be 512 KB or smaller');
  }
}

/** Strips paths and control characters from an uploaded filename and supplies a clean fallback. */
export function sanitizeAttachmentFilename(
  raw: string | undefined,
  ext: string,
  mimeType: ChatAttachmentMimeType,
): string {
  const base = path.basename((raw ?? '').replaceAll('\\', '/'));
  const clean = base.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!clean || clean === '.' || clean === '..') {
    if (isChatImageMimeType(mimeType)) return `screenshot.${ext}`;
    if (mimeType === 'application/pdf') return 'document.pdf';
    return `attachment.${ext}`;
  }
  return clean.length > 200 ? clean.slice(0, 200) : clean;
}

/** Formats a UTF-8 text attachment for providers that take inline text content. */
export function formatTextAttachment(att: Pick<ChatAttachment, 'filename' | 'mimeType'> & { data: Buffer }): string {
  const safeName = att.filename.replaceAll('"', "'");
  return `<attached_file name="${safeName}" type="${att.mimeType}">\n${att.data.toString('utf8')}\n</attached_file>`;
}

/** Returns a short placeholder when a historical attachment cannot be sent to a provider. */
export function omittedAttachmentNote(
  att: Pick<ChatAttachment, 'filename' | 'mimeType'>,
  reason: 'unsupported' | 'unavailable',
): string {
  const kind = isChatImageMimeType(att.mimeType)
    ? 'image'
    : att.mimeType === 'application/pdf'
      ? 'PDF'
      : 'file';
  return reason === 'unsupported'
    ? `[Attached ${kind} "${att.filename}" (${att.mimeType}) — not supported by the current model]`
    : `[Attached ${kind} "${att.filename}" (${att.mimeType}) — omitted from context due to size or availability]`;
}

export type ResolvedAttachment =
  | { kind: 'loaded'; attachment: LoadedChatAttachment }
  | { kind: 'unavailable'; meta: ChatAttachment };

/** Strips raw file buffers from attachments before saving display metadata in Postgres. */
export function attachmentMeta(attachments: LoadedChatAttachment[] = []): ChatAttachment[] {
  return attachments.map(({ id, filename, mimeType, sizeBytes }) => ({ id, filename, mimeType, sizeBytes }));
}

/** Pairs persisted attachment metadata with hydrated buffers, preserving order and flagging missing files. */
export function resolveTurnAttachments(
  meta: ChatAttachment[] | undefined,
  loaded: LoadedChatAttachment[] | undefined,
): ResolvedAttachment[] {
  const byId = new Map((loaded ?? []).map((a) => [a.id, a]));
  if (meta?.length) {
    return meta.map((m) => {
      const found = byId.get(m.id);
      return found ? { kind: 'loaded', attachment: found } : { kind: 'unavailable', meta: m };
    });
  }
  return (loaded ?? []).map((a) => ({ kind: 'loaded', attachment: a }));
}
