import type { InstitutionRecipe } from './schema';

const STANDARD_EXPORTS: InstitutionRecipe['exports'] = [
  { format: 'qfx', urlPattern: '\\.(qfx|ofx)($|\\?)', method: 'GET' },
  { format: 'ofx', urlPattern: 'application/x-ofx|download.*ofx', method: 'GET' },
  { format: 'csv', urlPattern: '\\.csv($|\\?)|text/csv|download.*activity', method: 'GET' },
];

const STANDARD_TABLES: InstitutionRecipe['tables'] = [
  {
    entity: 'transactions',
    columns: {
      date: '\\bdate\\b',
      name: '(?:description|merchant|payee|activity|details)',
      amount: '(?:amount|charge|debit)',
    },
    amountPolarity: 'auto',
  },
  {
    entity: 'holdings',
    columns: {
      symbol: '(?:symbol|ticker|instrument)',
      quantity: '(?:quantity|shares|units)',
      value: '(?:value|market\\s*value|current\\s*value|current\\s*balance|total\\s*balance|\\bbalance\\b)',
    },
    amountPolarity: 'auto',
  },
];

/**
 * Curated starter catalog of US financial institution recipes for Meld Vault and Browser Companion.
 * Each recipe cascades cleanly: Authenticated QFX/OFX/CSV export -> SPA JSON tap -> Semantic table fallback.
 */
export const INSTITUTION_RECIPES: InstitutionRecipe[] = [
  {
    id: 'chase',
    name: 'Chase',
    domains: ['chase.com'],
    loginUrl: 'https://secure.chase.com/',
    defaultAccountType: 'depository',
    exports: STANDARD_EXPORTS,
    networkTaps: [
      {
        id: 'chase_activity_json',
        urlPattern: 'chase\\.com/.*(?:activity|transactions|etl)',
        entity: 'transactions',
        itemsPath: 'activities',
        fields: {
          externalId: 'sorTransactionIdentifier',
          date: 'transactionPostDate',
          amount: 'transactionAmount',
          name: 'merchantName',
          pending: 'transactionStatusCode',
        },
        amountPolarity: 'negative_outflow',
      },
    ],
    tables: STANDARD_TABLES,
  },
  {
    id: 'amex',
    name: 'American Express',
    domains: ['americanexpress.com'],
    loginUrl: 'https://www.americanexpress.com/en-us/account/login',
    defaultAccountType: 'credit',
    exports: STANDARD_EXPORTS,
    networkTaps: [
      {
        id: 'amex_transactions',
        urlPattern: 'americanexpress\\.com/.*transactions',
        entity: 'transactions',
        itemsPath: 'transactions',
        fields: {
          externalId: 'identifier',
          date: 'charge_date',
          amount: 'amount',
          name: 'description',
        },
        defaultAccountType: 'credit',
        amountPolarity: 'positive_outflow',
      },
    ],
    tables: STANDARD_TABLES,
  },
  {
    id: 'bank-of-america',
    name: 'Bank of America',
    domains: ['bankofamerica.com', 'ml.com'],
    loginUrl: 'https://www.bankofamerica.com/',
    defaultAccountType: 'depository',
    exports: STANDARD_EXPORTS,
    networkTaps: [],
    tables: STANDARD_TABLES,
  },
  {
    id: 'wells-fargo',
    name: 'Wells Fargo',
    domains: ['wellsfargo.com'],
    loginUrl: 'https://connect.secure.wellsfargo.com/auth/login/present',
    defaultAccountType: 'depository',
    exports: STANDARD_EXPORTS,
    networkTaps: [],
    tables: STANDARD_TABLES,
  },
  {
    id: 'citi',
    name: 'Citi',
    domains: ['citi.com', 'citibank.com'],
    loginUrl: 'https://www.citi.com/',
    defaultAccountType: 'credit',
    exports: STANDARD_EXPORTS,
    networkTaps: [],
    tables: STANDARD_TABLES,
  },
  {
    id: 'capital-one',
    name: 'Capital One',
    domains: ['capitalone.com'],
    loginUrl: 'https://verified.capitalone.com/auth/signin',
    defaultAccountType: 'credit',
    exports: STANDARD_EXPORTS,
    networkTaps: [],
    tables: STANDARD_TABLES,
  },
  {
    id: 'discover',
    name: 'Discover',
    domains: ['discover.com'],
    loginUrl: 'https://portal.discover.com/customersvcs/universalLogin/ac_main',
    defaultAccountType: 'credit',
    exports: STANDARD_EXPORTS,
    networkTaps: [],
    tables: STANDARD_TABLES,
  },
  {
    id: 'fidelity',
    name: 'Fidelity',
    domains: ['fidelity.com', 'netbenefits.com'],
    loginUrl: 'https://digital.fidelity.com/prgw/digital/login/full-page',
    defaultAccountType: 'investment',
    autopilotRoutes: [
      { url: 'https://digital.fidelity.com/ftgw/digital/portfolio/positions', label: 'Holdings & Positions', kind: 'holdings' },
      { url: 'https://digital.fidelity.com/ftgw/digital/portfolio/activity', label: 'Investment Activity', kind: 'activity' },
    ],
    exports: STANDARD_EXPORTS,
    networkTaps: [],
    tables: STANDARD_TABLES,
  },
  {
    id: 'schwab',
    name: 'Charles Schwab',
    domains: ['schwab.com'],
    loginUrl: 'https://client.schwab.com/Areas/Access/Login',
    defaultAccountType: 'investment',
    autopilotRoutes: [
      { url: 'https://client.schwab.com/app/accounts/positions/#/', label: 'Holdings & Positions', kind: 'holdings' },
      { url: 'https://client.schwab.com/app/accounts/history/#/', label: 'Transaction History', kind: 'activity' },
    ],
    exports: STANDARD_EXPORTS,
    networkTaps: [],
    tables: STANDARD_TABLES,
  },
  {
    id: 'vanguard',
    name: 'Vanguard',
    domains: ['vanguard.com'],
    loginUrl: 'https://logon.vanguard.com/logon',
    defaultAccountType: 'investment',
    autopilotRoutes: [
      { url: 'https://holdings.web.vanguard.com/', label: 'Holdings & Positions', kind: 'holdings' },
      { url: 'https://activity.web.vanguard.com/', label: 'Transaction History', kind: 'activity' },
      { url: 'https://costbasis.web.vanguard.com/', label: 'Cost Basis & Gains', kind: 'cost_basis' },
    ],
    exports: STANDARD_EXPORTS,
    networkTaps: [],
    tables: STANDARD_TABLES,
  },
  {
    id: 'empower',
    name: 'Empower Retirement',
    domains: ['empower.com', 'empower-retirement.com'],
    loginUrl: 'https://participant.empower-retirement.com/',
    defaultAccountType: 'investment',
    exports: STANDARD_EXPORTS,
    networkTaps: [],
    tables: STANDARD_TABLES,
  },
  {
    id: 'apple-card-web',
    name: 'Apple Card',
    domains: ['card.apple.com'],
    loginUrl: 'https://card.apple.com/',
    defaultAccountType: 'credit',
    exports: STANDARD_EXPORTS,
    networkTaps: [],
    tables: STANDARD_TABLES,
  },
  {
    id: 'ally',
    name: 'Ally Bank',
    domains: ['ally.com'],
    loginUrl: 'https://secure.ally.com/',
    defaultAccountType: 'depository',
    exports: STANDARD_EXPORTS,
    networkTaps: [],
    tables: STANDARD_TABLES,
  },
  {
    id: 'sofi',
    name: 'SoFi',
    domains: ['sofi.com'],
    loginUrl: 'https://www.sofi.com/login',
    defaultAccountType: 'depository',
    exports: STANDARD_EXPORTS,
    networkTaps: [],
    tables: STANDARD_TABLES,
  },
  {
    id: 'us-bank',
    name: 'U.S. Bank',
    domains: ['usbank.com'],
    loginUrl: 'https://onlinebanking.usbank.com/Auth/Login',
    defaultAccountType: 'depository',
    exports: STANDARD_EXPORTS,
    networkTaps: [],
    tables: STANDARD_TABLES,
  },
  {
    id: 'navy-federal',
    name: 'Navy Federal Credit Union',
    domains: ['navyfederal.org'],
    loginUrl: 'https://digital.navyfederal.org/',
    defaultAccountType: 'depository',
    exports: STANDARD_EXPORTS,
    networkTaps: [],
    tables: STANDARD_TABLES,
  },
  {
    id: 'ibkr',
    name: 'Interactive Brokers',
    domains: ['interactivebrokers.com'],
    loginUrl: 'https://www.interactivebrokers.com/sso/Login',
    defaultAccountType: 'investment',
    exports: STANDARD_EXPORTS,
    networkTaps: [],
    tables: STANDARD_TABLES,
  },
  {
    id: 'robinhood',
    name: 'Robinhood',
    domains: ['robinhood.com'],
    loginUrl: 'https://robinhood.com/login',
    defaultAccountType: 'investment',
    exports: STANDARD_EXPORTS,
    networkTaps: [],
    tables: STANDARD_TABLES,
  },
  {
    id: 'etrade',
    name: 'E*TRADE',
    domains: ['etrade.com'],
    loginUrl: 'https://us.etrade.com/e/t/user/login',
    defaultAccountType: 'investment',
    autopilotRoutes: [
      { url: 'https://us.etrade.com/etx/pxy/portfolios/positions', label: 'Holdings & Positions', kind: 'holdings' },
      { url: 'https://us.etrade.com/etx/pxy/portfolios/transactions', label: 'Transaction History', kind: 'activity' },
    ],
    exports: STANDARD_EXPORTS,
    networkTaps: [],
    tables: STANDARD_TABLES,
  },
  {
    id: 'wealthfront',
    name: 'Wealthfront',
    domains: ['wealthfront.com'],
    loginUrl: 'https://www.wealthfront.com/login',
    defaultAccountType: 'investment',
    exports: STANDARD_EXPORTS,
    networkTaps: [],
    tables: STANDARD_TABLES,
  },
  {
    id: 'usaa',
    name: 'USAA',
    domains: ['usaa.com'],
    loginUrl: 'https://www.usaa.com/inet/ent_logon/Logon',
    defaultAccountType: 'depository',
    exports: STANDARD_EXPORTS,
    networkTaps: [],
    tables: STANDARD_TABLES,
  },
  {
    id: 'pnc',
    name: 'PNC Bank',
    domains: ['pnc.com'],
    loginUrl: 'https://www.onlinebanking.pnc.com/',
    defaultAccountType: 'depository',
    exports: STANDARD_EXPORTS,
    networkTaps: [],
    tables: STANDARD_TABLES,
  },
  {
    id: 'td-bank',
    name: 'TD Bank',
    domains: ['td.com', 'tdbank.com'],
    loginUrl: 'https://onlinebanking.tdbank.com/',
    defaultAccountType: 'depository',
    exports: STANDARD_EXPORTS,
    networkTaps: [],
    tables: STANDARD_TABLES,
  },
];

/**
 * Matches a page URL or hostname to a curated institution recipe, or creates a dynamic
 * structure-only Universal Smart Recipe for any regional bank, credit union, or 401(k) portal.
 */
export function resolveRecipeForUrl(urlOrDomain: string, customName?: string): InstitutionRecipe {
  let hostname = urlOrDomain.toLowerCase();
  let origin = 'https://localhost';
  try {
    const parsed = new URL(urlOrDomain.includes('://') ? urlOrDomain : `https://${urlOrDomain}`);
    hostname = parsed.hostname.toLowerCase();
    origin = parsed.origin;
  } catch {
    hostname = hostname.replace(/^https?:\/\//, '').split('/')[0] ?? hostname;
  }

  const matched = INSTITUTION_RECIPES.find((r) =>
    r.domains.some((d) => hostname === d || hostname.endsWith(`.${d}`)),
  );
  if (matched) return matched;

  const rootParts = hostname.replace(/^www\./, '').split('.');
  const slug = rootParts.length >= 2 ? rootParts[rootParts.length - 2]! : rootParts[0] || 'custom';
  const inferredName = customName || slug.charAt(0).toUpperCase() + slug.slice(1);

  return {
    id: `custom_${slug.replace(/[^a-z0-9]/g, '_')}`,
    name: inferredName,
    domains: [hostname],
    loginUrl: origin,
    defaultAccountType: 'depository',
    exports: STANDARD_EXPORTS,
    networkTaps: [],
    tables: STANDARD_TABLES,
  };
}
