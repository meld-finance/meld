import { EMPTY_TAX_SETTINGS, type RealizedGainsImportResult, type RealizedGainsPreview, type TaxPlan } from '@meld/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import type { PlaidApi } from 'plaid';
import { accounts, holdings, investmentTransactions, realizedGainImports, realizedGainLots, securities, transactions, userProfile } from '../db/schema';
import { loadEnv } from '../env';
import { buildServer } from '../server';
import type { DocumentStorage } from '../storage';
import { setupTestDb, testDatabaseUrl } from '../test/db';
import {
  deleteRealizedGainsImport,
  getChecklistDone,
  getTaxPlan,
  getTaxSettings,
  importRealizedGainsCsv,
  previewRealizedGainsCsv,
  saveTaxSettings,
  setChecklistDone,
} from './tax';

const TODAY = '2026-06-30';

describe.skipIf(!testDatabaseUrl)('tax plan (Postgres)', () => {
  let ctx: Awaited<ReturnType<typeof setupTestDb>>;

  beforeAll(async () => {
    ctx = await setupTestDb();
  });
  afterAll(async () => {
    await ctx?.sql.end();
  });

  beforeEach(async () => {
    await ctx.reset();
    const db = ctx.db;
    await db.insert(userProfile).values({ id: 1, filingStatus: 'married_joint', state: 'CA', annualGrossIncome: 200_000, birthYear: 1987 });
    const [brokerage, ira, k401, checking] = await db
      .insert(accounts)
      .values([
        { source: 'manual', name: 'Joint brokerage', type: 'investment', subtype: 'brokerage', ownershipPercent: 50 },
        { source: 'manual', name: 'Rollover IRA', type: 'investment', subtype: 'ira', currentBalance: 50_000 },
        { source: 'manual', name: '401(k)', type: 'investment', subtype: '401k' },
        { source: 'manual', name: 'Checking', type: 'depository', subtype: 'checking' },
      ])
      .returning({ id: accounts.id });
    const [stocks, bonds] = await db
      .insert(securities)
      .values([
        {
          tickerSymbol: 'VTI',
          name: 'Total Stock Market',
          type: 'etf',
          profile: { category: 'US total market', assetClasses: { us_stocks: 1 }, sectors: {}, regions: {}, bondTypes: {} },
        },
        { tickerSymbol: 'BND', name: 'Total Bond Market', type: 'fixed income' },
      ])
      .returning({ id: securities.id });
    await db.insert(holdings).values([
      { accountId: brokerage!.id, securityId: stocks!.id, quantity: 10, institutionValue: 1_500, costBasis: 2_000 },
      { accountId: ira!.id, securityId: stocks!.id, quantity: 5, institutionValue: 750, costBasis: 500 },
    ]);
    await db.insert(investmentTransactions).values([
      { accountId: brokerage!.id, securityId: stocks!.id, date: '2026-03-15', name: 'Dividend', type: 'cash', subtype: 'dividend', amount: -200 },
      { accountId: ira!.id, securityId: stocks!.id, date: '2026-03-15', name: 'Dividend', type: 'cash', subtype: 'dividend', amount: -999 },
      { accountId: brokerage!.id, securityId: bonds!.id, date: '2026-02-01', name: 'Buy', type: 'buy', subtype: 'buy', quantity: 100, price: 100, amount: 10_000 },
      { accountId: brokerage!.id, securityId: bonds!.id, date: '2026-05-01', name: 'Sell', type: 'sell', subtype: 'sell', quantity: -100, price: 90, amount: -9_000 },
      { accountId: k401!.id, date: '2026-04-01', name: 'Contribution', type: 'cash', subtype: 'contribution', amount: -5_000 },
    ]);
    await db.insert(transactions).values([
      { accountId: checking!.id, date: '2026-02-01', name: 'Interest', amount: -100, plaidCategoryPrimary: 'INCOME', plaidCategoryDetailed: 'INCOME_INTEREST_EARNED' },
      { accountId: checking!.id, date: '2026-06-15', name: 'Payroll', amount: -8_000, plaidCategoryPrimary: 'INCOME', plaidCategoryDetailed: 'INCOME_SALARY' },
      // Moved out of income by the user.
      { accountId: checking!.id, date: '2026-06-16', name: 'Refund', amount: -500, plaidCategoryPrimary: 'INCOME', plaidCategoryDetailed: 'INCOME_SALARY', category: 'TRANSFER_IN' },
    ]);
  });

  it('counts only taxable accounts, at your ownership share', async () => {
    const plan = await getTaxPlan(ctx.db, 2026, TODAY);
    expect(plan.missing).toEqual([]);
    expect(plan.detected).toMatchObject({
      paychecks: 8_000,
      interest: 100,
      qualifiedDividends: 100,
      ordinaryDividends: 0,
      realizedShortTerm: -500,
      realizedLongTerm: 0,
      sales: 1,
      k401Contributions: 5_000,
      k401Accounts: 1,
      traditionalIraBalance: 50_000,
    });
    expect(plan.harvest).toEqual([
      expect.objectContaining({ ticker: 'VTI', accountName: 'Joint brokerage', value: 750, costBasis: 1_000, gain: -250 }),
    ]);
    expect(plan.federal?.agi).toBeGreaterThan(0);
    expect(plan.calcInputs).toMatchObject({ year: 2026, state: 'CA' });
    expect(plan.state?.state).toBe('CA');
    expect(plan.balanceDue).toBeNull();
    expect(plan.suggestions.map((s) => s.id)).toContain('harvest-losses');
  });

  it('saves inputs per year and uses them', async () => {
    await saveTaxSettings(ctx.db, 2026, { ...EMPTY_TAX_SETTINGS, federalWithheld: 10_000, pretax401k: 20_000 });
    expect((await getTaxSettings(ctx.db, 2026)).federalWithheld).toBe(10_000);
    expect(await getTaxSettings(ctx.db, 2025)).toEqual(EMPTY_TAX_SETTINGS);

    const plan = await getTaxPlan(ctx.db, 2026, TODAY);
    expect(plan.income?.pretax401k).toBe(20_000);
    expect(plan.balanceDue).not.toBeNull();
  });

  it('keeps checklist ticks per year, through settings saves', async () => {
    await setChecklistDone(ctx.db, 2026, 'harvest-losses', true);
    await setChecklistDone(ctx.db, 2026, 'fsa', true);
    await setChecklistDone(ctx.db, 2026, 'fsa', false);
    await saveTaxSettings(ctx.db, 2026, { ...EMPTY_TAX_SETTINGS, federalWithheld: 10_000 });
    expect(await getChecklistDone(ctx.db, 2026)).toEqual(['harvest-losses']);
    expect(await getChecklistDone(ctx.db, 2025)).toEqual([]);
    expect((await getTaxSettings(ctx.db, 2026)).federalWithheld).toBe(10_000);

    const plan = await getTaxPlan(ctx.db, 2026, '2026-11-02');
    expect(plan.checklist.find((c) => c.id === 'harvest-losses')).toMatchObject({ due: '2026-12-31', done: true });
    expect(plan.checklist.find((c) => c.id === 'fsa')?.done).toBe(false);
  });

  it('auto-estimates W-2 wages from paychecks when Profile is blank, and asks when neither exists', async () => {
    await ctx.db.update(userProfile).set({ annualGrossIncome: null });
    const estimated = await getTaxPlan(ctx.db, 2026, TODAY);
    expect(estimated.missing).toEqual([]);
    expect(estimated.incomeSources.wages).toBe('estimated');
    expect(estimated.detected.projectedPaychecks).toBeGreaterThan(15_000);
    expect(estimated.income?.wages).toBeGreaterThan(estimated.detected.projectedPaychecks - (estimated.income?.pretax401k ?? 0));

    await ctx.db.delete(transactions).where(eq(transactions.plaidCategoryDetailed, 'INCOME_SALARY'));
    await ctx.db.update(userProfile).set({ filingStatus: null, annualGrossIncome: null });
    const plan = await getTaxPlan(ctx.db, 2026, TODAY);
    expect(plan.missing).toEqual(['filingStatus', 'income']);
    expect(plan.federal).toBeNull();
    expect(plan.calcInputs).toBeNull();
  });

  it('still lists the deadlines that need no estimate', async () => {
    await ctx.db.update(userProfile).set({ filingStatus: null, birthYear: 1950 });
    await setChecklistDone(ctx.db, 2026, 'fsa', true);
    const plan = await getTaxPlan(ctx.db, 2026, '2026-11-02');
    expect(plan.missing).toEqual(['filingStatus']);
    expect(plan.checklist.map((c) => [c.id, c.done])).toEqual([
      ['rmd', false],
      ['fsa', true],
    ]);
    expect((await getTaxPlan(ctx.db, 2026, '2027-01-02')).checklist).toEqual([]);
  });

  it('adds partner income when filing jointly and keeps your own when filing separately', async () => {
    await saveTaxSettings(ctx.db, 2026, { ...EMPTY_TAX_SETTINGS, pretax401k: 0 });
    await ctx.db
      .update(userProfile)
      .set({
        filingStatus: 'married_joint',
        annualGrossIncome: 200_000,
        annualSelfEmploymentIncome: 25_000,
        partner: { name: 'Jordan', birthYear: 1989, annualGrossIncome: 100_000, annualSelfEmploymentIncome: 15_000 },
      });
    const joint = await getTaxPlan(ctx.db, 2026, TODAY);
    expect(joint.income?.wages).toBe(300_000);
    expect(joint.income?.selfEmployment).toBe(40_000);
    expect(joint.incomeSources).toMatchObject({ wages: 'profile', selfEmployment: 'profile', profileWages: 300_000, profileSelfEmployment: 40_000 });

    await ctx.db.update(userProfile).set({ filingStatus: 'married_separate' });
    const separate = await getTaxPlan(ctx.db, 2026, TODAY);
    expect(separate.income?.wages).toBe(200_000);
    expect(separate.income?.selfEmployment).toBe(25_000);
  });

  it('detects contractor deposits via effectiveSubcategory without auto-applying, and applies additive overrides per year', async () => {
    const [checking] = await ctx.db.select({ id: accounts.id }).from(accounts).where(eq(accounts.type, 'depository'));
    await ctx.db.insert(transactions).values({
      accountId: checking!.id,
      date: '2026-04-01',
      name: 'Client Wire',
      amount: -20_000,
      plaidCategoryPrimary: 'TRANSFER_IN',
      plaidCategoryDetailed: 'TRANSFER_IN_DEPOSIT',
      category: 'INCOME',
      subcategory: 'INCOME_CONTRACTOR',
    });

    const before = await getTaxPlan(ctx.db, 2026, TODAY);
    expect(before.detected.contractorDeposits).toBe(20_000);
    expect(before.detected.projectedContractorDeposits).toBeGreaterThan(39_000);
    expect(before.income?.selfEmployment).toBe(0);
    expect(before.incomeSources.selfEmployment).toBe('none');

    await saveTaxSettings(ctx.db, 2026, {
      ...EMPTY_TAX_SETTINGS,
      wagesOverride: 180_000,
      selfEmploymentIncome: 40_000,
      pretax401k: 0,
    });
    const overridden = await getTaxPlan(ctx.db, 2026, TODAY);
    expect(overridden.income?.wages).toBe(180_000);
    expect(overridden.income?.selfEmployment).toBe(40_000);
    expect(overridden.incomeSources).toMatchObject({ wages: 'override', selfEmployment: 'override' });

    const prevYear = await getTaxPlan(ctx.db, 2025, TODAY);
    expect(prevYear.income?.wages).toBe(200_000);
    expect(prevYear.income?.selfEmployment).toBe(0);
    expect(prevYear.incomeSources).toMatchObject({ wages: 'profile', selfEmployment: 'none' });
  });

  it('applies prior-year capital loss carryforward settings and exposes carryforward out', async () => {
    await saveTaxSettings(ctx.db, 2026, {
      ...EMPTY_TAX_SETTINGS,
      capitalLossCarryforward: { shortTerm: 4_000, longTerm: 2_000 },
    });
    expect((await getTaxSettings(ctx.db, 2026)).capitalLossCarryforward).toEqual({ shortTerm: 4_000, longTerm: 2_000 });

    const plan = await getTaxPlan(ctx.db, 2026, TODAY);
    // Detected in fixture: -$500 realized ST. Plus -$4,000 ST and -$2,000 LT carryforward = -$6,500 total net loss.
    // $3,000 ordinary deduction (all ST), leaving $1,500 ST + $2,000 LT = $3,500 carrying forward to 2027.
    expect(plan.income).toMatchObject({
      shortTermGains: -4_500,
      longTermGains: -2_000,
      capitalLossDeduction: 3_000,
      capitalLossCarryforward: 3_500,
      shortTermLossCarryforwardOut: 1_500,
      longTermLossCarryforwardOut: 2_000,
    });
    expect(plan.calcInputs).toMatchObject({
      shortTermLossCarryforward: 4_000,
      longTermLossCarryforward: 2_000,
    });
    expect(plan.notes.some((n) => n.includes('carries forward to 2027'))).toBe(true);
  });

  it('excludes closed or $0-value ghost holdings from harvest candidates and suggestions', async () => {
    const [brokerage] = await ctx.db.select({ id: accounts.id }).from(accounts).where(eq(accounts.name, 'Joint brokerage'));
    const [baba, ceg] = await ctx.db
      .insert(securities)
      .values([
        { tickerSymbol: 'BABA', name: 'Alibaba', type: 'equity' },
        { tickerSymbol: 'CEG', name: 'Constellation Energy', type: 'equity' },
      ])
      .returning({ id: securities.id });
    await ctx.db.insert(holdings).values([
      { accountId: brokerage!.id, securityId: baba!.id, quantity: 0, institutionValue: 0, costBasis: 2_949 },
      { accountId: brokerage!.id, securityId: ceg!.id, quantity: 10, institutionValue: 0, costBasis: 1_622 },
    ]);

    const withOpen = await getTaxPlan(ctx.db, 2026, TODAY);
    expect(withOpen.harvest.map((h) => h.ticker)).toEqual(['VTI']);

    await ctx.db.delete(holdings).where(eq(holdings.institutionValue, 1_500));
    const ghostsOnly = await getTaxPlan(ctx.db, 2026, TODAY);
    expect(ghostsOnly.harvest).toEqual([]);
    expect(ghostsOnly.suggestions.map((s) => s.id)).not.toContain('harvest-losses');
  });

  it('records harvested loss sales with aggregation, scaling, 30-day rebuy lockout, and harvestSummary math', async () => {
    const [brokerage] = await ctx.db.select({ id: accounts.id }).from(accounts).where(eq(accounts.name, 'Joint brokerage'));
    const [baba] = await ctx.db
      .insert(securities)
      .values({ tickerSymbol: 'BABA', name: 'Alibaba', type: 'equity' })
      .returning({ id: securities.id });

    // Sold within 30 days of TODAY (2026-06-30) in two partial fills on the same day.
    await ctx.db.insert(investmentTransactions).values([
      { accountId: brokerage!.id, securityId: baba!.id, date: '2026-01-10', name: 'Buy BABA', type: 'buy', subtype: 'buy', quantity: 100, price: 50, amount: 5_000 },
      { accountId: brokerage!.id, securityId: baba!.id, date: '2026-06-15', name: 'Sell BABA', type: 'sell', subtype: 'sell', quantity: -60, price: 40, amount: -2_400 },
      { accountId: brokerage!.id, securityId: baba!.id, date: '2026-06-15', name: 'Sell BABA', type: 'sell', subtype: 'sell', quantity: -40, price: 40, amount: -1_600 },
    ]);

    const plan = await getTaxPlan(ctx.db, 2026, TODAY);
    expect(plan.harvestedSales).toHaveLength(2);
    expect(plan.harvestedSales[0]).toMatchObject({
      ticker: 'BABA',
      date: '2026-06-15',
      proceeds: 2_000,
      costBasis: 2_500,
      gain: -500,
      shortTermShare: 1,
      rebuyClearDate: '2026-07-16',
    });
    // Existing BND loss sale on 2026-05-01 is > 30 days before 2026-06-30.
    expect(plan.harvestedSales[1]).toMatchObject({
      ticker: 'BND',
      date: '2026-05-01',
      gain: -500,
      rebuyClearDate: null,
    });
    expect(plan.harvestSummary).toEqual({
      annualDeductionLimit: 3_000,
      harvestedLossesYtd: 1_000,
      netRealizedGainsYtd: -1_000,
      priorCarryforward: 0,
      netCapitalPosition: -1_000,
      remainingForThisYear: 2_000,
      ordinaryDeductionUsed: 1_000,
      carryforwardToNextYear: 0,
      usingBrokerOverride: false,
      verifiedByCsv: false,
    });

    // Realized gain offsets harvested losses and raises remaining room for the year.
    const [nvda] = await ctx.db
      .insert(securities)
      .values({ tickerSymbol: 'NVDA', name: 'NVIDIA', type: 'equity' })
      .returning({ id: securities.id });
    await ctx.db.insert(investmentTransactions).values([
      { accountId: brokerage!.id, securityId: nvda!.id, date: '2026-02-01', name: 'Buy NVDA', type: 'buy', subtype: 'buy', quantity: 100, price: 100, amount: 10_000 },
      { accountId: brokerage!.id, securityId: nvda!.id, date: '2026-06-20', name: 'Sell NVDA', type: 'sell', subtype: 'sell', quantity: -100, price: 160, amount: -16_000 },
    ]);
    const withGains = await getTaxPlan(ctx.db, 2026, TODAY);
    // +$3,000 owned gain - $1,000 owned loss = +$2,000 net realized YTD.
    expect(withGains.harvestSummary).toMatchObject({
      harvestedLossesYtd: 1_000,
      netRealizedGainsYtd: 2_000,
      netCapitalPosition: 2_000,
      remainingForThisYear: 5_000,
      ordinaryDeductionUsed: 0,
      carryforwardToNextYear: 0,
    });

    // Prior-year carryforward pushes past the annual cap and triggers next-year carryforward.
    await saveTaxSettings(ctx.db, 2026, { ...EMPTY_TAX_SETTINGS, capitalLossCarryforward: { shortTerm: 6_000, longTerm: 0 } });
    const overCap = await getTaxPlan(ctx.db, 2026, TODAY);
    expect(overCap.harvestSummary).toMatchObject({
      netRealizedGainsYtd: 2_000,
      priorCarryforward: 6_000,
      netCapitalPosition: -4_000,
      remainingForThisYear: 0,
      ordinaryDeductionUsed: 3_000,
      carryforwardToNextYear: 1_000,
    });

    // Married filing separately uses the $1,500 deduction limit.
    await ctx.db.update(userProfile).set({ filingStatus: 'married_separate' });
    const mfs = await getTaxPlan(ctx.db, 2026, TODAY);
    expect(mfs.harvestSummary).toMatchObject({
      annualDeductionLimit: 1_500,
      remainingForThisYear: 0,
      ordinaryDeductionUsed: 1_500,
      carryforwardToNextYear: 2_500,
    });

    // Broker override flips usingBrokerOverride and replaces detected realized gains.
    await saveTaxSettings(ctx.db, 2026, {
      ...EMPTY_TAX_SETTINGS,
      realizedGainsOverride: { shortTerm: 1_000, longTerm: 500 },
    });
    const override = await getTaxPlan(ctx.db, 2026, TODAY);
    expect(override.harvestSummary).toMatchObject({
      usingBrokerOverride: true,
      netRealizedGainsYtd: 1_500,
      remainingForThisYear: 3_000,
    });
  });

  it('previews, imports, scales, re-uploads idempotently, deletes, and handles routes for broker realized-gains CSVs', async () => {
    const [brokerage] = await ctx.db.select({ id: accounts.id }).from(accounts).where(eq(accounts.name, 'Joint brokerage'));
    await ctx.db.update(accounts).set({ mask: '4321' }).where(eq(accounts.id, brokerage!.id));

    // Add a second taxable brokerage account and a Specific-ID-like ACME position (bought 100 @ 100, 100 @ 200; sold 100 @ 180 on May 2 settlement).
    const [fidelityBrokerage] = await ctx.db
      .insert(accounts)
      .values({ source: 'manual', name: 'Individual Brokerage', type: 'investment', subtype: 'brokerage', mask: '9876' })
      .returning({ id: accounts.id });
    const [acme] = await ctx.db
      .insert(securities)
      .values({ tickerSymbol: 'ACME', name: 'ACME Corp', type: 'equity' })
      .returning({ id: securities.id });
    await ctx.db.insert(holdings).values({
      accountId: fidelityBrokerage!.id,
      securityId: acme!.id,
      quantity: 100,
      institutionValue: 18_000,
      costBasis: 10_000,
    });
    await ctx.db.insert(investmentTransactions).values([
      { accountId: fidelityBrokerage!.id, securityId: acme!.id, date: '2026-01-10', name: 'Buy ACME', type: 'buy', subtype: 'buy', quantity: 100, price: 100, amount: 10_000 },
      { accountId: fidelityBrokerage!.id, securityId: acme!.id, date: '2026-02-10', name: 'Buy ACME', type: 'buy', subtype: 'buy', quantity: 100, price: 200, amount: 20_000 },
      // Settlement date May 4 vs trade date May 1 in CSV.
      { accountId: fidelityBrokerage!.id, securityId: acme!.id, date: '2026-05-04', name: 'Sell ACME', type: 'sell', subtype: 'sell', quantity: -100, price: 180, amount: -18_000 },
    ]);

    // Before CSV upload: ACME has a basis mismatch and BND (in Joint brokerage) is estimated.
    const before = await getTaxPlan(ctx.db, 2026, TODAY);
    expect(before.detected).toMatchObject({ verifiedSales: 0, estimatedSales: 2, basisMismatch: true, realizedRough: true });

    // Upload CSV for Individual Brokerage (9876) only, leaving Joint brokerage (4321) estimated.
    const acmeCsv = [
      'Account,Symbol(CUSIP),Security Description,Quantity,Date Acquired,Date Sold,Proceeds,Cost Basis,Short Term Gain/Loss,Long Term Gain/Loss',
      '"\tX11119876",ACME(000111222),ACME CORP,100.0000,02/10/2026,05/01/2026,"$18,000.00","$20,000.00"," -$2,000.00", --,',
    ].join('\n');

    const preview = await previewRealizedGainsCsv(ctx.db, 2026, {
      filename: 'Realized_Gain_Loss_X11119876.csv',
      csv: acmeCsv,
    });
    expect(preview.broker).toBe('fidelity');
    expect(preview.availableAccounts.map((a) => a.id).sort()).toEqual([brokerage!.id, fidelityBrokerage!.id].sort());
    expect(preview.accounts[0]).toMatchObject({
      accountMask: '9876',
      suggestedAccountId: fidelityBrokerage!.id,
      lotCount: 1,
      saleCount: 1,
      matchedPlaidSales: 1,
    });

    const imported = await importRealizedGainsCsv(ctx.db, 2026, {
      filename: 'Realized_Gain_Loss_X11119876.csv',
      csv: acmeCsv,
      accountMap: { [preview.accounts[0]!.accountKey]: fidelityBrokerage!.id },
    });
    expect(imported).toMatchObject({ broker: 'fidelity', lotCount: 1, saleCount: 1, matchedPlaidSales: 1, shortTermGain: -2_000 });

    const mixed = await getTaxPlan(ctx.db, 2026, TODAY);
    // ACME (-2,000 ST verified) + BND (-500 ST owned share estimated) = -2,500 ST; basisMismatch clears!
    expect(mixed.detected).toMatchObject({
      verifiedSales: 1,
      estimatedSales: 1,
      sales: 2,
      realizedShortTerm: -2_500,
      realizedLongTerm: 0,
      basisMismatch: false,
      realizedRough: false,
    });
    expect(mixed.realizedImports).toHaveLength(1);
    expect(mixed.realizedImports[0]!.filename).toBe('Realized_Gain_Loss_X••••9876.csv');
    expect(mixed.realizedSales.find((s) => s.ticker === 'ACME')).toMatchObject({
      source: 'verified',
      matchedPlaid: true,
      date: '2026-05-01',
      costBasis: 20_000,
      gain: -2_000,
    });
    expect(mixed.harvestedSales.find((s) => s.ticker === 'ACME')).toMatchObject({
      source: 'verified',
      costBasis: 20_000,
      gain: -2_000,
    });

    // Re-uploading a CSV that also covers Joint brokerage (4321, 50% ownership) replaces ACME lots cleanly (no duplicates) and verifies BND too.
    const combinedCsv = [
      'Account,Symbol(CUSIP),Security Description,Quantity,Date Acquired,Date Sold,Proceeds,Cost Basis,Short Term Gain/Loss,Long Term Gain/Loss',
      '"\tX11119876",ACME(000111222),ACME CORP,100.0000,02/10/2026,05/01/2026,"$18,000.00","$20,000.00"," -$2,000.00", --,',
      '"\t55554321",BND(921937835),TOTAL BOND MARKET,100.0000,02/01/2026,05/01/2026,"$9,000.00","$10,000.00"," -$1,000.00", --,',
    ].join('\n');
    const p2 = await previewRealizedGainsCsv(ctx.db, 2026, { filename: 'Combined_2026.csv', csv: combinedCsv });
    expect(p2.accounts.find((a) => a.accountMask === '9876')?.replacesExistingLots).toBe(1);
    await importRealizedGainsCsv(ctx.db, 2026, {
      filename: 'Combined_2026.csv',
      csv: combinedCsv,
      accountMap: Object.fromEntries(p2.accounts.map((a) => [a.accountKey, a.suggestedAccountId])),
    });
    // Orphaned first import batch was dropped; 2 lots exist total.
    expect(await ctx.db.select().from(realizedGainImports)).toHaveLength(1);
    expect(await ctx.db.select().from(realizedGainLots)).toHaveLength(2);

    const allVerified = await getTaxPlan(ctx.db, 2026, TODAY);
    expect(allVerified.detected).toMatchObject({ verifiedSales: 2, estimatedSales: 0, realizedShortTerm: -2_500 });
    expect(allVerified.harvestSummary.verifiedByCsv).toBe(true);

    // Manual realizedGainsOverride still takes precedence over CSV imports.
    await saveTaxSettings(ctx.db, 2026, { ...EMPTY_TAX_SETTINGS, realizedGainsOverride: { shortTerm: 500, longTerm: 250 } });
    const withOverride = await getTaxPlan(ctx.db, 2026, TODAY);
    expect(withOverride.income).toMatchObject({ shortTermGains: 500, longTermGains: 250 });
    expect(withOverride.harvestSummary.usingBrokerOverride).toBe(true);
    expect(withOverride.harvestSummary.verifiedByCsv).toBe(false);
    await saveTaxSettings(ctx.db, 2026, EMPTY_TAX_SETTINGS);

    // Route-level HTTP checks via Fastify inject.
    const env = loadEnv({
      SESSION_SECRET: 'test-session-secret-0123456789abcdef',
      ENCRYPTION_KEY: 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=',
      APP_PASSPHRASE: 'test-passphrase-123',
      ...process.env,
      DATABASE_URL: testDatabaseUrl,
    });
    const plaid = {} as PlaidApi;
    const app = await buildServer({
      env,
      db: ctx.db,
      plaid,
      sync: { db: ctx.db, plaid, encryptionKey: env.ENCRYPTION_KEY },
      ai: null,
      storage: {} as DocumentStorage,
    });
    try {
      const login = await app.inject({ method: 'POST', url: '/auth/login', payload: { passphrase: env.APP_PASSPHRASE } });
      const headers = { authorization: `Bearer ${login.json().token}` };

      const badOfx = [
        'Account Number,Trade Date,Settlement Date,Transaction Type,Transaction Description,Investment Name,Symbol,Shares,Share Price,Principal Amount',
        '12345678,2026-05-01,2026-05-04,Sell,Sell,VTI,VTI,-5,250,1250',
      ].join('\n');
      const ofxRes = await app.inject({
        method: 'POST',
        url: '/tax/realized-gains/preview?year=2026',
        headers,
        payload: { filename: 'OfxDownload.csv', csv: badOfx },
      });
      expect(ofxRes.statusCode).toBe(400);
      expect(ofxRes.json().error).toContain('Cost Basis');

      const previewRes = await app.inject({
        method: 'POST',
        url: '/tax/realized-gains/preview?year=2026',
        headers,
        payload: { filename: 'Combined.csv', csv: combinedCsv },
      });
      expect(previewRes.statusCode).toBe(200);
      const previewJson = previewRes.json() as RealizedGainsPreview;
      expect(previewJson.totals.saleCount).toBe(2);

      const importRes = await app.inject({
        method: 'POST',
        url: '/tax/realized-gains/import?year=2026',
        headers,
        payload: {
          filename: 'Combined.csv',
          csv: combinedCsv,
          accountMap: Object.fromEntries(previewJson.accounts.map((a) => [a.accountKey, a.suggestedAccountId])),
        },
      });
      expect(importRes.statusCode).toBe(200);
      const importedJson = importRes.json() as RealizedGainsImportResult;

      const delRes = await app.inject({
        method: 'DELETE',
        url: `/tax/realized-gains/imports/${importedJson.importId}`,
        headers,
      });
      expect(delRes.statusCode).toBe(200);

      const notFoundRes = await app.inject({
        method: 'DELETE',
        url: `/tax/realized-gains/imports/${importedJson.importId}`,
        headers,
      });
      expect(notFoundRes.statusCode).toBe(404);

      const taxRes = await app.inject({ method: 'GET', url: '/tax?year=2026', headers });
      expect(taxRes.statusCode).toBe(200);
      const afterDelete = taxRes.json() as TaxPlan;
      expect(afterDelete.detected.verifiedSales).toBe(0);
      expect(afterDelete.detected.estimatedSales).toBe(2);
      expect(afterDelete.detected.basisMismatch).toBe(true);
    } finally {
      await app.close();
    }

    await expect(deleteRealizedGainsImport(ctx.db, '00000000-0000-0000-0000-000000000000')).rejects.toThrow(/Import not found/);
  });

  it('supports independent per-partner overrides, additional RSUs, pre-tax benefits, and full-year withholding mode', async () => {
    await ctx.db
      .update(userProfile)
      .set({
        filingStatus: 'married_joint',
        state: 'CA',
        annualGrossIncome: 250_000,
        annualSelfEmploymentIncome: 10_000,
        partner: { name: 'Jordan', birthYear: 1989, annualGrossIncome: 150_000, annualSelfEmploymentIncome: 5_000 },
      });

    await saveTaxSettings(ctx.db, 2026, {
      ...EMPTY_TAX_SETTINGS,
      yourWagesOverride: 63_251,
      additionalRsuIncome: 59_797,
      pretax401k: 9_471,
      pretaxBenefits: 1_326,
      federalWithheld: 22_239,
      stateWithheld: 10_623,
      withholdingMode: 'ytd_pace',
    });

    const ytdPlan = await getTaxPlan(ctx.db, 2026, TODAY);
    expect(ytdPlan.incomeSources).toMatchObject({
      wages: 'override',
      includePartner: true,
      hasPartner: true,
      partnerName: 'Jordan',
      yourProfileWages: 250_000,
      partnerProfileWages: 150_000,
      resolvedWagesGross: 213_251,
    });
    expect(ytdPlan.income?.wages).toBe(213_251 - 9_471 - 1_326);
    expect(ytdPlan.income?.rsuVesting).toBe(59_797);
    expect(ytdPlan.income?.pretaxBenefits).toBe(1_326);
    expect(ytdPlan.calcInputs?.pretaxBenefits).toBe(1_326);
    expect(ytdPlan.detected.rsuWithholdingGap).toBe(0);
    expect(ytdPlan.suggestions.map((s) => s.id)).not.toContain('rsu-withholding-gap');

    await saveTaxSettings(ctx.db, 2026, {
      ...EMPTY_TAX_SETTINGS,
      yourWagesOverride: 63_251,
      additionalRsuIncome: 59_797,
      pretax401k: 9_471,
      pretaxBenefits: 1_326,
      federalWithheld: 22_239,
      stateWithheld: 10_623,
      withholdingMode: 'full_year',
    });
    const fullYearPlan = await getTaxPlan(ctx.db, 2026, TODAY);
    expect(fullYearPlan.balanceDue!).toBeCloseTo(fullYearPlan.totalTax! - (22_239 + 10_623), 1);
    expect(fullYearPlan.balanceDue!).toBeGreaterThan(ytdPlan.balanceDue! + 30_000);
    expect(fullYearPlan.notes.some((n) => n.includes('full-year total'))).toBe(true);

    await saveTaxSettings(ctx.db, 2026, {
      ...EMPTY_TAX_SETTINGS,
      yourWagesOverride: 0,
      partnerSelfEmploymentIncome: 20_000,
      pretax401k: 0,
    });
    const sabbatical = await getTaxPlan(ctx.db, 2026, TODAY);
    expect(sabbatical.income?.wages).toBe(150_000);
    expect(sabbatical.income?.selfEmployment).toBe(30_000);

    await ctx.db.update(userProfile).set({ filingStatus: 'married_separate' });
    const separate = await getTaxPlan(ctx.db, 2026, TODAY);
    expect(separate.incomeSources.includePartner).toBe(false);
    expect(separate.incomeSources.hasPartner).toBe(true);
    expect(separate.income?.wages).toBe(0);
    expect(separate.income?.selfEmployment).toBe(10_000);

    await ctx.db.update(userProfile).set({ filingStatus: 'married_joint' });
    await saveTaxSettings(ctx.db, 2026, {
      ...EMPTY_TAX_SETTINGS,
      wagesOverride: 300_000,
      pretax401k: 0,
    });
    const legacy = await getTaxPlan(ctx.db, 2026, TODAY);
    expect(legacy.income?.wages).toBe(300_000);
    expect(legacy.incomeSources.resolvedWagesGross).toBe(300_000);
  });
});
