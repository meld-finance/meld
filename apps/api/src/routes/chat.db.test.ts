import type { ChatAttachment, ChatModelList, ChatSessionDetail, ChatStreamEvent } from '@meld/shared';
import type { PlaidApi } from 'plaid';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { maskNumbers } from '../ai/chat-tools';
import type { AIProvider, ChatTurnInput } from '../ai/provider';
import { chatMessages, documents } from '../db/schema';
import { loadEnv } from '../env';
import { buildServer } from '../server';
import type { DocumentStorage } from '../storage';
import { setupTestDb, testDatabaseUrl } from '../test/db';
import { toViews } from './chat';
import { pruneOrphanDocuments } from '../services/documents';

class MemoryStorage implements DocumentStorage {
  files = new Map<string, Buffer>();
  async put(key: string, data: Buffer) {
    this.files.set(key, data);
  }
  async get(key: string) {
    const data = this.files.get(key);
    if (!data) throw new Error('missing');
    return data;
  }
  async delete(key: string) {
    this.files.delete(key);
  }
}

describe('maskNumbers', () => {
  it('masks long digit runs but leaves dates and amounts alone', () => {
    expect(
      maskNumbers({
        name: 'ACH PAYMENT 1234567890123 THANK YOU',
        card: 'Card 4111 1111 1111 1234',
        date: '2026-10-26',
        amount: 1234567890,
      }),
    ).toEqual({ name: 'ACH PAYMENT ••••0123 THANK YOU', card: 'Card ••••1234', date: '2026-10-26', amount: 1234567890 });
  });
});

describe('toViews', () => {
  const row = (role: 'user' | 'assistant', display: { text: string; lookups: string[] } | null, i: number) => ({
    id: `m${i}`,
    role,
    content: { provider: 'x', native: [], display },
    createdAt: new Date(2026, 0, 1, 0, 0, i),
  });

  it('folds tool rounds into one assistant message and skips tool results', () => {
    const views = toViews([
      row('user', { text: 'Q', lookups: [] }, 0),
      row('assistant', { text: '', lookups: ['A'] }, 1),
      row('user', null, 2),
      row('assistant', { text: 'Answer', lookups: ['B'] }, 3),
      row('user', { text: 'Q2', lookups: [] }, 4),
    ]);
    expect(views.map((v) => [v.role, v.text, v.lookups])).toEqual([
      ['user', 'Q', []],
      ['assistant', 'Answer', ['A', 'B']],
      ['user', 'Q2', []],
    ]);
  });
});

/** Answers with one lookup, recording what it was given. */
function fakeProvider(calls: ChatTurnInput[]): AIProvider {
  return {
    name: 'fake',
    listChatModels: async () => [
      { model: 'big', label: 'Big', note: null, local: false },
      { model: 'small', label: 'Small', note: 'Cheap', local: false },
    ],
    extractInsurancePolicy: () => Promise.reject(new Error('not used')),
    extractEquityGrantFromPdf: () => Promise.reject(new Error('not used')),
    extractEquityGrantFromText: () => Promise.reject(new Error('not used')),
    estimatePropertyValue: () => Promise.reject(new Error('not used')),
    estimateVehicleValue: () => Promise.reject(new Error('not used')),
    profileSecurities: () => Promise.reject(new Error('not used')),
    async chat(input) {
      calls.push(input);
      input.onEvent({ type: 'lookup', label: 'Checked accounts' });
      input.onEvent({ type: 'text', text: 'Hello ' });
      input.onEvent({ type: 'text', text: 'there' });
      return {
        outcome: 'complete',
        messages: [
          { role: 'user', content: { provider: 'fake', native: input.userText, display: { text: input.userText, lookups: [] } } },
          { role: 'assistant', content: { provider: 'fake', native: 'call', display: { text: '', lookups: ['Checked accounts'] } } },
          { role: 'user', content: { provider: 'fake', native: 'result', display: null } },
          { role: 'assistant', content: { provider: 'fake', native: 'answer', display: { text: 'Hello there', lookups: [] } } },
        ],
      };
    },
  };
}

function parseSse(body: string): ChatStreamEvent[] {
  return body
    .split('\n\n')
    .filter((chunk) => chunk.startsWith('data: '))
    .map((chunk) => JSON.parse(chunk.slice(6)));
}

describe.skipIf(!testDatabaseUrl)('chat routes (Postgres)', () => {
  let ctx: Awaited<ReturnType<typeof setupTestDb>>;
  let app: Awaited<ReturnType<typeof buildServer>>;
  let headers: Record<string, string>;
  const calls: ChatTurnInput[] = [];
  const storage = new MemoryStorage();

  beforeAll(async () => {
    ctx = await setupTestDb();
    const env = loadEnv({
      ...process.env,
      DATABASE_URL: testDatabaseUrl,
      OLLAMA_URL: '',
      ANTHROPIC_API_KEY: '',
      OPENROUTER_API_KEY: '',
    });
    const plaid = {} as PlaidApi;
    app = await buildServer({
      env,
      db: ctx.db,
      plaid,
      sync: { db: ctx.db, plaid, encryptionKey: env.ENCRYPTION_KEY },
      ai: fakeProvider(calls),
      storage,
    });
    const login = await app.inject({ method: 'POST', url: '/auth/login', payload: { passphrase: env.APP_PASSPHRASE } });
    headers = { authorization: `Bearer ${login.json().token}` };
  });
  afterAll(async () => {
    await app?.close();
    await ctx?.sql.end();
  });
  beforeEach(async () => {
    await ctx.reset();
    calls.length = 0;
    storage.files.clear();
  });

  it('streams an answer, saves the turn in order, and replays history next time', async () => {
    const session = (await app.inject({ method: 'POST', url: '/chat/sessions', headers })).json();
    const send = (text: string) =>
      app.inject({ method: 'POST', url: `/chat/sessions/${session.id}/messages`, headers, payload: { text } });

    const first = await send('How am I doing?');
    expect(first.headers['content-type']).toBe('text/event-stream');
    const events = parseSse(first.body);
    expect(events.map((e) => e.type)).toEqual(['lookup', 'text', 'text', 'done']);
    const done = events.at(-1) as Extract<ChatStreamEvent, { type: 'done' }>;
    expect(done.message).toMatchObject({ role: 'assistant', text: 'Hello there', lookups: ['Checked accounts'] });
    expect(done.title).toBe('How am I doing?');
    expect(calls[0]!.snapshot).toContain('Snapshot of the person');
    expect(calls[0]!.model).toBe('big');

    await send('And next month?');
    expect(calls[1]!.history.map((m) => m.content.native)).toEqual(['How am I doing?', 'call', 'result', 'answer']);

    const detail = (await app.inject({ method: 'GET', url: `/chat/sessions/${session.id}`, headers })).json<ChatSessionDetail>();
    expect(detail.messages.map((m) => [m.role, m.text])).toEqual([
      ['user', 'How am I doing?'],
      ['assistant', 'Hello there'],
      ['user', 'And next month?'],
      ['assistant', 'Hello there'],
    ]);

    const list = (await app.inject({ method: 'GET', url: '/chat/sessions', headers })).json();
    expect(list).toHaveLength(1);
    await app.inject({ method: 'DELETE', url: `/chat/sessions/${session.id}`, headers });
    expect((await app.inject({ method: 'GET', url: '/chat/sessions', headers })).json()).toEqual([]);
  });

  it('lists chat models and answers with the one picked', async () => {
    const list = (await app.inject({ method: 'GET', url: '/chat/models', headers })).json<ChatModelList>();
    expect(list.defaultId).toBe('fake:big');
    expect(list.models.map((m) => [m.id, m.label, m.note])).toEqual([
      ['fake:big', 'Big', null],
      ['fake:small', 'Small', 'Cheap'],
    ]);

    const session = (await app.inject({ method: 'POST', url: '/chat/sessions', headers, payload: { page: 'your retirement plan', model: 'fake:small' } })).json();
    const send = (model: string) =>
      app.inject({ method: 'POST', url: `/chat/sessions/${session.id}/messages`, headers, payload: { text: 'Hi', model } });
    await send('fake:small');
    expect(calls.at(-1)!.model).toBe('small');
    expect(calls.at(-1)!.snapshot).toContain('your retirement plan');

    const unknown = await send('fake:huge');
    expect(unknown.statusCode).toBe(400);
    expect(calls).toHaveLength(1);
  });

  it('saves and validates the profile', async () => {
    const profile = {
      displayName: 'Alex',
      birthYear: 1988,
      filingStatus: 'married_joint',
      state: 'ca',
      dependents: 2,
      children: [{ id: 'k1', name: 'Sam', birthYear: 2019 }],
      annualGrossIncome: 240000,
      occupation: 'Engineer',
      employerBenefits: '401k match 4%',
      goals: null,
    };
    const saved = await app.inject({ method: 'PUT', url: '/profile', headers, payload: profile });
    expect(saved.json()).toEqual({ ...profile, annualSelfEmploymentIncome: null, state: 'CA', partner: null });
    expect((await app.inject({ method: 'GET', url: '/profile', headers })).json().state).toBe('CA');

    const withPartner = {
      ...profile,
      annualSelfEmploymentIncome: 25000,
      partner: { name: 'Jordan', birthYear: 1990, annualGrossIncome: 120000, annualSelfEmploymentIncome: 10000 },
    };
    const savedPartner = await app.inject({ method: 'PUT', url: '/profile', headers, payload: withPartner });
    expect(savedPartner.statusCode).toBe(200);
    expect(savedPartner.json()).toEqual({ ...withPartner, state: 'CA' });

    const bad = await app.inject({ method: 'PUT', url: '/profile', headers, payload: { ...profile, state: 'California' } });
    expect(bad.statusCode).toBe(400);
    const badCode = await app.inject({ method: 'PUT', url: '/profile', headers, payload: { ...profile, state: 'ZZ' } });
    expect(badCode.statusCode).toBe(400);
    const badPartner = await app.inject({
      method: 'PUT',
      url: '/profile',
      headers,
      payload: { ...profile, partner: { name: 'Jordan', birthYear: 1800, annualGrossIncome: 120000 } },
    });
    expect(badPartner.statusCode).toBe(400);
  });

  it('uploads, sends, hydrates, serves, protects, and cleans up chat attachments', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    const pdf = Buffer.from('%PDF-1.7\nstatement\n%%EOF');
    const csv = Buffer.from('date,amount\n2026-01-01,25');

    const upload = async (buf: Buffer, name: string, type: string) => {
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(buf)], { type }), name);
      return app.inject({ method: 'POST', url: '/chat/attachments', headers, payload: form });
    };

    const bad = await upload(Buffer.from('<html>no</html>'), 'page.html', 'text/html');
    expect(bad.statusCode).toBe(400);

    const pngRes = await upload(png, 'receipt.png', 'image/png');
    expect(pngRes.statusCode).toBe(200);
    const pngAtt = pngRes.json<ChatAttachment>();
    expect(pngAtt).toMatchObject({ filename: 'receipt.png', mimeType: 'image/png', sizeBytes: png.length });

    const pdfRes = await upload(pdf, 'bill.pdf', 'application/pdf');
    expect(pdfRes.statusCode).toBe(200);
    const pdfAtt = pdfRes.json<ChatAttachment>();

    const abandonedRes = await upload(png, 'abandoned.png', 'image/png');
    expect(abandonedRes.statusCode).toBe(200);
    const abandonedAtt = abandonedRes.json<ChatAttachment>();
    const staleRes = await upload(png, 'stale.png', 'image/png');
    expect(staleRes.statusCode).toBe(200);
    expect(storage.files.size).toBe(4);

    // Discarding an unsent upload deletes it immediately.
    await app.inject({ method: 'DELETE', url: `/documents/${abandonedAtt.id}`, headers });
    expect(storage.files.size).toBe(3);

    const session = (await app.inject({ method: 'POST', url: '/chat/sessions', headers })).json();

    // Attachment-only turn (empty text) gets titled from the first attachment filename.
    const first = await app.inject({
      method: 'POST',
      url: `/chat/sessions/${session.id}/messages`,
      headers,
      payload: { text: '', attachmentIds: [pngAtt.id, pdfAtt.id] },
    });
    expect(first.statusCode).toBe(200);
    const firstDone = parseSse(first.body).at(-1) as Extract<ChatStreamEvent, { type: 'done' }>;
    expect(firstDone.title).toBe('receipt.png (+1 more)');
    expect(calls[0]!.attachments?.map((a) => a.id)).toEqual([pngAtt.id, pdfAtt.id]);
    expect(calls[0]!.attachments?.[0]!.data.equals(png)).toBe(true);

    // Postgres chat_messages.content stores metadata only, never raw base64.
    const savedRows = await ctx.db.select().from(chatMessages);
    expect(JSON.stringify(savedRows)).not.toContain(png.toString('base64'));
    expect(JSON.stringify(savedRows)).not.toContain(pdf.toString('base64'));

    // Sent attachments cannot be deleted via DELETE /documents/:id or pruned as orphans, while stale unsent ones are pruned.
    await app.inject({ method: 'DELETE', url: `/documents/${pngAtt.id}`, headers });
    expect(await pruneOrphanDocuments(ctx.db, storage, -1000)).toBe(1);
    expect(storage.files.size).toBe(2);

    // Served cleanly via GET /documents/:id.
    const served = await app.inject({ method: 'GET', url: `/documents/${pngAtt.id}`, headers });
    expect(served.statusCode).toBe(200);
    expect(served.headers['content-type']).toBe('image/png');
    expect(served.rawPayload.equals(png)).toBe(true);

    // Turn 2 uploads and sends a CSV attachment; it also receives Turn 1's hydrated buffers in history.
    const csvRes = await upload(csv, 'items.csv', 'text/csv');
    expect(csvRes.statusCode).toBe(200);
    const csvAtt = csvRes.json<ChatAttachment>();
    await app.inject({
      method: 'POST',
      url: `/chat/sessions/${session.id}/messages`,
      headers,
      payload: { text: 'Compare with CSV', attachmentIds: [csvAtt.id] },
    });
    expect(calls[1]!.history[0]!.attachments?.map((a) => a.id)).toEqual([pngAtt.id, pdfAtt.id]);
    expect(calls[1]!.history[0]!.attachments?.[1]!.data.equals(pdf)).toBe(true);
    expect(calls[1]!.attachments?.map((a) => a.id)).toEqual([csvAtt.id]);

    // Session detail exposes attachment metadata on user messages.
    const detail = (await app.inject({ method: 'GET', url: `/chat/sessions/${session.id}`, headers })).json<ChatSessionDetail>();
    expect(detail.messages[0]!.attachments).toEqual([pngAtt, pdfAtt]);
    expect(detail.messages[1]!.attachments).toEqual([]);
    expect(detail.messages[2]!.attachments).toEqual([csvAtt]);

    // Deleting the session deletes all linked documents and storage files.
    await app.inject({ method: 'DELETE', url: `/chat/sessions/${session.id}`, headers });
    expect(storage.files.size).toBe(0);
    expect(await ctx.db.select().from(documents)).toEqual([]);
  });
});
