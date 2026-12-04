import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { accounts, autopayLinks, institutions, liabilities, transactions } from '../db/schema';
import { setupTestDb, testDatabaseUrl } from '../test/db';
import { getCardPaymentBreakdown, queryTransactions } from './transactions';

describe.skipIf(!testDatabaseUrl)('transactions & card payment breakdown (Postgres)', () => {
  let ctx: Awaited<ReturnType<typeof setupTestDb>>;
  let ids: Record<'checking' | 'card' | 'hiddenCard' | 'paymentExact' | 'paymentPartial' | 'paymentUnlinked' | 'groceries', string>;

  beforeAll(async () => {
    ctx = await setupTestDb();
  });
  afterAll(async () => {
    await ctx?.sql.end();
  });

  beforeEach(async () => {
    await ctx.reset();
    const db = ctx.db;
    const [summit, harbor] = await db
      .insert(institutions)
      .values([{ name: 'Summit Bank' }, { name: 'Harbor Card Services' }])
      .returning({ id: institutions.id });

    const [checking, card, hiddenCard] = await db
      .insert(accounts)
      .values([
        {
          source: 'manual',
          institutionId: summit!.id,
          name: 'Everyday Checking',
          type: 'depository',
          subtype: 'checking',
          mask: '4821',
          currentBalance: 4500,
        },
        {
          source: 'manual',
          institutionId: harbor!.id,
          name: 'Rewards Visa',
          type: 'credit',
          subtype: 'credit card',
          mask: '1177',
          currentBalance: 1650,
        },
        {
          source: 'manual',
          institutionId: harbor!.id,
          name: 'Hidden Card',
          type: 'credit',
          subtype: 'credit card',
          mask: '9999',
          currentBalance: 200,
          hidden: true,
        },
      ])
      .returning({ id: accounts.id });

    await db.insert(autopayLinks).values({
      payeeAccountId: card!.id,
      fundingAccountId: checking!.id,
      amountRule: 'statement_balance',
    });

    await db.insert(liabilities).values({
      accountId: card!.id,
      kind: 'credit',
      nextPaymentDueDate: '2026-12-06',
      details: {
        last_statement_issue_date: '2026-11-11',
        last_statement_balance: 850,
      },
    });

    const inserted = await db
      .insert(transactions)
      .values([
        // Checking transactions
        {
          accountId: checking!.id,
          date: '2026-11-06',
          amount: 1412.4,
          name: 'HARBOR CARD AUTOPAY',
          merchantName: 'Harbor Card Services',
          plaidCategoryPrimary: 'LOAN_PAYMENTS',
          plaidCategoryDetailed: 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT',
        },
        {
          accountId: checking!.id,
          date: '2026-10-06',
          amount: 500.0,
          name: 'HARBOR CARD AUTOPAY',
          merchantName: 'Harbor Card Services',
          plaidCategoryPrimary: 'LOAN_PAYMENTS',
          plaidCategoryDetailed: 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT',
        },
        {
          accountId: checking!.id,
          date: '2026-11-08',
          amount: 320.0,
          name: 'BARCLAYS CARD PAYMENT',
          plaidCategoryPrimary: 'LOAN_PAYMENTS',
          plaidCategoryDetailed: 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT',
        },
        {
          accountId: checking!.id,
          date: '2026-11-09',
          amount: 84.5,
          name: 'SAFEWAY',
          plaidCategoryPrimary: 'FOOD_AND_DRINK',
        },
        // Card payment inflows (one for exact Nov payment, one for partial Oct payment)
        {
          accountId: card!.id,
          date: '2026-11-06',
          amount: -1412.4,
          name: 'AUTOPAY PAYMENT - THANK YOU',
          plaidCategoryPrimary: 'LOAN_PAYMENTS',
          plaidCategoryDetailed: 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT',
        },
        {
          accountId: card!.id,
          date: '2026-10-07',
          amount: -500.0,
          name: 'ONLINE PAYMENT - THANK YOU',
          plaidCategoryPrimary: 'LOAN_PAYMENTS',
          plaidCategoryDetailed: 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT',
        },
        // Hidden card payment inflow (must be ignored)
        {
          accountId: hiddenCard!.id,
          date: '2026-11-08',
          amount: -320.0,
          name: 'PAYMENT - THANK YOU',
          plaidCategoryPrimary: 'LOAN_PAYMENTS',
          plaidCategoryDetailed: 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT',
        },
        // Card purchases & refund for Sept 12 - Oct 12 cycle (Nov 6 payment = 1412.40)
        {
          accountId: card!.id,
          date: '2026-09-10',
          amount: 210.0,
          name: 'PREV CYCLE CHARGE',
          plaidCategoryPrimary: 'FOOD_AND_DRINK',
        },
        {
          accountId: card!.id,
          date: '2026-09-18',
          amount: 1299.99,
          name: 'BEST BUY #0412',
          merchantName: 'Best Buy',
          plaidCategoryPrimary: 'GENERAL_MERCHANDISE',
          plaidCategoryDetailed: 'GENERAL_MERCHANDISE_ELECTRONICS',
        },
        {
          accountId: card!.id,
          date: '2026-09-24',
          amount: 142.41,
          name: 'TRADER JOES #127',
          merchantName: "Trader Joe's",
          plaidCategoryPrimary: 'FOOD_AND_DRINK',
        },
        {
          accountId: card!.id,
          date: '2026-10-01',
          amount: -30.0,
          name: 'BEST BUY REFUND',
          merchantName: 'Best Buy',
          plaidCategoryPrimary: 'GENERAL_MERCHANDISE',
        },
        {
          accountId: card!.id,
          date: '2026-10-15',
          amount: 65.0,
          name: 'NEXT CYCLE CHARGE',
          plaidCategoryPrimary: 'FOOD_AND_DRINK',
        },
        // Older Aug 12 - Sep 11 cycle (Oct 6 partial payment of $500 vs $750 charges)
        {
          accountId: card!.id,
          date: '2026-08-20',
          amount: 540.0,
          name: 'AIRLINES',
          plaidCategoryPrimary: 'TRAVEL',
        },
      ])
      .returning({ id: transactions.id, name: transactions.name, date: transactions.date });

    const findId = (name: string, date?: string) =>
      inserted.find((r) => r.name === name && (!date || r.date === date))!.id;

    ids = {
      checking: checking!.id,
      card: card!.id,
      hiddenCard: hiddenCard!.id,
      paymentExact: findId('HARBOR CARD AUTOPAY', '2026-11-06'),
      paymentPartial: findId('HARBOR CARD AUTOPAY', '2026-10-06'),
      paymentUnlinked: findId('BARCLAYS CARD PAYMENT'),
      groceries: findId('SAFEWAY'),
    };
  });

  it('attaches linkedCardPayment only to matched checking card payments and ignores hidden cards', async () => {
    const page = await queryTransactions(ctx.db, {
      accountId: ids.checking,
      limit: 50,
      offset: 0,
    });
    const byId = new Map(page.transactions.map((t) => [t.id, t]));

    expect(byId.get(ids.paymentExact)?.linkedCardPayment).toMatchObject({
      accountId: ids.card,
      accountName: 'Rewards Visa',
      institutionName: 'Harbor Card Services',
      accountMask: '1177',
      cardPaymentDate: '2026-11-06',
    });
    expect(byId.get(ids.paymentPartial)?.linkedCardPayment).toMatchObject({
      accountId: ids.card,
      cardPaymentDate: '2026-10-07',
    });
    expect(byId.get(ids.paymentUnlinked)?.linkedCardPayment).toBeNull();
    expect(byId.get(ids.groceries)?.linkedCardPayment).toBeNull();
  });

  it('resolves exact cycle breakdown including refunds while excluding card payment inflows', async () => {
    const breakdown = await getCardPaymentBreakdown(ctx.db, ids.paymentExact);

    expect(breakdown.card.accountId).toBe(ids.card);
    expect(breakdown.cycle).toEqual({
      from: '2026-09-12',
      to: '2026-10-11',
      confidence: 'exact',
      difference: 0,
      historyIncomplete: false,
    });
    expect(breakdown.chargesTotal).toBe(1442.4);
    expect(breakdown.creditsTotal).toBe(30);
    expect(breakdown.netTotal).toBe(1412.4);
    expect(breakdown.categories).toEqual([
      { category: 'GENERAL_MERCHANDISE', amount: 1269.99, count: 2 },
      { category: 'FOOD_AND_DRINK', amount: 142.41, count: 1 },
    ]);
    expect(breakdown.transactions.map((t) => t.name)).toEqual([
      'BEST BUY REFUND',
      'TRADER JOES #127',
      'BEST BUY #0412',
    ]);
  });

  it('falls back to statement-anchored cycle on partial payments and supports custom ranges', async () => {
    const partial = await getCardPaymentBreakdown(ctx.db, ids.paymentPartial);
    expect(partial.cycle.confidence).toBe('statement');
    expect(partial.cycle.from).toBe('2026-08-12');
    expect(partial.cycle.to).toBe('2026-09-11');
    expect(partial.netTotal).toBe(750);
    expect(partial.cycle.difference).toBe(250);

    const custom = await getCardPaymentBreakdown(ctx.db, ids.paymentPartial, {
      from: '2026-08-15',
      to: '2026-08-25',
    });
    expect(custom.cycle).toEqual({
      from: '2026-08-15',
      to: '2026-08-25',
      confidence: 'custom',
      difference: 40,
      historyIncomplete: true,
    });
    expect(custom.transactions.map((t) => t.name)).toEqual(['AIRLINES']);
  });

  it('filters by flow, absolute amount range, date range, and supports all sort orders with summary totals', async () => {
    const outflows = await queryTransactions(ctx.db, {
      flow: 'outflow',
      minAmount: 100,
      maxAmount: 600,
      sort: 'amount_desc',
      limit: 50,
      offset: 0,
    });
    expect(outflows.transactions.map((t) => [t.name, t.amount])).toEqual([
      ['AIRLINES', 540],
      ['HARBOR CARD AUTOPAY', 500],
      ['BARCLAYS CARD PAYMENT', 320],
      ['PREV CYCLE CHARGE', 210],
      ['TRADER JOES #127', 142.41],
    ]);
    expect(outflows.summary).toEqual({ outflows: 1712.41, inflows: 0 });

    const inflows = await queryTransactions(ctx.db, {
      flow: 'inflow',
      sort: 'amount_asc',
      limit: 50,
      offset: 0,
    });
    expect(inflows.transactions.map((t) => [t.name, t.amount])).toEqual([
      ['BEST BUY REFUND', -30],
      ['ONLINE PAYMENT - THANK YOU', -500],
      ['AUTOPAY PAYMENT - THANK YOU', -1412.4],
    ]);
    expect(inflows.summary).toEqual({ outflows: 0, inflows: 1942.4 });

    const octAsc = await queryTransactions(ctx.db, {
      from: '2026-10-01',
      to: '2026-10-31',
      sort: 'date_asc',
      limit: 50,
      offset: 0,
    });
    expect(octAsc.transactions.map((t) => [t.date, t.name])).toEqual([
      ['2026-10-01', 'BEST BUY REFUND'],
      ['2026-10-06', 'HARBOR CARD AUTOPAY'],
      ['2026-10-07', 'ONLINE PAYMENT - THANK YOU'],
      ['2026-10-15', 'NEXT CYCLE CHARGE'],
    ]);
    expect(octAsc.summary).toEqual({ outflows: 565, inflows: 530 });

    const bothAmounts = await queryTransactions(ctx.db, {
      minAmount: 450,
      maxAmount: 550,
      sort: 'date_desc',
      limit: 50,
      offset: 0,
    });
    expect(bothAmounts.transactions.map((t) => [t.name, t.amount])).toEqual([
      ['ONLINE PAYMENT - THANK YOU', -500],
      ['HARBOR CARD AUTOPAY', 500],
      ['AIRLINES', 540],
    ]);
    expect(bothAmounts.summary).toEqual({ outflows: 1040, inflows: 500 });
  });

  it('throws 404 for unknown/unlinked rows and 400 for invalid custom date ranges', async () => {
    await expect(getCardPaymentBreakdown(ctx.db, '00000000-0000-4000-8000-000000000999')).rejects.toMatchObject({
      statusCode: 404,
    });
    await expect(getCardPaymentBreakdown(ctx.db, ids.groceries)).rejects.toMatchObject({ statusCode: 404 });
    await expect(getCardPaymentBreakdown(ctx.db, ids.paymentUnlinked)).rejects.toMatchObject({ statusCode: 404 });
    await expect(
      getCardPaymentBreakdown(ctx.db, ids.paymentExact, { from: '2026-10-15', to: '2026-10-01' }),
    ).rejects.toMatchObject({ statusCode: 400 });
    await expect(
      getCardPaymentBreakdown(ctx.db, ids.paymentExact, { from: '2025-01-01', to: '2026-10-01' }),
    ).rejects.toMatchObject({ statusCode: 400 });
  });
});
