import { DEFAULT_ALERT_SETTINGS, EMPTY_TAX_SETTINGS, type EquityGrant, type EquityGrantExtraction, type EquitySummary } from '@meld/shared';
import type { PlaidApi } from 'plaid';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createChatTools, runTool } from '../ai/chat-tools';
import type { AIProvider } from '../ai/provider';
import { accounts, documents, equityGrants, holdings, investmentTransactions, priceHistory, securities, userProfile } from '../db/schema';
import { loadEnv } from '../env';
import { buildServer } from '../server';
import type { DocumentStorage } from '../storage';
import { setupTestDb, testDatabaseUrl } from '../test/db';
import { saveAlertSettings } from './alert-settings';
import { alertChecksSettled, evaluateAlerts, listAlerts, type AlertCandidate } from './alerts';
import { confirmVest, createGrant, getEquitySummary, recordHoldingVestedSnapshots } from './equity';
import { getInvestmentsSummary } from './investments';
import { getNetWorth } from './overview';
import { pruneOrphanDocuments } from './documents';
import { getTaxPlan, saveTaxSettings } from './tax';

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

const PDF = Buffer.from('%PDF-1.7\nfake grant\n%%EOF');

const fakeAI: AIProvider = {
  name: 'fake',
  listChatModels: async () => [],
  extractInsurancePolicy: () => Promise.reject(new Error('not used')),
  async extractEquityGrantFromPdf() {
    return {
      draft: {
        kind: 'rsu',
        employer: 'Acme Corp',
        name: '2026 Grant',
        ticker: 'ACME',
        manualPrice: null,
        priceAsOf: null,
        grantDate: '2026-01-15',
        grantNumberMask: '4321',
        totalShares: 400,
        linkedAccountId: null,
        withholdingMethod: 'sell_to_cover',
        federalWithholdingRate: null,
        stateWithholdingRate: null,
        status: 'active',
        notes: null,
        vests: [
          { vestDate: '2026-05-15', shares: 100, status: 'scheduled', vestPrice: null, sharesWithheld: null, taxWithheld: null },
          { vestDate: '2026-11-15', shares: 100, status: 'scheduled', vestPrice: null, sharesWithheld: null, taxWithheld: null },
          { vestDate: '2027-05-15', shares: 200, status: 'scheduled', vestPrice: null, sharesWithheld: null, taxWithheld: null },
        ],
      },
      warnings: [],
    };
  },
  async extractEquityGrantFromText() {
    return this.extractEquityGrantFromPdf(PDF);
  },
  estimatePropertyValue: () => Promise.reject(new Error('not used')),
  estimateVehicleValue: () => Promise.reject(new Error('not used')),
  profileSecurities: () => Promise.reject(new Error('not used')),
  chat: () => Promise.reject(new Error('not used')),
};

function pdfForm(data = PDF) {
  const form = new FormData();
  form.append('file', new Blob([data], { type: 'application/pdf' }), 'grant.pdf');
  return form;
}

const TODAY = '2026-06-30';

describe.skipIf(!testDatabaseUrl)('equity grants, vested guard & tax integration (Postgres)', () => {
  let ctx: Awaited<ReturnType<typeof setupTestDb>>;
  let app: Awaited<ReturnType<typeof buildServer>>;
  let headers: Record<string, string>;
  const storage = new MemoryStorage();

  beforeAll(async () => {
    ctx = await setupTestDb();
    const env = loadEnv({ ...process.env, DATABASE_URL: testDatabaseUrl });
    const plaid = {} as PlaidApi;
    app = await buildServer({
      env,
      db: ctx.db,
      plaid,
      sync: { db: ctx.db, plaid, encryptionKey: env.ENCRYPTION_KEY },
      ai: fakeAI,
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
    await alertChecksSettled();
    await ctx.reset();
    storage.files.clear();
  });

  afterAll(async () => {
    await alertChecksSettled();
  });

  it('extracts PDF/table drafts, persists grants & documents, protects docs from pruning, and confirms vests', async () => {
    const extractRes = await app.inject({ method: 'POST', url: '/equity/extract', headers, payload: pdfForm() });
    expect(extractRes.statusCode).toBe(200);
    const extracted = extractRes.json<EquityGrantExtraction>();
    expect(extracted.draft).toMatchObject({ employer: 'Acme Corp', ticker: 'ACME', documentId: extracted.documentId });
    expect(storage.files.size).toBe(1);

    const textRes = await app.inject({
      method: 'POST',
      url: '/equity/extract-text',
      headers,
      payload: { text: '2026-05-15 100 shares ACME' },
    });
    expect(textRes.statusCode).toBe(200);
    expect(textRes.json<EquityGrantExtraction>().documentId).toBeNull();

    // Seed cached price history so getGrant/getEquitySummary don't need network access.
    await ctx.db.insert(priceHistory).values({
      ticker: 'ACME',
      closes: { '2026-05-15': 100, '2026-06-30': 120 },
      fetchedAt: new Date(),
    });

    const saveRes = await app.inject({ method: 'POST', url: '/equity', headers, payload: extracted.draft });
    expect(saveRes.statusCode).toBe(200);
    const created = saveRes.json<EquityGrant>();
    expect(created.vests).toHaveLength(3);

    // Attached grant PDFs must NOT be deleted by pruneOrphanDocuments.
    expect(await pruneOrphanDocuments(ctx.db, storage, -1000)).toBe(0);
    expect(storage.files.size).toBe(1);

    const summary = await getEquitySummary(ctx.db, async () => null, TODAY, { refresh: 'none' });
    expect(summary.grants).toHaveLength(1);
    const g = summary.grants[0]!;
    expect(g.currentPrice).toBe(120);
    expect(g.vests[0]).toMatchObject({ vestDate: '2026-05-15', needsConfirmation: true, price: 100, grossValue: 10_000 });
    expect(g.unvestedShares).toBe(400);
    expect(summary.totalUnvestedGross).toBe(10_000 + 300 * 120);

    // Confirming the May vest updates vestedShares and marks it confirmed.
    const confirmed = await confirmVest(
      ctx.db,
      g.vests[0]!.id,
      { status: 'vested', vestPrice: 105, sharesWithheld: null, taxWithheld: 3500 },
      async () => null,
      TODAY,
      { refresh: 'none' },
    );
    expect(confirmed.vestedShares).toBe(100);
    expect(confirmed.unvestedShares).toBe(300);

    // Deleting the grant cleans up the attached document.
    const delRes = await app.inject({ method: 'DELETE', url: `/equity/${created.id}`, headers });
    expect(delRes.statusCode).toBe(200);
    expect(storage.files.size).toBe(0);
    expect(await ctx.db.select().from(documents)).toEqual([]);
    expect(await ctx.db.select().from(equityGrants)).toEqual([]);

    const routeSummary = await app.inject({ method: 'GET', url: '/equity', headers });
    expect(routeSummary.statusCode).toBe(200);
    expect(routeSummary.json<EquitySummary>().grants).toEqual([]);
  });

  it('excludes unvested RSUs and Plaid unvested stock-plan excess from Net Worth and portfolio totals', async () => {
    const [stockPlan, brokerage] = await ctx.db
      .insert(accounts)
      .values([
        { source: 'plaid', name: 'E*TRADE Stock Plan', type: 'investment', subtype: 'stock plan', currentBalance: 50_000 },
        { source: 'plaid', name: 'Fidelity Brokerage', type: 'investment', subtype: 'brokerage', currentBalance: 10_000 },
      ])
      .returning({ id: accounts.id });
    const [acme, vti] = await ctx.db
      .insert(securities)
      .values([
        { tickerSymbol: 'ACME', name: 'Acme Corp', type: 'equity' },
        { tickerSymbol: 'VTI', name: 'Total Market', type: 'etf' },
      ])
      .returning({ id: securities.id });
    await ctx.db.insert(holdings).values([
      // 500 total shares ($50k), only 100 shares ($10k) vested.
      { accountId: stockPlan!.id, securityId: acme!.id, quantity: 500, institutionPrice: 100, institutionValue: 50_000, vestedQuantity: 100, vestedValue: 10_000 },
      { accountId: brokerage!.id, securityId: vti!.id, quantity: 100, institutionPrice: 100, institutionValue: 10_000 },
    ]);

    await createGrant(
      ctx.db,
      {
        kind: 'rsu',
        employer: 'Acme Corp',
        name: '2026 RSU',
        ticker: 'ACME',
        manualPrice: 100,
        priceAsOf: TODAY,
        grantDate: '2026-01-01',
        grantNumberMask: null,
        totalShares: 400,
        linkedAccountId: stockPlan!.id,
        withholdingMethod: 'sell_to_cover',
        federalWithholdingRate: 22,
        stateWithholdingRate: 10.23,
        status: 'active',
        documentId: null,
        notes: null,
        vests: [{ vestDate: '2027-01-01', shares: 400, status: 'scheduled', vestPrice: null, sharesWithheld: null, taxWithheld: null }],
      },
      async () => null,
      TODAY,
      { refresh: 'none' },
    );

    const nw = await getNetWorth(ctx.db);
    // Only the $10k vested portion of Stock Plan + $10k Brokerage count; $40k unvested + manual $40k RSU grant stay out.
    expect(nw.netWorth).toBe(20_000);

    const inv = await getInvestmentsSummary(ctx.db, null, TODAY);
    expect(inv.totalValue).toBe(20_000);
    expect(inv.holdings.find((h) => h.accountId === stockPlan!.id)).toMatchObject({ quantity: 100, value: 10_000 });
  });

  it('adds RSU vesting to Tax income, detects withholding gap & $0 basis, flags RSU wash sales, and exposes get_equity_grants', async () => {
    await ctx.db.insert(userProfile).values({
      id: 1,
      filingStatus: 'single',
      state: 'CA',
      annualGrossIncome: 300_000,
      birthYear: 1988,
    });
    const [brokerage] = await ctx.db
      .insert(accounts)
      .values({ source: 'manual', name: 'Brokerage', type: 'investment', subtype: 'brokerage', currentBalance: 20_000 })
      .returning({ id: accounts.id });
    const [acme, lossStock] = await ctx.db
      .insert(securities)
      .values([
        { tickerSymbol: 'ACME', name: 'Acme Corp', type: 'equity' },
        { tickerSymbol: 'ACME', name: 'Acme Corp Loss Lot', type: 'equity' },
      ])
      .returning({ id: securities.id });
    await ctx.db.insert(holdings).values([
      { accountId: brokerage!.id, securityId: acme!.id, quantity: 100, institutionValue: 10_000, costBasis: 0 },
      { accountId: brokerage!.id, securityId: lossStock!.id, quantity: 100, institutionValue: 8_000, costBasis: 12_000 },
    ]);
    await ctx.db.insert(priceHistory).values({
      ticker: 'ACME',
      closes: { '2026-06-15': 100, '2026-06-30': 100 },
      fetchedAt: new Date(),
    });

    await createGrant(
      ctx.db,
      {
        kind: 'rsu',
        employer: 'Acme Corp',
        name: '2026 RSU',
        ticker: 'ACME',
        manualPrice: null,
        priceAsOf: null,
        grantDate: '2025-01-01',
        grantNumberMask: null,
        totalShares: 1000,
        linkedAccountId: brokerage!.id,
        withholdingMethod: 'sell_to_cover',
        federalWithholdingRate: 22,
        stateWithholdingRate: 10.23,
        status: 'active',
        documentId: null,
        notes: null,
        vests: [
          { vestDate: '2026-06-15', shares: 500, status: 'vested', vestPrice: 100, sharesWithheld: null, taxWithheld: null },
          { vestDate: '2026-07-15', shares: 500, status: 'scheduled', vestPrice: null, sharesWithheld: null, taxWithheld: null },
        ],
      },
      async () => null,
      TODAY,
      { refresh: 'none' },
    );

    const plan = await getTaxPlan(ctx.db, 2026, TODAY);
    expect(plan.income?.wages).toBe(300_000);
    expect(plan.income?.rsuVesting).toBe(100_000);
    expect(plan.detected.rsuVestedYtd).toBe(50_000);
    expect(plan.detected.rsuScheduledRemaining).toBe(50_000);
    // 22% + 10.23% = 32.23% on $100k = $32,230; at $300k-$400k single CA (35% fed + 9.3% CA + 0.9% Addl Medicare, partially offset by SALT), gap is ~$9.9k.
    expect(plan.detected.rsuWithholdingGap).toBeGreaterThan(9_000);
    expect(plan.detected.rsuZeroBasisTickers).toEqual(['ACME']);
    expect(plan.suggestions.map((s) => s.id)).toEqual(expect.arrayContaining(['rsu-withholding-gap', 'rsu-cost-basis']));
    expect(plan.harvest[0]).toMatchObject({ recentVest: '2026-06-15', upcomingVest: '2026-07-15' });

    // Per-year wagesOverride replaces Profile W-2 cash pay while RSU vests remain additive.
    await saveTaxSettings(ctx.db, 2026, { ...EMPTY_TAX_SETTINGS, wagesOverride: 200_000 });
    const overridden = await getTaxPlan(ctx.db, 2026, TODAY);
    expect(overridden.income?.wages).toBe(200_000);
    expect(overridden.income?.rsuVesting).toBe(100_000);

    // Ask Meld / MCP tool exposes the grant summary cleanly.
    const tools = createChatTools(ctx.db);
    const equityTool = tools.find((t) => t.name === 'get_equity_grants');
    const toolRes = await runTool(equityTool, { includeVests: false });
    expect(toolRes.isError).toBe(false);
    expect(JSON.parse(toolRes.content)).toMatchObject({
      totalUnvestedGross: 50_000,
      grants: [expect.objectContaining({ employer: 'Acme Corp', ticker: 'ACME' })],
    });
  });

  it('auto-matches tracked vests, detects unrecorded vests (txns + holding deltas), raises info alerts, and auto-clears on confirm/dismiss', async () => {
    await ctx.db.insert(userProfile).values({
      id: 1,
      filingStatus: 'single',
      state: 'CA',
      annualGrossIncome: 200_000,
      birthYear: 1990,
    });
    await saveAlertSettings(ctx.db, { ...DEFAULT_ALERT_SETTINGS, ntfyUrl: 'https://ntfy.example/meld', estate: false });

    const [stockPlan] = await ctx.db
      .insert(accounts)
      .values({ source: 'plaid', name: 'E*TRADE Stock Plan', type: 'investment', subtype: 'stock plan', currentBalance: 50_000 })
      .returning({ id: accounts.id });
    const [acme, beta, gamma] = await ctx.db
      .insert(securities)
      .values([
        { tickerSymbol: 'ACME', name: 'Acme Corp', type: 'equity', closePrice: 100, closePriceAsOf: TODAY },
        { tickerSymbol: 'BETA', name: 'Beta Labs', type: 'equity', closePrice: 80, closePriceAsOf: TODAY },
        { tickerSymbol: 'GAMA', name: 'Gamma Co', type: 'equity', closePrice: 50, closePriceAsOf: TODAY },
      ])
      .returning({ id: securities.id });

    // 1. Tracked grant with a past-due vest that matches a synced Plaid delivery + sell-to-cover.
    const grant = await createGrant(
      ctx.db,
      {
        kind: 'rsu',
        employer: 'Acme Corp',
        name: '2025 RSU',
        ticker: 'ACME',
        manualPrice: null,
        priceAsOf: null,
        grantDate: '2025-05-15',
        grantNumberMask: null,
        totalShares: 200,
        linkedAccountId: stockPlan!.id,
        withholdingMethod: 'sell_to_cover',
        federalWithholdingRate: 22,
        stateWithholdingRate: 10.23,
        status: 'active',
        documentId: null,
        notes: null,
        vests: [
          { vestDate: '2026-05-15', shares: 100, status: 'scheduled', vestPrice: null, sharesWithheld: null, taxWithheld: null },
          { vestDate: '2026-11-15', shares: 100, status: 'scheduled', vestPrice: null, sharesWithheld: null, taxWithheld: null },
        ],
      },
      async () => null,
      TODAY,
      { refresh: 'none' },
    );

    const [acmeDelivery, , betaDelivery] = await ctx.db
      .insert(investmentTransactions)
      .values([
        {
          accountId: stockPlan!.id,
          securityId: acme!.id,
          plaidInvestmentTransactionId: 'plaid-acme-vest',
          date: '2026-05-16',
          name: 'RSU RELEASE SHARES DEPOSITED',
          type: 'transfer',
          subtype: 'transfer',
          quantity: 100,
          price: 0,
          amount: 0,
        },
        {
          accountId: stockPlan!.id,
          securityId: acme!.id,
          plaidInvestmentTransactionId: 'plaid-acme-stc',
          date: '2026-05-16',
          name: 'SELL TO COVER TAXES',
          type: 'sell',
          subtype: 'sell',
          quantity: -34,
          price: 105,
          amount: -3570,
        },
        // 2. Unrecorded vest from Plaid stock-plan transfer (BETA)
        {
          accountId: stockPlan!.id,
          securityId: beta!.id,
          plaidInvestmentTransactionId: 'plaid-beta-vest',
          date: '2026-06-10',
          name: 'RESTRICTED STOCK RELEASE',
          type: 'transfer',
          subtype: 'transfer',
          quantity: 50,
          price: 80,
          amount: 0,
        },
      ])
      .returning({ id: investmentTransactions.id });

    // 3. Unrecorded vest from holding vestedQuantity snapshots (GAMA, no vest transaction)
    await ctx.db.insert(holdings).values({
      accountId: stockPlan!.id,
      securityId: gamma!.id,
      quantity: 300,
      institutionPrice: 50,
      institutionValue: 15_000,
      vestedQuantity: 100,
      vestedValue: 5_000,
    });
    expect(await recordHoldingVestedSnapshots(ctx.db, '2026-06-01')).toBe(1);
    await ctx.db.delete(holdings);
    await ctx.db.insert(holdings).values({
      accountId: stockPlan!.id,
      securityId: gamma!.id,
      quantity: 300,
      institutionPrice: 52,
      institutionValue: 15_600,
      vestedQuantity: 140,
      vestedValue: 7_280,
    });
    expect(await recordHoldingVestedSnapshots(ctx.db, '2026-06-20')).toBe(1);

    // Summary shows suggestedMatch on tracked vest + 2 unrecorded detectedVests (BETA txn + GAMA delta).
    const summary = await getEquitySummary(ctx.db, async () => null, TODAY, { refresh: 'none' });
    const trackedVest = summary.grants[0]!.vests[0]!;
    expect(trackedVest.suggestedMatch).toMatchObject({
      txnId: acmeDelivery!.id,
      vestPrice: 105,
      sharesWithheld: 34,
      taxWithheld: 3570,
    });
    expect(summary.detectedVests.map((d) => [d.ticker, d.source, d.sharesDelivered]).sort()).toEqual([
      ['BETA', 'transaction', 50],
      ['GAMA', 'holding_delta', 40],
    ]);

    // Alerts: opens two info-level equity_vest alerts, NOT pushed via ntfy by default (pushMinSeverity='warning').
    const pushed: AlertCandidate[] = [];
    await evaluateAlerts(ctx.db, async (a) => void pushed.push(a), TODAY);
    const openAlerts = (await listAlerts(ctx.db)).alerts.filter((a) => !a.resolvedAt);
    expect(openAlerts.map((a) => [a.type, a.severity]).sort()).toEqual([
      ['equity_vest', 'info'],
      ['equity_vest', 'info'],
    ]);
    expect(pushed).toHaveLength(0);

    // Confirm tracked vest via PATCH route -> resolves tracked confirmation alert.
    const patchRes = await app.inject({
      method: 'PATCH',
      url: `/equity/vests/${trackedVest.id}`,
      headers,
      payload: {
        status: 'vested',
        vestPrice: 105,
        sharesWithheld: 34,
        taxWithheld: 3570,
        matchedTxnId: acmeDelivery!.id,
      },
    });
    expect(patchRes.statusCode).toBe(200);
    await alertChecksSettled();

    // Confirm BETA unrecorded vest as a new grant via POST /equity/detected/confirm.
    const betaDetected = summary.detectedVests.find((d) => d.ticker === 'BETA')!;
    const confirmDetectedRes = await app.inject({
      method: 'POST',
      url: '/equity/detected/confirm',
      headers,
      payload: {
        key: betaDetected.key,
        action: 'create_grant',
        grantId: null,
        employer: 'Beta Labs',
        grantName: '2026 BETA vest',
        ticker: 'BETA',
        accountId: stockPlan!.id,
        vestDate: betaDetected.date,
        shares: 75,
        vestPrice: 80,
        sharesWithheld: 25,
        taxWithheld: 2000,
        matchedTxnId: betaDelivery!.id,
      },
    });
    expect(confirmDetectedRes.statusCode).toBe(200);
    expect(confirmDetectedRes.json<EquityGrant>()).toMatchObject({
      employer: 'Beta Labs',
      ticker: 'BETA',
      vestedShares: 75,
    });

    // Dismiss GAMA delta detection via POST /equity/detected/dismiss.
    const gamaDetected = summary.detectedVests.find((d) => d.ticker === 'GAMA')!;
    const dismissRes = await app.inject({
      method: 'POST',
      url: '/equity/detected/dismiss',
      headers,
      payload: { key: gamaDetected.key, reason: 'not_a_vest' },
    });
    expect(dismissRes.statusCode).toBe(200);
    await alertChecksSettled();

    // Re-evaluate at TODAY: all detectedVests are gone and both equity_vest alerts auto-resolved!
    const afterSummary = await getEquitySummary(ctx.db, async () => null, TODAY, { refresh: 'none' });
    expect(afterSummary.detectedVests).toEqual([]);
    await evaluateAlerts(ctx.db, async () => {}, TODAY);
    const remainingOpen = (await listAlerts(ctx.db)).alerts.filter((a) => !a.resolvedAt && a.type === 'equity_vest');
    expect(remainingOpen).toEqual([]);

    // Confirmed BETA vest (75 * $80 = $6,000) + ACME vest (100 * $105 = $10,500) + scheduled Nov ACME (100 * $100 = $10,000) = $26,500 RSU income in Tax!
    const plan = await getTaxPlan(ctx.db, 2026, TODAY);
    expect(plan.detected.rsuVestedYtd).toBe(16_500);
    expect(plan.income?.rsuVesting).toBe(26_500);
    expect(grant.id).toBeTruthy();
  });

  it('preserves already-vested tranches in Equity YTD, Tax, and wash-sale checks when a grant is marked forfeited', async () => {
    await ctx.db.insert(userProfile).values({
      id: 1,
      filingStatus: 'single',
      state: 'CA',
      annualGrossIncome: 100_000,
      birthYear: 1988,
    });
    const [brokerage] = await ctx.db
      .insert(accounts)
      .values({ source: 'manual', name: 'Brokerage', type: 'investment', subtype: 'brokerage', currentBalance: 18_000 })
      .returning({ id: accounts.id });
    const [zeroBasis, lossLot, neverVested] = await ctx.db
      .insert(securities)
      .values([
        { tickerSymbol: 'OLD', name: 'Former Employer Zero Basis', type: 'equity' },
        { tickerSymbol: 'OLD', name: 'Former Employer Loss Lot', type: 'equity' },
        { tickerSymbol: 'NONE', name: 'Never Vested Co', type: 'equity' },
      ])
      .returning({ id: securities.id });
    await ctx.db.insert(holdings).values([
      { accountId: brokerage!.id, securityId: zeroBasis!.id, quantity: 100, institutionValue: 10_000, costBasis: 0 },
      { accountId: brokerage!.id, securityId: lossLot!.id, quantity: 100, institutionValue: 8_000, costBasis: 12_000 },
      { accountId: brokerage!.id, securityId: neverVested!.id, quantity: 10, institutionValue: 1_000, costBasis: 0 },
    ]);

    await createGrant(
      ctx.db,
      {
        kind: 'rsu',
        employer: 'Former Co',
        name: '2025 RSU',
        ticker: 'OLD',
        manualPrice: 100,
        priceAsOf: TODAY,
        grantDate: '2025-01-01',
        grantNumberMask: null,
        totalShares: 1000,
        linkedAccountId: brokerage!.id,
        withholdingMethod: 'sell_to_cover',
        federalWithholdingRate: 22,
        stateWithholdingRate: 10.23,
        status: 'forfeited',
        documentId: null,
        notes: null,
        vests: [
          { vestDate: '2026-06-15', shares: 500, status: 'vested', vestPrice: 100, sharesWithheld: null, taxWithheld: null },
          { vestDate: '2026-07-15', shares: 500, status: 'scheduled', vestPrice: null, sharesWithheld: null, taxWithheld: null },
        ],
      },
      async () => null,
      TODAY,
      { refresh: 'none' },
    );

    await createGrant(
      ctx.db,
      {
        kind: 'rsu',
        employer: 'Never Vested Co',
        name: '2026 RSU',
        ticker: 'NONE',
        manualPrice: 50,
        priceAsOf: TODAY,
        grantDate: '2026-01-01',
        grantNumberMask: null,
        totalShares: 200,
        linkedAccountId: brokerage!.id,
        withholdingMethod: 'sell_to_cover',
        federalWithholdingRate: 22,
        stateWithholdingRate: 10.23,
        status: 'forfeited',
        documentId: null,
        notes: null,
        vests: [{ vestDate: '2026-06-20', shares: 200, status: 'scheduled', vestPrice: null, sharesWithheld: null, taxWithheld: null }],
      },
      async () => null,
      TODAY,
      { refresh: 'none' },
    );

    const summary = await getEquitySummary(ctx.db, async () => null, TODAY, { refresh: 'none' });
    expect(summary.totalUnvestedGross).toBe(0);
    expect(summary.nextVest).toBeNull();
    expect(summary.ytdVestedGross).toBe(50_000);
    expect(summary.remainingThisYearGross).toBe(0);

    await saveTaxSettings(ctx.db, 2026, { ...EMPTY_TAX_SETTINGS, additionalRsuIncome: 15_000 });
    const plan = await getTaxPlan(ctx.db, 2026, TODAY);
    expect(plan.detected.rsuVestedYtd).toBe(50_000);
    expect(plan.detected.rsuScheduledRemaining).toBe(0);
    expect(plan.income?.rsuVesting).toBe(65_000);
    expect(plan.detected.rsuZeroBasisTickers).toEqual(['OLD']);
    expect(plan.harvest[0]).toMatchObject({ ticker: 'OLD', recentVest: '2026-06-15', upcomingVest: null });
  });
});
