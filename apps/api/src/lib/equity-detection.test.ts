import type { EquityGrant } from '@meld/shared';
import { describe, expect, it } from 'vitest';
import {
  detectEquityVests,
  type InvestmentTxnForDetection,
  type VestedSnapshotForDetection,
} from './equity-detection';

const TODAY = '2026-06-30';
const ACCT_STOCK = '11111111-1111-4111-8111-111111111111';
const ACCT_BROK = '22222222-2222-4222-8222-222222222222';
const ACCT_IRA = '33333333-3333-4333-8333-333333333333';
const SEC_ACME = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SEC_BETA = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const GRANT_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const VEST_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const TXN_1 = '00000000-0000-4000-8000-000000000001';
const TXN_2 = '00000000-0000-4000-8000-000000000002';
const TXN_3 = '00000000-0000-4000-8000-000000000003';
const TXN_4 = '00000000-0000-4000-8000-000000000004';

function makeGrant(overrides: Partial<EquityGrant> = {}): EquityGrant {
  return {
    id: GRANT_ID,
    kind: 'rsu',
    employer: 'Acme Corp',
    name: '2025 RSU',
    ticker: 'ACME',
    manualPrice: null,
    priceAsOf: null,
    grantDate: '2025-05-15',
    grantNumberMask: null,
    totalShares: 400,
    linkedAccountId: ACCT_STOCK,
    withholdingMethod: 'sell_to_cover',
    federalWithholdingRate: 22,
    stateWithholdingRate: 10.23,
    status: 'active',
    documentId: null,
    notes: null,
    documentFilename: null,
    linkedAccountName: 'E*TRADE Stock Plan',
    linkedAccountOfficialName: null,
    linkedAccountInstitutionName: 'E*TRADE',
    linkedAccountMask: '1234',
    currentPrice: 110,
    priceSource: 'market',
    effectivePriceAsOf: TODAY,
    vestedShares: 0,
    unvestedShares: 100,
    forfeitedShares: 0,
    unvestedGrossValue: 10_000,
    unvestedNetValue: 6_632,
    nextVestDate: '2026-05-15',
    nextVestShares: 100,
    nextVestGrossValue: 10_000,
    vests: [
      {
        id: VEST_ID,
        grantId: GRANT_ID,
        vestDate: '2026-05-15',
        shares: 100,
        status: 'scheduled',
        vestPrice: null,
        sharesWithheld: null,
        taxWithheld: null,
        matchedTxnId: null,
        price: 100,
        priceSource: 'market',
        grossValue: 10_000,
        estimatedWithholding: 3_368,
        estimatedNetValue: 6_632,
        needsConfirmation: true,
        suggestedMatch: null,
      },
    ],
    createdAt: '2025-05-15T00:00:00Z',
    updatedAt: '2025-05-15T00:00:00Z',
    ...overrides,
  };
}

function makeTxn(overrides: Partial<InvestmentTxnForDetection> = {}): InvestmentTxnForDetection {
  return {
    id: TXN_1,
    accountId: ACCT_STOCK,
    accountName: 'Stock Plan',
    accountOfficialName: null,
    institutionName: 'E*TRADE',
    accountMask: '1234',
    accountSubtype: 'stock plan',
    securityId: SEC_ACME,
    ticker: 'ACME',
    securityName: 'Acme Corp',
    securityType: 'equity',
    date: '2026-05-16',
    name: 'RSU RELEASE SHARES DEPOSITED',
    type: 'transfer',
    subtype: 'transfer',
    quantity: 100,
    price: 0,
    amount: 0,
    fees: 0,
    ...overrides,
  };
}

function makeSnapshot(overrides: Partial<VestedSnapshotForDetection> = {}): VestedSnapshotForDetection {
  return {
    date: '2026-06-01',
    accountId: ACCT_STOCK,
    accountName: 'Stock Plan',
    accountOfficialName: null,
    institutionName: 'E*TRADE',
    accountMask: '1234',
    accountSubtype: 'stock plan',
    securityId: SEC_BETA,
    ticker: 'BETA',
    securityName: 'Beta Inc',
    securityType: 'equity',
    quantity: 400,
    vestedQuantity: 100,
    vestedValue: 10_000,
    institutionPrice: 100,
    ...overrides,
  };
}

describe('detectEquityVests', () => {
  it('matches tracked vest to exact gross delivery + paired sell-to-cover trade', () => {
    const res = detectEquityVests({
      grants: [makeGrant()],
      investmentTxns: [
        makeTxn({ id: TXN_1, date: '2026-05-16', quantity: 100, price: 0, amount: 0 }),
        makeTxn({
          id: TXN_2,
          date: '2026-05-16',
          name: 'SELL TO COVER TAX WITHHOLDING',
          type: 'sell',
          subtype: 'sell',
          quantity: -34,
          price: 102.5,
          amount: -3485,
        }),
      ],
      vestedSnapshots: [],
      dismissedKeys: new Set(),
      closesByTicker: new Map([['ACME', { '2026-05-15': 100 }]]),
      securityFallbackByTicker: new Map(),
      today: TODAY,
    });

    const match = res.matchedByVestId.get(VEST_ID);
    expect(match).toMatchObject({
      txnId: TXN_1,
      withholdingTxnId: TXN_2,
      sharesDelivered: 100,
      vestPrice: 102.5,
      sharesWithheld: 34,
      taxWithheld: 3485,
      confidence: 'high',
    });
    expect(res.detectedVests).toEqual([]);
  });

  it('matches tracked vest to net-share delivery and infers shares & tax withheld', () => {
    const res = detectEquityVests({
      grants: [makeGrant({ withholdingMethod: 'net_share' })],
      investmentTxns: [makeTxn({ id: TXN_1, date: '2026-05-15', name: 'SHARES DEPOSITED', quantity: 65, price: 0, amount: 0 })],
      vestedSnapshots: [],
      dismissedKeys: new Set(),
      closesByTicker: new Map([['ACME', { '2026-05-15': 100 }]]),
      securityFallbackByTicker: new Map(),
      today: TODAY,
    });

    const match = res.matchedByVestId.get(VEST_ID);
    expect(match).toMatchObject({
      txnId: TXN_1,
      sharesDelivered: 65,
      vestPrice: 100,
      sharesWithheld: 35,
      taxWithheld: 3500,
    });
    expect(res.detectedVests).toEqual([]);
  });

  it('does not match ordinary brokerage buys, splits, or ACATS transfers to a tracked vest', () => {
    const res = detectEquityVests({
      grants: [makeGrant()],
      investmentTxns: [
        makeTxn({ id: TXN_1, accountId: ACCT_BROK, accountSubtype: 'brokerage', type: 'buy', subtype: 'buy', name: 'BUY ACME', quantity: 100, price: 100, amount: 10_000 }),
        makeTxn({ id: TXN_2, subtype: 'split', name: 'STOCK SPLIT 2:1', quantity: 100 }),
        makeTxn({ id: TXN_3, name: 'ACATS TRANSFER IN FROM SCHWAB', quantity: 100 }),
      ],
      vestedSnapshots: [],
      dismissedKeys: new Set(),
      closesByTicker: new Map(),
      securityFallbackByTicker: new Map(),
      today: TODAY,
    });

    expect(res.matchedByVestId.size).toBe(0);
    expect(res.detectedVests).toEqual([]);
  });

  it('detects unrecorded vests from RSU keywords, stock-plan deliveries, and paired tax-withheld cash entries', () => {
    const res = detectEquityVests({
      grants: [],
      investmentTxns: [
        // Case 1: explicit RSU release + paired sell-to-cover
        makeTxn({ id: TXN_1, date: '2026-06-10', quantity: 80, name: 'RSU RELEASE ACME' }),
        makeTxn({ id: TXN_2, date: '2026-06-10', type: 'sell', subtype: 'sell', name: 'SALE FOR TAXES', quantity: -28, price: 50, amount: -1400 }),
        // Case 2: stock-plan net-share delivery + cash tax withheld entry
        makeTxn({
          id: TXN_3,
          securityId: SEC_BETA,
          ticker: 'BETA',
          securityName: 'Beta Inc',
          date: '2026-04-20',
          name: 'SHARE DEPOSIT',
          quantity: 60,
          price: 100,
          amount: 0,
        }),
        makeTxn({
          id: TXN_4,
          securityId: null,
          ticker: null,
          securityName: null,
          securityType: null,
          date: '2026-04-20',
          type: 'cash',
          subtype: 'tax withheld',
          name: 'TAX WITHHELD',
          quantity: 0,
          price: 0,
          amount: 4000,
        }),
        // Ignored: IRA transfer
        makeTxn({
          id: '00000000-0000-4000-8000-000000000005',
          accountId: ACCT_IRA,
          accountSubtype: 'ira',
          date: '2026-06-01',
          name: 'RSU RELEASE',
          quantity: 50,
        }),
      ],
      vestedSnapshots: [],
      dismissedKeys: new Set(),
      closesByTicker: new Map([['ACME', { '2026-06-10': 50 }]]),
      securityFallbackByTicker: new Map(),
      today: TODAY,
    });

    expect(res.detectedVests).toHaveLength(2);
    expect(res.detectedVests[0]).toMatchObject({
      key: `txn:${TXN_1}`,
      source: 'transaction',
      ticker: 'ACME',
      sharesDelivered: 80,
      suggestedGrossShares: 80,
      price: 50,
      sharesWithheld: 28,
      taxWithheld: 1400,
      grossValue: 4000,
      confidence: 'high',
    });
    expect(res.detectedVests[1]).toMatchObject({
      key: `txn:${TXN_3}`,
      source: 'transaction',
      ticker: 'BETA',
      sharesDelivered: 60,
      suggestedGrossShares: 100,
      price: 100,
      sharesWithheld: 40,
      taxWithheld: 4000,
      grossValue: 10_000,
      confidence: 'high',
    });
  });

  it('detects unrecorded vests from vestedQuantity snapshot increases when broker omits vest transactions', () => {
    const res = detectEquityVests({
      grants: [],
      investmentTxns: [],
      vestedSnapshots: [
        makeSnapshot({ date: '2026-06-01', quantity: 400, vestedQuantity: 100, institutionPrice: 100 }),
        makeSnapshot({ date: '2026-06-15', quantity: 400, vestedQuantity: 150, institutionPrice: 104 }),
      ],
      dismissedKeys: new Set(),
      closesByTicker: new Map(),
      securityFallbackByTicker: new Map(),
      today: TODAY,
    });

    expect(res.detectedVests).toHaveLength(1);
    expect(res.detectedVests[0]).toMatchObject({
      key: `delta:${ACCT_STOCK}:${SEC_BETA}:2026-06-15`,
      source: 'holding_delta',
      date: '2026-06-15',
      ticker: 'BETA',
      sharesDelivered: 50,
      suggestedGrossShares: 50,
      price: 104,
      grossValue: 5200,
      matchedTxnId: null,
      confidence: 'medium',
    });
  });

  it('skips holding_delta when a regular buy, detected txn, or dismissal explains the jump', () => {
    const deltaKey = `delta:${ACCT_STOCK}:${SEC_BETA}:2026-06-15`;
    // Case 1: explained by a regular buy
    const withBuy = detectEquityVests({
      grants: [],
      investmentTxns: [
        makeTxn({
          id: TXN_1,
          securityId: SEC_BETA,
          ticker: 'BETA',
          date: '2026-06-14',
          type: 'buy',
          subtype: 'buy',
          name: 'BUY BETA',
          quantity: 50,
          price: 104,
          amount: 5200,
        }),
      ],
      vestedSnapshots: [
        makeSnapshot({ date: '2026-06-01', quantity: 400, vestedQuantity: 100 }),
        makeSnapshot({ date: '2026-06-15', quantity: 450, vestedQuantity: 150 }),
      ],
      dismissedKeys: new Set(),
      closesByTicker: new Map(),
      securityFallbackByTicker: new Map(),
      today: TODAY,
    });
    expect(withBuy.detectedVests).toEqual([]);

    // Case 2: explicitly dismissed
    const dismissed = detectEquityVests({
      grants: [],
      investmentTxns: [],
      vestedSnapshots: [
        makeSnapshot({ date: '2026-06-01', quantity: 400, vestedQuantity: 100 }),
        makeSnapshot({ date: '2026-06-15', quantity: 400, vestedQuantity: 150 }),
      ],
      dismissedKeys: new Set([deltaKey]),
      closesByTicker: new Map(),
      securityFallbackByTicker: new Map(),
      today: TODAY,
    });
    expect(dismissed.detectedVests).toEqual([]);
  });
});
