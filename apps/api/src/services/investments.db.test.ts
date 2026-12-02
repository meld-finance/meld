import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { InvestmentTransactionQuery, type SecurityProfile } from '@meld/shared';
import type { AIProvider } from '../ai/provider';
import { accounts, balanceSnapshots, holdings, investmentTransactions, securities } from '../db/schema';
import { setupTestDb, testDatabaseUrl } from '../test/db';
import { getInvestmentIncome, getInvestmentsSummary, profileSecurities, queryInvestmentTransactions } from './investments';

const TODAY = '2026-10-27';
const FUND: SecurityProfile = { category: 'US total market', assetClasses: { us_stocks: 1 }, sectors: { technology: 1 }, regions: {}, bondTypes: {} };

describe.skipIf(!testDatabaseUrl)('investments (Postgres)', () => {
  let ctx: Awaited<ReturnType<typeof setupTestDb>>;
  let ids: { brokerage: string; joint: string; hidden: string; fund: string; cash: string };

  beforeAll(async () => {
    ctx = await setupTestDb();
  });
  afterAll(async () => {
    await ctx?.sql.end();
  });

  beforeEach(async () => {
    await ctx.reset();
    const db = ctx.db;
    const [brokerage, joint, hidden] = await db
      .insert(accounts)
      .values([
        { source: 'manual', name: 'Brokerage', type: 'investment', subtype: 'brokerage', currentBalance: 12000 },
        { source: 'manual', name: 'Joint', type: 'investment', subtype: 'brokerage', currentBalance: 4000, ownershipPercent: 50 },
        { source: 'manual', name: 'Old IRA', type: 'investment', subtype: 'ira', currentBalance: 999, hidden: true },
      ])
      .returning({ id: accounts.id });
    const [fund, cash] = await db
      .insert(securities)
      .values([
        { tickerSymbol: 'VTI', name: 'Vanguard Total Stock Market ETF', type: 'etf' },
        { tickerSymbol: 'CUR:USD', name: 'Cash', type: 'cash' },
      ])
      .returning({ id: securities.id });
    ids = { brokerage: brokerage!.id, joint: joint!.id, hidden: hidden!.id, fund: fund!.id, cash: cash!.id };
    await db.insert(holdings).values([
      { accountId: ids.brokerage, securityId: ids.fund, quantity: 40, institutionValue: 10000, costBasis: 8000 },
      { accountId: ids.brokerage, securityId: ids.cash, quantity: 2000, institutionValue: 2000 },
      { accountId: ids.joint, securityId: ids.fund, quantity: 16, institutionValue: 4000, costBasis: 3000 },
      { accountId: ids.hidden, securityId: ids.fund, quantity: 4, institutionValue: 999 },
    ]);
  });

  it('summarizes holdings at your share, with the six-month change', async () => {
    await ctx.db.insert(balanceSnapshots).values([
      { date: '2026-04-01', totalAssets: 1, totalLiabilities: 0, netWorth: 1, breakdown: [{ type: 'investment', total: 11000 }] },
      { date: '2026-05-01', totalAssets: 1, totalLiabilities: 0, netWorth: 1, breakdown: [{ type: 'investment', total: 12500 }] },
    ]);
    const s = await getInvestmentsSummary(ctx.db, null, TODAY);
    expect(s.totalValue).toBe(14000);
    expect(s.accounts.map((a) => [a.name, a.value])).toEqual([
      ['Brokerage', 12000],
      ['Joint', 2000],
    ]);
    const joint = s.holdings.find((h) => h.accountId === ids.joint)!;
    expect(joint).toMatchObject({ value: 2000, costBasis: 1500, quantity: 8 });
    // Cash needs no lookup; the fund (held in a visible account) does.
    expect(s.holdings.find((h) => h.securityId === ids.cash)!.profile?.category).toBe('Cash');
    expect(s.unprofiled).toBe(1);
    expect(s.canProfile).toBe(false);
    // The snapshot on or before Apr 27, compared with balances now (12000 + half of 4000).
    expect(s.change).toEqual({ since: '2026-04-01', previous: 11000, current: 14000 });
  });

  it('stores AI profiles and marks unrecognized securities so they are not asked about again', async () => {
    const calls: string[][] = [];
    const ai = {
      profileSecurities: async (list: { ticker: string | null }[]) => {
        calls.push(list.map((s) => s.ticker!));
        return [FUND];
      },
    } as unknown as AIProvider;
    expect(await profileSecurities(ctx.db, ai)).toEqual({ profiled: 1, unrecognized: 0 });
    expect(calls).toEqual([['VTI']]);
    const s = await getInvestmentsSummary(ctx.db, ai, TODAY);
    expect(s.unprofiled).toBe(0);
    expect(s.holdings.find((h) => h.securityId === ids.fund)!.profile).toEqual(FUND);
    expect(await profileSecurities(ctx.db, ai)).toEqual({ profiled: 0, unrecognized: 0 });
  });

  it('totals dividends, interest and reinvestment by period and account, with taxable/retirement and settlement splits', async () => {
    const db = ctx.db;
    const [roth] = await db
      .insert(accounts)
      .values([{ source: 'manual', name: 'Roth IRA', type: 'investment', subtype: 'roth', currentBalance: 8000 }])
      .returning({ id: accounts.id });
    const [spaxx] = await db
      .insert(securities)
      .values([{ tickerSymbol: 'SPAXX', name: 'Fidelity Government Money Market', type: 'mutual fund' }])
      .returning({ id: securities.id });

    const t = (accountId: string, date: string, subtype: string, amount: number, securityId?: string) => ({
      accountId,
      date,
      name: subtype,
      type: subtype.includes('reinvestment') ? 'buy' : 'cash',
      subtype,
      amount,
      ...(securityId ? { securityId } : {}),
    });
    await db.insert(investmentTransactions).values([
      t(ids.brokerage, '2026-03-15', 'qualified dividend', -300, ids.fund),
      t(ids.brokerage, '2026-03-15', 'dividend reinvestment', 300, ids.fund),
      t(ids.brokerage, '2026-04-30', 'dividend', -45, spaxx!.id), // money market dividend counts as settlement
      t(ids.brokerage, '2026-09-30', 'interest', -20), // uninvested sweep interest counts as settlement
      t(ids.joint, '2026-06-30', 'dividend', -100, ids.fund), // half is yours
      t(roth!.id, '2026-06-30', 'dividend', -80, ids.fund),
      t(roth!.id, '2026-06-30', 'dividend reinvestment', 80, ids.fund),
      t(ids.brokerage, '2025-06-30', 'dividend', -200, ids.fund), // last year, within YTD-to-date
      t(ids.brokerage, '2025-11-30', 'dividend', -80, ids.fund), // last year, after today's date
      t(ids.hidden, '2026-06-30', 'dividend', -999, ids.fund),
      t(ids.brokerage, '2026-07-01', 'buy', 500, ids.fund),
    ]);
    const income = await getInvestmentIncome(db, TODAY);
    expect(income.ytd).toEqual({ dividends: 475, interest: 20, reinvested: 380 });
    expect(income.ytdTaxable).toEqual({ dividends: 395, interest: 20, reinvested: 300 });
    expect(income.ytdRetirement).toEqual({ dividends: 80, interest: 0, reinvested: 80 });
    expect(income.ytdSettlement).toBe(65);
    expect(income.previousYtd).toEqual({ dividends: 200, interest: 0, reinvested: 0 });
    expect(income.trailing12).toEqual({ dividends: 555, interest: 20, reinvested: 380 });
    expect(income.months).toHaveLength(24);
    expect(income.months.at(-1)).toEqual({ month: '2026-10', dividends: 0, interest: 0, reinvested: 0 });
    expect(income.months.find((m) => m.month === '2026-03')).toEqual({ month: '2026-03', dividends: 300, interest: 0, reinvested: 300 });
    expect(income.byAccount.map((a) => [a.accountName, a.taxTreatment, a.dividends, a.interest, a.reinvested])).toEqual([
      ['Brokerage', 'taxable', 345, 20, 300],
      ['Roth IRA', 'tax_free', 80, 0, 80],
      ['Joint', 'taxable', 50, 0, 0],
    ]);
  });

  it('annualizes each holding’s payouts from the account’s own history', async () => {
    const t = (accountId: string, date: string, subtype: string, amount: number) => ({
      accountId,
      securityId: ids.fund,
      date,
      name: subtype,
      type: 'cash',
      subtype,
      amount,
    });
    await ctx.db.insert(investmentTransactions).values([
      // A full year of history: no scaling.
      t(ids.brokerage, '2025-06-30', 'buy', 1000),
      t(ids.brokerage, '2026-03-15', 'dividend', -300),
      t(ids.brokerage, '2026-09-15', 'dividend', -300),
      // Linked 73 days ago: two payouts scale to a year, at your half.
      t(ids.joint, '2026-08-15', 'buy', 1000),
      t(ids.joint, '2026-08-31', 'dividend', -100),
      t(ids.joint, '2026-09-30', 'dividend', -100),
    ]);
    const income = await getInvestmentIncome(ctx.db, TODAY);
    expect(income.byHolding).toEqual(
      expect.arrayContaining([
        { accountId: ids.brokerage, securityId: ids.fund, annualIncome: 600, days: 365 },
        { accountId: ids.joint, securityId: ids.fund, annualIncome: 500, days: 73 },
      ]),
    );
    expect(income.byHolding).toHaveLength(2);
  });

  it('drops zero-quantity ghost holdings from summary', async () => {
    const [ghost] = await ctx.db
      .insert(securities)
      .values({ tickerSymbol: 'BABA', name: 'Alibaba', type: 'equity' })
      .returning({ id: securities.id });
    await ctx.db.insert(holdings).values({
      accountId: ids.brokerage,
      securityId: ghost!.id,
      quantity: 0,
      institutionValue: 0,
      costBasis: 2_949,
    });
    const summary = await getInvestmentsSummary(ctx.db, null, TODAY);
    expect(summary.holdings.some((h) => h.ticker === 'BABA')).toBe(false);
    expect(summary.totalValue).toBe(14000);
  });

  it('queries investment transactions by kind (defaulting to trades), account, search, date range, and pagination', async () => {
    const db = ctx.db;
    const [k401] = await db
      .insert(accounts)
      .values([{ source: 'manual', name: '401(k)', type: 'investment', subtype: '401k', currentBalance: 25_000 }])
      .returning({ id: accounts.id });
    const [spaxx, pool] = await db
      .insert(securities)
      .values([
        { tickerSymbol: 'SPAXX', name: 'Fidelity Government Money Market', type: 'cash' },
        // Plaid sometimes types 401(k) stock funds as cash without a cash-sounding name or 5-letter-X MMF ticker.
        { tickerSymbol: 'SP500', name: '401k S&P 500 Equity Index', type: 'cash' },
      ])
      .returning({ id: securities.id });

    await db.insert(investmentTransactions).values([
      { accountId: ids.brokerage, securityId: ids.fund, date: '2026-06-01', name: 'BUY VTI', type: 'buy', subtype: 'buy', quantity: 10, price: 250, amount: 2500 },
      { accountId: ids.brokerage, securityId: ids.fund, date: '2026-08-15', name: 'SELL VTI', type: 'sell', subtype: 'sell', quantity: -5, price: 260, amount: -1300 },
      { accountId: ids.brokerage, securityId: ids.fund, date: '2026-06-15', name: 'REINVEST VTI', type: 'buy', subtype: 'dividend reinvestment', quantity: 0.5, price: 250, amount: 125 },
      { accountId: ids.brokerage, securityId: spaxx!.id, date: '2026-06-16', name: 'BUY SPAXX', type: 'buy', subtype: 'buy', quantity: 100, price: 1, amount: 100 },
      { accountId: ids.brokerage, securityId: ids.cash, date: '2026-06-17', name: 'SWEEP USD', type: 'buy', subtype: 'buy', quantity: 50, price: 1, amount: 50 },
      { accountId: k401!.id, securityId: pool!.id, date: '2026-07-01', name: 'BUY SP500', type: 'buy', subtype: 'buy', quantity: 20, price: 50, amount: 1000 },
      { accountId: ids.brokerage, securityId: ids.fund, date: '2026-06-18', name: 'DIVIDEND VTI', type: 'cash', subtype: 'qualified dividend', amount: -125 },
      { accountId: ids.brokerage, securityId: null, date: '2026-05-01', name: 'Deposit', type: 'cash', subtype: 'deposit', amount: -2500 },
      { accountId: ids.joint, securityId: ids.fund, date: '2026-04-01', name: 'TRANSFER IN', type: 'transfer', subtype: 'transfer', quantity: 10, amount: 2400 },
      { accountId: ids.hidden, securityId: ids.fund, date: '2026-09-01', name: 'BUY HIDDEN', type: 'buy', subtype: 'buy', quantity: 1, price: 250, amount: 250 },
    ]);

    const trades = await queryInvestmentTransactions(db, InvestmentTransactionQuery.parse({}));
    expect(trades.total).toBe(3);
    expect(trades.transactions.map((t) => [t.date, t.type, t.ticker])).toEqual([
      ['2026-08-15', 'sell', 'VTI'],
      ['2026-07-01', 'buy', 'SP500'],
      ['2026-06-01', 'buy', 'VTI'],
    ]);

    const buys = await queryInvestmentTransactions(db, InvestmentTransactionQuery.parse({ kind: 'buys' }));
    expect(buys.transactions.map((t) => t.ticker)).toEqual(['SP500', 'VTI']);

    const sells = await queryInvestmentTransactions(db, InvestmentTransactionQuery.parse({ kind: 'sells' }));
    expect(sells.transactions.map((t) => t.ticker)).toEqual(['VTI']);

    const income = await queryInvestmentTransactions(db, InvestmentTransactionQuery.parse({ kind: 'income' }));
    expect(income.transactions.map((t) => t.subtype)).toEqual(['qualified dividend', 'dividend reinvestment']);

    const transfers = await queryInvestmentTransactions(db, InvestmentTransactionQuery.parse({ kind: 'transfers' }));
    expect(transfers.transactions.map((t) => t.name)).toEqual(['Deposit', 'TRANSFER IN']);

    const all = await queryInvestmentTransactions(db, InvestmentTransactionQuery.parse({ kind: 'all', limit: 3, offset: 3 }));
    expect(all.total).toBe(9);
    expect(all.transactions).toHaveLength(3);

    const searched = await queryInvestmentTransactions(
      db,
      InvestmentTransactionQuery.parse({ kind: 'trades', search: 'SP500', accountId: k401!.id, from: '2026-07-01', to: '2026-07-31' }),
    );
    expect(searched.total).toBe(1);
    expect(searched.transactions[0]?.ticker).toBe('SP500');

    await db.insert(investmentTransactions).values([
      { accountId: ids.brokerage, securityId: ids.fund, date: '2025-11-10', name: 'BUY VTI', type: 'buy', subtype: 'buy', quantity: 2, price: 240, amount: 480 },
      { accountId: ids.brokerage, securityId: ids.fund, date: '2023-03-01', name: 'BUY VTI', type: 'buy', subtype: 'buy', quantity: 3, price: 210, amount: 630 },
      { accountId: ids.hidden, securityId: ids.fund, date: '2022-01-15', name: 'BUY HIDDEN OLD', type: 'buy', subtype: 'buy', quantity: 1, price: 200, amount: 200 },
    ]);

    const multiYear = await queryInvestmentTransactions(db, InvestmentTransactionQuery.parse({}));
    expect(multiYear.years).toEqual(['2026', '2025', '2023']);

    const filteredYear = await queryInvestmentTransactions(
      db,
      InvestmentTransactionQuery.parse({ from: '2026-01-01', to: '2026-12-31' }),
    );
    expect(filteredYear.years).toEqual(['2026', '2025', '2023']);
  });
});
