import type { Account, AccountDetail, EstateSummary, InvestmentTransactionPage, RetirementSummary, TaxPlan } from '@meld/shared';
import { eq } from 'drizzle-orm';
import type { PlaidApi } from 'plaid';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { accounts, holdings, investmentTransactions, plaidItems, securities, userProfile } from '../db/schema';
import { excluded } from '../db/upsert';
import { encrypt } from '../lib/crypto';
import { loadEnv } from '../env';
import { buildServer } from '../server';
import { alertChecksSettled } from '../services/alerts';
import type { DocumentStorage } from '../storage';
import { setupTestDb, testDatabaseUrl } from '../test/db';

const stubStorage = {} as DocumentStorage;

describe.skipIf(!testDatabaseUrl)('account subtype overrides (Postgres)', () => {
  let ctx: Awaited<ReturnType<typeof setupTestDb>>;
  let app: Awaited<ReturnType<typeof buildServer>>;
  let headers: Record<string, string>;
  let env: ReturnType<typeof loadEnv>;
  let itemId: string;
  let invId: string;
  let bankId: string;

  beforeAll(async () => {
    ctx = await setupTestDb();
    env = loadEnv({ ...process.env, DATABASE_URL: testDatabaseUrl });
    const plaid = {} as PlaidApi;
    app = await buildServer({
      env,
      db: ctx.db,
      plaid,
      sync: { db: ctx.db, plaid, encryptionKey: env.ENCRYPTION_KEY },
      ai: null,
      storage: stubStorage,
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
    await ctx.db.insert(userProfile).values({ id: 1, filingStatus: 'single', state: 'TX', annualGrossIncome: 150_000, birthYear: 1986 });
    const [item] = await ctx.db
      .insert(plaidItems)
      .values({ plaidItemId: 'item-1', accessTokenEnc: encrypt('access-1', env.ENCRYPTION_KEY) })
      .returning({ id: plaidItems.id });
    itemId = item!.id;

    const [inv, bank] = await ctx.db
      .insert(accounts)
      .values([
        {
          source: 'plaid',
          plaidItemId: itemId,
          plaidAccountId: 'plaid-inv-1',
          name: 'Employer Plan',
          type: 'investment',
          subtype: 'other',
          currentBalance: 85_000,
        },
        {
          source: 'plaid',
          plaidItemId: itemId,
          plaidAccountId: 'plaid-bank-1',
          name: 'Checking',
          type: 'depository',
          subtype: 'checking',
          currentBalance: 5_000,
        },
      ])
      .returning({ id: accounts.id });
    invId = inv!.id;
    bankId = bank!.id;

    const [sec] = await ctx.db
      .insert(securities)
      .values({ tickerSymbol: 'VTI', name: 'Total Stock Market', type: 'etf' })
      .returning({ id: securities.id });
    await ctx.db.insert(holdings).values({
      accountId: invId,
      securityId: sec!.id,
      quantity: 100,
      institutionValue: 85_000,
      costBasis: 60_000,
    });
    const year = new Date().getFullYear();
    await ctx.db.insert(investmentTransactions).values([
      {
        accountId: invId,
        securityId: sec!.id,
        date: `${year}-03-01`,
        name: 'Payroll contribution',
        type: 'cash',
        subtype: 'contribution',
        amount: -3_000,
      },
      {
        accountId: invId,
        securityId: sec!.id,
        date: `${year}-03-15`,
        name: 'Dividend',
        type: 'cash',
        subtype: 'dividend',
        amount: -250,
      },
    ]);
  });

  const patch = (id: string, payload: object) => app.inject({ method: 'PATCH', url: `/accounts/${id}`, headers, payload });

  it('propagates subtypeOverride across accounts, holdings, retirement, tax, and estate', async () => {
    const year = new Date().getFullYear();

    // Before override: unclear 'other' subtype shows as unknown/taxable and flags unclearAccounts.
    const taxBefore = (await app.inject({ method: 'GET', url: `/tax?year=${year}`, headers })).json<TaxPlan>();
    expect(taxBefore.unclearAccounts).toEqual([
      { id: invId, name: 'Employer Plan', officialName: null, institutionName: null, mask: null },
    ]);
    expect(taxBefore.detected.k457bAccounts).toBe(0);

    const retBefore = (await app.inject({ method: 'GET', url: '/retirement', headers })).json<RetirementSummary>();
    expect(retBefore.accounts.find((a) => a.id === invId)).toMatchObject({
      subtype: 'other',
      plaidSubtype: 'other',
      subtypeOverride: null,
      taxTreatment: 'unknown',
    });

    const estateBefore = (await app.inject({ method: 'GET', url: '/estate', headers })).json<EstateSummary>();
    expect(estateBefore.targets.find((t) => t.id === invId)).toMatchObject({ category: 'taxable' });

    // Override to 457(b).
    const res = await patch(invId, { subtypeOverride: '457b' });
    expect(res.statusCode).toBe(200);
    await alertChecksSettled();

    const list = (await app.inject({ method: 'GET', url: '/accounts', headers })).json<Account[]>();
    expect(list.find((a) => a.id === invId)).toMatchObject({
      subtype: '457b',
      plaidSubtype: 'other',
      subtypeOverride: '457b',
    });

    const detail = (await app.inject({ method: 'GET', url: `/accounts/${invId}`, headers })).json<AccountDetail>();
    expect(detail.account).toMatchObject({ subtype: '457b', plaidSubtype: 'other', subtypeOverride: '457b' });
    expect(detail.holdings[0]).toMatchObject({ accountSubtype: '457b', taxTreatment: 'tax_deferred' });

    const retAfter = (await app.inject({ method: 'GET', url: '/retirement', headers })).json<RetirementSummary>();
    expect(retAfter.accounts.find((a) => a.id === invId)).toMatchObject({
      subtype: '457b',
      plaidSubtype: 'other',
      subtypeOverride: '457b',
      taxTreatment: 'tax_deferred',
    });

    const taxAfter = (await app.inject({ method: 'GET', url: `/tax?year=${year}`, headers })).json<TaxPlan>();
    expect(taxAfter.unclearAccounts).toEqual([]);
    expect(taxAfter.detected.k457bAccounts).toBe(1);
    expect(taxAfter.detected.k457bContributions).toBe(3_000);
    expect(taxAfter.detected.ordinaryDividends + taxAfter.detected.qualifiedDividends).toBe(0);

    const estateAfter = (await app.inject({ method: 'GET', url: '/estate', headers })).json<EstateSummary>();
    expect(estateAfter.targets.find((t) => t.id === invId)).toMatchObject({
      category: 'retirement',
      detail: '457(b)',
    });
  });

  it('survives Plaid sync upserts and resets cleanly to Plaid default', async () => {
    expect((await patch(invId, { subtypeOverride: '403b' })).statusCode).toBe(200);
    await alertChecksSettled();

    // Simulate Plaid sync upsert using the exact column allowlist from apps/api/src/plaid/sync.ts.
    await ctx.db
      .insert(accounts)
      .values({
        source: 'plaid',
        plaidItemId: itemId,
        plaidAccountId: 'plaid-inv-1',
        name: 'Employer Plan',
        type: 'investment',
        subtype: 'brokerage',
        currentBalance: 86_000,
      })
      .onConflictDoUpdate({
        target: accounts.plaidAccountId,
        set: excluded(accounts, [
          'name',
          'officialName',
          'mask',
          'type',
          'subtype',
          'currentBalance',
          'availableBalance',
          'creditLimit',
          'currency',
        ]),
      });

    const afterSync = (await app.inject({ method: 'GET', url: `/accounts/${invId}`, headers })).json<AccountDetail>();
    expect(afterSync.account).toMatchObject({
      subtype: '403b',
      plaidSubtype: 'brokerage',
      subtypeOverride: '403b',
    });

    // Resetting subtypeOverride back to null restores Plaid's latest subtype.
    expect((await patch(invId, { subtypeOverride: null })).statusCode).toBe(200);
    await alertChecksSettled();

    const afterReset = (await app.inject({ method: 'GET', url: `/accounts/${invId}`, headers })).json<AccountDetail>();
    expect(afterReset.account).toMatchObject({
      subtype: 'brokerage',
      plaidSubtype: 'brokerage',
      subtypeOverride: null,
    });
    const [row] = await ctx.db.select().from(accounts).where(eq(accounts.id, invId));
    expect(row?.subtypeOverride).toBeNull();
  });

  it('rejects non-investment account overrides and invalid subtype values', async () => {
    expect((await patch(bankId, { subtypeOverride: '401k' })).statusCode).toBe(400);
    expect((await patch(invId, { subtypeOverride: 'not_a_real_subtype' })).statusCode).toBe(400);
  });

  it('serves paginated, filtered investment transactions and excludes zero-quantity ghost holdings', async () => {
    const year = new Date().getFullYear();
    const [hidden] = await ctx.db
      .insert(accounts)
      .values({ source: 'manual', name: 'Hidden', type: 'investment', subtype: 'brokerage', hidden: true })
      .returning({ id: accounts.id });
    const [aapl, ghost] = await ctx.db
      .insert(securities)
      .values([
        { tickerSymbol: 'AAPL', name: 'Apple Inc.', type: 'equity' },
        { tickerSymbol: 'CEG', name: 'Constellation Energy', type: 'equity' },
      ])
      .returning({ id: securities.id });
    await ctx.db.insert(holdings).values({
      accountId: invId,
      securityId: ghost!.id,
      quantity: 0,
      institutionValue: 0,
      costBasis: 1_500,
    });
    await ctx.db.insert(investmentTransactions).values([
      { accountId: invId, securityId: aapl!.id, date: `${year}-04-01`, name: 'BUY AAPL', type: 'buy', subtype: 'buy', quantity: 5, price: 200, amount: 1_000 },
      { accountId: invId, securityId: aapl!.id, date: `${year}-05-01`, name: 'SELL AAPL', type: 'sell', subtype: 'sell', quantity: -2, price: 210, amount: -420 },
      { accountId: invId, securityId: aapl!.id, date: `${year}-05-15`, name: 'REINVEST AAPL', type: 'buy', subtype: 'dividend reinvestment', quantity: 0.1, price: 210, amount: 21 },
      { accountId: hidden!.id, securityId: aapl!.id, date: `${year}-06-01`, name: 'BUY HIDDEN', type: 'buy', subtype: 'buy', quantity: 1, price: 200, amount: 200 },
    ]);

    const detail = (await app.inject({ method: 'GET', url: `/accounts/${invId}`, headers })).json<AccountDetail>();
    expect(detail.holdings.some((h) => h.ticker === 'CEG')).toBe(false);

    const tradesRes = await app.inject({ method: 'GET', url: '/investments/transactions', headers });
    expect(tradesRes.statusCode).toBe(200);
    const trades = tradesRes.json<InvestmentTransactionPage>();
    expect(trades.total).toBe(2);
    expect(trades.transactions.map((t) => t.name)).toEqual(['SELL AAPL', 'BUY AAPL']);
    expect(trades.years).toEqual([String(year)]);

    const allRes = await app.inject({ method: 'GET', url: '/investments/transactions?kind=all&limit=2&offset=0', headers });
    const all = allRes.json<InvestmentTransactionPage>();
    expect(all.total).toBe(5);
    expect(all.transactions).toHaveLength(2);

    const incomeRes = await app.inject({ method: 'GET', url: '/investments/transactions?kind=income', headers });
    const income = incomeRes.json<InvestmentTransactionPage>();
    expect(income.total).toBe(2);
    expect(income.transactions.map((t) => t.subtype)).toEqual(['dividend reinvestment', 'dividend']);
  });
});
