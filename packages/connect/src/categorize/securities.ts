import { normalizeText } from '../hash';
import type { CanonicalHolding, CanonicalInvestmentTransaction } from '../types';

export type OfflineSecurityProfile = {
  category: string;
  assetClasses: Partial<Record<'us_stocks' | 'intl_stocks' | 'bonds' | 'cash' | 'other', number>>;
  sectors: Partial<
    Record<
      | 'technology'
      | 'financials'
      | 'healthcare'
      | 'consumer_discretionary'
      | 'industrials'
      | 'communication_services'
      | 'consumer_staples'
      | 'energy'
      | 'utilities'
      | 'real_estate'
      | 'materials',
      number
    >
  >;
  regions: Partial<
    Record<'united_states' | 'canada' | 'europe' | 'japan' | 'asia_pacific' | 'emerging_markets' | 'other', number>
  >;
  bondTypes: Partial<
    Record<
      'treasury' | 'government_related' | 'mortgage_backed' | 'corporate' | 'municipal' | 'international' | 'other',
      number
    >
  >;
  bondStats?: { secYield: number | null; duration: number | null };
};

export type ResolvedSecurityMetadata = {
  tickerSymbol: string | null;
  type: 'cash' | 'etf' | 'mutual fund' | 'equity' | 'fixed income';
  profile: OfflineSecurityProfile | null;
};

const US_BROAD_SECTORS: OfflineSecurityProfile['sectors'] = {
  technology: 0.31,
  financials: 0.13,
  healthcare: 0.12,
  consumer_discretionary: 0.1,
  communication_services: 0.09,
  industrials: 0.09,
  consumer_staples: 0.06,
  energy: 0.04,
  utilities: 0.02,
  real_estate: 0.02,
  materials: 0.02,
};

const INTL_REGIONS: OfflineSecurityProfile['regions'] = {
  europe: 0.4,
  japan: 0.16,
  emerging_markets: 0.26,
  canada: 0.08,
  asia_pacific: 0.1,
};

const US_BOND_TYPES: OfflineSecurityProfile['bondTypes'] = {
  treasury: 0.44,
  mortgage_backed: 0.26,
  corporate: 0.25,
  government_related: 0.05,
};

const PROFILE_US_TOTAL: OfflineSecurityProfile = {
  category: 'US total market',
  assetClasses: { us_stocks: 0.99, cash: 0.01 },
  sectors: US_BROAD_SECTORS,
  regions: { united_states: 1 },
  bondTypes: {},
};

const PROFILE_SP500: OfflineSecurityProfile = {
  category: 'US large-cap (S&P 500)',
  assetClasses: { us_stocks: 0.99, cash: 0.01 },
  sectors: US_BROAD_SECTORS,
  regions: { united_states: 1 },
  bondTypes: {},
};

const PROFILE_NASDAQ100: OfflineSecurityProfile = {
  category: 'US large-cap growth',
  assetClasses: { us_stocks: 0.98, intl_stocks: 0.02 },
  sectors: {
    technology: 0.51,
    communication_services: 0.16,
    consumer_discretionary: 0.13,
    healthcare: 0.06,
    consumer_staples: 0.06,
    industrials: 0.05,
    utilities: 0.03,
  },
  regions: { united_states: 0.98, europe: 0.02 },
  bondTypes: {},
};

const PROFILE_INTL_TOTAL: OfflineSecurityProfile = {
  category: 'International stocks',
  assetClasses: { intl_stocks: 0.99, cash: 0.01 },
  sectors: {},
  regions: INTL_REGIONS,
  bondTypes: {},
};

const PROFILE_GLOBAL_TOTAL: OfflineSecurityProfile = {
  category: 'Global total market',
  assetClasses: { us_stocks: 0.63, intl_stocks: 0.36, cash: 0.01 },
  sectors: US_BROAD_SECTORS,
  regions: { united_states: 0.63, europe: 0.15, japan: 0.06, emerging_markets: 0.1, canada: 0.03, asia_pacific: 0.03 },
  bondTypes: {},
};

const PROFILE_US_BOND: OfflineSecurityProfile = {
  category: 'US investment-grade bonds',
  assetClasses: { bonds: 0.99, cash: 0.01 },
  sectors: {},
  regions: { united_states: 1 },
  bondTypes: US_BOND_TYPES,
  bondStats: { secYield: 0.044, duration: 6.1 },
};

const PROFILE_TREASURY_SHORT: OfflineSecurityProfile = {
  category: 'Short-term US Treasuries',
  assetClasses: { bonds: 0.99, cash: 0.01 },
  sectors: {},
  regions: { united_states: 1 },
  bondTypes: { treasury: 1 },
  bondStats: { secYield: 0.046, duration: 0.3 },
};

const PROFILE_CASH: OfflineSecurityProfile = {
  category: 'Cash & money market',
  assetClasses: { cash: 1 },
  sectors: {},
  regions: {},
  bondTypes: {},
};

/**
 * Common CUSIP -> Ticker mappings so OFX/QFX and 401(k) statements without <TICKER> tags
 * immediately resolve to live market tickers for price history and look-through allocation.
 */
const CUSIP_TO_TICKER: Record<string, string> = {
  '922908769': 'VTI',
  '922908363': 'VOO',
  '78462F103': 'SPY',
  '464287200': 'IVV',
  '315911750': 'FXAIX',
  '922908710': 'VFIAX',
  '922908728': 'VTSAX',
  '921909768': 'VXUS',
  '921909818': 'VTIAX',
  '922042742': 'VT',
  '921937835': 'BND',
  '921937603': 'VBTLX',
  '464287226': 'AGG',
  '46090E103': 'QQQ',
  '808524797': 'SCHD',
  '808524102': 'SCHB',
  '808524805': 'SCHX',
  '921908844': 'VIG',
  '037833100': 'AAPL',
  '594918104': 'MSFT',
  '67066G104': 'NVDA',
  '02079K305': 'GOOGL',
  '023135106': 'AMZN',
  '30303M102': 'META',
  '88160R101': 'TSLA',
  '084670702': 'BRK-B',
  '31617H102': 'SPAXX',
  '922906201': 'VMFXX',
  '808515605': 'SWVXX',
};

type KnownTickerEntry = {
  type: ResolvedSecurityMetadata['type'];
  profile: OfflineSecurityProfile;
};

const KNOWN_TICKERS: Record<string, KnownTickerEntry> = {
  // Cash & Money Market Sweeps
  USD: { type: 'cash', profile: PROFILE_CASH },
  FCASH: { type: 'cash', profile: PROFILE_CASH },
  SPAXX: { type: 'cash', profile: PROFILE_CASH },
  FDRXX: { type: 'cash', profile: PROFILE_CASH },
  FZFXX: { type: 'cash', profile: PROFILE_CASH },
  SPRXX: { type: 'cash', profile: PROFILE_CASH },
  FDLXX: { type: 'cash', profile: PROFILE_CASH },
  VMFXX: { type: 'cash', profile: PROFILE_CASH },
  VUSXX: { type: 'cash', profile: PROFILE_CASH },
  SWVXX: { type: 'cash', profile: PROFILE_CASH },
  SNSXX: { type: 'cash', profile: PROFILE_CASH },
  // US Total Stock Market
  VTI: { type: 'etf', profile: PROFILE_US_TOTAL },
  ITOT: { type: 'etf', profile: PROFILE_US_TOTAL },
  SCHB: { type: 'etf', profile: PROFILE_US_TOTAL },
  VTSAX: { type: 'mutual fund', profile: PROFILE_US_TOTAL },
  FSKAX: { type: 'mutual fund', profile: PROFILE_US_TOTAL },
  FZROX: { type: 'mutual fund', profile: PROFILE_US_TOTAL },
  SWTSX: { type: 'mutual fund', profile: PROFILE_US_TOTAL },
  // S&P 500 / Large Cap
  VOO: { type: 'etf', profile: PROFILE_SP500 },
  SPY: { type: 'etf', profile: PROFILE_SP500 },
  IVV: { type: 'etf', profile: PROFILE_SP500 },
  SPLG: { type: 'etf', profile: PROFILE_SP500 },
  SCHX: { type: 'etf', profile: PROFILE_SP500 },
  SCHD: { type: 'etf', profile: PROFILE_SP500 },
  VIG: { type: 'etf', profile: PROFILE_SP500 },
  VFIAX: { type: 'mutual fund', profile: PROFILE_SP500 },
  VINIX: { type: 'mutual fund', profile: PROFILE_SP500 },
  VIIIX: { type: 'mutual fund', profile: PROFILE_SP500 },
  FXAIX: { type: 'mutual fund', profile: PROFILE_SP500 },
  SWPPX: { type: 'mutual fund', profile: PROFILE_SP500 },
  // Growth / Tech
  QQQ: { type: 'etf', profile: PROFILE_NASDAQ100 },
  QQQM: { type: 'etf', profile: PROFILE_NASDAQ100 },
  VUG: { type: 'etf', profile: PROFILE_NASDAQ100 },
  SCHG: { type: 'etf', profile: PROFILE_NASDAQ100 },
  // International & Global
  VXUS: { type: 'etf', profile: PROFILE_INTL_TOTAL },
  IXUS: { type: 'etf', profile: PROFILE_INTL_TOTAL },
  VEA: { type: 'etf', profile: PROFILE_INTL_TOTAL },
  VWO: { type: 'etf', profile: PROFILE_INTL_TOTAL },
  SCHF: { type: 'etf', profile: PROFILE_INTL_TOTAL },
  VTIAX: { type: 'mutual fund', profile: PROFILE_INTL_TOTAL },
  FTIHX: { type: 'mutual fund', profile: PROFILE_INTL_TOTAL },
  FZILX: { type: 'mutual fund', profile: PROFILE_INTL_TOTAL },
  SWISX: { type: 'mutual fund', profile: PROFILE_INTL_TOTAL },
  VT: { type: 'etf', profile: PROFILE_GLOBAL_TOTAL },
  VTWAX: { type: 'mutual fund', profile: PROFILE_GLOBAL_TOTAL },
  // Bonds & Treasuries
  BND: { type: 'etf', profile: PROFILE_US_BOND },
  AGG: { type: 'etf', profile: PROFILE_US_BOND },
  SCHZ: { type: 'etf', profile: PROFILE_US_BOND },
  VBTLX: { type: 'mutual fund', profile: PROFILE_US_BOND },
  FXNAX: { type: 'mutual fund', profile: PROFILE_US_BOND },
  SWAGX: { type: 'mutual fund', profile: PROFILE_US_BOND },
  SGOV: { type: 'etf', profile: PROFILE_TREASURY_SHORT },
  BIL: { type: 'etf', profile: PROFILE_TREASURY_SHORT },
  USFR: { type: 'etf', profile: PROFILE_TREASURY_SHORT },
  TBIL: { type: 'etf', profile: PROFILE_TREASURY_SHORT },
};

function buildTargetDateProfile(targetYear: number, currentYear = new Date().getFullYear()): OfflineSecurityProfile {
  const yearsOut = Math.max(0, Math.min(45, targetYear - currentYear));
  // Standard institutional glide path: ~90% stocks at 25+ years out, tapering to ~40% at retirement
  const totalStocks = yearsOut >= 25 ? 0.9 : Math.round((0.4 + (yearsOut / 25) * 0.5) * 100) / 100;
  const usStocks = Math.round(totalStocks * 0.62 * 100) / 100;
  const intlStocks = Math.round((totalStocks - usStocks) * 100) / 100;
  const bonds = Math.round((0.98 - usStocks - intlStocks) * 100) / 100;
  const cash = Math.max(0, Math.round((1 - usStocks - intlStocks - bonds) * 100) / 100);
  return {
    category: `Target date ${targetYear}`,
    assetClasses: { us_stocks: usStocks, intl_stocks: intlStocks, bonds, cash },
    sectors: US_BROAD_SECTORS,
    regions: { united_states: 0.62, europe: 0.16, japan: 0.06, emerging_markets: 0.1, canada: 0.03, asia_pacific: 0.03 },
    bondTypes: US_BOND_TYPES,
  };
}

/**
 * Resolves ticker symbols, security types, and deterministic offline asset-class look-through
 * profiles from ticker, CUSIP, or 401(k)/brokerage fund description.
 */
export function resolveSecurityMetadata(params: {
  tickerSymbol?: string | null;
  cusip?: string | null;
  name?: string | null;
}): ResolvedSecurityMetadata {
  const cleanCusip = params.cusip?.trim().toUpperCase() ?? '';
  let ticker = params.tickerSymbol?.replace(/[*]+$/g, '').trim().toUpperCase() || null;
  if (ticker && !/^[A-Z0-9./-]{1,10}$/.test(ticker)) ticker = null;
  if (!ticker && cleanCusip && CUSIP_TO_TICKER[cleanCusip]) {
    ticker = CUSIP_TO_TICKER[cleanCusip]!;
  }

  const desc = normalizeText(params.name ?? ticker ?? '').toLowerCase();

  // 1. Check exact known ticker table
  if (ticker && KNOWN_TICKERS[ticker]) {
    const known = KNOWN_TICKERS[ticker]!;
    return { tickerSymbol: ticker, type: known.type, profile: known.profile };
  }

  // 2. Detect cash & money-market sweeps even without ticker (e.g. "FDIC Insured Deposit Sweep", "Brokerage Cash")
  if (/\b(money\s+market|cash\s+sweep|fdic\s+insured|bank\s+sweep|core\s+cash|settlement\s+fund|spaxx|vmfxx|swvxx|fdrxx)\b/.test(desc)) {
    return { tickerSymbol: ticker, type: 'cash', profile: PROFILE_CASH };
  }

  // 3. Detect 401(k) / IRA Target Date funds (e.g. "Vanguard Target Retirement 2055 Trust", "Fidelity Freedom Index 2050")
  const targetMatch = desc.match(/\b(?:target(?:\s+retirement|\s+date)?|freedom(?:\s+index)?|lifecycle|retirement)\s+(20[2-7][05])\b/);
  if (targetMatch) {
    const yr = Number(targetMatch[1]);
    return {
      tickerSymbol: ticker,
      type: 'mutual fund',
      profile: buildTargetDateProfile(yr),
    };
  }

  // 4. Infer common 401(k) collective investment trusts (CITs) & institutional funds by description
  if (/\b(s\s*&\s*p\s*500|500\s+index|institutional\s+index|large\s+cap\s+index|russell\s+1000|spartan\s+500)\b/.test(desc)) {
    return {
      tickerSymbol: ticker ?? (/vanguard/.test(desc) ? 'VFIAX' : /fidelity/.test(desc) ? 'FXAIX' : 'VOO'),
      type: 'mutual fund',
      profile: PROFILE_SP500,
    };
  }
  if (/\b(total\s+stock\s+market|extended\s+market|us\s+equity\s+index|total\s+market\s+index)\b/.test(desc)) {
    return {
      tickerSymbol: ticker ?? (/vanguard/.test(desc) ? 'VTSAX' : /fidelity/.test(desc) ? 'FSKAX' : 'VTI'),
      type: 'mutual fund',
      profile: PROFILE_US_TOTAL,
    };
  }
  if (/\b(total\s+international|international\s+index|all[- ]world\s+ex[- ]us|developed\s+markets|eafe|global\s+ex[- ]us)\b/.test(desc)) {
    return {
      tickerSymbol: ticker ?? (/vanguard/.test(desc) ? 'VTIAX' : 'VXUS'),
      type: 'mutual fund',
      profile: PROFILE_INTL_TOTAL,
    };
  }
  if (/\b(total\s+bond|bond\s+index|aggregate\s+bond|fixed\s+income\s+index|us\s+bond)\b/.test(desc)) {
    return {
      tickerSymbol: ticker ?? (/vanguard/.test(desc) ? 'VBTLX' : 'BND'),
      type: 'fixed income',
      profile: PROFILE_US_BOND,
    };
  }
  if (/\b(treasury\s+bill|t[- ]bill|ultra[- ]short\s+treasury)\b/.test(desc)) {
    return {
      tickerSymbol: ticker,
      type: 'fixed income',
      profile: PROFILE_TREASURY_SHORT,
    };
  }

  return {
    tickerSymbol: ticker,
    type: /\betf\b/.test(desc) ? 'etf' : /\b(fund|trust)\b/.test(desc) ? 'mutual fund' : 'equity',
    profile: null,
  };
}

export type ClassifiedInvestmentAction = {
  type: 'buy' | 'sell' | 'cash' | 'transfer' | 'fee';
  subtype: string;
};

/**
 * Normalizes brokerage & 401(k) activity descriptions (`YOU BOUGHT`, `Reinvest Dividend`,
 * `Qualified Dividend`, `Stock Plan Activity / RSU Vest`, `Employer Match`, `Journal`) into
 * Meld & Plaid's exact `investmentTransactions` `type`, `subtype`, and sign conventions.
 */
export function classifyInvestmentAction(actionRaw: string, descRaw = ''): ClassifiedInvestmentAction {
  const text = `${actionRaw} ${descRaw}`.toLowerCase();

  if (/\b(reinvest|drip)\b/.test(text)) {
    if (/long[- ]term\s+cap/.test(text)) return { type: 'buy', subtype: 'long-term capital gain reinvestment' };
    if (/short[- ]term\s+cap/.test(text)) return { type: 'buy', subtype: 'short-term capital gain reinvestment' };
    if (/interest/.test(text)) return { type: 'buy', subtype: 'interest reinvestment' };
    return { type: 'buy', subtype: 'dividend reinvestment' };
  }
  if (/\b(div(?:idend)?|cap(?:ital)?\s*gain\s*dist)\b/.test(text)) {
    if (/non[- ]?qual/.test(text)) return { type: 'cash', subtype: 'non-qualified dividend' };
    if (/qual/.test(text)) return { type: 'cash', subtype: 'qualified dividend' };
    if (/long[- ]term\s+cap/.test(text)) return { type: 'cash', subtype: 'long-term capital gain' };
    if (/short[- ]term\s+cap/.test(text)) return { type: 'cash', subtype: 'short-term capital gain' };
    return { type: 'cash', subtype: 'dividend' };
  }
  if (/\b(interest|credit\s+interest|margin\s+interest|fdic\s+interest)\b/.test(text)) {
    return { type: 'cash', subtype: 'interest' };
  }
  if (/\b(rsu|vest(?:ing|ed)?|stock\s+plan\s+release|award\s+release)\b/.test(text)) {
    return { type: 'transfer', subtype: 'vest' };
  }
  if (/\b(sell|sold|redemption|liquidation|exchange\s+out)\b/.test(text)) {
    return { type: 'sell', subtype: 'sell' };
  }
  if (/\b(buy|bought|purchase|employer\s+match|employee\s+deferral|plan\s+contribution|exchange\s+in)\b/.test(text)) {
    return { type: 'buy', subtype: 'buy' };
  }
  if (/\b(advisory\s+fee|management\s+fee|account\s+fee|recordkeeping\s+fee|\bfee\b)\b/.test(text)) {
    return { type: 'fee', subtype: 'account fee' };
  }
  if (/\b(deposit|contribution|eft\s+in|ach\s+in|funds\s+received)\b/.test(text)) {
    return { type: 'cash', subtype: 'contribution' };
  }
  if (/\b(withdrawal|distribution|eft\s+out|ach\s+out)\b/.test(text)) {
    return { type: 'cash', subtype: 'withdrawal' };
  }
  return { type: 'transfer', subtype: 'transfer' };
}

/**
 * Normalizes signed `quantity` and `amount` for an investment transaction to match Plaid & Meld's
 * performance/income invariants:
 *   - `buy` (and `dividend reinvestment`): `quantity > 0`, `amount > 0` (cash spent)
 *   - `sell`: `quantity < 0`, `amount < 0` (cash proceeds received)
 *   - `cash` (`dividend` / `interest` / `contribution`): `amount < 0` (money into account)
 *   - `fee` / `withdrawal`: `amount > 0` (money out of account)
 */
export function normalizeInvestmentSigns(
  classified: ClassifiedInvestmentAction,
  rawQty: number | null,
  rawPrice: number | null,
  rawAmount: number | null,
): { quantity: number | null; price: number | null; amount: number } {
  const absQty = rawQty !== null ? Math.abs(rawQty) : null;
  const absPrice = rawPrice !== null ? Math.abs(rawPrice) : null;
  const inferredAbsAmt =
    rawAmount !== null
      ? Math.abs(rawAmount)
      : absQty !== null && absPrice !== null
        ? Math.round(absQty * absPrice * 100) / 100
        : 0;

  if (classified.type === 'buy') {
    return { quantity: absQty, price: absPrice, amount: Math.round(inferredAbsAmt * 100) / 100 };
  }
  if (classified.type === 'sell') {
    return {
      quantity: absQty !== null ? -absQty : null,
      price: absPrice,
      amount: -Math.round(inferredAbsAmt * 100) / 100,
    };
  }
  if (classified.type === 'fee' || classified.subtype === 'withdrawal') {
    return { quantity: absQty, price: absPrice, amount: Math.round(inferredAbsAmt * 100) / 100 };
  }
  if (classified.type === 'cash') {
    return { quantity: absQty, price: absPrice, amount: -Math.round(inferredAbsAmt * 100) / 100 };
  }
  // Transfer / RSU vest
  const signedQty = classified.subtype === 'vest' && absQty !== null ? absQty : rawQty;
  const signedAmt = classified.subtype === 'vest' ? 0 : (rawAmount ?? 0);
  return { quantity: signedQty, price: absPrice, amount: Math.round(signedAmt * 100) / 100 };
}

/**
 * Reconstructs missing `costBasis` on holdings from available `buy` / `reinvestment` / `sell`
 * investment transactions using FIFO tax-lot accounting (helpful for 401(k) portals and web views
 * that report current market value and trade history without a total cost basis column).
 */
export function backfillMissingCostBasisFromTrades(
  holdings: CanonicalHolding[],
  trades: CanonicalInvestmentTransaction[],
): void {
  if (trades.length === 0) return;
  const missing = holdings.filter((h) => h.costBasis === null || h.costBasis === undefined);
  if (missing.length === 0) return;

  const sorted = [...trades].sort((a, b) => a.date.localeCompare(b.date));

  for (const h of missing) {
    if (h.quantity <= 0) continue;
    const relevant = sorted.filter(
      (t) => t.accountExternalId === h.accountExternalId && t.securityExternalId === h.securityExternalId,
    );
    if (relevant.length === 0) continue;

    const lots: { qty: number; unitCost: number }[] = [];
    for (const t of relevant) {
      const qty = t.quantity ?? 0;
      if (t.type === 'buy' && qty > 0 && t.amount > 0) {
        lots.push({ qty, unitCost: t.amount / qty });
      } else if (t.type === 'sell' && Math.abs(qty) > 0) {
        let toConsume = Math.abs(qty);
        while (toConsume > 1e-8 && lots.length > 0) {
          const head = lots[0]!;
          if (head.qty <= toConsume + 1e-8) {
            toConsume -= head.qty;
            lots.shift();
          } else {
            head.qty -= toConsume;
            toConsume = 0;
          }
        }
      }
    }

    const trackedShares = lots.reduce((sum, l) => sum + l.qty, 0);
    if (trackedShares > 0 && Math.abs(trackedShares - h.quantity) / h.quantity <= 0.15) {
      const totalCost = lots.reduce((sum, l) => sum + l.qty * l.unitCost, 0);
      // Scale proportionally if minor fractional DRIP shares occurred before the 2-year window
      const scaled = totalCost * (h.quantity / trackedShares);
      h.costBasis = Math.round(scaled * 100) / 100;
    }
  }
}
