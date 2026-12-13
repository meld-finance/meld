import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { PlaidApi } from 'plaid';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { categoryRules, transactions } from '../db/schema';
import { loadEnv } from '../env';
import { buildServer } from '../server';
import { scanDropzoneOnce } from '../services/dropzone';
import type { DocumentStorage } from '../storage';
import { setupTestDb, testDatabaseUrl } from '../test/db';

const key = Buffer.alloc(32, 5).toString('base64');

describe.skipIf(!testDatabaseUrl)('Meld Direct universal ingestion & multi-channel reconciliation (Postgres)', () => {
  let ctx: Awaited<ReturnType<typeof setupTestDb>>;
  let app: Awaited<ReturnType<typeof buildServer>>;
  const dropDir = mkdtempSync(path.join(tmpdir(), 'meld-dropzone-'));

  beforeAll(async () => {
    ctx = await setupTestDb();
    const env = loadEnv({
      DATABASE_URL: testDatabaseUrl,
      APP_PASSPHRASE_OFF: '1',
      MELD_DIRECT: '1',
      DROPZONE_DIR: dropDir,
      SESSION_SECRET: 'x'.repeat(32),
      ENCRYPTION_KEY: key,
    });
    const plaid = {} as PlaidApi;
    app = await buildServer({
      env,
      db: ctx.db,
      plaid,
      sync: { db: ctx.db, plaid, encryptionKey: key },
      ai: null,
      storage: {} as DocumentStorage,
      vault: {
        openSession: async (_partitionId, recipe) => ({
          provider: 'vault',
          pageUrl: `https://${recipe.domains[0]}/accounts`,
          accountCards: [{ name: `${recipe.name} Sapphire ••9012`, mask: '9012', balance: 1500, type: 'credit' }],
          tables: [
            {
              headers: ['Date', 'Description', 'Amount'],
              rows: [['12/04/2026', 'TST* TARTINE BAKERY #01', '38.40']],
            },
          ],
        }),
      },
    });
  });

  beforeEach(async () => {
    await ctx.reset();
  });

  afterAll(async () => {
    await app?.close();
    await ctx?.reset();
    await ctx?.sql.end();
    rmSync(dropDir, { recursive: true, force: true });
  });

  it('converges Apple Pay tap -> user category note -> Meld Vault posted tip adjustment onto a single account without duplicating', async () => {
    // 1. Reveal webhook token and push an instant Apple Pay tap ($32.00 pending at Tartine Bakery on Chase ••9012)
    const tokRes = await app.inject({
      method: 'POST',
      url: '/connect/access/token',
      payload: { kind: 'webhook' },
    });
    expect(tokRes.statusCode).toBe(200);
    const webhookToken = tokRes.json().token as string;

    // Unauthenticated webhook without token must be rejected when passphrase is required, and valid scoped token works
    const tapRes = await app.inject({
      method: 'POST',
      url: '/connect/webhooks/apple-pay',
      headers: { authorization: `Bearer ${webhookToken}` },
      payload: {
        cardOrAccount: 'Chase Sapphire ••9012',
        accountMask: '9012',
        merchant: 'Tartine Bakery',
        amount: 32.0,
        timestamp: '2026-12-02T19:00:00Z',
      },
    });
    expect(tapRes.statusCode).toBe(200);
    expect(tapRes.json()).toMatchObject({ accounts: 1, added: 1 });

    // User categorizes & adds a note to the pending transaction right after tapping Apple Pay
    const [pendingRow] = await ctx.db.select().from(transactions);
    expect(pendingRow?.pending).toBe(true);
    await app.inject({
      method: 'PATCH',
      url: `/transactions/${pendingRow!.id}`,
      payload: { category: 'Weekend Treats', notes: 'Croissants with Alex' },
    });

    // 2. Two days later, user syncs Chase via Meld Vault where Tartine posted at $38.40 (with tip!)
    const vaultRes = await app.inject({
      method: 'POST',
      url: '/connect/vault/open',
      payload: { recipeId: 'chase' },
    });
    expect(vaultRes.statusCode).toBe(200);
    expect(vaultRes.json()).toMatchObject({ accounts: 1, added: 1, promoted: 1 });

    // Verify account converged (still 1 Chase ••9012 account, updated balance $1,500)
    const accts = (await app.inject({ method: 'GET', url: '/accounts' })).json() as {
      id: string;
      source: string;
      mask: string;
      currentBalance: number;
    }[];
    expect(accts).toHaveLength(1);
    expect(accts[0]).toMatchObject({ source: 'direct', mask: '9012', currentBalance: 1500 });

    // Verify pending row was promoted in-place (1 transaction total, amount $38.40, user category & note preserved!)
    const allTxns = await ctx.db.select().from(transactions);
    expect(allTxns).toHaveLength(1);
    expect(allTxns[0]).toMatchObject({
      amount: 38.4,
      pending: false,
      category: 'Weekend Treats',
      notes: 'Croissants with Alex',
      categoryVerified: true,
    });
  });

  it('ingests Browser Companion captures, FinanceKit payloads, Email Alerts, OFX statements, and Dropzone files while applying Category Rules', async () => {
    await ctx.db.insert(categoryRules).values({
      pattern: 'blue bottle',
      category: 'Coffee',
      subcategory: 'Espresso',
    });

    const extTok = (
      await app.inject({ method: 'POST', url: '/connect/access/token', payload: { kind: 'extension' } })
    ).json().token as string;

    // Browser Companion syncs a regional credit union SPA via zero-PII structure-synthesized JSON tap
    const extRes = await app.inject({
      method: 'POST',
      url: '/connect/extension/sync',
      headers: {
        origin: 'chrome-extension://abcdefghijklmnop',
        authorization: `Bearer ${extTok}`,
      },
      payload: {
        pageUrl: 'https://banking.pacificcu.org/overview',
        institutionName: 'Pacific Credit Union',
        network: [
          {
            url: 'https://banking.pacificcu.org/api/v2/activity',
            json: {
              accounts: [{ id: 'cu-1', name: 'Checking 7711', currentBalance: 9250.4, last4: '7711' }],
              transactions: [
                { id: 'tx-bb-1', accountId: 'cu-1', date: '2026-12-05', amount: -6.5, description: 'BLUE BOTTLE COFFEE' },
              ],
            },
          },
        ],
      },
    });
    expect(extRes.statusCode).toBe(200);
    expect(extRes.headers['access-control-allow-origin']).toBe('chrome-extension://abcdefghijklmnop');

    // FinanceKit syncs Apple Card & Apple Savings
    const fkRes = await app.inject({
      method: 'POST',
      url: '/connect/webhooks/financekit',
      payload: {
        accounts: [
          {
            id: 'apple-sav',
            institutionName: 'Apple Savings',
            displayName: 'Apple Savings',
            accountType: 'asset',
            balanceAmount: 18500,
          },
        ],
        transactions: [],
      },
    });
    expect(fkRes.statusCode).toBe(200);

    // Statement Dropzone auto-ingests a dropped OFX file and moves it to processed/
    const ofxFile = path.join(dropDir, 'november.qfx');
    writeFileSync(
      ofxFile,
      `<OFX><SIGNONMSGSRSV1><SONRS><STATUS><CODE>0</STATUS><FI><ORG>Ally Bank<FID>991</FI></SONRS></SIGNONMSGSRSV1>
<BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>USD<BANKACCTFROM><BANKID>123<ACCTID>00003321<ACCTTYPE>SAVINGS</BANKACCTFROM>
<BANKTRANLIST><DTSTART>20261101<DTEND>20261130
<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20261128<TRNAMT>78.12<FITID>ALLYINT11<NAME>INTEREST PAID</STMTTRN>
</BANKTRANLIST><LEDGERBAL><BALAMT>20078.12</LEDGERBAL></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`,
      'utf8',
    );
    const dropScan = await scanDropzoneOnce({
      dir: dropDir,
      getDb: () => ctx.db,
      isDemo: () => false,
      ai: null,
    });
    expect(dropScan).toEqual({ processed: 1, failed: 0 });

    const conns = (await app.inject({ method: 'GET', url: '/connections' })).json() as { kind: string }[];
    expect(conns.map((c) => c.kind).sort()).toEqual(['extension', 'financekit', 'statement']);

    // Verify category rule categorized Blue Bottle automatically
    const txPage = (await app.inject({ method: 'GET', url: '/transactions?search=BLUE' })).json();
    expect(txPage.transactions[0]).toMatchObject({
      amount: 6.5,
      category: 'Coffee',
      subcategory: 'Espresso',
      categoryVerified: true,
    });
  });

  it('seeds offline fund look-through profiles, brokerage trades/dividends, and 24-month historical Net Worth snapshots on Day 1', async () => {
    // 1. Import 18 months of checking history + brokerage holdings & dividend/buy activity
    const checkingCsv = [
      'Date,Description,Amount',
      '2025-07-01,PAYROLL DIRECT DEP,5000.00',
      '2025-11-15,RENT PAYMENT,-2400.00',
      '2026-06-01,PAYROLL DIRECT DEP,5000.00',
      '2026-11-20,WHOLE FOODS MARKET,-150.00',
    ].join('\n');

    const chkRes = await app.inject({
      method: 'POST',
      url: '/connect/statements/import',
      payload: {
        filename: 'bofa-2yr.csv',
        content: checkingCsv,
        institutionName: 'Bank of America',
        accountName: 'Adv Plus Banking',
        accountMask: '4821',
        closingBalance: 15000,
      },
    });
    expect(chkRes.statusCode).toBe(200);

    const holdingsCsv = [
      'Account Number,Symbol,Description,Quantity,Last Price,Current Value,Total Gain/Loss ($)',
      'Z9911,FXAIX,FIDELITY 500 INDEX,100,200.00,20000.00,+4000.00',
      'Z9911,SPAXX,FIDELITY GOVT MONEY MARKET,,,3000.00,',
    ].join('\n');

    const hldRes = await app.inject({
      method: 'POST',
      url: '/connect/statements/import',
      payload: {
        filename: 'fidelity-positions.csv',
        content: holdingsCsv,
        institutionName: 'Fidelity',
      },
    });
    expect(hldRes.statusCode).toBe(200);
    expect(hldRes.json().holdings).toBe(2);

    const tradesCsv = [
      'Run Date,Account,Action,Symbol,Description,Quantity,Price ($),Fees ($),Amount ($)',
      '06/15/2026,Z9911,YOU BOUGHT,FXAIX,FIDELITY 500 INDEX,20,185.00,0.00,-3700.00',
      '09/30/2026,Z9911,DIVIDEND RECEIVED,FXAIX,QUALIFIED DIVIDEND,,,0.00,95.40',
    ].join('\n');

    const trdRes = await app.inject({
      method: 'POST',
      url: '/connect/statements/import',
      payload: {
        filename: 'fidelity-activity.csv',
        content: tradesCsv,
        institutionName: 'Fidelity',
      },
    });
    expect(trdRes.statusCode).toBe(200);
    expect(trdRes.json().investmentTransactions).toBe(2);

    // 2. Verify Investments Summary has offline US Large-Cap + Cash look-through WITHOUT needing an AI key!
    const invSummary = (await app.inject({ method: 'GET', url: '/investments' })).json();
    expect(invSummary.unprofiled).toBe(0);
    expect(invSummary.totalValue).toBe(23000);
    const totalBasis = invSummary.holdings.reduce((s: number, h: { costBasis: number | null }) => s + (h.costBasis ?? 0), 0);
    expect(totalBasis).toBe(19000); // 16000 (20000 - 4000 gain) + 3000 cash

    // 3. Verify Investment Income reflects the $95.40 qualified dividend
    const invIncome = (await app.inject({ method: 'GET', url: '/investments/income' })).json();
    expect(invIncome.trailing12.dividends).toBeCloseTo(95.4, 2);

    // 4. Verify Day-1 multi-month Net Worth history snapshots were reconstructed automatically!
    const nwHistory = (await app.inject({ method: 'GET', url: '/networth/history?days=730' })).json();
    expect(Array.isArray(nwHistory)).toBe(true);
    expect(nwHistory.length).toBeGreaterThan(10);
  });
});
