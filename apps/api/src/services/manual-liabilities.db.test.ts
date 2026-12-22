import { addMonths } from '@meld/shared';
import type {
  Account,
  AccountDetail,
  AlertList,
  EstateSummary,
  LiabilitySummary,
  LoanPaymentCandidate,
  NetWorthSummary,
  RetirementSummary,
  TransactionPage,
} from '@meld/shared';
import type { PlaidApi } from 'plaid';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createChatTools, runTool } from '../ai/chat-tools';
import { accounts, manualAssets, plaidItems, transactions, userProfile } from '../db/schema';
import { loadEnv } from '../env';
import { encrypt } from '../lib/crypto';
import { buildServer } from '../server';
import { alertChecksSettled, evaluateAlerts, listAlerts } from './alerts';
import { renderPacket } from './estate-packet';
import { getEstateSummary, loadAccountNumbers } from './estate';
import { applyAutoAmortization } from './manual-liabilities';
import { localDate } from '../lib/networth';
import type { DocumentStorage } from '../storage';
import { setupTestDb, testDatabaseUrl } from '../test/db';

const stubStorage = {} as DocumentStorage;

describe.skipIf(!testDatabaseUrl)('manual liabilities (Postgres)', () => {
  let ctx: Awaited<ReturnType<typeof setupTestDb>>;
  let app: Awaited<ReturnType<typeof buildServer>>;
  let headers: Record<string, string>;
  let env: ReturnType<typeof loadEnv>;
  let homeId: string;
  let checkingId: string;
  let plaidCardId: string;

  beforeAll(async () => {
    ctx = await setupTestDb();
    env = loadEnv({
      ...process.env,
      DATABASE_URL: testDatabaseUrl,
      DEMO_DATABASE_URL: undefined,
      MELD_DEMO: undefined,
      APP_PASSPHRASE: 'test-passphrase-1234',
      APP_PASSPHRASE_OFF: undefined,
    });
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
    await ctx.db.insert(userProfile).values({ id: 1, filingStatus: 'single', state: 'CA', birthYear: 1986, annualGrossIncome: 180_000 });
    const [home] = await ctx.db
      .insert(manualAssets)
      .values({ kind: 'home', name: '123 Maple St', address: '123 Maple St', value: 800_000, valueAsOf: '2026-01-01' })
      .returning({ id: manualAssets.id });
    homeId = home!.id;

    const [item] = await ctx.db
      .insert(plaidItems)
      .values({ plaidItemId: 'item-1', accessTokenEnc: encrypt('tok-1', env.ENCRYPTION_KEY) })
      .returning({ id: plaidItems.id });

    const [checking, card] = await ctx.db
      .insert(accounts)
      .values([
        {
          source: 'plaid',
          plaidItemId: item!.id,
          plaidAccountId: 'plaid-chk-1',
          name: 'Main Checking',
          type: 'depository',
          subtype: 'checking',
          currentBalance: 25_000,
        },
        {
          source: 'plaid',
          plaidItemId: item!.id,
          plaidAccountId: 'plaid-cc-1',
          name: 'Sapphire Card',
          type: 'credit',
          subtype: 'credit card',
          currentBalance: 1_500,
        },
      ])
      .returning({ id: accounts.id });
    checkingId = checking!.id;
    plaidCardId = card!.id;
  });

  it('creates a manual mortgage linked to a home and propagates to net worth, equity, retirement, estate, and AI tools', async () => {
    const createRes = await app.inject({
      method: 'POST',
      url: '/manual-liabilities',
      headers,
      payload: {
        name: 'Primary Mortgage',
        lender: 'Mr. Cooper',
        loanType: 'mortgage',
        currentBalance: 400_000,
        balanceAsOf: '2026-01-01',
        interestRatePct: 6,
        interestRateType: 'fixed',
        principalAndInterest: 2400,
        monthlyEscrow: 600,
        originationDate: '2024-01-01',
        termMonths: 360,
        linkedManualAssetId: homeId,
        autoAmortize: true,
        balanceUpdateReminderDays: 30,
        mask: '4821',
        notes: 'Servicer portal',
      },
    });
    expect(createRes.statusCode).toBe(200);
    const created = createRes.json() as AccountDetail;
    expect(created.account.source).toBe('manual');
    expect(created.account.type).toBe('mortgage');
    expect(created.account.institutionName).toBe('Mr. Cooper');
    expect(created.liability?.minimumPayment).toBe(3000);
    expect(created.liability?.monthlyEscrow).toBe(600);
    expect(created.liability?.maturityDate).toBe('2054-01-01');
    expect(created.linkedAsset).toMatchObject({
      id: homeId,
      name: '123 Maple St',
      ownedValue: 800_000,
      totalLinkedDebt: 400_000,
      equity: 400_000,
      equityPct: 50,
      ltvPct: 50,
    });

    // Add a second loan (HELOC) linked to the same home — equity combines both debts.
    const helocRes = await app.inject({
      method: 'POST',
      url: '/manual-liabilities',
      headers,
      payload: {
        name: 'Home Equity Line',
        lender: 'First Republic',
        loanType: 'heloc',
        currentBalance: 80_000,
        balanceAsOf: '2026-01-01',
        interestRatePct: 8.25,
        interestRateType: 'variable',
        principalAndInterest: 900,
        linkedManualAssetId: homeId,
      },
    });
    expect(helocRes.statusCode).toBe(200);
    const heloc = helocRes.json() as AccountDetail;
    expect(heloc.account.type).toBe('loan');
    expect(heloc.liability?.kind).toBe('line_of_credit');
    expect(heloc.linkedAsset).toMatchObject({
      totalLinkedDebt: 480_000,
      equity: 320_000,
      equityPct: 40,
      ltvPct: 60,
    });

    // Net worth includes checking ($25k) + home ($800k) - card ($1.5k) - mortgage ($400k) - HELOC ($80k) = $343.5k
    const nw = (await app.inject({ method: 'GET', url: '/networth', headers })).json() as NetWorthSummary;
    expect(nw.assets).toBe(825_000);
    expect(nw.liabilities).toBe(481_500);
    expect(nw.netWorth).toBe(343_500);

    // Retirement includes the manual mortgage with P&I payment ($2,400, not $3,000 with escrow) and linkedManualAssetId
    const ret = (await app.inject({ method: 'GET', url: '/retirement', headers })).json() as RetirementSummary;
    expect(ret.mortgages).toHaveLength(1);
    expect(ret.mortgages[0]).toMatchObject({
      id: created.account.id,
      balance: 400_000,
      interestRatePct: 6,
      monthlyPayment: 2400,
      linkedManualAssetId: homeId,
    });

    // Estate includes manual loans under 'debt' and supports encrypted loan number in the family packet
    const desRes = await app.inject({
      method: 'PUT',
      url: '/estate/designations',
      headers,
      payload: {
        accountId: created.account.id,
        manualAssetId: null,
        method: 'none',
        beneficiaries: [],
        trustId: null,
        reviewedAt: null,
        notes: 'Call Mr. Cooper estate team',
        accountNumber: '9876543210',
      },
    });
    expect(desRes.statusCode).toBe(200);
    const estate = (await app.inject({ method: 'GET', url: '/estate', headers })).json() as EstateSummary;
    const debtTargets = estate.targets.filter((t) => t.category === 'debt');
    expect(debtTargets.map((t) => t.name)).toContain('Primary Mortgage');
    expect(debtTargets.map((t) => t.name)).toContain('Home Equity Line');

    const summary = await getEstateSummary(ctx.db, '2026-01-15');
    const nums = await loadAccountNumbers(ctx.db, env.ENCRYPTION_KEY);
    expect(nums.get(created.account.id)).toBe('9876543210');
    const pdf = await renderPacket({ preparedFor: 'Test', summary, accountNumbers: nums, bills: [], autopay: [] }, null);
    expect(pdf.length).toBeGreaterThan(1000);

    // Ask Meld / MCP tools expose manual loans, P&I payoff, and home equity
    const tools = createChatTools(ctx.db);
    const loansTool = tools.find((t) => t.name === 'get_loans_and_cards');
    const loansOut = JSON.parse((await runTool(loansTool, {})).content) as (LiabilitySummary & {
      principalAndInterest: number | null;
      payoffAtCurrentPayment: { months: number } | null;
    })[];
    const mortgageSummary = loansOut.find((l) => l.accountId === created.account.id)!;
    expect(mortgageSummary.source).toBe('manual');
    expect(mortgageSummary.principalAndInterest).toBe(2400);
    expect(mortgageSummary.linkedManualAssetName).toBe('123 Maple St');
    expect(mortgageSummary.payoffAtCurrentPayment?.months).toBe(360);

    const accountsTool = tools.find((t) => t.name === 'get_accounts');
    const accountsOut = JSON.parse((await runTool(accountsTool, {})).content) as {
      accounts: { id: string; source: string }[];
      manualAssets: { id: string; linkedDebt?: number; equity?: number }[];
    };
    expect(accountsOut.accounts.find((a) => a.id === created.account.id)?.source).toBe('manual');
    expect(accountsOut.manualAssets.find((m) => m.id === homeId)).toMatchObject({ linkedDebt: 480_000, equity: 320_000 });
    await alertChecksSettled();
  });

  it('auto-amortizes monthly, prevents double counting linked checking payments, and honors manual balance overrides', async () => {
    const today = localDate();
    const twoMonthsAgo = addMonths(today, -2);
    const oneMonthAgo = addMonths(today, -1);

    const createRes = await app.inject({
      method: 'POST',
      url: '/manual-liabilities',
      headers,
      payload: {
        name: 'Primary Mortgage',
        lender: 'Mr. Cooper',
        loanType: 'mortgage',
        currentBalance: 400_000,
        balanceAsOf: twoMonthsAgo,
        interestRatePct: 6,
        interestRateType: 'fixed',
        principalAndInterest: 2400,
        monthlyEscrow: 600,
        autoAmortize: true,
        balanceUpdateReminderDays: 30,
      },
    });
    const mortgageId = (createRes.json() as AccountDetail).account.id;
    await alertChecksSettled();

    // Add a checking payment one month ago ($3,000 to Mr. Cooper) and link it WITH balance paydown.
    const [recentTxn] = await ctx.db
      .insert(transactions)
      .values({
        accountId: checkingId,
        date: oneMonthAgo,
        amount: 3000,
        name: 'MR COOPER MORTGAGE PMT',
        merchantName: 'Mr. Cooper',
        plaidCategoryPrimary: 'LOAN_PAYMENTS',
        plaidCategoryDetailed: 'LOAN_PAYMENTS_MORTGAGE_PAYMENT',
      })
      .returning({ id: transactions.id });

    // Payment candidates should surface and mark it as suggested.
    const candRes = await app.inject({ method: 'GET', url: `/manual-liabilities/${mortgageId}/payment-candidates`, headers });
    expect(candRes.statusCode).toBe(200);
    const candidates = candRes.json() as LoanPaymentCandidate[];
    expect(candidates[0]).toMatchObject({ id: recentTxn!.id, suggested: true });

    // Mark transaction as a payment on this loan and apply principal paydown ($3000 - $600 escrow - $2000 interest = $400).
    const linkRes = await app.inject({
      method: 'PATCH',
      url: `/transactions/${recentTxn!.id}`,
      headers,
      payload: { linkedLoanAccountId: mortgageId, applyToLoanBalance: true },
    });
    expect(linkRes.statusCode).toBe(200);
    expect(linkRes.json()).toEqual({ ok: true, appliedPrincipal: 400 });

    const afterLink = (await app.inject({ method: 'GET', url: `/accounts/${mortgageId}`, headers })).json() as AccountDetail;
    expect(afterLink.account.currentBalance).toBe(399_600);
    expect(afterLink.liability?.lastAmortizedDate).toBe(oneMonthAgo);

    // Querying linked transactions returns it with `linkedLoanPayment` populated.
    const txPage = (
      await app.inject({ method: 'GET', url: `/transactions?linkedLoanAccountId=${mortgageId}`, headers })
    ).json() as TransactionPage;
    expect(txPage.transactions).toHaveLength(1);
    expect(txPage.transactions[0]?.linkedLoanPayment?.accountId).toBe(mortgageId);

    // Run auto-amortization on `today`: advances ONLY 1 month from `oneMonthAgo` -> `today`, NOT the month already paid!
    const amort = await applyAutoAmortization(ctx.db, today);
    expect(amort.updated).toBe(1);
    const afterAmort = (await app.inject({ method: 'GET', url: `/accounts/${mortgageId}`, headers })).json() as AccountDetail;
    // Interest on 399,600 at 6% = $1,998.00 -> principal $402.00 -> balance $399,198.00
    expect(afterAmort.account.currentBalance).toBe(399_198);
    expect(afterAmort.liability?.lastAmortizedDate).toBe(addMonths(oneMonthAgo, 1));

    // Reminder alert fires on `today` because balanceAsOf is still `twoMonthsAgo` (~60 days >= 30).
    await evaluateAlerts(ctx.db, async () => {}, today);
    const openAlerts = (await listAlerts(ctx.db)).alerts.filter((a) => !a.resolvedAt && a.type === 'manual_balance');
    expect(openAlerts).toHaveLength(1);
    expect(openAlerts[0]?.href).toBe(`/account/${mortgageId}`);

    // Manual override updates balance & balanceAsOf, clearing the reminder alert!
    const overrideRes = await app.inject({
      method: 'POST',
      url: `/manual-liabilities/${mortgageId}/balance`,
      headers,
      payload: { currentBalance: 398_500, balanceAsOf: today },
    });
    expect(overrideRes.statusCode).toBe(200);
    await alertChecksSettled();
    await evaluateAlerts(ctx.db, async () => {}, today);
    const remainingAlerts = (await listAlerts(ctx.db)).alerts.filter((a) => !a.resolvedAt && a.type === 'manual_balance');
    expect(remainingAlerts).toHaveLength(0);
  });

  it('rejects editing or deleting Plaid accounts via manual-liability endpoints and supports deleting manual loans', async () => {
    const editPlaid = await app.inject({
      method: 'PATCH',
      url: `/manual-liabilities/${plaidCardId}`,
      headers,
      payload: { name: 'Hacked', loanType: 'personal', currentBalance: 0 },
    });
    expect(editPlaid.statusCode).toBe(400);

    const delPlaid = await app.inject({
      method: 'DELETE',
      url: `/manual-liabilities/${plaidCardId}`,
      headers,
    });
    expect(delPlaid.statusCode).toBe(400);

    const createRes = await app.inject({
      method: 'POST',
      url: '/manual-liabilities',
      headers,
      payload: {
        name: 'Civic Auto Loan',
        lender: 'Honda Financial',
        loanType: 'auto',
        currentBalance: 18_500,
        interestRatePct: 4.9,
        principalAndInterest: 420,
      },
    });
    const autoId = (createRes.json() as AccountDetail).account.id;
    const delRes = await app.inject({ method: 'DELETE', url: `/manual-liabilities/${autoId}`, headers });
    expect(delRes.statusCode).toBe(200);

    const list = (await app.inject({ method: 'GET', url: '/accounts', headers })).json() as Account[];
    expect(list.some((a) => a.id === autoId)).toBe(false);

    // Ensure alerts endpoint still parses cleanly
    const alertsRes = (await app.inject({ method: 'GET', url: '/alerts', headers })).json() as AlertList;
    expect(Array.isArray(alertsRes.alerts)).toBe(true);
    await alertChecksSettled();
  });
});
