import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { accounts, investmentTransactions, securities, transactions } from '../db/schema';
import { setupTestDb, testDatabaseUrl } from '../test/db';
import { getIncomeSummary } from './income';

describe.skipIf(!testDatabaseUrl)('income summary (Postgres)', () => {
  let ctx: Awaited<ReturnType<typeof setupTestDb>>;

  beforeAll(async () => {
    ctx = await setupTestDb();
  });
  afterAll(async () => {
    await ctx?.sql.end();
  });

  beforeEach(async () => {
    await ctx.reset();
  });

  it('combines deposit income with taxable vs retirement passive income and excludes cash-fund sales', async () => {
    const db = ctx.db;
    const [checking, savings, hsaBank, brokerage, jointBrokerage, roth, k401, hiddenInv] = await db
      .insert(accounts)
      .values([
        { source: 'manual', name: 'Checking', type: 'depository', subtype: 'checking', currentBalance: 5000 },
        { source: 'manual', name: 'High-Yield Savings', type: 'depository', subtype: 'savings', currentBalance: 30000 },
        { source: 'manual', name: 'Bank HSA', type: 'depository', subtype: 'hsa', currentBalance: 4000 },
        { source: 'manual', name: 'Brokerage', type: 'investment', subtype: 'brokerage', currentBalance: 50000 },
        { source: 'manual', name: 'Joint Brokerage', type: 'investment', subtype: 'brokerage', currentBalance: 20000, ownershipPercent: 50 },
        { source: 'manual', name: 'Roth IRA', type: 'investment', subtype: 'roth', currentBalance: 40000 },
        { source: 'manual', name: '401(k)', type: 'investment', subtype: '401k', currentBalance: 100000 },
        { source: 'manual', name: 'Hidden Account', type: 'investment', subtype: 'brokerage', currentBalance: 9999, hidden: true },
      ])
      .returning({ id: accounts.id });

    const [vti, spaxx, bond] = await db
      .insert(securities)
      .values([
        { tickerSymbol: 'VTI', name: 'Vanguard Total Stock Market ETF', type: 'etf' },
        { tickerSymbol: 'SPAXX', name: 'Fidelity Government Money Market', type: 'mutual fund' },
        { tickerSymbol: '912828ZT0', name: 'US Treasury Note 4.25% 2028', type: 'fixed income' },
      ])
      .returning({ id: securities.id });

    await db.insert(transactions).values([
      {
        accountId: checking!.id,
        date: '2026-05-01',
        amount: -4000,
        name: 'ACME PAYROLL',
        merchantName: 'Acme Corp',
        plaidCategoryPrimary: 'INCOME',
        plaidCategoryDetailed: 'INCOME_WAGES',
      },
      {
        accountId: checking!.id,
        date: '2025-05-01',
        amount: -3800,
        name: 'ACME PAYROLL',
        merchantName: 'Acme Corp',
        plaidCategoryPrimary: 'INCOME',
        plaidCategoryDetailed: 'INCOME_WAGES',
      },
      {
        accountId: savings!.id,
        date: '2026-05-31',
        amount: -120,
        name: 'INTEREST PAYMENT',
        plaidCategoryPrimary: 'INCOME',
        plaidCategoryDetailed: 'INCOME_INTEREST_EARNED',
      },
      {
        accountId: savings!.id,
        date: '2025-05-31',
        amount: -90,
        name: 'INTEREST PAYMENT',
        plaidCategoryPrimary: 'INCOME',
        plaidCategoryDetailed: 'INCOME_INTEREST_EARNED',
      },
      {
        accountId: hsaBank!.id,
        date: '2026-05-31',
        amount: -15,
        name: 'HSA INTEREST',
        plaidCategoryPrimary: 'INCOME',
        plaidCategoryDetailed: 'INCOME_INTEREST_EARNED',
      },
      {
        // Internal transfer must not count in deposits.
        accountId: checking!.id,
        date: '2026-05-15',
        amount: -1000,
        name: 'Transfer from Brokerage',
        plaidCategoryPrimary: 'TRANSFER_IN',
      },
    ]);

    await db.insert(investmentTransactions).values([
      // Brokerage: SPAXX money market dividend -> settlementInterest
      {
        accountId: brokerage!.id,
        securityId: spaxx!.id,
        date: '2026-05-31',
        name: 'SPAXX DIVIDEND',
        type: 'cash',
        subtype: 'dividend',
        amount: -60,
      },
      // Brokerage: uninvested cash sweep interest -> settlementInterest
      {
        accountId: brokerage!.id,
        date: '2026-05-31',
        name: 'CASH SWEEP INTEREST',
        type: 'cash',
        subtype: 'interest',
        amount: -4,
      },
      // Brokerage: bond coupon interest -> bondInterest
      {
        accountId: brokerage!.id,
        securityId: bond!.id,
        date: '2026-05-15',
        name: 'TREASURY INTEREST',
        type: 'cash',
        subtype: 'interest',
        amount: -210,
      },
      // Brokerage: stock ETF dividend (paid out)
      {
        accountId: brokerage!.id,
        securityId: vti!.id,
        date: '2026-03-26',
        name: 'VTI DIVIDEND',
        type: 'cash',
        subtype: 'qualified dividend',
        amount: -150,
      },
      // Joint brokerage (50% ownership): $100 dividend -> $50 yours, reinvested
      {
        accountId: jointBrokerage!.id,
        securityId: vti!.id,
        date: '2026-03-26',
        name: 'VTI DIVIDEND',
        type: 'cash',
        subtype: 'qualified dividend',
        amount: -100,
      },
      {
        accountId: jointBrokerage!.id,
        securityId: vti!.id,
        date: '2026-03-26',
        name: 'VTI REINVEST',
        type: 'buy',
        subtype: 'dividend reinvestment',
        amount: 100,
      },
      // Prior-year brokerage dividend for YoY comparison
      {
        accountId: brokerage!.id,
        securityId: vti!.id,
        date: '2025-03-26',
        name: 'VTI DIVIDEND',
        type: 'cash',
        subtype: 'qualified dividend',
        amount: -120,
      },
      // Retirement accounts: Roth + 401(k)
      {
        accountId: roth!.id,
        securityId: vti!.id,
        date: '2026-03-26',
        name: 'VTI DIVIDEND',
        type: 'cash',
        subtype: 'qualified dividend',
        amount: -200,
      },
      {
        accountId: roth!.id,
        securityId: vti!.id,
        date: '2026-03-26',
        name: 'VTI REINVEST',
        type: 'buy',
        subtype: 'dividend reinvestment',
        amount: 200,
      },
      {
        accountId: k401!.id,
        securityId: spaxx!.id,
        date: '2026-05-31',
        name: 'MMF DIVIDEND',
        type: 'cash',
        subtype: 'dividend',
        amount: -40,
      },
      // Hidden account must be excluded
      {
        accountId: hiddenInv!.id,
        securityId: vti!.id,
        date: '2026-05-31',
        name: 'HIDDEN DIVIDEND',
        type: 'cash',
        subtype: 'dividend',
        amount: -999,
      },
      // Sales: VTI taxable sale counts, SPAXX cash-fund redemption and Roth sale do not
      {
        accountId: brokerage!.id,
        securityId: vti!.id,
        date: '2026-06-01',
        name: 'SELL VTI',
        type: 'sell',
        subtype: 'sell',
        amount: -1000,
      },
      {
        accountId: brokerage!.id,
        securityId: spaxx!.id,
        date: '2026-06-02',
        name: 'SELL SPAXX',
        type: 'sell',
        subtype: 'sell',
        amount: -500,
      },
      {
        accountId: roth!.id,
        securityId: vti!.id,
        date: '2026-06-03',
        name: 'SELL VTI IN ROTH',
        type: 'sell',
        subtype: 'sell',
        amount: -1000,
      },
    ]);

    const summary = await getIncomeSummary(db, '2026-01-01', '2026-10-31');

    expect(summary.deposits.amount).toBe(4135);
    expect(summary.deposits.previous).toBe(3890);
    expect(summary.deposits.bankInterest).toBe(135);
    expect(summary.deposits.previousBankInterest).toBe(90);

    expect(summary.passive.taxable).toEqual({
      bankInterest: 120,
      previousBankInterest: 90,
      settlementInterest: 64,
      previousSettlementInterest: 0,
      dividends: 200,
      previousDividends: 120,
      bondInterest: 210,
      previousBondInterest: 0,
      reinvested: 50,
      previousReinvested: 0,
      paidOut: 544,
      previousPaidOut: 210,
      total: 594,
      previousTotal: 210,
    });

    expect(summary.passive.retirement).toEqual({
      bankInterest: 15,
      previousBankInterest: 0,
      settlementInterest: 40,
      previousSettlementInterest: 0,
      dividends: 200,
      previousDividends: 0,
      bondInterest: 0,
      previousBondInterest: 0,
      reinvested: 200,
      previousReinvested: 0,
      paidOut: 55,
      previousPaidOut: 0,
      total: 255,
      previousTotal: 0,
    });

    expect(summary.passive.total).toBe(849);
    expect(summary.passive.previousTotal).toBe(210);
    expect(summary.passive.taxableSalesCount).toBe(1);

    expect(summary.passive.byAccount.map((a) => [a.accountName, a.bucket, a.total, a.previous])).toEqual([
      ['Brokerage', 'taxable', 424, 120],
      ['Roth IRA', 'retirement', 200, 0],
      ['High-Yield Savings', 'taxable', 120, 90],
      ['Joint Brokerage', 'taxable', 50, 0],
      ['401(k)', 'retirement', 40, 0],
      ['Bank HSA', 'retirement', 15, 0],
    ]);
  });
});
