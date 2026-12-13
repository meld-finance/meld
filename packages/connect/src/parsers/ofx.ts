import { classifyTransaction } from '../categorize/merchant';
import { resolveSecurityMetadata } from '../categorize/securities';
import { deterministicId, extractMask, normalizeText } from '../hash';
import type {
  CanonicalAccount,
  CanonicalAccountType,
  CanonicalHolding,
  CanonicalInvestmentTransaction,
  CanonicalSecurity,
  CanonicalTransaction,
  ConnectorKind,
  StatementBalanceCheck,
  SyncEnvelope,
} from '../types';

type OfxNode = {
  tag: string;
  text: string;
  children: OfxNode[];
};

const SELF_CLOSING_CONTAINER_TAGS = new Set([
  'OFX',
  'SIGNONMSGSRSV1',
  'SONRS',
  'STATUS',
  'FI',
  'BANKMSGSRSV1',
  'STMTTRNRS',
  'STMTRS',
  'BANKACCTFROM',
  'BANKTRANLIST',
  'STMTTRN',
  'LEDGERBAL',
  'AVAILBAL',
  'CREDITCARDMSGSRSV1',
  'CCSTMTTRNRS',
  'CCSTMTRS',
  'CCACCTFROM',
  'INVSTMTMSGSRSV1',
  'INVSTMTTRNRS',
  'INVSTMTRS',
  'INVACCTFROM',
  'INVTRANLIST',
  'INVBANKTRAN',
  'BUYMF',
  'BUYSTOCK',
  'BUYDEBT',
  'BUYOPT',
  'BUYOTHER',
  'SELLMF',
  'SELLSTOCK',
  'SELLDEBT',
  'SELLOPT',
  'SELLOTHER',
  'REINVEST',
  'INCOME',
  'INVEXPENSE',
  'TRANSFER',
  'INVBUY',
  'INVSELL',
  'INVTRAN',
  'SECID',
  'INVPOSLIST',
  'POSMF',
  'POSSTOCK',
  'POSDEBT',
  'POSOPT',
  'POSOTHER',
  'INVPOS',
  'INVBAL',
  'SECLISTMSGSRSV1',
  'SECLIST',
  'MFINFO',
  'STOCKINFO',
  'DEBTINFO',
  'OPTINFO',
  'OTHERINFO',
  'SECINFO',
]);

function decodeEntities(text: string): string {
  return text
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'");
}

/**
 * Parses both OFX 1.x SGML (unclosed leaf tags like `<TRNAMT>-42.15`) and OFX 2.x XML
 * into a uniform tree representation without external XML dependencies.
 */
function parseOfxTree(raw: string): OfxNode {
  const ofxStart = raw.search(/<OFX[\s>]/i);
  const body = ofxStart >= 0 ? raw.slice(ofxStart) : raw;
  const root: OfxNode = { tag: 'ROOT', text: '', children: [] };
  const stack: OfxNode[] = [root];

  const tokenRe = /<(\/?)([A-Za-z0-9_.-]+)(?:\s[^>]*)?>([^<]*)/g;
  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(body)) !== null) {
    const isClose = match[1] === '/';
    const tag = (match[2] ?? '').toUpperCase();
    const trailing = decodeEntities((match[3] ?? '').trim());
    if (tag.startsWith('?')) continue;

    if (isClose) {
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i]!.tag === tag) {
          stack.length = i;
          break;
        }
      }
      continue;
    }

    const parent = stack[stack.length - 1]!;
    if (trailing.length > 0 && !SELF_CLOSING_CONTAINER_TAGS.has(tag)) {
      // Leaf tag in SGML or XML (<TRNAMT>-12.34 or <TRNAMT>-12.34</TRNAMT>).
      parent.children.push({ tag, text: trailing, children: [] });
    } else if (!SELF_CLOSING_CONTAINER_TAGS.has(tag) && trailing.length === 0) {
      // Empty leaf tag (e.g. <MEMO></MEMO>).
      parent.children.push({ tag, text: '', children: [] });
    } else {
      const node: OfxNode = { tag, text: trailing, children: [] };
      parent.children.push(node);
      stack.push(node);
    }
  }

  return root;
}

function findAll(node: OfxNode, tag: string, out: OfxNode[] = []): OfxNode[] {
  if (node.tag === tag) out.push(node);
  for (const child of node.children) findAll(child, tag, out);
  return out;
}

function findFirst(node: OfxNode, tag: string): OfxNode | undefined {
  if (node.tag === tag) return node;
  for (const child of node.children) {
    const hit = findFirst(child, tag);
    if (hit) return hit;
  }
  return undefined;
}

function childText(node: OfxNode | undefined, tag: string): string | undefined {
  if (!node) return undefined;
  const hit = findFirst(node, tag);
  return hit?.text ? hit.text : undefined;
}

export function parseOfxDate(raw: string | undefined): string | null {
  if (!raw) return null;
  const m = raw.trim().match(/^(\d{4})(\d{2})(\d{2})/);
  if (!m) return null;
  return `${m[1]}-${m[2]}-${m[3]}`;
}

function parseMoney(raw: string | undefined): number | null {
  if (!raw) return null;
  const n = Number(raw.replace(/,/g, '').trim());
  return Number.isFinite(n) ? n : null;
}

function mapBankAccountType(acctTypeRaw: string | undefined): { type: CanonicalAccountType; subtype: string } {
  const upper = (acctTypeRaw ?? 'CHECKING').toUpperCase();
  if (upper === 'SAVINGS') return { type: 'depository', subtype: 'savings' };
  if (upper === 'MONEYMRKT') return { type: 'depository', subtype: 'money market' };
  if (upper === 'CD') return { type: 'depository', subtype: 'cd' };
  if (upper === 'CREDITLINE') return { type: 'loan', subtype: 'line of credit' };
  return { type: 'depository', subtype: 'checking' };
}

export type ParseOfxOptions = {
  provider?: ConnectorKind;
  institutionName?: string;
  accountNameHint?: string;
};

/**
 * Parses OFX 1.x (SGML) and OFX 2.x (XML) / Quicken QFX files across depository accounts,
 * credit cards, and investment brokerages (positions, securities, trades, dividends, and cash).
 */
export function parseOfx(raw: string, options: ParseOfxOptions = {}): SyncEnvelope {
  const provider = options.provider ?? 'statement';
  const tree = parseOfxTree(raw);

  const orgName = options.institutionName ?? childText(findFirst(tree, 'FI'), 'ORG') ?? 'Financial Institution';
  const fid = childText(findFirst(tree, 'FI'), 'FID');

  const accounts: CanonicalAccount[] = [];
  const transactions: CanonicalTransaction[] = [];
  const securities: CanonicalSecurity[] = [];
  const holdings: CanonicalHolding[] = [];
  const investmentTransactions: CanonicalInvestmentTransaction[] = [];
  const statementChecks: StatementBalanceCheck[] = [];

  // 1. Parse SECLIST securities directory (for investment OFX files)
  const securityMap = new Map<string, CanonicalSecurity>();
  for (const secInfo of findAll(tree, 'SECINFO')) {
    const secIdNode = findFirst(secInfo, 'SECID');
    const uniqueId = childText(secIdNode, 'UNIQUEID');
    if (!uniqueId) continue;
    const idType = (childText(secIdNode, 'UNIQUEIDTYPE') ?? '').toUpperCase();
    const ticker = childText(secInfo, 'TICKER') ?? null;
    const secName = childText(secInfo, 'SECNAME') ?? ticker ?? uniqueId;
    const unitPrice = parseMoney(childText(secInfo, 'UNITPRICE'));
    const dtAsOf = parseOfxDate(childText(secInfo, 'DTASOF'));
    const cusip = idType === 'CUSIP' ? uniqueId : null;
    const resolvedMeta = resolveSecurityMetadata({ tickerSymbol: ticker, cusip, name: secName });
    const sec: CanonicalSecurity = {
      externalId: `sec:${uniqueId}`,
      tickerSymbol: resolvedMeta.tickerSymbol,
      cusip,
      isin: idType === 'ISIN' ? uniqueId : null,
      name: normalizeText(secName),
      type: resolvedMeta.type,
      closePrice: unitPrice,
      closePriceAsOf: dtAsOf,
    };
    securityMap.set(uniqueId, sec);
    securities.push(sec);
  }

  // Helper to ingest STMTTRN rows for bank or credit card statements
  const ingestStatementTransactions = (
    stmtNode: OfxNode,
    accountExternalId: string,
    currency: string,
    isCreditCard: boolean,
  ) => {
    const tranList = findFirst(stmtNode, 'BANKTRANLIST');
    const startDate = parseOfxDate(childText(tranList, 'DTSTART'));
    const endDate = parseOfxDate(childText(tranList, 'DTEND'));
    const ledgerBal = parseMoney(childText(findFirst(stmtNode, 'LEDGERBAL'), 'BALAMT'));

    if (tranList) {
      for (const trn of findAll(tranList, 'STMTTRN')) {
        const rawAmt = parseMoney(childText(trn, 'TRNAMT'));
        const posted = parseOfxDate(childText(trn, 'DTPOSTED'));
        if (rawAmt === null || !posted) continue;
        // OFX convention: negative = debit/purchase/money-out, positive = credit/deposit/payment.
        // Canonical/Plaid convention: positive = money-out, negative = money-in.
        const amount = Math.round(-rawAmt * 100) / 100;
        const rawName = childText(trn, 'NAME') ?? childText(trn, 'MEMO') ?? childText(trn, 'TRNTYPE') ?? 'Transaction';
        const memo = childText(trn, 'MEMO');
        const fullDesc =
          memo && !rawName.toLowerCase().includes(memo.toLowerCase())
            ? normalizeText(`${rawName} ${memo}`)
            : normalizeText(rawName);
        const fitid = childText(trn, 'FITID') ?? null;
        const checkNum = childText(trn, 'CHECKNUM') ?? null;
        const extId = fitid
          ? `ofx:${accountExternalId}:${fitid}`
          : deterministicId('ofx_txn', accountExternalId, posted, amount, fullDesc, checkNum);
        const classified = classifyTransaction(fullDesc, amount);

        transactions.push({
          externalId: extId,
          accountExternalId,
          amount,
          currency,
          date: posted,
          authorizedDate: parseOfxDate(childText(trn, 'DTUSER')),
          name: fullDesc,
          merchantName: classified.merchantName,
          categoryPrimary: classified.categoryPrimary,
          categoryDetailed: classified.categoryDetailed,
          pending: false,
          fitid,
          checkNumber: checkNum,
          rawConfidence: 'exact',
        });
      }
    }

    if (startDate && endDate && ledgerBal !== null) {
      statementChecks.push({
        accountExternalId,
        startDate,
        endDate,
        closingBalance: isCreditCard ? -ledgerBal : ledgerBal,
      });
    }
  };

  // 2. Bank statements (STMTRS)
  for (const stmtrs of findAll(tree, 'STMTRS')) {
    const currency = childText(stmtrs, 'CURDEF') ?? 'USD';
    const acctFrom = findFirst(stmtrs, 'BANKACCTFROM');
    const acctId = childText(acctFrom, 'ACCTID') ?? 'bank';
    const bankId = childText(acctFrom, 'BANKID') ?? '';
    const { type, subtype } = mapBankAccountType(childText(acctFrom, 'ACCTTYPE'));
    const mask = extractMask(acctId);
    const externalId = `ofx_acct:${bankId}:${acctId}`;
    const ledgerBal = parseMoney(childText(findFirst(stmtrs, 'LEDGERBAL'), 'BALAMT'));
    const availBal = parseMoney(childText(findFirst(stmtrs, 'AVAILBAL'), 'BALAMT'));
    const asOf = parseOfxDate(childText(findFirst(stmtrs, 'LEDGERBAL'), 'DTASOF')) ?? undefined;
    const defaultLabel = `${subtype.charAt(0).toUpperCase() + subtype.slice(1)}${mask ? ` ••${mask}` : ''}`;

    accounts.push({
      externalId,
      name: options.accountNameHint ?? defaultLabel,
      officialName: defaultLabel,
      mask,
      type,
      subtype,
      currentBalance: ledgerBal,
      availableBalance: availBal,
      currency,
      asOf,
    });

    ingestStatementTransactions(stmtrs, externalId, currency, false);
  }

  // 3. Credit card statements (CCSTMTRS)
  for (const ccstmtrs of findAll(tree, 'CCSTMTRS')) {
    const currency = childText(ccstmtrs, 'CURDEF') ?? 'USD';
    const acctFrom = findFirst(ccstmtrs, 'CCACCTFROM');
    const acctId = childText(acctFrom, 'ACCTID') ?? 'card';
    const mask = extractMask(acctId);
    const externalId = `ofx_cc:${acctId}`;
    const ledgerBal = parseMoney(childText(findFirst(ccstmtrs, 'LEDGERBAL'), 'BALAMT'));
    const availBal = parseMoney(childText(findFirst(ccstmtrs, 'AVAILBAL'), 'BALAMT'));
    // In OFX, a credit card carrying a $1,200 balance owed reports LEDGERBAL -1200.00.
    // Meld/Plaid stores liability debt owed as positive +1200.00.
    const currentBalance = ledgerBal !== null ? (ledgerBal === 0 ? 0 : -ledgerBal) : null;
    const defaultLabel = `Credit Card${mask ? ` ••${mask}` : ''}`;

    accounts.push({
      externalId,
      name: options.accountNameHint ?? defaultLabel,
      officialName: defaultLabel,
      mask,
      type: 'credit',
      subtype: 'credit card',
      currentBalance,
      availableBalance: availBal,
      creditLimit: currentBalance !== null && availBal !== null ? Math.round((currentBalance + availBal) * 100) / 100 : null,
      currency,
    });

    ingestStatementTransactions(ccstmtrs, externalId, currency, true);
  }

  // 4. Investment statements (INVSTMTRS)
  for (const invstmtrs of findAll(tree, 'INVSTMTRS')) {
    const currency = childText(invstmtrs, 'CURDEF') ?? 'USD';
    const acctFrom = findFirst(invstmtrs, 'INVACCTFROM');
    const brokerId = childText(acctFrom, 'BROKERID') ?? '';
    const acctId = childText(acctFrom, 'ACCTID') ?? 'investment';
    const mask = extractMask(acctId);
    const externalId = `ofx_inv:${brokerId}:${acctId}`;
    const invBal = findFirst(invstmtrs, 'INVBAL');
    const availCash = parseMoney(childText(invBal, 'AVAILCASH')) ?? 0;

    let totalHoldingsValue = 0;
    const posList = findFirst(invstmtrs, 'INVPOSLIST');
    if (posList) {
      for (const posContainer of posList.children) {
        const invPos = findFirst(posContainer, 'INVPOS') ?? posContainer;
        const secIdNode = findFirst(invPos, 'SECID');
        const uniqueId = childText(secIdNode, 'UNIQUEID');
        const units = parseMoney(childText(invPos, 'UNITS'));
        if (!uniqueId || units === null) continue;

        if (!securityMap.has(uniqueId)) {
          const fallbackSec: CanonicalSecurity = {
            externalId: `sec:${uniqueId}`,
            tickerSymbol: /^[A-Z.]{1,6}$/.test(uniqueId) ? uniqueId : null,
            cusip: uniqueId.length === 9 ? uniqueId : null,
            name: uniqueId,
            type: posContainer.tag === 'POSMF' ? 'mutual fund' : posContainer.tag === 'POSDEBT' ? 'fixed income' : 'equity',
          };
          securityMap.set(uniqueId, fallbackSec);
          securities.push(fallbackSec);
        }

        const unitPrice = parseMoney(childText(invPos, 'UNITPRICE'));
        const mktVal =
          parseMoney(childText(invPos, 'MKTVAL')) ??
          (unitPrice !== null ? Math.round(units * unitPrice * 100) / 100 : null);
        if (mktVal !== null) totalHoldingsValue += mktVal;

        holdings.push({
          accountExternalId: externalId,
          securityExternalId: securityMap.get(uniqueId)!.externalId,
          quantity: units,
          institutionPrice: unitPrice,
          institutionValue: mktVal,
          costBasis: parseMoney(childText(invPos, 'COSTBASIS')),
        });
      }
    }

    // Add cash position if AVAILCASH > 0 so cash sweeps are visible in investment allocation
    if (availCash > 0.005) {
      const cashSecId = 'sec:USD_CASH';
      if (!securityMap.has('USD_CASH')) {
        const cashSec: CanonicalSecurity = {
          externalId: cashSecId,
          tickerSymbol: 'USD',
          name: 'Cash & Sweep',
          type: 'cash',
          closePrice: 1,
        };
        securityMap.set('USD_CASH', cashSec);
        securities.push(cashSec);
      }
      holdings.push({
        accountExternalId: externalId,
        securityExternalId: cashSecId,
        quantity: availCash,
        institutionPrice: 1,
        institutionValue: availCash,
        costBasis: availCash,
      });
    }

    const invTranList = findFirst(invstmtrs, 'INVTRANLIST');
    if (invTranList) {
      for (const trnNode of invTranList.children) {
        if (trnNode.tag === 'DTSTART' || trnNode.tag === 'DTEND') continue;
        if (trnNode.tag === 'INVBANKTRAN') {
          const stmtTrn = findFirst(trnNode, 'STMTTRN');
          if (!stmtTrn) continue;
          const rawAmt = parseMoney(childText(stmtTrn, 'TRNAMT'));
          const dt = parseOfxDate(childText(stmtTrn, 'DTPOSTED'));
          if (rawAmt === null || !dt) continue;
          const fitid = childText(stmtTrn, 'FITID') ?? deterministicId('ofx_invbank', externalId, dt, rawAmt);
          const desc = normalizeText(childText(stmtTrn, 'NAME') ?? childText(stmtTrn, 'MEMO') ?? 'Cash Activity');
          investmentTransactions.push({
            externalId: `ofx_invtxn:${externalId}:${fitid}`,
            accountExternalId: externalId,
            securityExternalId: null,
            date: dt,
            name: desc,
            type: rawAmt >= 0 ? 'cash' : 'transfer',
            subtype: (childText(stmtTrn, 'TRNTYPE') ?? 'cash').toLowerCase(),
            amount: Math.round(-rawAmt * 100) / 100,
          });
          continue;
        }

        const invTran = findFirst(trnNode, 'INVTRAN') ?? trnNode;
        const dtTrade = parseOfxDate(childText(invTran, 'DTTRADE')) ?? parseOfxDate(childText(invTran, 'DTSETTLE'));
        if (!dtTrade) continue;
        const fitid = childText(invTran, 'FITID') ?? deterministicId('ofx_trade', externalId, trnNode.tag, dtTrade);
        const secId = childText(findFirst(trnNode, 'SECID'), 'UNIQUEID');
        const units = parseMoney(childText(trnNode, 'UNITS'));
        const unitPrice = parseMoney(childText(trnNode, 'UNITPRICE'));
        const total = parseMoney(childText(trnNode, 'TOTAL')) ?? 0;
        const commission = (parseMoney(childText(trnNode, 'COMMISSION')) ?? 0) + (parseMoney(childText(trnNode, 'FEES')) ?? 0);
        const tag = trnNode.tag;
        const type = tag.startsWith('BUY') || tag === 'REINVEST'
          ? 'buy'
          : tag.startsWith('SELL')
            ? 'sell'
            : tag === 'INCOME'
              ? 'cash'
              : 'transfer';
        const subtype =
          tag === 'REINVEST' ? 'dividend reinvestment' : tag === 'INCOME' ? 'dividend' : type;
        const memo = childText(invTran, 'MEMO') ?? `${type.toUpperCase()}${secId ? ` ${secId}` : ''}`;

        investmentTransactions.push({
          externalId: `ofx_invtxn:${externalId}:${fitid}`,
          accountExternalId: externalId,
          securityExternalId: secId && securityMap.has(secId) ? securityMap.get(secId)!.externalId : null,
          date: dtTrade,
          name: normalizeText(memo),
          type,
          subtype,
          quantity:
            units !== null ? (type === 'sell' ? -Math.abs(units) : Math.abs(units)) : null,
          price: unitPrice,
          amount: Math.round(-total * 100) / 100,
          fees: commission || null,
        });
      }
    }

    const totalBalance = Math.round((totalHoldingsValue + availCash) * 100) / 100;
    const defaultLabel = `Investment${mask ? ` ••${mask}` : ''}`;
    accounts.push({
      externalId,
      name: options.accountNameHint ?? defaultLabel,
      officialName: defaultLabel,
      mask,
      type: 'investment',
      subtype: 'brokerage',
      currentBalance: totalBalance,
      availableBalance: availCash,
      currency,
    });
  }

  return {
    provider,
    institution: {
      externalId: fid ? `ofx_fi:${fid}` : undefined,
      name: normalizeText(orgName),
    },
    accounts,
    transactions,
    securities,
    holdings,
    investmentTransactions,
    liabilities: [],
    statementChecks,
    cursor: null,
  };
}
