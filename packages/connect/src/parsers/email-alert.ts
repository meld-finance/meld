import { classifyTransaction } from '../categorize/merchant';
import { deterministicId, extractMask, normalizeText } from '../hash';
import { normalizeDateString, parseCurrencyNumber } from './csv';
import type { CanonicalAccountType, SyncEnvelope } from '../types';

export type EmailAlertInput = {
  from?: string;
  subject: string;
  bodyText: string;
  receivedAt?: string; // ISO timestamp or YYYY-MM-DD
  messageId?: string;
};

export type ApplePayTapInput = {
  /** Card or pass display name from iOS Shortcuts, e.g. "Chase Sapphire Reserve" or "Apple Card" */
  cardOrAccount: string;
  accountMask?: string | null;
  merchant: string;
  /** Positive purchase amount, or string like "$14.85" */
  amount: number | string;
  currency?: string;
  timestamp?: string;
  transactionId?: string;
};

const SENDER_INSTITUTIONS: { re: RegExp; name: string; defaultType: CanonicalAccountType }[] = [
  { re: /chase\.com/i, name: 'Chase', defaultType: 'credit' },
  { re: /americanexpress\.com|aexp\.com/i, name: 'American Express', defaultType: 'credit' },
  { re: /capitalone\.com/i, name: 'Capital One', defaultType: 'credit' },
  { re: /citi\.com|citibank\.com/i, name: 'Citi', defaultType: 'credit' },
  { re: /bankofamerica\.com|bofa\.com/i, name: 'Bank of America', defaultType: 'depository' },
  { re: /wellsfargo\.com/i, name: 'Wells Fargo', defaultType: 'depository' },
  { re: /discover\.com/i, name: 'Discover', defaultType: 'credit' },
  { re: /apple\.com|goldmansachs\.com/i, name: 'Apple Card', defaultType: 'credit' },
  { re: /fidelity\.com/i, name: 'Fidelity', defaultType: 'investment' },
  { re: /schwab\.com/i, name: 'Charles Schwab', defaultType: 'depository' },
  { re: /vanguard\.com/i, name: 'Vanguard', defaultType: 'investment' },
  { re: /usaa\.com/i, name: 'USAA', defaultType: 'depository' },
  { re: /navyfederal\.org/i, name: 'Navy Federal', defaultType: 'depository' },
  { re: /ally\.com/i, name: 'Ally Bank', defaultType: 'depository' },
  { re: /sofi\.com|sofi\.org/i, name: 'SoFi', defaultType: 'depository' },
  { re: /mercury\.com/i, name: 'Mercury', defaultType: 'depository' },
];

function todayIso(receivedAt?: string): string {
  const parsed = normalizeDateString(receivedAt);
  if (parsed) return parsed;
  if (receivedAt) {
    const d = new Date(receivedAt);
    if (!Number.isNaN(d.getTime())) return d.toISOString().slice(0, 10);
  }
  return new Date().toISOString().slice(0, 10);
}

/**
 * Parses real-time bank & credit-card alert emails ("You made a $42.18 transaction with MERCHANT",
 * "Direct deposit of $3,400.00 received", "Your daily balance for Checking (...4821) is $12,450.11")
 * into a pending `SyncEnvelope` without requiring any bank login or LLM call.
 */
export function parseBankAlertEmail(input: EmailAlertInput): SyncEnvelope | null {
  const fullText = normalizeText(`${input.subject}\n${input.bodyText}`);
  const senderHit = SENDER_INSTITUTIONS.find(
    (s) => (input.from && s.re.test(input.from)) || s.re.test(fullText),
  );
  const institutionName = senderHit?.name ?? inferInstitutionFromSubject(input.subject) ?? 'Bank Alert';

  // Extract account mask: "ending in 4821", "(...4821)", "••4821", "x4821", "*4821"
  const maskMatch =
    fullText.match(/(?:ending\s+in|acct|account|card)\s*(?:number\s*)?(?:\(\.\.\.|[*•xX.]{2,}|#)?\s*(\d{4})\b/i) ??
    fullText.match(/(?:\(\.\.\.|[*•]{2,})(\d{4})\)?/);
  const mask = maskMatch ? maskMatch[1]! : null;

  const isCard = /\b(card|credit|sapphire|amex|platinum|mastercard|visa|discover)\b/i.test(fullText);
  const acctType: CanonicalAccountType = isCard
    ? 'credit'
    : /\b(checking|savings|deposit\s+account)\b/i.test(fullText)
      ? 'depository'
      : (senderHit?.defaultType ?? 'credit');
  const subtype = acctType === 'credit' ? 'credit card' : /\bsavings\b/i.test(fullText) ? 'savings' : 'checking';
  const accountExternalId = `alert_acct:${institutionName.toLowerCase().replace(/\s+/g, '_')}:${mask ?? subtype}`;
  const accountLabel = `${institutionName} ${acctType === 'credit' ? 'Card' : 'Account'}${mask ? ` ••${mask}` : ''}`;

  // Check if this is purely a balance-summary alert
  const balMatch = fullText.match(
    /(?:available\s+balance|current\s+balance|daily\s+balance|account\s+balance)[^$0-9-]{0,35}\$\s*([0-9,]+\.\d{2})/i,
  );
  const extractedBalance = balMatch ? parseCurrencyNumber(balMatch[1]) : null;

  // Detect inflow vs outflow alert
  const isInflow =
    /\b(direct\s+deposit|deposit\s+(?:of|received|posted)|credit\s+of|refund\s+of|payment\s+received|money\s+received|zelle\s+payment\s+from)\b/i.test(
      fullText,
    ) && !/\b(purchase|charged|spent|authorized)\b/i.test(input.subject);

  // Extract transaction dollar amount
  const txAmtMatch =
    fullText.match(
      /(?:spent|charged|purchase\s+of|transaction\s+of|authorized\s+for|payment\s+of|deposit\s+of|credit\s+of|refund\s+of|amount:?|for)\s*\$\s*([0-9,]+\.\d{2})/i,
    ) ?? input.subject.match(/\$\s*([0-9,]+\.\d{2})/);

  // Pure balance update with no transaction
  if (!txAmtMatch && extractedBalance !== null) {
    return {
      provider: 'email_alert',
      institution: { name: institutionName },
      accounts: [
        {
          externalId: accountExternalId,
          name: accountLabel,
          mask,
          type: acctType,
          subtype,
          currentBalance: extractedBalance,
          currency: 'USD',
        },
      ],
      transactions: [],
      securities: [],
      holdings: [],
      investmentTransactions: [],
      liabilities: [],
      statementChecks: [],
    };
  }

  const rawAmt = txAmtMatch ? parseCurrencyNumber(txAmtMatch[1]) : null;
  if (rawAmt === null) return null;

  // Extract merchant name
  const merchantMatch =
    fullText.match(
      /(?:at|with|merchant:?|from|to)\s+([A-Z0-9][A-Za-z0-9'&.*#\-/ ]{1,42}?)(?:\s+(?:on|for|using|with\s+card|ending\s+in|was\s+authorized)|[.,;\n]|$)/i,
    ) ?? input.subject.match(/(?:at|with)\s+([A-Za-z0-9'&.*#\-/ ]{2,40})$/i);

  const rawMerchant = normalizeText(
    merchantMatch?.[1]?.trim() || (isInflow ? 'Deposit / Credit' : 'Card Purchase'),
  );
  const signedAmount = Math.round((isInflow ? -Math.abs(rawAmt) : Math.abs(rawAmt)) * 100) / 100;
  const date = todayIso(input.receivedAt);
  const classified = classifyTransaction(rawMerchant, signedAmount);
  const externalId = input.messageId
    ? `email_txn:${input.messageId}`
    : deterministicId('email_txn', accountExternalId, date, signedAmount.toFixed(2), rawMerchant, input.receivedAt ?? '');

  return {
    provider: 'email_alert',
    institution: { name: institutionName },
    accounts: [
      {
        externalId: accountExternalId,
        name: accountLabel,
        mask,
        type: acctType,
        subtype,
        currentBalance: extractedBalance,
        currency: 'USD',
      },
    ],
    transactions: [
      {
        externalId,
        accountExternalId,
        amount: signedAmount,
        currency: 'USD',
        date,
        authorizedDate: date,
        name: rawMerchant,
        merchantName: classified.merchantName ?? rawMerchant,
        categoryPrimary: classified.categoryPrimary,
        categoryDetailed: classified.categoryDetailed,
        pending: true,
        rawConfidence: 'alert',
      },
    ],
    securities: [],
    holdings: [],
    investmentTransactions: [],
    liabilities: [],
    statementChecks: [],
  };
}

function inferInstitutionFromSubject(subject: string): string | null {
  const m = subject.match(/^(Chase|Amex|American Express|Capital One|Citi|Wells Fargo|Bank of America|Discover|Apple Card|Schwab|Fidelity|USAA)\b/i);
  return m ? m[1]! : null;
}

/**
 * Converts an instant iOS Shortcuts "When I tap Apple Pay / Wallet Transaction" webhook payload
 * into a canonical pending `SyncEnvelope`.
 */
export function parseApplePayTap(input: ApplePayTapInput): SyncEnvelope {
  const rawAmt = typeof input.amount === 'number' ? input.amount : parseCurrencyNumber(String(input.amount));
  if (rawAmt === null) throw new Error('Invalid Apple Pay transaction amount');

  const cardLabel = normalizeText(input.cardOrAccount || 'Apple Pay Card');
  const mask = input.accountMask ? extractMask(input.accountMask) : extractMask(cardLabel);
  const instHit = SENDER_INSTITUTIONS.find((s) => cardLabel.toLowerCase().includes(s.name.toLowerCase()));
  const institutionName = instHit?.name ?? (cardLabel.split(/\s+/)[0] || 'Apple Wallet');
  const isDebit = /\b(debit|cash|checking)\b/i.test(cardLabel);
  const accountExternalId = `wallet_acct:${cardLabel.toLowerCase().replace(/[^a-z0-9]+/g, '_')}:${mask ?? 'card'}`;
  const date = todayIso(input.timestamp);
  const merchant = normalizeText(input.merchant || 'Apple Pay Purchase');
  const amount = Math.round(Math.abs(rawAmt) * 100) / 100;
  const classified = classifyTransaction(merchant, amount, merchant);
  const externalId = input.transactionId
    ? `applepay:${input.transactionId}`
    : deterministicId('applepay', accountExternalId, date, amount.toFixed(2), merchant, input.timestamp ?? '');

  return {
    provider: 'apple_pay',
    institution: { name: institutionName },
    accounts: [
      {
        externalId: accountExternalId,
        name: cardLabel,
        mask,
        type: isDebit ? 'depository' : 'credit',
        subtype: isDebit ? 'checking' : 'credit card',
        currentBalance: null,
        currency: input.currency ?? 'USD',
      },
    ],
    transactions: [
      {
        externalId,
        accountExternalId,
        amount,
        currency: input.currency ?? 'USD',
        date,
        authorizedDate: date,
        name: merchant,
        merchantName: classified.merchantName ?? merchant,
        categoryPrimary: classified.categoryPrimary,
        categoryDetailed: classified.categoryDetailed,
        pending: true,
        rawConfidence: 'alert',
      },
    ],
    securities: [],
    holdings: [],
    investmentTransactions: [],
    liabilities: [],
    statementChecks: [],
  };
}
