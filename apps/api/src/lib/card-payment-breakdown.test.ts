import { addDays, addMonths, UNCATEGORIZED } from '@meld/shared';
import { describe, expect, it } from 'vitest';
import {
  isBankPaymentOutflow,
  isCardPaymentInflow,
  matchBankPaymentsToCards,
  resolveCardPaymentCycle,
  summarizeBreakdown,
  type CreditAccountRef,
  type PaymentTxnLike,
} from './card-payment-breakdown';

const CHECKING_ID = '00000000-0000-4000-8000-000000000001';
const CARD_HARBOR_ID = '00000000-0000-4000-8000-000000000002';
const CARD_SAPPHIRE_ID = '00000000-0000-4000-8000-000000000003';

const HARBOR: CreditAccountRef = {
  accountId: CARD_HARBOR_ID,
  accountName: 'Rewards Visa',
  accountOfficialName: null,
  institutionName: 'Harbor Card Services',
  accountMask: '1177',
};

const SAPPHIRE: CreditAccountRef = {
  accountId: CARD_SAPPHIRE_ID,
  accountName: 'Sapphire Preferred',
  accountOfficialName: null,
  institutionName: 'Chase',
  accountMask: '9042',
};

function makeTxn(overrides: Partial<PaymentTxnLike> & { id: string; accountId: string; date: string; amount: number }): PaymentTxnLike {
  return {
    name: 'TRANSACTION',
    merchantName: null,
    category: null,
    plaidCategoryPrimary: null,
    plaidCategoryDetailed: null,
    ...overrides,
  };
}

describe('payment classification predicates', () => {
  it('detects bank payment outflows and ignores deposits or everyday purchases', () => {
    expect(
      isBankPaymentOutflow(
        makeTxn({
          id: 'b1',
          accountId: CHECKING_ID,
          date: '2026-10-15',
          amount: 1200,
          name: 'HARBOR CARD AUTOPAY',
          plaidCategoryPrimary: 'LOAN_PAYMENTS',
          plaidCategoryDetailed: 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT',
        }),
      ),
    ).toBe(true);
    expect(
      isBankPaymentOutflow(
        makeTxn({ id: 'b2', accountId: CHECKING_ID, date: '2026-10-15', amount: 45, name: 'SAFEWAY GROCERIES', plaidCategoryPrimary: 'FOOD_AND_DRINK' }),
      ),
    ).toBe(false);
    expect(
      isBankPaymentOutflow(
        makeTxn({ id: 'b3', accountId: CHECKING_ID, date: '2026-10-15', amount: -3000, name: 'PAYROLL', plaidCategoryPrimary: 'INCOME' }),
      ),
    ).toBe(false);
  });

  it('detects card payment inflows without flagging merchant refunds', () => {
    expect(
      isCardPaymentInflow(
        makeTxn({
          id: 'c1',
          accountId: CARD_HARBOR_ID,
          date: '2026-10-16',
          amount: -1200,
          name: 'AUTOPAY PAYMENT - THANK YOU',
          plaidCategoryPrimary: 'LOAN_PAYMENTS',
          plaidCategoryDetailed: 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT',
        }),
      ),
    ).toBe(true);
    expect(
      isCardPaymentInflow(
        makeTxn({
          id: 'c2',
          accountId: CARD_HARBOR_ID,
          date: '2026-10-16',
          amount: -89.99,
          name: 'AMAZON REFUND',
          plaidCategoryPrimary: 'GENERAL_MERCHANDISE',
        }),
      ),
    ).toBe(false);
    expect(
      isCardPaymentInflow(
        makeTxn({
          id: 'c3',
          accountId: CARD_HARBOR_ID,
          date: '2026-10-16',
          amount: -25.0,
          name: 'Square Refund',
          plaidCategoryPrimary: 'FOOD_AND_DRINK',
        }),
      ),
    ).toBe(false);
  });
});

describe('matchBankPaymentsToCards', () => {
  it('pairs opposite-sign payments across ACH lag up to 5 days', () => {
    const bank = makeTxn({
      id: 'b1',
      accountId: CHECKING_ID,
      date: '2026-10-15',
      amount: 1420.55,
      name: 'ONLINE PAYMENT',
      plaidCategoryPrimary: 'LOAN_PAYMENTS',
      plaidCategoryDetailed: 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT',
    });
    const cardPmt = makeTxn({
      id: 'c1',
      accountId: CARD_HARBOR_ID,
      date: '2026-10-18',
      amount: -1420.55,
      name: 'PAYMENT THANK YOU',
      plaidCategoryPrimary: 'LOAN_PAYMENTS',
      plaidCategoryDetailed: 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT',
    });

    const matches = matchBankPaymentsToCards({
      bankPayments: [bank],
      cardPayments: [cardPmt],
      creditAccounts: [HARBOR],
      autopayLinks: [],
    });

    expect(matches.get('b1')).toEqual({
      accountId: CARD_HARBOR_ID,
      accountName: 'Rewards Visa',
      accountOfficialName: null,
      institutionName: 'Harbor Card Services',
      accountMask: '1177',
      cardPaymentTransactionId: 'c1',
      cardPaymentDate: '2026-10-18',
    });
  });

  it('breaks ties using institution/name/mask and autopay links without double-matching', () => {
    const bHarbor = makeTxn({
      id: 'b-harbor',
      accountId: CHECKING_ID,
      date: '2026-10-15',
      amount: 500,
      name: 'HARBOR CARD AUTOPAY',
      plaidCategoryDetailed: 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT',
    });
    const bChase = makeTxn({
      id: 'b-chase',
      accountId: CHECKING_ID,
      date: '2026-10-15',
      amount: 500,
      name: 'AUTOPAY 9042',
      plaidCategoryDetailed: 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT',
    });
    const cpHarbor = makeTxn({
      id: 'c-harbor',
      accountId: CARD_HARBOR_ID,
      date: '2026-10-15',
      amount: -500,
      name: 'AUTOPAY',
      plaidCategoryDetailed: 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT',
    });
    const cpChase = makeTxn({
      id: 'c-chase',
      accountId: CARD_SAPPHIRE_ID,
      date: '2026-10-16',
      amount: -500,
      name: 'AUTOPAY',
      plaidCategoryDetailed: 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT',
    });

    const matches = matchBankPaymentsToCards({
      bankPayments: [bHarbor, bChase],
      cardPayments: [cpHarbor, cpChase],
      creditAccounts: [HARBOR, SAPPHIRE],
      autopayLinks: [{ fundingAccountId: CHECKING_ID, payeeAccountId: CARD_SAPPHIRE_ID }],
    });

    expect(matches.get('b-harbor')?.accountId).toBe(CARD_HARBOR_ID);
    expect(matches.get('b-chase')?.accountId).toBe(CARD_SAPPHIRE_ID);
  });

  it('matches by name/mask when card inflow is missing, and does not guess unlinked cards', () => {
    const bNamed = makeTxn({
      id: 'b-named',
      accountId: CHECKING_ID,
      date: '2026-10-15',
      amount: 800,
      name: 'CHASE SAPPHIRE PAYMENT',
      plaidCategoryDetailed: 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT',
    });
    const bGenericUnlinked = makeTxn({
      id: 'b-unlinked',
      accountId: CHECKING_ID,
      date: '2026-10-15',
      amount: 320,
      name: 'BARCLAYS CARD PAYMENT',
      plaidCategoryDetailed: 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT',
    });

    const matches = matchBankPaymentsToCards({
      bankPayments: [bNamed, bGenericUnlinked],
      cardPayments: [],
      creditAccounts: [HARBOR, SAPPHIRE],
      autopayLinks: [],
    });

    expect(matches.get('b-named')).toMatchObject({
      accountId: CARD_SAPPHIRE_ID,
      cardPaymentTransactionId: null,
      cardPaymentDate: null,
    });
    expect(matches.get('b-unlinked')).toBeUndefined();
  });
});

describe('resolveCardPaymentCycle', () => {
  it('resolves exact cycles across multiple months with +/- 1-3 day demo-style jitter and refunds', () => {
    // Replicate demo pattern: statementDate = addDays(today, -21), dueDates on day 6, issued = addDays(due, -25)
    const today = '2026-12-02';
    const statementDate = addDays(today, -21); // 2026-11-11
    const nextPaymentDueDate = addDays(today, 4); // 2026-12-06

    // Build charges for Sept-Oct cycle: prevClose = 2026-09-11, close = 2026-10-12 (issued = 2026-10-06 - 25d? Wait: 2026-10-06 - 25d = 2026-09-11; 2026-11-06 - 25d = 2026-10-12)
    const charges = [
      { date: '2026-09-10', amount: 120.0, pending: false }, // earlier cycle
      { date: '2026-09-12', amount: 1299.99, pending: false }, // TV inside cycle
      { date: '2026-09-20', amount: 85.4, pending: false },
      { date: '2026-09-25', amount: -30.0, pending: false }, // refund inside cycle
      { date: '2026-10-12', amount: 44.61, pending: false }, // closing day
      { date: '2026-10-13', amount: 210.0, pending: false }, // next cycle
    ];
    const cycleTotal = 1299.99 + 85.4 - 30.0 + 44.61; // 1400.00

    const resolved = resolveCardPaymentCycle({
      paymentDate: '2026-11-06',
      paymentAmount: cycleTotal,
      cardPaymentDate: '2026-11-06',
      statementDate,
      nextPaymentDueDate,
      autopayRule: 'statement_balance',
      paymentDescription: 'HARBOR CARD AUTOPAY',
      prevCardPaymentDate: '2026-10-06',
      charges,
      earliestCardDate: '2025-01-01',
    });

    expect(resolved).toEqual({
      from: '2026-09-12',
      to: '2026-10-12',
      confidence: 'exact',
      difference: 0,
      historyIncomplete: false,
    });
  });

  it('falls back to statement-anchored cycle with difference on partial payments', () => {
    const resolved = resolveCardPaymentCycle({
      paymentDate: '2026-11-18',
      paymentAmount: 500,
      cardPaymentDate: '2026-11-18',
      statementDate: '2026-10-22',
      nextPaymentDueDate: '2026-11-18',
      autopayRule: 'fixed',
      paymentDescription: 'CARD PAYMENT',
      prevCardPaymentDate: '2026-10-18',
      charges: [
        { date: '2026-10-01', amount: 820.5, pending: false },
        { date: '2026-10-15', amount: 400.0, pending: false },
      ],
      earliestCardDate: '2026-01-01',
    });

    expect(resolved.confidence).toBe('statement');
    expect(resolved.from).toBe(addDays(addMonths('2026-10-22', -1), 1));
    expect(resolved.to).toBe('2026-10-22');
    expect(resolved.difference).toBe(720.5);
    expect(resolved.historyIncomplete).toBe(false);
  });

  it('finds exact match without liabilities metadata and estimates when partial without liabilities', () => {
    const charges = [
      { date: '2026-09-10', amount: 55.0, pending: false },
      { date: '2026-09-16', amount: 649.0, pending: false },
      { date: '2026-10-02', amount: 151.0, pending: false },
      { date: '2026-10-18', amount: 90.0, pending: false },
    ];
    const exactNoLiab = resolveCardPaymentCycle({
      paymentDate: '2026-11-05',
      paymentAmount: 800.0,
      cardPaymentDate: '2026-11-05',
      statementDate: null,
      nextPaymentDueDate: null,
      autopayRule: null,
      paymentDescription: 'CHASE AUTOPAY',
      prevCardPaymentDate: '2026-10-05',
      charges,
      earliestCardDate: '2026-01-01',
    });
    expect(exactNoLiab.confidence).toBe('exact');
    expect(exactNoLiab.difference).toBe(0);
    expect(exactNoLiab.from <= '2026-09-16' && exactNoLiab.to >= '2026-10-02').toBe(true);

    const est = resolveCardPaymentCycle({
      paymentDate: '2026-11-05',
      paymentAmount: 250.0,
      cardPaymentDate: '2026-11-05',
      statementDate: null,
      nextPaymentDueDate: null,
      autopayRule: 'statement_balance',
      paymentDescription: 'CHASE AUTOPAY',
      prevCardPaymentDate: '2026-10-05',
      charges,
      earliestCardDate: '2026-10-01',
    });
    expect(est.confidence).toBe('estimated');
    expect(est.to).toBe(addDays('2026-11-05', -25));
    expect(est.historyIncomplete).toBe(true);
  });

  it('supports custom from/to overrides and flags incomplete history', () => {
    const custom = resolveCardPaymentCycle({
      paymentDate: '2026-11-05',
      paymentAmount: 500,
      cardPaymentDate: '2026-11-05',
      statementDate: '2026-10-22',
      nextPaymentDueDate: '2026-11-18',
      autopayRule: null,
      paymentDescription: 'PAYMENT',
      prevCardPaymentDate: null,
      charges: [
        { date: '2026-09-25', amount: 120, pending: false },
        { date: '2026-10-10', amount: 230, pending: false },
      ],
      earliestCardDate: '2026-10-01',
      customFrom: '2026-09-20',
      customTo: '2026-10-20',
    });

    expect(custom).toEqual({
      from: '2026-09-20',
      to: '2026-10-20',
      confidence: 'custom',
      difference: -150,
      historyIncomplete: true,
    });
  });
});

describe('summarizeBreakdown', () => {
  it('computes charges, credits, net total, and sorted category breakdown', () => {
    const summary = summarizeBreakdown([
      { amount: 1299.99, category: 'GENERAL_MERCHANDISE' },
      { amount: 45.2, category: 'FOOD_AND_DRINK' },
      { amount: -20.0, category: 'GENERAL_MERCHANDISE' },
      { amount: 15.0, category: null },
    ]);

    expect(summary).toEqual({
      chargesTotal: 1360.19,
      creditsTotal: 20,
      netTotal: 1340.19,
      categories: [
        { category: 'GENERAL_MERCHANDISE', amount: 1279.99, count: 2 },
        { category: 'FOOD_AND_DRINK', amount: 45.2, count: 1 },
        { category: UNCATEGORIZED, amount: 15, count: 1 },
      ],
    });
  });
});
