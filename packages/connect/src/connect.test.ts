import { describe, expect, it, vi } from 'vitest';
import {
  assertZeroPiiInStructure,
  buildDirectOfxRequest,
  buildTwoYearReplayUrls,
  classifyTransaction,
  executeSessionCapture,
  extractNextPaginationUrl,
  isSafeReadOnlyAccountUrl,
  parseApplePayTap,
  parseBankAlertEmail,
  parseCsv,
  parseFdxPayload,
  parseFinanceKitPayload,
  parseIbkrFlexXml,
  parseOfx,
  reconcileTransactions,
  redactJsonToStructure,
  redactTableToStructure,
  resolveRecipeForUrl,
  resolveSecurityMetadata,
  syncDirectOfx,
  syncIbkrFlex,
  syncSchwab,
  syncSimpleFin,
  synthesizeNetworkTapsFromStructure,
  verifyStatementBalance,
} from './index';

describe('@meld/connect — OFX 1.x SGML & OFX 2.x XML / QFX parser', () => {
  it('parses bank SGML OFX 1.02 with FITIDs, sign inversion, categorization, and statement balance check', () => {
    const sgml = `OFXHEADER:100
DATA:OFXSGML
VERSION:102

<OFX>
<SIGNONMSGSRSV1><SONRS><STATUS><CODE>0<SEVERITY>INFO</STATUS><FI><ORG>Chase<FID>10898</FI></SONRS></SIGNONMSGSRSV1>
<BANKMSGSRSV1><STMTTRNRS><STMTRS>
<CURDEF>USD
<BANKACCTFROM><BANKID>021000021<ACCTID>000012344821<ACCTTYPE>CHECKING</BANKACCTFROM>
<BANKTRANLIST>
<DTSTART>20261101120000
<DTEND>20261130120000
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261105120000<TRNAMT>-64.20<FITID>20261105001<NAME>TRADER JOE'S #128</STMTTRN>
<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20261115120000<TRNAMT>4200.00<FITID>20261115002<NAME>ACME CORP DIRECT DEP<MEMO>PAYROLL</STMTTRN>
</BANKTRANLIST>
<LEDGERBAL><BALAMT>14135.80<DTASOF>20261130120000</LEDGERBAL>
<AVAILBAL><BALAMT>14100.00<DTASOF>20261130120000</AVAILBAL>
</STMTRS></STMTTRNRS></BANKMSGSRSV1>
</OFX>`;

    const env = parseOfx(sgml);
    expect(env.institution?.name).toBe('Chase');
    expect(env.accounts).toHaveLength(1);
    expect(env.accounts[0]).toMatchObject({
      mask: '4821',
      type: 'depository',
      subtype: 'checking',
      currentBalance: 14135.8,
      availableBalance: 14100,
    });
    expect(env.transactions).toHaveLength(2);
    expect(env.transactions[0]).toMatchObject({
      amount: 64.2,
      date: '2026-11-05',
      fitid: '20261105001',
      categoryPrimary: 'FOOD_AND_DRINK',
      categoryDetailed: 'FOOD_AND_DRINK_GROCERIES',
    });
    expect(env.transactions[1]).toMatchObject({
      amount: -4200,
      date: '2026-11-15',
      categoryPrimary: 'INCOME',
      categoryDetailed: 'INCOME_WAGES',
    });

    const check = verifyStatementBalance(
      { ...env.statementChecks[0]!, openingBalance: 10000 },
      'depository',
      env.transactions,
    );
    expect(check.verified).toBe(true);
    expect(check.discrepancy).toBe(0);
  });

  it('parses investment OFX with SECLIST, positions, cost basis, cash sweep, and trades', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<OFX>
  <INVSTMTMSGSRSV1><INVSTMTTRNRS><INVSTMTRS>
    <CURDEF>USD</CURDEF>
    <INVACCTFROM><BROKERID>vanguard.com</BROKERID><ACCTID>88997766</ACCTID></INVACCTFROM>
    <INVTRANLIST>
      <BUYSTOCK>
        <INVBUY>
          <INVTRAN><FITID>TR991</FITID><DTTRADE>20261110</DTTRADE><MEMO>Buy VTI</MEMO></INVTRAN>
          <SECID><UNIQUEID>922908769</UNIQUEID><UNIQUEIDTYPE>CUSIP</UNIQUEIDTYPE></SECID>
          <UNITS>10</UNITS><UNITPRICE>285.50</UNITPRICE><COMMISSION>0</COMMISSION><TOTAL>-2855.00</TOTAL>
        </INVBUY>
      </BUYSTOCK>
    </INVTRANLIST>
    <INVPOSLIST>
      <POSSTOCK><INVPOS>
        <SECID><UNIQUEID>922908769</UNIQUEID><UNIQUEIDTYPE>CUSIP</UNIQUEIDTYPE></SECID>
        <UNITS>100</UNITS><UNITPRICE>290.00</UNITPRICE><MKTVAL>29000.00</MKTVAL><COSTBASIS>24000.00</COSTBASIS>
      </INVPOS></POSSTOCK>
    </INVPOSLIST>
    <INVBAL><AVAILCASH>1500.25</AVAILCASH></INVBAL>
  </INVSTMTRS></INVSTMTTRNRS></INVSTMTMSGSRSV1>
  <SECLISTMSGSRSV1><SECLIST>
    <STOCKINFO><SECINFO>
      <SECID><UNIQUEID>922908769</UNIQUEID><UNIQUEIDTYPE>CUSIP</UNIQUEIDTYPE></SECID>
      <SECNAME>Vanguard Total Stock Market ETF</SECNAME><TICKER>VTI</TICKER><UNITPRICE>290.00</UNITPRICE>
    </STOCKINFO></SECINFO>
  </SECLIST></SECLISTMSGSRSV1>
</OFX>`;

    const env = parseOfx(xml, { institutionName: 'Vanguard' });
    expect(env.accounts[0]).toMatchObject({
      type: 'investment',
      mask: '7766',
      currentBalance: 30500.25,
      availableBalance: 1500.25,
    });
    expect(env.securities.find((s) => s.tickerSymbol === 'VTI')).toMatchObject({
      cusip: '922908769',
      closePrice: 290,
    });
    expect(env.holdings).toHaveLength(2); // VTI + USD cash sweep
    expect(env.investmentTransactions[0]).toMatchObject({
      type: 'buy',
      quantity: 10,
      price: 285.5,
      amount: 2855,
    });
  });
});

describe('@meld/connect — Universal CSV & FDX parsers', () => {
  it('skips bank summary preamble, detects polarity, and preserves distinct intra-day identical purchases', () => {
    const csv = `Account Summary,Checking 4821
Beginning Balance,"$5,000.00"

Date,Description,Amount,Running Bal.
11/12/2026,"STARBUCKS STORE #412","-5.75","4994.25"
11/12/2026,"STARBUCKS STORE #412","-5.75","4988.50"
11/15/2026,"GUSTO PAY 1115","3200.00","8188.50"`;

    const env = parseCsv(csv, { institutionName: 'Bank of America', accountName: 'Checking', accountMask: '4821' });
    expect(env.transactions).toHaveLength(3);
    expect(env.transactions[0]!.externalId).not.toBe(env.transactions[1]!.externalId);
    expect(env.transactions[0]!.amount).toBe(5.75);
    expect(env.transactions[2]!.amount).toBe(-3200);
    expect(env.accounts[0]!.currentBalance).toBe(8188.5);

    // Re-importing the exact same CSV produces identical deterministic IDs
    const envAgain = parseCsv(csv, { institutionName: 'Bank of America', accountName: 'Checking', accountMask: '4821' });
    expect(envAgain.transactions.map((t) => t.externalId)).toEqual(env.transactions.map((t) => t.externalId));
  });

  it('parses brokerage holdings CSV exports, derives cost basis from unrealized gain/loss, and parses brokerage activity CSVs', () => {
    const csv = `Account Number,Symbol,Description,Quantity,Last Price,Current Value,Total Gain/Loss ($),Vested Quantity
Z12345678,FXAIX,FIDELITY 500 INDEX,200,$195.50,"$39,100.00","+$8,100.00",200
Z12345678,SPAXX**,HELD IN MONEY MARKET,,,$2400.00,,`;

    const env = parseCsv(csv, { institutionName: 'Fidelity' });
    expect(env.accounts[0]).toMatchObject({ type: 'investment', currentBalance: 41500 });
    expect(env.holdings).toHaveLength(2);
    expect(env.holdings[0]).toMatchObject({
      quantity: 200,
      institutionValue: 39100,
      costBasis: 31000,
      vestedQuantity: 200,
      vestedValue: 39100,
    });
    expect(env.securities.find((s) => s.tickerSymbol === 'SPAXX')?.type).toBe('cash');

    const activityCsv = `Run Date,Account,Action,Symbol,Description,Quantity,Price ($),Fees ($),Amount ($)
11/03/2026,Individual Z12345678,YOU BOUGHT,VTI,VANGUARD TOTAL STOCK MKT,10,290.00,0.00,-2900.00
11/18/2026,Individual Z12345678,YOU SOLD,VTI,VANGUARD TOTAL STOCK MKT,-4,300.00,0.50,1199.50
12/01/2026,Individual Z12345678,DIVIDEND RECEIVED,VTI,QUALIFIED DIVIDEND,,,0.00,48.20
12/01/2026,Individual Z12345678,REINVESTMENT,VTI,REINVEST DIVIDEND,0.16,301.25,0.00,-48.20`;

    const actEnv = parseCsv(activityCsv, { institutionName: 'Fidelity' });
    expect(actEnv.accounts[0]?.type).toBe('investment');
    expect(actEnv.investmentTransactions).toHaveLength(4);
    expect(actEnv.investmentTransactions[0]).toMatchObject({ type: 'buy', subtype: 'buy', quantity: 10, amount: 2900 });
    expect(actEnv.investmentTransactions[1]).toMatchObject({
      type: 'sell',
      subtype: 'sell',
      quantity: -4,
      amount: -1199.5,
      fees: 0.5,
    });
    expect(actEnv.investmentTransactions[2]).toMatchObject({
      type: 'cash',
      subtype: 'qualified dividend',
      amount: -48.2,
    });
    expect(actEnv.investmentTransactions[3]).toMatchObject({
      type: 'buy',
      subtype: 'dividend reinvestment',
      quantity: 0.16,
      amount: 48.2,
    });
  });

  it('resolves 401(k) symbol-less holdings, target-date look-through profiles, FIFO cost basis, and 2-year Autopilot URLs', () => {
    const tdf = resolveSecurityMetadata({ name: 'Vanguard Target Retirement 2055 Trust II' });
    expect(tdf.profile?.category).toBe('Target date 2055');
    expect((tdf.profile?.assetClasses.us_stocks ?? 0) + (tdf.profile?.assetClasses.intl_stocks ?? 0)).toBeGreaterThan(0.8);

    const empowerRecipe = resolveRecipeForUrl('https://participant.empower-retirement.com/dashboard');
    const sessionEnv = executeSessionCapture(
      {
        provider: 'vault',
        pageUrl: 'https://participant.empower-retirement.com/dashboard',
        network: [
          {
            url: 'https://participant.empower-retirement.com/api/trades',
            json: {
              trades: [
                { tradeDate: '2025-06-15', symbol: 'VTSAX', action: 'Employee Deferral Buy', quantity: 50, price: 250, amount: 12500 },
                { tradeDate: '2026-01-15', symbol: 'VTSAX', action: 'Employer Match Buy', quantity: 50, price: 270, amount: 13500 },
              ],
            },
          },
        ],
        tables: [
          {
            accountNameHint: '401(k) Savings Plan - 7711',
            accountMaskHint: '7711',
            headers: ['Investment Name', 'Shares/Units', 'Unit Price', 'Current Value'],
            rows: [['Vanguard Total Stock Market Index', '100', '$310.00', '$31,000.00']],
          },
        ],
        liabilityCards: [
          {
            accountNameHint: '401(k) Loan - 7711',
            accountMaskHint: '7711',
            interestRatePct: '8.50%',
            minimumPayment: '$145.00',
            nextPaymentDueDate: '12/28/2026',
          },
        ],
      },
      empowerRecipe,
    );

    expect(sessionEnv.holdings).toHaveLength(1);
    // Reconstructed FIFO cost basis from 50 @ $250 + 50 @ $270 = $26,000!
    expect(sessionEnv.holdings[0]).toMatchObject({ quantity: 100, institutionValue: 31000, costBasis: 26000 });
    expect(sessionEnv.liabilities[0]).toMatchObject({ interestRatePct: 8.5, minimumPayment: 145 });

    // 2-Year Autopilot URL expansion + cross-account fan-out + pagination + safety guardrails
    const replays = buildTwoYearReplayUrls(
      'https://secure.bankofamerica.com/api/accounts/ACCT_1/transactions?startDate=2026-11-13&endDate=2026-12-13&limit=25',
      ['ACCT_1', 'ACCT_2'],
      '2026-12-13',
    );
    expect(replays.length).toBe(8); // 4 six-month chunks × 2 accounts
    expect(replays.some((u) => u.includes('/ACCT_2/') && u.includes('limit=250'))).toBe(true);
    expect(replays.some((u) => u.includes('startDate=2024-12-13'))).toBe(true);

    const nextUrl = extractNextPaginationUrl('https://secure.chase.com/api/activity?limit=250', {
      hasMore: true,
      nextCursor: 'cur_page_2',
    });
    expect(nextUrl).toBe('https://secure.chase.com/api/activity?limit=250&cursor=cur_page_2');

    expect(
      isSafeReadOnlyAccountUrl('/myaccounts/details?id=4821', 'https://secure.bankofamerica.com', 'Adv Plus Banking - 4821'),
    ).toBe('https://secure.bankofamerica.com/myaccounts/details?id=4821');
    expect(
      isSafeReadOnlyAccountUrl('/login/signout', 'https://secure.bankofamerica.com', 'Sign Out'),
    ).toBeNull();
    expect(
      isSafeReadOnlyAccountUrl('/transfers/zelle', 'https://secure.bankofamerica.com', 'Send Money'),
    ).toBeNull();
  });

  it('parses FDX Open Banking JSON accounts, holdings, liabilities, and transactions', () => {
    const fdx = parseFdxPayload(
      {
        accounts: [
          {
            locAccount: {
              accountId: 'cc-101',
              productName: 'Sapphire Reserve',
              accountNumberDisplay: '****9012',
              currentBalance: 1420.5,
              availableCredit: 18579.5,
              creditLine: 20000,
              purchasesApr: 22.99,
              minimumPaymentAmount: 40,
              nextPaymentDate: '2026-12-25',
            },
          },
        ],
        transactions: [
          {
            locTransaction: {
              transactionId: 'fdx-t1',
              accountId: 'cc-101',
              postedTimestamp: '2026-12-02T10:00:00Z',
              debitCreditMemo: 'DEBIT',
              amount: 84.1,
              description: 'WHOLE FOODS MARKET',
              status: 'POSTED',
            },
          },
        ],
      },
      { institutionName: 'Chase' },
    );

    expect(fdx.accounts[0]).toMatchObject({ type: 'credit', mask: '9012', currentBalance: 1420.5, creditLimit: 20000 });
    expect(fdx.liabilities[0]).toMatchObject({ kind: 'credit', interestRatePct: 22.99, minimumPayment: 40 });
    expect(fdx.transactions[0]).toMatchObject({ amount: 84.1, categoryDetailed: 'FOOD_AND_DRINK_GROCERIES' });
  });
});

describe('@meld/connect — Real-time Push Streams & Fuzzy Pending → Posted Reconciliation', () => {
  it('parses instant bank alert emails & Apple Pay taps, then promotes them cleanly when restaurant tip posts 2 days later', () => {
    const tap = parseApplePayTap({
      cardOrAccount: 'Chase Sapphire ••9012',
      merchant: 'Tartine Bakery',
      amount: '$32.00',
      timestamp: '2026-12-01T18:15:00Z',
    });
    expect(tap.transactions[0]).toMatchObject({ amount: 32, pending: true, rawConfidence: 'alert' });

    const alert = parseBankAlertEmail({
      from: 'no.reply.alerts@chase.com',
      subject: 'Your $48.50 transaction with UBER TRIP',
      bodyText: 'A charge of $48.50 at UBER TRIP on card ending in 9012 was authorized on 12/01/2026.',
      receivedAt: '2026-12-01T20:00:00Z',
    });
    expect(alert?.transactions[0]).toMatchObject({ amount: 48.5, pending: true });

    // Existing DB has those two pending swipes
    const existing = [
      {
        id: 'db-pending-1',
        externalId: tap.transactions[0]!.externalId,
        amount: 32,
        date: '2026-12-01',
        name: 'Tartine Bakery',
        merchantName: 'Tartine Bakery',
        pending: true,
      },
      {
        id: 'db-pending-2',
        externalId: alert!.transactions[0]!.externalId,
        amount: 48.5,
        date: '2026-12-01',
        name: 'UBER TRIP',
        merchantName: 'Uber Trip',
        pending: true,
      },
    ];

    // 2 days later, QFX sync arrives with posted amounts (Tartine has a $6.40 tip added -> $38.40!)
    const incoming = [
      {
        externalId: 'ofx:9012:fit9991',
        accountExternalId: 'acct-9012',
        amount: 38.4,
        currency: 'USD',
        date: '2026-12-03',
        name: 'TST* TARTINE BAKERY #01 SAN FRANCISCO CA',
        merchantName: 'Tartine Bakery',
        categoryPrimary: 'FOOD_AND_DRINK',
        categoryDetailed: 'FOOD_AND_DRINK_RESTAURANT',
        pending: false,
        fitid: 'fit9991',
        rawConfidence: 'exact' as const,
      },
      {
        externalId: 'ofx:9012:fit9992',
        accountExternalId: 'acct-9012',
        amount: 48.5,
        currency: 'USD',
        date: '2026-12-02',
        name: 'UBER   *TRIP HELP.UBER.COM CA',
        merchantName: 'Uber',
        categoryPrimary: 'TRANSPORTATION',
        categoryDetailed: 'TRANSPORTATION_TAXIS_AND_RIDE_SHARES',
        pending: false,
        fitid: 'fit9992',
        rawConfidence: 'exact' as const,
      },
    ];

    const plan = reconcileTransactions(existing, incoming);
    expect(plan.toUpsert).toHaveLength(2);
    expect(plan.promotions).toHaveLength(2);
    expect(plan.promotions.find((p) => p.incomingExternalId === 'ofx:9012:fit9991')?.supersededPendingId).toBe(
      'db-pending-1',
    );
    expect(plan.promotions.find((p) => p.incomingExternalId === 'ofx:9012:fit9992')?.supersededPendingId).toBe(
      'db-pending-2',
    );
  });
});

describe('@meld/connect — Strict Zero-PII Structure Redaction & 3-Tier Session Extractor', () => {
  it('strips 100% of numbers, account digits, names, and dates while synthesizing working extractors', () => {
    const sensitiveSpaJson = {
      customerName: 'Jane Doe',
      ssnLast4: '9988',
      482199001234: { secret: 'account-keyed' },
      data: {
        accounts: [
          {
            accountId: '9988776655',
            displayName: 'Premier Checking ****4821',
            currentBalance: 54321.99,
            availableBalance: 54000.0,
            last4: '4821',
          },
        ],
        transactions: [
          {
            transactionId: 'tx_100200300',
            accountId: '9988776655',
            postedDate: '2026-12-05',
            amount: -129.95,
            description: 'COSTCO WHSE #0144',
            isPending: false,
          },
        ],
      },
    };

    const structure = redactJsonToStructure(sensitiveSpaJson);
    // Must pass runtime zero-PII check (no 3+ digit runs anywhere in serialized JSON)
    expect(() => assertZeroPiiInStructure(structure)).not.toThrow();
    const serialized = JSON.stringify(structure);
    expect(serialized).not.toContain('Jane');
    expect(serialized).not.toContain('4821');
    expect(serialized).not.toContain('54321');
    expect(serialized).not.toContain('COSTCO');

    const taps = synthesizeNetworkTapsFromStructure('mycreditunion\\.org/api/dashboard', structure, true);
    expect(taps).toHaveLength(2);

    const recipe = resolveRecipeForUrl('https://online.mycreditunion.org/dashboard', 'My Credit Union');
    const envelope = executeSessionCapture(
      {
        provider: 'vault',
        pageUrl: 'https://online.mycreditunion.org/dashboard',
        network: [{ url: 'https://online.mycreditunion.org/api/dashboard', json: sensitiveSpaJson }],
      },
      recipe,
    );

    expect(envelope.accounts).toHaveLength(1);
    expect(envelope.accounts[0]).toMatchObject({ currentBalance: 54321.99, mask: '4821' });
    expect(envelope.transactions).toHaveLength(1);
    expect(envelope.transactions[0]).toMatchObject({
      amount: 129.95,
      categoryDetailed: 'GENERAL_MERCHANDISE_SUPERSTORES',
    });

    const tableRedacted = redactTableToStructure({
      headers: ['Post Date 2026', 'Description', 'Amount'],
      rows: [['12/05/2026', 'SAFEWAY #1234', '-$82.14']],
    });
    expect(() => assertZeroPiiInStructure(tableRedacted)).not.toThrow();

    // Regression test for Bank of America-style JSON keys containing 3-digit runs ("status200", "last180Days", "401kPlan"),
    // nested enterprise money objects ({ amount, currencyCode }), and hyphen-masked account cards ("Adv Plus Banking - 4821")
    const bofaPayload = {
      status200: true,
      last180Days: 'ok',
      '401kSummary': { item_001: 99999 },
      accounts: [
        {
          accountDisplayName: 'Adv Plus Banking - 4821',
          currentBalance: { amount: 14820.33, currencyCode: 'USD' },
        },
      ],
    };
    const bofaRedacted = redactJsonToStructure(bofaPayload);
    expect(() => assertZeroPiiInStructure(bofaRedacted)).not.toThrow();

    const bofaRecipe = resolveRecipeForUrl('https://secure.bankofamerica.com/myaccounts');
    const bofaEnv = executeSessionCapture(
      {
        provider: 'vault',
        pageUrl: 'https://secure.bankofamerica.com/myaccounts',
        network: [{ url: 'https://secure.bankofamerica.com/myaccounts/api/summary', json: bofaPayload }],
        accountCards: [{ name: 'Customized Cash Rewards - 9012', balance: '$1,240.10' }],
      },
      bofaRecipe,
    );
    expect(bofaEnv.accounts).toHaveLength(2);
    expect(bofaEnv.accounts.find((a) => a.mask === '4821')?.currentBalance).toBe(14820.33);
    expect(bofaEnv.accounts.find((a) => a.mask === '9012')).toMatchObject({
      type: 'credit',
      currentBalance: 1240.1,
    });
  });

  it('extracts multi-page Pending/Posted HTML tables with screen-reader cell labels and routes by accountMaskHint', () => {
    const bofaRecipe = resolveRecipeForUrl('https://secure.bankofamerica.com/myaccounts');
    const env = executeSessionCapture(
      {
        provider: 'vault',
        pageUrl: 'https://secure.bankofamerica.com/myaccounts/details',
        accountCards: [
          { name: 'Adv Plus Banking - 4821', balance: '$8,410.00' },
          { name: 'Customized Cash Rewards - 9012', balance: '$612.40' },
        ],
        tables: [
          // Pending table on Checking 4821
          {
            accountMaskHint: '4821',
            accountNameHint: 'Adv Plus Banking - 4821',
            headers: ['Posting Date', 'Description', 'Amount', 'Available Balance'],
            rows: [['Pending', 'BLUE BOTTLE COFFEE', 'Amount -$6.50 View details', '--']],
          },
          // Posted table on Checking 4821
          {
            accountMaskHint: '4821',
            accountNameHint: 'Adv Plus Banking - 4821',
            headers: ['Posting Date', 'Description', 'Amount', 'Running Bal.'],
            rows: [
              ['Posting Date 12/10/2026', 'TRADER JOES #128', 'Amount -$74.20 View details', '$8,416.50'],
              ['Posting Date 12/08/2026', 'ACME CORP PAYROLL', 'Amount +$3,200.00', '$8,490.70'],
            ],
          },
          // Credit card table on Card 9012
          {
            accountMaskHint: '9012',
            accountNameHint: 'Customized Cash Rewards - 9012',
            headers: ['Posting Date', 'Description', 'Amount'],
            rows: [['12/11/2026', 'APPLE.COM/BILL', '$14.99']],
          },
        ],
      },
      bofaRecipe,
    );

    expect(env.accounts).toHaveLength(2);
    const checking = env.accounts.find((a) => a.mask === '4821')!;
    const card = env.accounts.find((a) => a.mask === '9012')!;

    const checkingTxns = env.transactions.filter((t) => t.accountExternalId === checking.externalId);
    const cardTxns = env.transactions.filter((t) => t.accountExternalId === card.externalId);

    expect(checkingTxns).toHaveLength(3);
    expect(checkingTxns.find((t) => t.name.includes('BLUE BOTTLE'))).toMatchObject({
      amount: 6.5,
      pending: true,
    });
    expect(checkingTxns.find((t) => t.name.includes('TRADER JOES'))).toMatchObject({
      amount: 74.2,
      date: '2026-12-10',
      pending: false,
    });
    expect(checkingTxns.find((t) => t.name.includes('PAYROLL'))).toMatchObject({
      amount: -3200,
      date: '2026-12-08',
    });

    expect(cardTxns).toHaveLength(1);
    expect(cardTxns[0]).toMatchObject({
      amount: 14.99,
      date: '2026-12-11',
    });
  });

  it('rejects BofA transaction table rows and $0 PLATINUM CHECKCARD debit tiles as accounts', () => {
    const bofaRecipe = resolveRecipeForUrl('https://secure.bankofamerica.com/myaccounts');
    const env = executeSessionCapture(
      {
        provider: 'extension',
        pageUrl: 'https://secure.bankofamerica.com/myaccounts',
        accountCards: [
          { name: '08/24/2026 TRIO PETROLEUM L DES:Rev Paymnt ID:SHISTE INDN:STEVEN CO ID:XXXXX4893', mask: '4893', balance: '$299.27' },
          { name: '08/26/2026 PGANDE DES:WEB ONLINE ID:XXXXXXXXXX2226 INDN:JENNIFER AU CO ID:XXXXX4', mask: '2226', balance: '-$105.73' },
          { name: '08/28/2026 BKOFAMERICA ATM 08/28 #XXXXX7511 WITHDRWL SUNNYVALE SUNNYVALE CA View', mask: '7511', balance: '-$450.00' },
          { name: 'Adv Plus Banking - 4087', mask: '4087', balance: '$20,263.93' },
          { name: 'Advantage Savings - 2549', mask: '2549', balance: '$0.87' },
          { name: 'PLATINUM CHECKCARD - 8443', mask: '8443', balance: '$0.00' },
        ],
      },
      bofaRecipe,
    );

    expect(env.accounts).toHaveLength(2);
    expect(env.accounts.map((a) => a.mask).sort()).toEqual(['2549', '4087']);
    expect(env.accounts.some((a) => a.type === 'credit')).toBe(false);
  });

  it('extracts nested Vanguard brokerage holdings JSON, Vanguard balance tables, and multi-subdomain holdings URLs', () => {
    const vanguardRecipe = resolveRecipeForUrl('https://dashboard.web.vanguard.com/');
    expect(vanguardRecipe.autopilotRoutes?.some((r) => r.url.includes('holdings.web.vanguard.com'))).toBe(true);
    expect(
      isSafeReadOnlyAccountUrl(
        'https://holdings.web.vanguard.com/',
        'https://dashboard.web.vanguard.com/',
        'Balances & holdings',
        vanguardRecipe.domains,
      ),
    ).toBe('https://holdings.web.vanguard.com/');

    const nestedVanguardJson = {
      data: {
        accounts: [
          {
            accountNumber: '88001234',
            accountName: 'Vanguard Brokerage - 1234',
            totalMarketValue: { amount: 2720164.17 },
            holdings: [
              {
                security: { ticker: 'VTI', shortName: 'Vanguard Total Stock Market ETF' },
                shares: 5000,
                sharePrice: { amount: 280 },
                marketValue: { amount: 1400000 },
                costBasis: { amount: 900000 },
              },
              {
                security: { ticker: 'VXUS', shortName: 'Vanguard Total Intl Stock ETF' },
                shares: 22000,
                sharePrice: { amount: 60.00746 },
                marketValue: { amount: 1320164.17 },
              },
            ],
          },
        ],
      },
    };

    const jsonEnv = executeSessionCapture(
      {
        provider: 'extension',
        pageUrl: 'https://holdings.web.vanguard.com/',
        network: [{ url: 'https://api.vanguard.com/graphql#GetHoldings_abc123', json: nestedVanguardJson }],
      },
      vanguardRecipe,
    );

    expect(jsonEnv.accounts).toHaveLength(1);
    expect(jsonEnv.accounts[0]).toMatchObject({ type: 'investment', mask: '1234', currentBalance: 2720164.17 });
    expect(jsonEnv.holdings).toHaveLength(2);
    expect(jsonEnv.holdings.find((h) => h.securityExternalId === 'sec:VTI')).toMatchObject({
      quantity: 5000,
      institutionValue: 1400000,
      costBasis: 900000,
    });
    expect(jsonEnv.holdings.find((h) => h.securityExternalId === 'sec:VXUS')?.institutionValue).toBe(1320164.17);

    // Also verify Vanguard HTML table with "Symbol / Name" + "Current balance" headers
    const tableEnv = executeSessionCapture(
      {
        provider: 'extension',
        pageUrl: 'https://holdings.web.vanguard.com/',
        tables: [
          {
            accountMaskHint: '5678',
            accountNameHint: 'Roth IRA Brokerage - 5678',
            headers: ['Symbol / Name', 'Shares', 'Share price', 'Current balance', 'Cost basis'],
            rows: [
              ['VFIAX Vanguard 500 Index Fund Admiral', '150.25', '$510.00', '$76,627.50', '$52,000.00'],
              ['VMFXX Vanguard Federal Money Market', '5,000.00', '$1.00', '$5,000.00', '$5,000.00'],
            ],
          },
        ],
      },
      vanguardRecipe,
    );
    expect(tableEnv.holdings).toHaveLength(2);
    expect(tableEnv.securities.map((s) => s.tickerSymbol).sort()).toEqual(['VFIAX', 'VMFXX']);

    // Also verify deeply nested (>8 levels) GraphQL + arbitrary wrapper objects (fundProfile.ticker)
    const deepGraphql = {
      data: {
        viewer: {
          portfolio: {
            accountGroups: [
              {
                groupName: 'Personal',
                accounts: [
                  {
                    accountNumber: '99114422',
                    accountTitle: 'Vanguard Rollover IRA - 4422',
                    positions: [
                      {
                        fundProfile: { ticker: 'VTSAX', shortName: 'Vanguard Total Stock Market Index Admiral' },
                        valuation: { marketValue: { amount: 425000 } },
                        shareQuantity: 3100.5,
                        pricing: { nav: 137.0746 },
                        costBasisInfo: { totalCostBasis: { amount: 260000 } },
                      },
                    ],
                  },
                ],
              },
            ],
          },
        },
      },
    };
    const deepEnv = executeSessionCapture(
      {
        provider: 'extension',
        pageUrl: 'https://holdings.web.vanguard.com/',
        network: [{ url: 'https://api.vanguard.com/graphql#PortfolioHoldings_xyz', json: deepGraphql }],
      },
      vanguardRecipe,
    );
    expect(deepEnv.holdings).toHaveLength(1);
    expect(deepEnv.holdings[0]).toMatchObject({
      securityExternalId: 'sec:VTSAX',
      quantity: 3100.5,
      institutionValue: 425000,
      costBasis: 260000,
    });
  });
});

describe('@meld/connect — FinanceKit & Direct Personal API Connectors', () => {
  it('normalizes Apple FinanceKit payloads for Apple Card and Apple Savings', () => {
    const envs = parseFinanceKitPayload({
      accounts: [
        {
          id: 'fk-card-1',
          institutionName: 'Apple Card',
          displayName: 'Apple Card',
          accountType: 'liability',
          balanceAmount: 640.25,
          creditLimit: 15000,
          currencyCode: 'USD',
        },
        {
          id: 'fk-sav-1',
          institutionName: 'Apple Savings',
          displayName: 'Apple Savings',
          accountType: 'asset',
          balanceAmount: 25000,
          currencyCode: 'USD',
        },
      ],
      transactions: [
        {
          id: 'fk-tx-1',
          accountId: 'fk-card-1',
          amount: 14.99,
          currencyCode: 'USD',
          creditDebitIndicator: 'debit',
          transactionDate: '2026-12-10',
          transactionDescription: 'APPLE.COM/BILL ICLOUD',
          status: 'booked',
        },
      ],
    });

    expect(envs).toHaveLength(2);
    const cardEnv = envs.find((e) => e.institution?.name === 'Apple Card')!;
    expect(cardEnv.accounts[0]).toMatchObject({ type: 'credit', currentBalance: 640.25, creditLimit: 15000 });
    expect(cardEnv.transactions[0]).toMatchObject({ amount: 14.99, pending: false });
  });

  it('parses IBKR Flex Web Service XML & two-step pull', async () => {
    const flexXml = `<FlexQueryResponse queryName="Meld" type="AF">
      <FlexStatements count="1">
        <FlexStatement accountId="U1234567" fromDate="20261101" toDate="20261210">
          <AccountInformation accountId="U1234567" acctAlias="Taxable Brokerage" currency="USD" />
          <EquitySummaryByReportDateInBase accountId="U1234567" cash="5000.00" total="63000.00" />
          <OpenPositions>
            <OpenPosition accountId="U1234567" symbol="VOO" description="VANGUARD S&amp;P 500 ETF" conid="136155102" assetCategory="STK" position="100" markPrice="580.00" positionValue="58000.00" costBasisMoney="42000.00" reportDate="20261210" />
          </OpenPositions>
          <Trades>
            <Trade accountId="U1234567" tradeID="T9001" conid="136155102" symbol="VOO" tradeDate="20261120" buySell="BUY" quantity="5" tradePrice="570.00" netCash="-2851.00" ibCommission="-1.00" />
          </Trades>
        </FlexStatement>
      </FlexStatements>
    </FlexQueryResponse>`;

    const parsed = parseIbkrFlexXml(flexXml);
    expect(parsed.accounts[0]).toMatchObject({ mask: '4567', currentBalance: 63000, availableBalance: 5000 });
    expect(parsed.holdings).toHaveLength(2);
    expect(parsed.investmentTransactions[0]).toMatchObject({ type: 'buy', quantity: 5, amount: 2851, fees: 1 });

    const mockFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response('<FlexStatementResponse><Status>Success</Status><ReferenceCode>REF123</ReferenceCode></FlexStatementResponse>'),
      )
      .mockResolvedValueOnce(new Response(flexXml));

    const pulled = await syncIbkrFlex({ token: 'tok', queryId: 'qid' }, mockFetch);
    expect(pulled.accounts[0]?.currentBalance).toBe(63000);
  });

  it('syncs Direct OFX, Charles Schwab Personal API, and SimpleFIN Bridge', async () => {
    // 1. Direct OFX request & sync
    const reqBody = buildDirectOfxRequest({
      institutionName: 'Fidelity',
      url: 'https://ofx.fidelity.com',
      org: 'fidelity.com',
      fid: '7776',
      username: 'alice',
      password: 'secret',
      accountId: 'Z99887766',
      accountKind: 'investment',
    });
    expect(reqBody).toContain('<INVSTMTMSGSRQV1>');
    const ofxFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(
        '<OFX><SIGNONMSGSRSV1><SONRS><STATUS><CODE>0</STATUS></SONRS></SIGNONMSGSRSV1><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>USD<BANKACCTFROM><BANKID>111<ACCTID>99991122<ACCTTYPE>SAVINGS</BANKACCTFROM><LEDGERBAL><BALAMT>2500.00</LEDGERBAL></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>',
      ),
    );
    const ofxEnv = await syncDirectOfx(
      {
        institutionName: 'My Credit Union',
        url: 'https://ofx.example.org',
        org: 'MCU',
        fid: '1001',
        username: 'u',
        password: 'p',
        accountId: '99991122',
        accountKind: 'savings',
      },
      ofxFetch,
    );
    expect(ofxEnv.accounts[0]).toMatchObject({ subtype: 'savings', currentBalance: 2500 });

    // 2. Charles Schwab Personal API
    const schwabFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ access_token: 'acc-1', refresh_token: 'ref-2', expires_in: 1800 }))
      .mockResolvedValueOnce(Response.json([{ accountNumber: '12348899', hashValue: 'HASH8899' }]))
      .mockResolvedValueOnce(
        Response.json([
          {
            securitiesAccount: {
              accountNumber: '12348899',
              type: 'MARGIN',
              currentBalances: { liquidationValue: 10200, cashBalance: 200 },
              positions: [
                {
                  longQuantity: 40,
                  shortQuantity: 0,
                  averagePrice: 200,
                  marketValue: 10000,
                  instrument: { symbol: 'SCHD', description: 'SCHWAB US DIVIDEND EQUITY ETF', assetType: 'EQUITY' },
                },
              ],
            },
          },
        ]),
      )
      .mockResolvedValueOnce(Response.json([]));

    const schwab = await syncSchwab({ appKey: 'k', appSecret: 's', refreshToken: 'ref-1' }, schwabFetch);
    expect(schwab.envelope.accounts[0]).toMatchObject({ mask: '8899', currentBalance: 10200 });
    expect(schwab.envelope.holdings.find((h) => h.securityExternalId === 'schwab_sec:SCHD')?.costBasis).toBe(8000);

    // 3. SimpleFIN Bridge
    const sfinFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      Response.json({
        accounts: [
          {
            id: 'sf-1',
            name: 'Checking 3344',
            currency: 'USD',
            balance: '4120.55',
            'available-balance': '4100.00',
            org: { id: 'ally', name: 'Ally Bank', domain: 'ally.com' },
            transactions: [
              { id: 't-100', posted: 1765000000, amount: '-19.99', description: 'NETFLIX.COM' },
            ],
          },
        ],
      }),
    );
    const sfinEnvs = await syncSimpleFin('https://user:pass@bridge.simplefin.org/simplefin', {}, sfinFetch);
    expect(sfinEnvs[0]?.accounts[0]).toMatchObject({ currentBalance: 4120.55, mask: '3344' });
    expect(sfinEnvs[0]?.transactions[0]).toMatchObject({
      amount: 19.99,
      categoryPrimary: 'ENTERTAINMENT',
    });
  });
});
