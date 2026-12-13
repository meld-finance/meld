export type CategoryClassification = {
  merchantName: string | null;
  categoryPrimary: string | null;
  categoryDetailed: string | null;
};

type MerchantRule = {
  pattern: RegExp;
  merchant?: string;
  primary: string;
  detailed: string;
  /** Optional flow constraint: 'inflow' (amount < 0) or 'outflow' (amount > 0). */
  flow?: 'inflow' | 'outflow';
};

const POS_PREFIX_RE =
  /^(?:(?:SQ|TST|SP|APL|PAYPAL|PP|DD|DOORDASH|UE|UBER\s*EATS|CAVIAR|GRUBHUB|GOOGLE|APPLE\.COM\/BILL|AMZN\s+MKTP|POS\s+DEBIT|POS\s+PURCHASE|CHECKCARD\s+\d*|VISA\s+PURCHASE|DEBIT\s+CARD\s+PURCHASE|ACH\s+(?:DEBIT|CREDIT)|RECURRING\s+PAYMENT|ONLINE\s+PAYMENT|WEB\s+ID:\s*\S+)\s*[*#\-:\s]\s*)+/i;

const TRAILING_NOISE_RE =
  /\s+(?:#\d{2,}|STORE\s*#?\d+|LOC\s*#?\d+|\d{3}-\d{3}-\d{4}|HTTPS?:\/\/\S+|WWW\.\S+|(?:[A-Z]{2})\s+\d{5}(?:-\d{4})?|(?:CA|NY|TX|FL|WA|IL|MA|PA|OH|GA|NC|MI|NJ|VA|AZ|CO|OR|MD|MN|TN|IN|MO|WI|UT|NV|CT|DC))\s*$/i;

const TITLE_LOWER = new Set(['and', 'or', 'of', 'the', 'at', 'by', 'for', 'in', 'on', 'to']);

function toTitleCase(text: string): string {
  return text
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .map((word, idx) => {
      if (idx > 0 && TITLE_LOWER.has(word)) return word;
      if (word.length <= 2 && /^[a-z]+$/.test(word) && word === 'us') return 'US';
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(' ');
}

/**
 * Strips payment-processor prefixes, store numbers, card timestamps, and city/state tails
 * to yield a clean human-readable merchant name, plus a normalized stem for fuzzy matching.
 */
export function cleanMerchantDescription(rawName: string): { display: string | null; stem: string } {
  let cleaned = rawName.normalize('NFKC').replace(/\s+/g, ' ').trim();
  cleaned = cleaned.replace(POS_PREFIX_RE, '').trim();
  cleaned = cleaned.replace(/\s+\d{2}\/\d{2}(?:\/\d{2,4})?\b.*$/, '').trim();
  cleaned = cleaned.replace(/\s+(?:X{3,}|\*{3,})\d{2,4}\b/gi, '').trim();
  cleaned = cleaned.replace(TRAILING_NOISE_RE, '').trim();
  cleaned = cleaned.replace(/[*_]+/g, ' ').replace(/\s+/g, ' ').trim();

  const stem = cleaned
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\b\d{3,}\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned || cleaned.length < 2) return { display: null, stem: rawName.toLowerCase().trim() };
  const isAllCapsOrLower = cleaned === cleaned.toUpperCase() || cleaned === cleaned.toLowerCase();
  return {
    display: isAllCapsOrLower ? toTitleCase(cleaned) : cleaned,
    stem: stem || cleaned.toLowerCase(),
  };
}

const RULES: MerchantRule[] = [
  // Credit card payments & loan payments (critical for Meld double-counting exclusion!)
  {
    pattern:
      /\b(?:AUTOPAY\s+PAYMENT|AUTOMATIC\s+PAYMENT\s*-?\s*THANK|PAYMENT\s+THANK\s+YOU|MOBILE\s+PYMT|ONLINE\s+PAYMENT\s+THANK\s+YOU|CREDIT\s+CARD\s+(?:BILL\s+)?PAYMENT|(?:CHASE|AMEX|AMERICAN\s+EXPRESS|CITI|CAPITAL\s+ONE|DISCOVER|APPLE\s*CARD|BARCLAYS|WELLS\s+FARGO\s+CARD|BOA|BANK\s+OF\s+AMERICA)\s+(?:EPAY|AUTOPAY|CRD\s+AUTOPAY|CREDIT\s+CRD|CARD\s+PMT|PAYMENT))\b/i,
    primary: 'LOAN_PAYMENTS',
    detailed: 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT',
  },
  {
    pattern: /\b(?:MORTGAGE\s+(?:PMT|PAYMENT)|MTG\s+PMT|HOME\s+LOANS?\s+PMT|ROCKET\s+MORTGAGE|MR\s*COOPER|PENNYMAC|CENLAR|LOANCARE)\b/i,
    primary: 'LOAN_PAYMENTS',
    detailed: 'LOAN_PAYMENTS_MORTGAGE_PAYMENT',
  },
  {
    pattern: /\b(?:AUTO\s+LOAN|CAR\s+PAYMENT|TOYOTA\s+FINANCIAL|HONDA\s+FINANC|ALLY\s+AUTO|FORD\s+CREDIT)\b/i,
    primary: 'LOAN_PAYMENTS',
    detailed: 'LOAN_PAYMENTS_CAR_PAYMENT',
  },
  {
    pattern: /\b(?:STUDENT\s+LN|NAVIENT|NELNET|MOHELA|AIDVANTAGE|DEPT\s+OF\s+ED)\b/i,
    primary: 'LOAN_PAYMENTS',
    detailed: 'LOAN_PAYMENTS_STUDENT_LOAN_PAYMENT',
  },

  // Internal transfers (excluded from spending/income totals)
  {
    pattern: /\b(?:ONLINE\s+TRANSFER\s+FROM|XFER\s+FROM|TRANSFER\s+FROM\s+(?:CHK|SAV|CHECKING|SAVINGS|BROKERAGE))\b/i,
    primary: 'TRANSFER_IN',
    detailed: 'TRANSFER_IN_ACCOUNT_TRANSFER',
    flow: 'inflow',
  },
  {
    pattern: /\b(?:ONLINE\s+TRANSFER\s+TO|XFER\s+TO|TRANSFER\s+TO\s+(?:CHK|SAV|CHECKING|SAVINGS))\b/i,
    primary: 'TRANSFER_OUT',
    detailed: 'TRANSFER_OUT_SAVINGS',
    flow: 'outflow',
  },
  {
    pattern: /\b(?:FIDELITY|VANGUARD|SCHWAB|BETTERMENT|WEALTHFRONT|ROBINHOOD|INTERACTIVE\s+BROKERS)\b.*\b(?:CONTRIB|TRANSFER|INVEST|ACH)\b/i,
    primary: 'TRANSFER_OUT',
    detailed: 'TRANSFER_OUT_INVESTMENT_AND_RETIREMENT_FUNDS',
    flow: 'outflow',
  },
  {
    pattern: /\b(?:ZELLE|VENMO|CASH\s*APP)\b/i,
    primary: 'TRANSFER_OUT',
    detailed: 'TRANSFER_OUT_ACCOUNT_TRANSFER',
    flow: 'outflow',
  },
  {
    pattern: /\b(?:ZELLE|VENMO|CASH\s*APP)\b/i,
    primary: 'TRANSFER_IN',
    detailed: 'TRANSFER_IN_ACCOUNT_TRANSFER',
    flow: 'inflow',
  },

  // Income
  {
    pattern: /\b(?:PAYROLL|DIRECT\s+DEP(?:OSIT)?|GUSTO\s+PAY|ADP\s+(?:WAGE|PAY)|WORKDAY\s+PAY|RIPPLING|PAYCHEX|SALARY|EMPLOYER\s+PAY)\b/i,
    primary: 'INCOME',
    detailed: 'INCOME_WAGES',
    flow: 'inflow',
  },
  {
    pattern: /\b(?:INTEREST\s+(?:PAID|PAYMENT|EARNED|CREDIT)|INT\s+PMT|APY\s+INTEREST)\b/i,
    primary: 'INCOME',
    detailed: 'INCOME_INTEREST_EARNED',
    flow: 'inflow',
  },
  {
    pattern: /\b(?:DIVIDEND|DIV\s+REINVEST|CASH\s+DIV)\b/i,
    primary: 'INCOME',
    detailed: 'INCOME_DIVIDENDS',
    flow: 'inflow',
  },
  {
    pattern: /\b(?:IRS\s+TREAS\s+310\s+TAX\s+REF|TAX\s+REFUND|FRANCHISE\s+TAX\s+BD\s+REF)\b/i,
    primary: 'INCOME',
    detailed: 'INCOME_TAX_REFUND',
    flow: 'inflow',
  },

  // Groceries
  {
    pattern:
      /\b(?:TRADER\s+JOE'?S?|WHOLE\s+FOODS|WFM|SAFEWAY|KROGER|PUBLIX|ALDI|WEGMANS|HEB|H-E-B|SPROUTS|RALPHS|VONS|ALBERTSONS|STOP\s*&\s*SHOP|GIANT\s+FOOD|MEIJER|FOOD\s+LION|HARRIS\s+TEETER|INSTACART|FRESHDIRECT)\b/i,
    primary: 'FOOD_AND_DRINK',
    detailed: 'FOOD_AND_DRINK_GROCERIES',
  },

  // Coffee, Fast Food, Dining
  {
    pattern: /\b(?:STARBUCKS|BLUE\s+BOTTLE|PEET'?S|DUNKIN|PHILZ|DUTCH\s+BROS|CAFE|COFFEE\s+ROASTERS?)\b/i,
    primary: 'FOOD_AND_DRINK',
    detailed: 'FOOD_AND_DRINK_COFFEE',
  },
  {
    pattern: /\b(?:CHIPOTLE|SWEETGREEN|MCDONALD'?S|CHICK-FIL-A|SHAKE\s+SHACK|IN-N-OUT|PANERA|TACO\s+BELL|WENDY'?S|SUBWAY|CAVA)\b/i,
    primary: 'FOOD_AND_DRINK',
    detailed: 'FOOD_AND_DRINK_FAST_FOOD',
  },
  {
    pattern:
      /\b(?:DOORDASH|UBER\s*EATS|GRUBHUB|POSTMATES|CAVIA?R|RESTAURANT|BISTRO|TRATTORIA|TAQUERIA|PIZZERIA|SUSHI|RAMEN|BAKERY|BAR\s*&\s*GRILL|KITCHEN|DINER|STEAKHOUSE|BREWERY|TAVERN)\b/i,
    primary: 'FOOD_AND_DRINK',
    detailed: 'FOOD_AND_DRINK_RESTAURANT',
  },

  // Superstores & Online Marketplaces
  {
    pattern: /\b(?:AMAZON(?:\.COM)?|AMZN(?:\.COM)?|AMZN\s+MKTP|EBAY|ETSY)\b/i,
    merchant: 'Amazon',
    primary: 'GENERAL_MERCHANDISE',
    detailed: 'GENERAL_MERCHANDISE_ONLINE_MARKETPLACES',
  },
  {
    pattern: /\b(?:COSTCO\s+WHSE|COSTCO\.COM|TARGET|WAL-?MART|SAM'?S\s+CLUB|BJ'?S\s+WHOLESALE)\b/i,
    primary: 'GENERAL_MERCHANDISE',
    detailed: 'GENERAL_MERCHANDISE_SUPERSTORES',
  },
  {
    pattern: /\b(?:APPLE\s+STORE|BEST\s+BUY|B&H\s+PHOTO|MICRO\s+CENTER|NEWEGG)\b/i,
    primary: 'GENERAL_MERCHANDISE',
    detailed: 'GENERAL_MERCHANDISE_ELECTRONICS',
  },
  {
    pattern: /\b(?:NIKE|LULULEMON|UNIQLO|NORDSTROM|REI|PATAGONIA|ZARA|GAP|OLD\s+NAVY|MACY'?S|TJ\s*MAXX)\b/i,
    primary: 'GENERAL_MERCHANDISE',
    detailed: 'GENERAL_MERCHANDISE_CLOTHING_AND_ACCESSORIES',
  },

  // Home Improvement
  {
    pattern: /\b(?:HOME\s+DEPOT|LOWE'?S|ACE\s+HARDWARE|HARBOR\s+FREIGHT)\b/i,
    primary: 'HOME_IMPROVEMENT',
    detailed: 'HOME_IMPROVEMENT_HARDWARE',
  },
  {
    pattern: /\b(?:IKEA|WEST\s+ELM|CRATE\s*&\s*BARREL|POTTERY\s+BARN|WAYFAIR|CB2)\b/i,
    primary: 'HOME_IMPROVEMENT',
    detailed: 'HOME_IMPROVEMENT_FURNITURE',
  },

  // Rent & Utilities
  {
    pattern: /\b(?:BILT\s+RENT|APARTMENT\s+RENT|RENT\s+PAYMENT|APPFOLIO|YARDI|AVALONBAY|EQUITY\s+RESIDENTIAL)\b/i,
    primary: 'RENT_AND_UTILITIES',
    detailed: 'RENT_AND_UTILITIES_RENT',
  },
  {
    pattern: /\b(?:PG&E|PACIFIC\s+GAS|CON\s*ED(?:ISON)?|DUKE\s+ENERGY|SOUTHERN\s+CAL\s+EDISON|NATIONAL\s+GRID|XCEL\s+ENERGY|DOMINION\s+ENERGY|ELECTRIC\s+CO)\b/i,
    primary: 'RENT_AND_UTILITIES',
    detailed: 'RENT_AND_UTILITIES_GAS_AND_ELECTRICITY',
  },
  {
    pattern: /\b(?:COMCAST|XFINITY|SPECTRUM|AT&T\s+FIBER|VERIZON\s+FIOS|GOOGLE\s+FIBER|SONIC\.NET|STARLINK|COX\s+COMM)\b/i,
    primary: 'RENT_AND_UTILITIES',
    detailed: 'RENT_AND_UTILITIES_INTERNET_AND_CABLE',
  },
  {
    pattern: /\b(?:T-MOBILE|VERIZON\s+WIRELESS|AT&T\s+MOBILITY|MINT\s+MOBILE|GOOGLE\s+FI|VISIBLE\s+BY\s+VERIZON)\b/i,
    primary: 'RENT_AND_UTILITIES',
    detailed: 'RENT_AND_UTILITIES_TELEPHONE',
  },
  {
    pattern: /\b(?:WATER\s+(?:DEPT|DISTRICT|UTIL)|EBMUD|SFPUC|SEWER|WASTE\s+MANAGEMENT|RECOLOGY)\b/i,
    primary: 'RENT_AND_UTILITIES',
    detailed: 'RENT_AND_UTILITIES_WATER',
  },

  // Transportation & Travel
  {
    pattern: /\b(?:UBER(?:\s+TRIP)?|LYFT|WAYMO)\b/i,
    primary: 'TRANSPORTATION',
    detailed: 'TRANSPORTATION_TAXIS_AND_RIDE_SHARES',
  },
  {
    pattern: /\b(?:SHELL\s+OIL|CHEVRON|EXXONMOBIL|ARCO|76\s+STATION|BP#|COSTCO\s+GAS|TESLA\s+SUPERCHARGER|ELECTRIFY\s+AMERICA|CHARGEPOINT)\b/i,
    primary: 'TRANSPORTATION',
    detailed: 'TRANSPORTATION_GAS',
  },
  {
    pattern: /\b(?:MTA\s*NYCT|CLIPPER\s+SYSTEMS|BART|CALTRAIN|WMATA|CTA\s+FARE|MBTA|AMTRAK)\b/i,
    primary: 'TRANSPORTATION',
    detailed: 'TRANSPORTATION_PUBLIC_TRANSIT',
  },
  {
    pattern: /\b(?:FASTRAK|E-?ZPASS|SUNPASS|PARKMOBILE|SPOTHERO|PAYBYPHONE)\b/i,
    primary: 'TRANSPORTATION',
    detailed: 'TRANSPORTATION_TOLLS',
  },
  {
    pattern: /\b(?:UNITED\s+AIR(?:LINES)?|DELTA\s+AIR|AMERICAN\s+AIR(?:LINES)?|SOUTHWEST\s+AIR|JETBLUE|ALASKA\s+AIR|BRITISH\s+AIRWAYS)\b/i,
    primary: 'TRAVEL',
    detailed: 'TRAVEL_FLIGHTS',
  },
  {
    pattern: /\b(?:AIRBNB|MARRIOTT|HILTON|HYATT|WESTIN|SHERATON|FOUR\s+SEASONS|EXPEDIA|BOOKING\.COM|HOTELS\.COM)\b/i,
    primary: 'TRAVEL',
    detailed: 'TRAVEL_LODGING',
  },
  {
    pattern: /\b(?:HERTZ|AVIS|ENTERPRISE\s+RENT|NATIONAL\s+CAR|TURO)\b/i,
    primary: 'TRAVEL',
    detailed: 'TRAVEL_RENTAL_CARS',
  },

  // Entertainment & Subscriptions
  {
    pattern: /\b(?:NETFLIX|HULU|DISNEY\s*PLUS|MAX\.COM|HBO|YOUTUBE\s+(?:TV|PREMIUM)|APPLE\s+TV|PEACOCK|PARAMOUNT\+)\b/i,
    primary: 'ENTERTAINMENT',
    detailed: 'ENTERTAINMENT_TV_AND_MOVIES',
  },
  {
    pattern: /\b(?:SPOTIFY|APPLE\s+MUSIC|AUDIBLE|SIRIUSXM|TIDAL)\b/i,
    primary: 'ENTERTAINMENT',
    detailed: 'ENTERTAINMENT_MUSIC_AND_AUDIO',
  },
  {
    pattern: /\b(?:STEAM\s+GAMES|PLAYSTATION|NINTENDO|XBOX|EPIC\s+GAMES)\b/i,
    primary: 'ENTERTAINMENT',
    detailed: 'ENTERTAINMENT_VIDEO_GAMES',
  },
  {
    pattern: /\b(?:OPENAI|CHATGPT|ANTHROPIC|CLAUDE\.AI|GITHUB|1PASSWORD|ICLOUD|GOOGLE\s+ONE|DROPBOX|NOTION|NEW\s+YORK\s+TIMES|NYTIMES|WSJ)\b/i,
    primary: 'GENERAL_SERVICES',
    detailed: 'GENERAL_SERVICES_SUBSCRIPTION',
  },

  // Medical, Insurance, Fitness, Taxes, Bank Fees
  {
    pattern: /\b(?:CVS\/PHARMACY|CVS|WALGREENS|RITE\s+AID|CAPSULE\s+PHARMACY)\b/i,
    primary: 'MEDICAL',
    detailed: 'MEDICAL_PHARMACIES_AND_SUPPLEMENTS',
  },
  {
    pattern: /\b(?:KAISER|SUTTER\s+HEALTH|ONE\s+MEDICAL|QUEST\s+DIAGNOSTICS|LABCORP|MEDICAL\s+GROUP|DENTAL|ORTHODONT|OPTOMETR)\b/i,
    primary: 'MEDICAL',
    detailed: 'MEDICAL_PRIMARY_CARE',
  },
  {
    pattern: /\b(?:GEICO|STATE\s+FARM|PROGRESSIVE|ALLSTATE|USAA\s+INS|LIBERTY\s+MUTUAL|LEMONADE\s+INS|GUARDIAN\s+LIFE|NORTHWESTERN\s+MUTUAL)\b/i,
    primary: 'GENERAL_SERVICES',
    detailed: 'GENERAL_SERVICES_INSURANCE',
  },
  {
    pattern: /\b(?:EQUINOX|PELOTON|PLANET\s+FITNESS|24\s+HOUR\s+FITNESS|YMCA|ORANGETHEORY|SOULCYCLE|CLASSPASS)\b/i,
    primary: 'PERSONAL_CARE',
    detailed: 'PERSONAL_CARE_GYMS_AND_FITNESS_CENTERS',
  },
  {
    pattern: /\b(?:IRS\s+USATAXPYMT|EFTPS|FRANCHISE\s+TAX|PROPERTY\s+TAX|COUNTY\s+TAX\s+COLLECTOR)\b/i,
    primary: 'GOVERNMENT_AND_NON_PROFIT',
    detailed: 'GOVERNMENT_AND_NON_PROFIT_TAX_PAYMENT',
  },
  {
    pattern: /\b(?:MONTHLY\s+SERVICE\s+FEE|OVERDRAFT\s+FEE|WIRE\s+TRANSFER\s+FEE|ATM\s+FEE|FOREIGN\s+TRANSACTION\s+FEE|FINANCE\s+CHARGE|PURCHASE\s+INTEREST\s+CHARGE)\b/i,
    primary: 'BANK_FEES',
    detailed: 'BANK_FEES_OTHER_BANK_FEES',
  },
];

/**
 * Classifies a raw transaction description & signed amount (positive = outflow, negative = inflow)
 * without making any external network or AI requests.
 */
export function classifyTransaction(rawName: string, amount: number, existingMerchant?: string | null): CategoryClassification {
  const cleaned = cleanMerchantDescription(existingMerchant || rawName);
  const flow: 'inflow' | 'outflow' = amount < 0 ? 'inflow' : 'outflow';
  const haystack = `${rawName} ${existingMerchant ?? ''}`;

  for (const rule of RULES) {
    if (rule.flow && rule.flow !== flow) continue;
    if (rule.pattern.test(haystack)) {
      const merchantName =
        rule.merchant && /amazon|amzn/i.test(haystack) ? rule.merchant : existingMerchant ?? cleaned.display;
      return {
        merchantName,
        categoryPrimary: rule.primary,
        categoryDetailed: rule.detailed,
      };
    }
  }

  return {
    merchantName: existingMerchant ?? cleaned.display,
    categoryPrimary: amount < 0 ? 'INCOME' : null,
    categoryDetailed: amount < 0 ? 'INCOME_OTHER_INCOME' : null,
  };
}
