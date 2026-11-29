import { randomUUID } from 'node:crypto';
import {
  ChatCreateSessionRequest,
  ChatSendRequest,
  isChatAttachmentMimeType,
  MAX_CHAT_MESSAGE_ATTACHMENTS_BYTES,
  type ChatAttachment,
  type ChatModelList,
  type ChatMessageView,
  type ChatSessionDetail,
  type ChatSessionSummary,
  type ChatStreamEvent,
} from '@meld/shared';
import { asc, desc, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { createChatModels } from '../ai/chat-models';
import { createChatTools } from '../ai/chat-tools';
import { buildSnapshot, SYSTEM_PROMPT } from '../ai/prompt';
import type { ChatTurnResult, LoadedChatAttachment, StoredChatMessage } from '../ai/provider';
import type { Db } from '../db/client';
import { chatAttachments, chatMessages, chatSessions, documents } from '../db/schema';
import {
  attachmentMeta,
  detectChatAttachmentType,
  sanitizeAttachmentFilename,
  validateChatAttachmentSize,
} from '../lib/chat-attachments';
import { HttpError, IdParams, parse } from '../lib/http';
import type { AppDeps } from '../server';
import { deleteDocumentIfUnused } from './insurance';

const MAX_HISTORY_ATTACHMENT_BYTES = 18 * 1024 * 1024;

type MessageRow = { id: string; role: 'user' | 'assistant'; content: unknown; createdAt: Date };

const OUTCOME_NOTES: Partial<Record<ChatTurnResult['outcome'], string>> = {
  refused: 'Sorry, I can’t help with that request.',
  truncated: '*(The answer was cut off. Ask me to continue.)*',
  step_limit: '*(I stopped after many lookups without finishing. Try a more specific question.)*',
};

/** Folds tool round-trips into the assistant message they belong to. */
export function toViews(rows: MessageRow[]): ChatMessageView[] {
  const views: ChatMessageView[] = [];
  for (const row of rows) {
    const display = (row.content as StoredChatMessage['content']).display;
    if (!display) continue;
    const last = views.at(-1);
    if (row.role === 'assistant' && last?.role === 'assistant') {
      last.text = [last.text, display.text].filter(Boolean).join('\n\n');
      last.lookups.push(...display.lookups);
      continue;
    }
    views.push({
      id: row.id,
      role: row.role,
      text: display.text,
      attachments: [...(display.attachments ?? [])],
      lookups: [...display.lookups],
      createdAt: row.createdAt.toISOString(),
    });
  }
  return views;
}

const summaryColumns = {
  id: chatSessions.id,
  title: chatSessions.title,
  createdAt: chatSessions.createdAt,
  updatedAt: chatSessions.updatedAt,
};

const toSummary = (s: { id: string; title: string | null; createdAt: Date; updatedAt: Date }): ChatSessionSummary => ({
  ...s,
  createdAt: s.createdAt.toISOString(),
  updatedAt: s.updatedAt.toISOString(),
});

function titleFrom(text: string, attachments: { filename: string }[] = []) {
  const line = text.trim().split('\n')[0]!;
  if (line) return line.length > 60 ? `${line.slice(0, 57).trimEnd()}…` : line;
  const first = attachments[0]?.filename;
  if (!first) return 'New conversation';
  const extra = attachments.length > 1 ? ` (+${attachments.length - 1} more)` : '';
  const title = `${first}${extra}`;
  return title.length > 60 ? `${title.slice(0, 57).trimEnd()}…` : title;
}

export async function registerChatRoutes(app: FastifyInstance, { env, db: initialDb, ai, chatgpt, storage, runtime }: AppDeps) {
  const getDb = () => runtime?.getDb() ?? initialDb;
  const chatModels = createChatModels(env, ai, chatgpt);

  async function loadSession(db: Db, id: string) {
    const session = await db.query.chatSessions.findFirst({ where: eq(chatSessions.id, id) });
    if (!session) throw new HttpError(404, 'Conversation not found');
    return session;
  }

  const loadMessages = (db: Db, sessionId: string) =>
    db
      .select({ id: chatMessages.id, role: chatMessages.role, content: chatMessages.content, createdAt: chatMessages.createdAt })
      .from(chatMessages)
      .where(eq(chatMessages.sessionId, sessionId))
      .orderBy(asc(chatMessages.createdAt));

  app.get('/chat/sessions', async () =>
    (await getDb().select(summaryColumns).from(chatSessions).orderBy(desc(chatSessions.updatedAt)).limit(100)).map(toSummary),
  );

  app.get('/chat/models', (): Promise<ChatModelList> => chatModels.list());

  app.post('/chat/sessions', async (req) => {
    const db = getDb();
    const body = parse(ChatCreateSessionRequest, req.body);
    await chatModels.resolve(body?.model);
    const [row] = await db
      .insert(chatSessions)
      .values({ context: await buildSnapshot(db, undefined, body?.page) })
      .returning(summaryColumns);
    return toSummary(row!);
  });

  /** Uploads and encrypts a file or screenshot for Ask Meld; pruned after 24h if never sent in a message. */
  app.post('/chat/attachments', async (req): Promise<ChatAttachment> => {
    const file = await req.file();
    if (!file) throw new HttpError(400, 'Attach a file or screenshot');
    const data = await file.toBuffer().catch((err: { code?: string }) => {
      if (err.code === 'FST_REQ_FILE_TOO_LARGE') throw new HttpError(413, 'Files must be 20 MB or smaller');
      throw err;
    });
    const { mimeType, ext } = detectChatAttachmentType(data, file.filename, file.mimetype);
    validateChatAttachmentSize(mimeType, data.length);
    const filename = sanitizeAttachmentFilename(file.filename, ext, mimeType);
    const storageKey = `chat/${randomUUID()}.${ext}`;
    await storage.put(storageKey, data);
    try {
      const [doc] = await getDb()
        .insert(documents)
        .values({ filename, mimeType, sizeBytes: data.length, storageKey })
        .returning({
          id: documents.id,
          filename: documents.filename,
          mimeType: documents.mimeType,
          sizeBytes: documents.sizeBytes,
        });
      return doc!;
    } catch (err) {
      await storage.delete(storageKey).catch(() => {});
      throw err;
    }
  });

  app.get('/chat/sessions/:id', async (req): Promise<ChatSessionDetail> => {
    const db = getDb();
    const session = await loadSession(db, parse(IdParams, req.params).id);
    return { ...toSummary(session), messages: toViews(await loadMessages(db, session.id)) };
  });

  app.delete('/chat/sessions/:id', async (req) => {
    const db = getDb();
    const { id } = parse(IdParams, req.params);
    const linked = await db
      .selectDistinct({ documentId: chatAttachments.documentId })
      .from(chatAttachments)
      .where(eq(chatAttachments.sessionId, id));
    const [row] = await db.delete(chatSessions).where(eq(chatSessions.id, id)).returning({ id: chatSessions.id });
    if (!row) throw new HttpError(404, 'Conversation not found');
    await Promise.all(linked.map((l) => deleteDocumentIfUnused(db, storage, l.documentId)));
    return { ok: true };
  });

  /** Streams the answer as server-sent events (see ChatStreamEvent). */
  app.post('/chat/sessions/:id/messages', async (req, reply) => {
    const db = getDb();
    const tools = createChatTools(db);
    const { text, model: modelId, attachmentIds } = parse(ChatSendRequest, req.body);
    const { provider, model } = await chatModels.resolve(modelId);
    const session = await loadSession(db, parse(IdParams, req.params).id);

    const uniqueIds = [...new Set(attachmentIds)];
    const currentAttachments: LoadedChatAttachment[] = [];
    if (uniqueIds.length > 0) {
      const docRows = await db.select().from(documents).where(inArray(documents.id, uniqueIds));
      const docsById = new Map(docRows.map((d) => [d.id, d]));
      let totalBytes = 0;
      for (const attId of uniqueIds) {
        const doc = docsById.get(attId);
        if (!doc) throw new HttpError(400, 'Attached file not found. Try attaching it again.');
        if (!doc.storageKey.startsWith('chat/') || !isChatAttachmentMimeType(doc.mimeType)) {
          throw new HttpError(400, 'That attachment can’t be used in chat.');
        }
        totalBytes += doc.sizeBytes;
        if (totalBytes > MAX_CHAT_MESSAGE_ATTACHMENTS_BYTES) {
          throw new HttpError(413, 'Total attachments per message must be 20 MB or smaller');
        }
      }
      for (const attId of uniqueIds) {
        const doc = docsById.get(attId)!;
        let data: Buffer;
        try {
          data = await storage.get(doc.storageKey);
        } catch {
          throw new HttpError(400, 'Attached file is no longer available. Try attaching it again.');
        }
        currentAttachments.push({
          id: doc.id,
          filename: doc.filename,
          mimeType: doc.mimeType,
          sizeBytes: doc.sizeBytes,
          data,
        });
      }
    }

    const currentBytes = currentAttachments.reduce((sum, a) => sum + a.sizeBytes, 0);
    const messageRows = await loadMessages(db, session.id);
    const histRows = await db
      .select({
        messageId: chatAttachments.messageId,
        id: documents.id,
        filename: documents.filename,
        mimeType: documents.mimeType,
        sizeBytes: documents.sizeBytes,
        storageKey: documents.storageKey,
      })
      .from(chatAttachments)
      .innerJoin(documents, eq(documents.id, chatAttachments.documentId))
      .where(eq(chatAttachments.sessionId, session.id))
      .orderBy(asc(chatAttachments.position));

    const histByMsg = new Map<string, typeof histRows>();
    for (const row of histRows) {
      const list = histByMsg.get(row.messageId) ?? [];
      list.push(row);
      histByMsg.set(row.messageId, list);
    }

    let remainingBudget = Math.max(0, MAX_HISTORY_ATTACHMENT_BYTES - currentBytes);
    const loadedHistoryAttachments = new Map<string, LoadedChatAttachment[]>();
    for (let i = messageRows.length - 1; i >= 0; i--) {
      const msgRow = messageRows[i]!;
      const refs = histByMsg.get(msgRow.id);
      if (!refs?.length) continue;
      const loaded: LoadedChatAttachment[] = [];
      for (const ref of refs) {
        if (ref.sizeBytes > remainingBudget) continue;
        try {
          const data = await storage.get(ref.storageKey);
          if (data.length > remainingBudget) continue;
          remainingBudget -= data.length;
          loaded.push({
            id: ref.id,
            filename: ref.filename,
            mimeType: ref.mimeType,
            sizeBytes: ref.sizeBytes,
            data,
          });
        } catch {
          // Missing historical file on disk; provider falls back to omitted note.
        }
      }
      if (loaded.length) loadedHistoryAttachments.set(msgRow.id, loaded);
    }

    const history: StoredChatMessage[] = messageRows.map((r) => {
      const loaded = loadedHistoryAttachments.get(r.id);
      return {
        role: r.role,
        content: r.content as StoredChatMessage['content'],
        ...(loaded?.length ? { attachments: loaded } : {}),
      };
    });

    reply.hijack();
    const res = reply.raw;
    // Keep headers set by earlier hooks (CORS); undefined values aren't valid here.
    const hookHeaders = Object.fromEntries(Object.entries(reply.getHeaders()).filter(([, v]) => v !== undefined));
    res.writeHead(200, {
      ...(hookHeaders as Record<string, string | number | string[]>),
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    });
    const send = (event: ChatStreamEvent) => res.write(`data: ${JSON.stringify(event)}\n\n`);

    // Stop generating (and save nothing) if the client goes away mid-answer.
    const abort = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) abort.abort();
    });

    try {
      const result = await provider.chat({
        model,
        system: SYSTEM_PROMPT,
        snapshot: session.context ?? (await buildSnapshot(db)),
        history,
        userText: text,
        ...(currentAttachments.length ? { attachments: currentAttachments } : {}),
        tools,
        onEvent: send,
        signal: abort.signal,
      });

      const meta = attachmentMeta(currentAttachments);
      const userDisplayIdx = result.messages.findIndex((m) => m.role === 'user' && m.content.display !== null);
      if (meta.length && userDisplayIdx !== -1) {
        const display = result.messages[userDisplayIdx]!.content.display;
        if (display && !display.attachments?.length) display.attachments = meta;
      }

      const note = OUTCOME_NOTES[result.outcome];
      const lastDisplay = result.messages.filter((m) => m.role === 'assistant').at(-1)?.content.display;
      if (note && lastDisplay) lastDisplay.text = [lastDisplay.text, note].filter(Boolean).join('\n\n');

      // Explicit, increasing timestamps keep the order stable (now() is fixed within a transaction).
      const base = Date.now();
      const title = session.title ?? titleFrom(text, currentAttachments);
      const inserted = await db.transaction(async (tx) => {
        const rows = await tx
          .insert(chatMessages)
          .values(result.messages.map((m, i) => ({ sessionId: session.id, role: m.role, content: m.content, createdAt: new Date(base + i) })))
          .returning({ id: chatMessages.id, role: chatMessages.role, content: chatMessages.content, createdAt: chatMessages.createdAt });
        const savedUserRow = userDisplayIdx !== -1 ? rows[userDisplayIdx] : rows.find((r) => r.role === 'user');
        if (currentAttachments.length && savedUserRow) {
          await tx.insert(chatAttachments).values(
            currentAttachments.map((att, position) => ({
              sessionId: session.id,
              messageId: savedUserRow.id,
              documentId: att.id,
              position,
            })),
          );
        }
        await tx.update(chatSessions).set({ title, updatedAt: new Date(base) }).where(eq(chatSessions.id, session.id));
        return rows;
      });
      const answer = toViews(inserted).at(-1);
      if (answer?.role === 'assistant') send({ type: 'done', message: answer, title });
      else send({ type: 'error', error: 'No answer was produced. Try again.' });
    } catch (err) {
      if (abort.signal.aborted) return;
      if (err instanceof HttpError) {
        send({ type: 'error', error: err.message });
      } else {
        req.log.error({ err }, 'Chat turn failed');
        send({ type: 'error', error: 'Something went wrong answering that. Try again.' });
      }
    } finally {
      res.end();
    }
  });
}
