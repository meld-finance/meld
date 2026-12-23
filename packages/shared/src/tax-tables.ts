import type { FilingStatus } from './profile';

/** Upper edges of each bracket; the last rate applies above the last edge. */
export type Brackets = { rate: number; upTo: number | null }[];

/** Filing statuses that share a table: a qualifying surviving spouse files with the joint numbers. */
export type TableStatus = 'single' | 'married_joint' | 'married_separate' | 'head_of_household';
export const tableStatus = (s: FilingStatus): TableStatus => (s === 'qualifying_widow' ? 'married_joint' : s);

type ByStatus<T> = Record<TableStatus, T>;

export type FederalTables = {
  year: number;
  brackets: ByStatus<Brackets>;
  standardDeduction: ByStatus<number>;
  /** Taxable income where long-term gains and qualified dividends leave the 0% and 15% rates. */
  capitalGains: ByStatus<{ zeroUpTo: number; fifteenUpTo: number }>;
  /** Net investment income tax (3.8%) applies above this MAGI. Not indexed. */
  niitThreshold: ByStatus<number>;
  /** Additional Medicare tax (0.9%) on wages and self-employment income above this. Not indexed. */
  additionalMedicareThreshold: ByStatus<number>;
  /** State and local tax deduction cap, cut by 30% of MAGI over the threshold, never below the floor. */
  salt: ByStatus<{ cap: number; phaseDownFrom: number; floor: number }>;
  childTaxCredit: { perChild: number; phaseOutFrom: ByStatus<number> };
  socialSecurityWageBase: number;
  limits: {
    /** Employee 401(k)/403(b)/457 deferrals, with the 50+ catch-up and the larger one at 60–63. */
    k401: number;
    k401CatchUp: number;
    k401CatchUp60to63: number;
    /** Everything into one person's defined contribution plans, employer money included (§415(c)). */
    totalDefinedContribution: number;
    ira: number;
    iraCatchUp: number;
    hsaSelf: number;
    hsaFamily: number;
    hsaCatchUp: number;
  };
  /** MAGI ranges over which the Roth IRA contribution phases out. */
  rothPhaseOut: ByStatus<[number, number]>;
  /** MAGI ranges over which a traditional IRA deduction phases out when you're covered by a workplace plan. */
  iraDeductionPhaseOut: ByStatus<[number, number]>;
};

const brackets = (rates: number[], edges: number[]): Brackets => rates.map((rate, i) => ({ rate, upTo: edges[i] ?? null }));
const RATES = [0.1, 0.12, 0.22, 0.24, 0.32, 0.35, 0.37];

// IRS Rev. Proc. 2024-40 as amended by the One Big Beautiful Bill Act; Notice 2024-80; Rev. Proc. 2024-25.
const FEDERAL_2025: FederalTables = {
  year: 2025,
  brackets: {
    single: brackets(RATES, [11_925, 48_475, 103_350, 197_300, 250_525, 626_350]),
    married_joint: brackets(RATES, [23_850, 96_950, 206_700, 394_600, 501_050, 751_600]),
    married_separate: brackets(RATES, [11_925, 48_475, 103_350, 197_300, 250_525, 375_800]),
    head_of_household: brackets(RATES, [17_000, 64_850, 103_350, 197_300, 250_500, 626_350]),
  },
  standardDeduction: { single: 15_750, married_joint: 31_500, married_separate: 15_750, head_of_household: 23_625 },
  capitalGains: {
    single: { zeroUpTo: 48_350, fifteenUpTo: 533_400 },
    married_joint: { zeroUpTo: 96_700, fifteenUpTo: 600_050 },
    married_separate: { zeroUpTo: 48_350, fifteenUpTo: 300_000 },
    head_of_household: { zeroUpTo: 64_750, fifteenUpTo: 566_700 },
  },
  niitThreshold: { single: 200_000, married_joint: 250_000, married_separate: 125_000, head_of_household: 200_000 },
  additionalMedicareThreshold: { single: 200_000, married_joint: 250_000, married_separate: 125_000, head_of_household: 200_000 },
  salt: {
    single: { cap: 40_000, phaseDownFrom: 500_000, floor: 10_000 },
    married_joint: { cap: 40_000, phaseDownFrom: 500_000, floor: 10_000 },
    married_separate: { cap: 20_000, phaseDownFrom: 250_000, floor: 5_000 },
    head_of_household: { cap: 40_000, phaseDownFrom: 500_000, floor: 10_000 },
  },
  childTaxCredit: {
    perChild: 2_200,
    phaseOutFrom: { single: 200_000, married_joint: 400_000, married_separate: 200_000, head_of_household: 200_000 },
  },
  socialSecurityWageBase: 176_100,
  limits: {
    k401: 23_500,
    k401CatchUp: 7_500,
    k401CatchUp60to63: 11_250,
    totalDefinedContribution: 70_000,
    ira: 7_000,
    iraCatchUp: 1_000,
    hsaSelf: 4_300,
    hsaFamily: 8_550,
    hsaCatchUp: 1_000,
  },
  rothPhaseOut: {
    single: [150_000, 165_000],
    married_joint: [236_000, 246_000],
    married_separate: [0, 10_000],
    head_of_household: [150_000, 165_000],
  },
  iraDeductionPhaseOut: {
    single: [79_000, 89_000],
    married_joint: [126_000, 146_000],
    married_separate: [0, 10_000],
    head_of_household: [79_000, 89_000],
  },
};

// IRS Rev. Proc. 2025-32 (IR-2025-103); Notice 2025-67 (IR-2025-111); Rev. Proc. 2025-19 (HSA).
const FEDERAL_2026: FederalTables = {
  year: 2026,
  brackets: {
    single: brackets(RATES, [12_400, 50_400, 105_700, 201_775, 256_225, 640_600]),
    married_joint: brackets(RATES, [24_800, 100_800, 211_400, 403_550, 512_450, 768_700]),
    married_separate: brackets(RATES, [12_400, 50_400, 105_700, 201_775, 256_225, 384_350]),
    head_of_household: brackets(RATES, [17_700, 67_450, 105_700, 201_750, 256_200, 640_600]),
  },
  standardDeduction: { single: 16_100, married_joint: 32_200, married_separate: 16_100, head_of_household: 24_150 },
  capitalGains: {
    single: { zeroUpTo: 49_450, fifteenUpTo: 545_500 },
    married_joint: { zeroUpTo: 98_900, fifteenUpTo: 613_700 },
    married_separate: { zeroUpTo: 49_450, fifteenUpTo: 306_850 },
    head_of_household: { zeroUpTo: 66_200, fifteenUpTo: 579_600 },
  },
  niitThreshold: FEDERAL_2025.niitThreshold,
  additionalMedicareThreshold: FEDERAL_2025.additionalMedicareThreshold,
  salt: {
    single: { cap: 40_400, phaseDownFrom: 505_000, floor: 10_000 },
    married_joint: { cap: 40_400, phaseDownFrom: 505_000, floor: 10_000 },
    married_separate: { cap: 20_200, phaseDownFrom: 252_500, floor: 5_000 },
    head_of_household: { cap: 40_400, phaseDownFrom: 505_000, floor: 10_000 },
  },
  childTaxCredit: FEDERAL_2025.childTaxCredit,
  socialSecurityWageBase: 184_500,
  limits: {
    k401: 24_500,
    k401CatchUp: 8_000,
    k401CatchUp60to63: 11_250,
    totalDefinedContribution: 72_000,
    ira: 7_500,
    iraCatchUp: 1_100,
    hsaSelf: 4_400,
    hsaFamily: 8_750,
    hsaCatchUp: 1_000,
  },
  rothPhaseOut: {
    single: [153_000, 168_000],
    married_joint: [242_000, 252_000],
    married_separate: [0, 10_000],
    head_of_household: [153_000, 168_000],
  },
  iraDeductionPhaseOut: {
    single: [81_000, 91_000],
    married_joint: [129_000, 149_000],
    married_separate: [0, 10_000],
    head_of_household: [81_000, 91_000],
  },
};

export type StateYearTable = {
  year: number;
  brackets: ByStatus<Brackets>;
  /** Fixed per-status standard deduction, 0 (as `{ single: 0, ... }`), or `'federal'` to mirror federal standard deduction for that year. */
  standardDeduction: ByStatus<number> | 'federal';
  /** Deducted from state AGI for filer/spouse before brackets. */
  personalExemption?: ByStatus<number>;
  /** Deducted from state AGI per dependent before brackets. */
  dependentExemption?: number;
  /** Non-refundable personal tax credit subtracted after bracket tax. */
  personalCredit?: ByStatus<number>;
  /** Non-refundable per-dependent tax credit subtracted after bracket tax. */
  dependentCredit?: number;
  /** Federal AGI threshold above which personal/dependent credits phase out by $6/step per $2,500 ($1,250 MFS) — CA FTB rule. */
  creditPhaseOutFrom?: ByStatus<number>;
  /** Flat surtax above taxable income threshold (e.g., CA 1% over $1M, MA 4% over $1,083,150 / $1,107,750). */
  surcharge?: { rate: number; from: number };
  /** Utah-style non-refundable taxpayer tax credit equal to `rate * federalDeduction` (phased out above status thresholds). */
  deductionCredit?: { rate: number; phaseOutRate: number; phaseOutFrom: ByStatus<number> };
  /** Whether state allows itemizing propertyTax + otherItemized (excluding SALT) when larger than standard deduction. Defaults to true when standardDeduction is non-zero, false otherwise. */
  allowsItemized?: boolean;
  /** State does not conform to federal HSA deduction (CA, NJ): add HSA contributions back into state AGI. */
  hsaTaxable?: boolean;
  /** State does not allow net capital losses to offset ordinary income or carry forward to future years (PA, NJ). */
  noCapitalLossOffset?: boolean;
  /** State has widespread local/city/county income taxes not modeled in built-in tables (NY, MD, PA, OH, IN, KY, MI, MO, OR). */
  localTaxNote?: boolean;
};

/** All 50 US states plus the District of Columbia, sorted alphabetically by name. */
export const US_STATES = [
  { code: 'AL', name: 'Alabama' },
  { code: 'AK', name: 'Alaska' },
  { code: 'AZ', name: 'Arizona' },
  { code: 'AR', name: 'Arkansas' },
  { code: 'CA', name: 'California' },
  { code: 'CO', name: 'Colorado' },
  { code: 'CT', name: 'Connecticut' },
  { code: 'DE', name: 'Delaware' },
  { code: 'DC', name: 'District of Columbia' },
  { code: 'FL', name: 'Florida' },
  { code: 'GA', name: 'Georgia' },
  { code: 'HI', name: 'Hawaii' },
  { code: 'ID', name: 'Idaho' },
  { code: 'IL', name: 'Illinois' },
  { code: 'IN', name: 'Indiana' },
  { code: 'IA', name: 'Iowa' },
  { code: 'KS', name: 'Kansas' },
  { code: 'KY', name: 'Kentucky' },
  { code: 'LA', name: 'Louisiana' },
  { code: 'ME', name: 'Maine' },
  { code: 'MD', name: 'Maryland' },
  { code: 'MA', name: 'Massachusetts' },
  { code: 'MI', name: 'Michigan' },
  { code: 'MN', name: 'Minnesota' },
  { code: 'MS', name: 'Mississippi' },
  { code: 'MO', name: 'Missouri' },
  { code: 'MT', name: 'Montana' },
  { code: 'NE', name: 'Nebraska' },
  { code: 'NV', name: 'Nevada' },
  { code: 'NH', name: 'New Hampshire' },
  { code: 'NJ', name: 'New Jersey' },
  { code: 'NM', name: 'New Mexico' },
  { code: 'NY', name: 'New York' },
  { code: 'NC', name: 'North Carolina' },
  { code: 'ND', name: 'North Dakota' },
  { code: 'OH', name: 'Ohio' },
  { code: 'OK', name: 'Oklahoma' },
  { code: 'OR', name: 'Oregon' },
  { code: 'PA', name: 'Pennsylvania' },
  { code: 'RI', name: 'Rhode Island' },
  { code: 'SC', name: 'South Carolina' },
  { code: 'SD', name: 'South Dakota' },
  { code: 'TN', name: 'Tennessee' },
  { code: 'TX', name: 'Texas' },
  { code: 'UT', name: 'Utah' },
  { code: 'VT', name: 'Vermont' },
  { code: 'VA', name: 'Virginia' },
  { code: 'WA', name: 'Washington' },
  { code: 'WV', name: 'West Virginia' },
  { code: 'WI', name: 'Wisconsin' },
  { code: 'WY', name: 'Wyoming' },
] as const;

export const US_STATE_CODES: ReadonlySet<string> = new Set(US_STATES.map((s) => s.code));
const STATE_NAMES = new Map<string, string>(US_STATES.map((s) => [s.code, s.name]));
export function stateName(code: string | null | undefined): string | null {
  if (!code) return null;
  return STATE_NAMES.get(code.trim().toUpperCase()) ?? null;
}

const same = <T>(v: T): ByStatus<T> => ({ single: v, married_joint: v, married_separate: v, head_of_household: v });
const std = (single: number, joint = single * 2, hoh = single, separate = single): ByStatus<number> => ({
  single,
  married_joint: joint,
  married_separate: separate,
  head_of_household: hoh,
});
const flat = (rate: number): ByStatus<Brackets> => same([{ rate, upTo: null }]);
const byStatus = (
  rates: number[],
  edges: { single: number[]; joint?: number[]; hoh?: number[]; separate?: number[] },
): ByStatus<Brackets> => {
  const s = brackets(rates, edges.single);
  return {
    single: s,
    married_joint: edges.joint ? brackets(rates, edges.joint) : s,
    head_of_household: edges.hoh ? brackets(rates, edges.hoh) : s,
    married_separate: edges.separate ? brackets(rates, edges.separate) : s,
  };
};
type YearBase = Omit<StateYearTable, 'year'>;
const bothYears = (y2025: YearBase, y2026: Partial<YearBase> = {}): StateYearTable[] => [
  { year: 2025, ...y2025 },
  { year: 2026, ...y2025, ...y2026 },
];

const CA_RATES = [0.01, 0.02, 0.04, 0.06, 0.08, 0.093, 0.103, 0.113, 0.123];
const NY_EDGES = {
  single: [8_500, 11_700, 13_900, 80_650, 215_400, 1_077_550, 5_000_000, 25_000_000],
  joint: [17_150, 23_600, 27_900, 161_550, 323_200, 2_155_350, 5_000_000, 25_000_000],
  hoh: [12_800, 17_650, 20_900, 107_650, 269_300, 1_616_450, 5_000_000, 25_000_000],
};
const NJ_SINGLE = brackets([0.014, 0.0175, 0.035, 0.05525, 0.0637, 0.0897, 0.1075], [20_000, 35_000, 40_000, 75_000, 500_000, 1_000_000]);
const NJ_JOINT = brackets([0.014, 0.0175, 0.0245, 0.035, 0.05525, 0.0637, 0.0897, 0.1075], [20_000, 50_000, 70_000, 80_000, 150_000, 500_000, 1_000_000]);
const ME_RATES = [0.058, 0.0675, 0.0715];
const MN_RATES = [0.0535, 0.068, 0.0785, 0.0985];
const ND_RATES = [0, 0.0195, 0.025];
const OR_RATES = [0.0475, 0.0675, 0.0875, 0.099];
const VT_RATES = [0.0335, 0.066, 0.076, 0.0875];
const WI_RATES = [0.035, 0.044, 0.053, 0.0765];
const WV_EDGES = { single: [10_000, 25_000, 40_000, 60_000], joint: [10_000, 25_000, 40_000, 60_000], hoh: [10_000, 25_000, 40_000, 60_000], separate: [5_000, 12_500, 20_000, 30_000] };

// State 2025 & 2026 rate schedules, standard deductions, and exemptions for all 42 taxing jurisdictions (41 states + DC).
const STATE_TABLES: Record<string, StateYearTable[]> = {
  AL: bothYears({
    brackets: byStatus([0.02, 0.04, 0.05], { single: [500, 3_000], joint: [1_000, 6_000] }),
    standardDeduction: std(3_000, 8_500, 5_200),
    personalExemption: std(1_500, 3_000, 3_000),
    dependentExemption: 500,
  }),
  AR: bothYears({ brackets: same(brackets([0.02, 0.039], [4_600])), standardDeduction: std(2_470, 4_940, 2_470) }),
  AZ: bothYears({ brackets: flat(0.025), standardDeduction: 'federal' }),
  CA: bothYears(
    // FTB 2025 California Tax Rate Schedules and Form 540 instructions; 2026 indexed (3.4% CCPI).
    {
      brackets: byStatus(CA_RATES, {
        single: [11_079, 26_264, 41_452, 57_542, 72_724, 371_479, 445_771, 742_953],
        joint: [22_158, 52_528, 82_904, 115_084, 145_448, 742_958, 891_542, 1_485_906],
        hoh: [22_173, 52_530, 67_716, 83_805, 98_990, 505_208, 606_251, 1_010_417],
      }),
      standardDeduction: std(5_706, 11_412, 11_412),
      personalCredit: std(153, 307, 153),
      dependentCredit: 475,
      creditPhaseOutFrom: std(252_203, 504_411, 378_310),
      surcharge: { rate: 0.01, from: 1_000_000 },
      hsaTaxable: true,
    },
    {
      brackets: byStatus(CA_RATES, {
        single: [11_456, 27_157, 42_861, 59_498, 75_197, 384_109, 460_927, 768_213],
        joint: [22_912, 54_314, 85_722, 118_996, 150_394, 768_218, 921_854, 1_536_426],
        hoh: [22_927, 54_316, 70_018, 86_654, 102_356, 522_385, 626_864, 1_044_771],
      }),
      standardDeduction: std(5_900, 11_800, 11_800),
      personalCredit: std(158, 316, 158),
      dependentCredit: 491,
      creditPhaseOutFrom: std(260_778, 521_561, 391_173),
    },
  ),
  CO: bothYears({ brackets: flat(0.044), standardDeduction: 'federal' }),
  CT: bothYears({
    brackets: byStatus([0.02, 0.045, 0.055, 0.06, 0.065, 0.069, 0.0699], {
      single: [10_000, 50_000, 100_000, 200_000, 250_000, 500_000],
      joint: [20_000, 100_000, 200_000, 400_000, 500_000, 1_000_000],
      hoh: [16_000, 80_000, 160_000, 320_000, 400_000, 800_000],
    }),
    standardDeduction: same(0),
    allowsItemized: false,
  }),
  DC: bothYears({
    brackets: same(brackets([0.04, 0.06, 0.065, 0.085, 0.0925, 0.0975, 0.1075], [10_000, 40_000, 60_000, 250_000, 500_000, 1_000_000])),
    standardDeduction: 'federal',
  }),
  DE: bothYears({
    brackets: same(brackets([0, 0.022, 0.039, 0.048, 0.052, 0.0555, 0.066], [2_000, 5_000, 10_000, 20_000, 25_000, 60_000])),
    standardDeduction: std(3_250, 6_500, 3_250),
    personalCredit: std(110, 220, 110),
    dependentCredit: 110,
  }),
  GA: bothYears(
    { brackets: flat(0.0519), standardDeduction: std(12_000, 24_000, 12_000), dependentExemption: 4_000 },
    { brackets: flat(0.0499), standardDeduction: std(15_000, 30_000, 15_000), dependentExemption: 5_000 },
  ),
  HI: bothYears(
    {
      brackets: byStatus([0.014, 0.032, 0.055, 0.064, 0.068, 0.072, 0.076, 0.079, 0.0825, 0.09, 0.1, 0.11], {
        single: [9_600, 14_400, 19_200, 24_000, 36_000, 48_000, 125_000, 175_000, 225_000, 275_000, 325_000],
        joint: [19_200, 28_800, 38_400, 48_000, 72_000, 96_000, 250_000, 350_000, 450_000, 550_000, 650_000],
        hoh: [14_400, 21_600, 28_800, 36_000, 54_000, 72_000, 187_500, 262_500, 337_500, 412_500, 487_500],
      }),
      standardDeduction: std(4_400, 8_800, 6_424),
      personalExemption: std(1_144, 2_288, 1_144),
      dependentExemption: 1_144,
    },
    { standardDeduction: std(8_000, 16_000, 11_680) },
  ),
  IA: bothYears({ brackets: flat(0.038), standardDeduction: 'federal', personalCredit: std(40, 80, 40), dependentCredit: 40 }),
  ID: bothYears({ brackets: flat(0.05695), standardDeduction: 'federal' }, { brackets: flat(0.053) }),
  IL: bothYears(
    { brackets: flat(0.0495), standardDeduction: same(0), allowsItemized: false, personalExemption: std(2_850, 5_700, 2_850), dependentExemption: 2_850 },
    { personalExemption: std(2_925, 5_850, 2_925), dependentExemption: 2_925 },
  ),
  IN: bothYears(
    { brackets: flat(0.03), standardDeduction: same(0), allowsItemized: false, personalExemption: std(1_000, 2_000, 1_000), dependentExemption: 1_500, localTaxNote: true },
    { brackets: flat(0.0295) },
  ),
  KS: bothYears(
    {
      brackets: byStatus([0.052, 0.0558], { single: [23_000], joint: [46_000] }),
      standardDeduction: std(3_605, 8_240, 6_180),
      personalExemption: std(9_160, 18_320, 9_160),
      dependentExemption: 2_320,
    },
    { standardDeduction: std(3_805, 8_640, 6_480) },
  ),
  KY: bothYears(
    { brackets: flat(0.04), standardDeduction: std(3_270, 6_540, 3_270), allowsItemized: false, localTaxNote: true },
    { brackets: flat(0.035), standardDeduction: std(3_360, 6_720, 3_360) },
  ),
  LA: bothYears({ brackets: flat(0.03), standardDeduction: std(12_500, 25_000, 25_000) }, { standardDeduction: std(12_875, 25_750, 25_750) }),
  MA: bothYears(
    { brackets: flat(0.05), standardDeduction: same(0), allowsItemized: false, personalExemption: std(4_400, 8_800, 6_800), dependentExemption: 1_000, surcharge: { rate: 0.04, from: 1_083_150 } },
    { surcharge: { rate: 0.04, from: 1_107_750 } },
  ),
  MD: bothYears({
    brackets: byStatus([0.02, 0.03, 0.04, 0.0475, 0.05, 0.0525, 0.055, 0.0575, 0.0625, 0.065], {
      single: [1_000, 2_000, 3_000, 100_000, 125_000, 150_000, 250_000, 500_000, 1_000_000],
      joint: [1_000, 2_000, 3_000, 150_000, 175_000, 225_000, 300_000, 600_000, 1_200_000],
      hoh: [1_000, 2_000, 3_000, 150_000, 175_000, 225_000, 300_000, 600_000, 1_200_000],
    }),
    standardDeduction: std(3_350, 6_700, 6_700),
    localTaxNote: true,
  }),
  ME: bothYears(
    {
      brackets: byStatus(ME_RATES, { single: [26_800, 63_450], joint: [53_600, 126_900], hoh: [40_200, 95_150] }),
      standardDeduction: std(15_000, 30_000, 22_500),
    },
    {
      brackets: byStatus(ME_RATES, { single: [27_400, 64_850], joint: [54_850, 129_750], hoh: [41_150, 97_300] }),
      standardDeduction: std(15_700, 31_400, 23_550),
    },
  ),
  MI: bothYears(
    { brackets: flat(0.0425), standardDeduction: same(0), allowsItemized: false, personalExemption: std(5_800, 11_600, 5_800), dependentExemption: 5_800, localTaxNote: true },
    { personalExemption: std(5_900, 11_800, 5_900), dependentExemption: 5_900 },
  ),
  MN: bothYears(
    {
      brackets: byStatus(MN_RATES, { single: [32_570, 106_990, 198_630], joint: [47_620, 189_180, 330_410], separate: [23_810, 94_590, 165_205], hoh: [40_100, 161_130, 264_050] }),
      standardDeduction: std(14_950, 29_900, 22_500),
    },
    {
      brackets: byStatus(MN_RATES, { single: [33_310, 109_430, 203_150], joint: [48_700, 193_480, 337_930], separate: [24_350, 96_740, 168_965], hoh: [41_010, 164_790, 270_050] }),
      standardDeduction: std(15_300, 30_600, 23_025),
    },
  ),
  MO: bothYears({
    brackets: same(brackets([0, 0.02, 0.025, 0.03, 0.035, 0.04, 0.045, 0.047], [1_313, 2_626, 3_939, 5_252, 6_565, 7_878, 9_191])),
    standardDeduction: 'federal',
    localTaxNote: true,
  }),
  MS: bothYears(
    { brackets: same(brackets([0, 0.044], [10_000])), standardDeduction: std(2_300, 4_600, 3_400), personalExemption: std(6_000, 12_000, 8_000), dependentExemption: 1_500 },
    { brackets: same(brackets([0, 0.04], [10_000])) },
  ),
  MT: bothYears(
    { brackets: byStatus([0.047, 0.059], { single: [21_100], joint: [42_200], hoh: [31_650] }), standardDeduction: 'federal' },
    { brackets: byStatus([0.047, 0.0565], { single: [47_500], joint: [95_000], hoh: [71_250] }) },
  ),
  NC: bothYears({ brackets: flat(0.0425), standardDeduction: std(12_750, 25_500, 19_125) }, { brackets: flat(0.0399) }),
  ND: bothYears(
    { brackets: byStatus(ND_RATES, { single: [48_475, 244_825], joint: [80_975, 298_075], separate: [40_487, 149_037], hoh: [64_850, 271_450] }), standardDeduction: 'federal' },
    { brackets: byStatus(ND_RATES, { single: [49_575, 250_400], joint: [82_800, 304_850], separate: [41_400, 152_425], hoh: [66_300, 277_625] }) },
  ),
  NE: bothYears(
    {
      brackets: byStatus([0.0246, 0.0351, 0.0501, 0.052], { single: [4_030, 24_120, 38_870], joint: [8_060, 48_240, 77_730], hoh: [7_500, 38_600, 57_260] }),
      standardDeduction: std(8_600, 17_200, 12_600),
    },
    {
      brackets: byStatus([0.0246, 0.0351, 0.0455], { single: [4_130, 24_760], joint: [8_250, 49_530], hoh: [7_690, 39_620] }),
      standardDeduction: std(8_850, 17_700, 13_000),
    },
  ),
  NJ: bothYears({
    brackets: { single: NJ_SINGLE, married_separate: NJ_SINGLE, married_joint: NJ_JOINT, head_of_household: NJ_JOINT },
    standardDeduction: same(0),
    allowsItemized: false,
    personalExemption: std(1_000, 2_000, 1_000),
    dependentExemption: 1_500,
    hsaTaxable: true,
    noCapitalLossOffset: true,
  }),
  NM: bothYears({
    brackets: byStatus([0.015, 0.032, 0.043, 0.047, 0.049, 0.059], {
      single: [5_500, 16_500, 33_500, 66_500, 210_000],
      joint: [8_250, 24_750, 50_250, 99_750, 315_000],
      hoh: [8_250, 24_750, 50_250, 99_750, 315_000],
      separate: [4_125, 12_375, 25_125, 49_875, 157_500],
    }),
    standardDeduction: 'federal',
  }),
  NY: bothYears(
    {
      brackets: byStatus([0.04, 0.045, 0.0525, 0.055, 0.06, 0.0685, 0.0965, 0.103, 0.109], NY_EDGES),
      standardDeduction: std(8_000, 16_050, 11_200),
      dependentExemption: 1_000,
      localTaxNote: true,
    },
    { brackets: byStatus([0.039, 0.044, 0.0515, 0.054, 0.059, 0.0685, 0.0965, 0.103, 0.109], NY_EDGES) },
  ),
  OH: bothYears(
    {
      brackets: same(brackets([0, 0.0275, 0.03125], [26_050, 100_000])),
      standardDeduction: same(0),
      allowsItemized: false,
      personalExemption: std(2_400, 4_800, 2_400),
      dependentExemption: 2_150,
      localTaxNote: true,
    },
    { brackets: same(brackets([0, 0.0275], [26_050])) },
  ),
  OK: bothYears(
    {
      brackets: byStatus([0.0025, 0.0075, 0.0175, 0.0275, 0.0375, 0.0475], {
        single: [1_000, 2_500, 3_750, 4_900, 7_200],
        joint: [2_000, 5_000, 7_500, 9_800, 14_400],
        hoh: [2_000, 5_000, 7_500, 9_800, 14_400],
      }),
      standardDeduction: std(6_350, 12_700, 9_350),
      personalExemption: std(1_000, 2_000, 1_000),
      dependentExemption: 1_000,
    },
    {
      brackets: byStatus([0, 0.025, 0.035, 0.045], { single: [3_750, 4_900, 7_200], joint: [7_500, 9_800, 14_400], hoh: [7_500, 9_800, 14_400] }),
    },
  ),
  OR: bothYears(
    {
      brackets: byStatus(OR_RATES, { single: [4_400, 11_100, 125_000], joint: [8_800, 22_200, 250_000], hoh: [8_800, 22_200, 250_000] }),
      standardDeduction: std(2_835, 5_670, 4_560),
      personalCredit: std(256, 512, 256),
      dependentCredit: 256,
      localTaxNote: true,
    },
    {
      brackets: byStatus(OR_RATES, { single: [4_550, 11_400, 125_000], joint: [9_100, 22_800, 250_000], hoh: [9_100, 22_800, 250_000] }),
      standardDeduction: std(2_910, 5_820, 4_685),
    },
  ),
  PA: bothYears({ brackets: flat(0.0307), standardDeduction: same(0), allowsItemized: false, noCapitalLossOffset: true, localTaxNote: true }),
  RI: bothYears(
    { brackets: same(brackets([0.0375, 0.0475, 0.0599], [79_900, 181_650])), standardDeduction: std(10_900, 21_800, 16_350) },
    { brackets: same(brackets([0.0375, 0.0475, 0.0599], [82_050, 186_450])), standardDeduction: std(11_200, 22_400, 16_800) },
  ),
  SC: bothYears(
    { brackets: same(brackets([0, 0.03, 0.06], [3_560, 17_830])), standardDeduction: 'federal' },
    { brackets: same(brackets([0.0199, 0.0521], [30_000])), standardDeduction: std(15_000, 30_000, 22_500) },
  ),
  UT: bothYears(
    {
      brackets: flat(0.0455),
      standardDeduction: same(0),
      allowsItemized: false,
      deductionCredit: { rate: 0.06, phaseOutRate: 0.013, phaseOutFrom: std(17_844, 35_688, 26_766) },
    },
    { brackets: flat(0.045) },
  ),
  VA: bothYears({
    brackets: same(brackets([0.02, 0.03, 0.05, 0.0575], [3_000, 5_000, 17_000])),
    standardDeduction: std(8_750, 17_500, 8_750),
    personalExemption: std(930, 1_860, 930),
    dependentExemption: 930,
  }),
  VT: bothYears(
    {
      brackets: byStatus(VT_RATES, { single: [49_400, 119_700, 249_700], joint: [82_500, 199_450, 304_000], separate: [41_250, 99_725, 152_000], hoh: [66_100, 170_850, 276_750] }),
      standardDeduction: std(7_650, 15_300, 11_475),
      personalExemption: std(5_300, 10_600, 5_300),
      dependentExemption: 5_300,
    },
    {
      brackets: byStatus(VT_RATES, { single: [50_750, 122_850, 256_300], joint: [84_700, 204_750, 312_050], separate: [42_350, 102_375, 156_025], hoh: [67_900, 175_450, 284_200] }),
      standardDeduction: std(7_850, 15_700, 11_775),
    },
  ),
  WI: bothYears(
    {
      brackets: byStatus(WI_RATES, { single: [14_680, 50_480, 323_290], hoh: [14_680, 50_480, 323_290], joint: [19_580, 67_300, 431_060], separate: [9_790, 33_650, 215_530] }),
      standardDeduction: std(13_530, 25_310, 17_500, 12_020),
      personalExemption: std(700, 1_400, 700),
      dependentExemption: 700,
    },
    {
      brackets: byStatus(WI_RATES, { single: [15_110, 51_950, 332_720], hoh: [15_110, 51_950, 332_720], joint: [20_150, 69_260, 443_630], separate: [10_075, 34_630, 221_815] }),
      standardDeduction: std(13_960, 26_120, 18_060, 12_400),
    },
  ),
  WV: bothYears(
    {
      brackets: byStatus([0.0222, 0.0296, 0.0333, 0.0444, 0.0482], WV_EDGES),
      standardDeduction: same(0),
      allowsItemized: false,
      personalExemption: std(2_000, 4_000, 2_000),
      dependentExemption: 2_000,
    },
    { brackets: byStatus([0.0211, 0.0281, 0.0316, 0.0422, 0.0458], WV_EDGES) },
  ),
};

const FEDERAL = [FEDERAL_2025, FEDERAL_2026];

/** The tables for `year`, or the nearest year Meld has (`year` on the result says which). */
function nearest<T extends { year: number }>(tables: T[], year: number): T {
  return tables.find((t) => t.year === year) ?? (year < tables[0]!.year ? tables[0]! : tables.at(-1)!);
}
export const federalTables = (year: number) => nearest(FEDERAL, year);

/** States without a tax on wages and investment income. */
export const NO_INCOME_TAX_STATES = new Set(['AK', 'FL', 'NV', 'NH', 'SD', 'TN', 'TX', 'WA', 'WY']);

/** Built-in state income tax tables for `state` and `year`, or null for no-tax/unknown states. */
export function stateTables(state: string | null | undefined, year: number): StateYearTable | null {
  if (!state) return null;
  const code = state.trim().toUpperCase();
  if (NO_INCOME_TAX_STATES.has(code)) return null;
  const tables = STATE_TABLES[code];
  return tables ? nearest(tables, year) : null;
}

/** Fast allocation-free state income tax total for retirement projections & Monte Carlo (zero adjustments/dependents). */
export function calculateStateTaxTotal(
  table: StateYearTable,
  fedStd: number,
  status: TableStatus,
  federalAgi: number,
): number {
  const stdDed = table.standardDeduction === 'federal' ? fedStd : table.standardDeduction[status];
  const exemptions = table.personalExemption?.[status] ?? 0;
  const taxable = Math.max(0, federalAgi - stdDed - exemptions);
  const surcharge = table.surcharge ? table.surcharge.rate * Math.max(0, taxable - table.surcharge.from) : 0;

  let credits = 0;
  if (table.personalCredit || table.dependentCredit) {
    if (table.creditPhaseOutFrom) {
      const steps = Math.ceil(
        Math.max(0, federalAgi - table.creditPhaseOutFrom[status]) / (status === 'married_separate' ? 1_250 : 2_500),
      );
      const people = status === 'married_joint' ? 2 : 1;
      credits += Math.max(0, (table.personalCredit?.[status] ?? 0) - 6 * steps * people);
    } else {
      credits += table.personalCredit?.[status] ?? 0;
    }
  }
  if (table.deductionCredit) {
    const baseCredit = table.deductionCredit.rate * fedStd;
    credits += Math.max(
      0,
      baseCredit - table.deductionCredit.phaseOutRate * Math.max(0, federalAgi - table.deductionCredit.phaseOutFrom[status]),
    );
  }

  return Math.max(0, bracketTax(table.brackets[status], taxable) + surcharge - credits);
}

/** Computes state taxable income, tax liability, and top marginal rate from a `StateYearTable`. */
export function calculateStateTax({
  table,
  year,
  status,
  federalAgi,
  hsa = 0,
  capitalLossAddBack = 0,
  itemizedNonSalt = 0,
  dependents = 0,
}: {
  table: StateYearTable;
  year: number;
  status: TableStatus;
  federalAgi: number;
  hsa?: number;
  capitalLossAddBack?: number;
  itemizedNonSalt?: number;
  dependents?: number;
}): {
  taxableIncome: number;
  total: number;
  bracketRate: number;
  bracketRoom: number | null;
  brackets: { rate: number; from: number; upTo: number | null; taxed: number }[];
  hsaAddedBack: number;
  capitalLossAddedBack: number;
  deduction: number;
  credits: number;
  surcharge: { rate: number; from: number } | null;
} {
  const hsaAddedBack = table.hsaTaxable ? hsa : 0;
  const capitalLossAddedBack = table.noCapitalLossOffset ? Math.max(0, capitalLossAddBack) : 0;
  const stateAgi = federalAgi + hsaAddedBack + capitalLossAddedBack;
  const fedStd = federalTables(year).standardDeduction[status];
  const stdDed = table.standardDeduction === 'federal' ? fedStd : table.standardDeduction[status];
  const canItemize = table.allowsItemized ?? stdDed > 0;
  const deduction = canItemize ? Math.max(stdDed, itemizedNonSalt) : stdDed;
  const exemptions = (table.personalExemption?.[status] ?? 0) + dependents * (table.dependentExemption ?? 0);
  const taxable = Math.max(0, stateAgi - deduction - exemptions);
  const surcharge = table.surcharge ? table.surcharge.rate * Math.max(0, taxable - table.surcharge.from) : 0;

  let credits = 0;
  if (table.personalCredit || table.dependentCredit) {
    if (table.creditPhaseOutFrom) {
      const steps = Math.ceil(
        Math.max(0, federalAgi - table.creditPhaseOutFrom[status]) / (status === 'married_separate' ? 1_250 : 2_500),
      );
      const people = status === 'married_joint' ? 2 : 1;
      credits +=
        Math.max(0, (table.personalCredit?.[status] ?? 0) - 6 * steps * people) +
        dependents * Math.max(0, (table.dependentCredit ?? 0) - 6 * steps);
    } else {
      credits += (table.personalCredit?.[status] ?? 0) + dependents * (table.dependentCredit ?? 0);
    }
  }
  if (table.deductionCredit) {
    const baseCredit = table.deductionCredit.rate * Math.max(fedStd, itemizedNonSalt);
    credits += Math.max(
      0,
      baseCredit - table.deductionCredit.phaseOutRate * Math.max(0, stateAgi - table.deductionCredit.phaseOutFrom[status]),
    );
  }

  const tableBrackets = table.brackets[status];
  let from = 0;
  const brackets = tableBrackets.map(({ rate, upTo }) => {
    const taxed = Math.round(Math.max(0, Math.min(taxable, upTo ?? Infinity) - from) * 100) / 100;
    const slice = { rate, from, upTo, taxed };
    from = upTo ?? Infinity;
    return slice;
  });
  const cur = bracketAt(tableBrackets, taxable);
  let nextEdge = cur.upTo;
  if (table.surcharge && taxable < table.surcharge.from) {
    nextEdge = nextEdge === null ? table.surcharge.from : Math.min(nextEdge, table.surcharge.from);
  }
  const bracketRoom = nextEdge === null ? null : Math.round((nextEdge - taxable) * 100) / 100;

  const total = Math.max(0, bracketTax(tableBrackets, taxable) + surcharge - credits);
  const bracketRate =
    cur.rate + (table.surcharge && taxable > table.surcharge.from ? table.surcharge.rate : 0);
  return {
    taxableIncome: taxable,
    total,
    bracketRate,
    bracketRoom,
    brackets,
    hsaAddedBack,
    capitalLossAddedBack,
    deduction: deduction + exemptions,
    credits,
    surcharge: table.surcharge ?? null,
  };
}

/** Tax on `income` through progressive brackets. */
export function bracketTax(table: Brackets, income: number): number {
  let tax = 0;
  let from = 0;
  for (const { rate, upTo } of table) {
    if (income <= from) break;
    tax += (Math.min(income, upTo ?? Infinity) - from) * rate;
    from = upTo ?? Infinity;
  }
  return tax;
}

/** The bracket `income` falls in: its rate, and its lower and upper edges. */
export function bracketAt(table: Brackets, income: number): { rate: number; from: number; upTo: number | null } {
  let from = 0;
  for (const { rate, upTo } of table) {
    if (upTo === null || income < upTo) return { rate, from, upTo };
    from = upTo;
  }
  const last = table.at(-1)!;
  return { rate: last.rate, from, upTo: null };
}

/**
 * Rough after-tax annual take-home pay for one still-working earner during a staggered-retirement
 * bridge year, used to estimate how much of household spending their paycheck covers.
 */
export function estimateAfterTaxIncome(
  grossAnnual: number,
  filingStatus: FilingStatus | null,
  state: string | null,
): number {
  if (grossAnnual <= 0) return 0;
  const fed = federalTables(2026);
  const status = tableStatus(filingStatus ?? 'married_joint');
  const fedTaxable = Math.max(0, grossAnnual - fed.standardDeduction[status]);
  const federalTax = bracketTax(fed.brackets[status], fedTaxable);
  const fica = calculateEmployeeFica(fed, status, grossAnnual);
  const st = state?.trim().toUpperCase();
  let stateTax = 0;
  if (st && !NO_INCOME_TAX_STATES.has(st)) {
    const tbl = stateTables(st, 2026);
    if (tbl) {
      stateTax = calculateStateTax({ table: tbl, year: 2026, status, federalAgi: grossAnnual }).total;
    } else {
      stateTax = 0.05 * fedTaxable;
    }
  }
  return Math.max(0, Math.round(grossAnnual - federalTax - fica - stateTax));
}

/** Preferential 0%/15%/20% capital gains & qualified dividends tax stacked on top of ordinary taxable income. */
export function calculateCapitalGainsTax(
  fed: FederalTables,
  status: TableStatus,
  ordinaryIncome: number,
  preferential: number,
): number {
  const cg = fed.capitalGains[status];
  const atZero = Math.min(preferential, Math.max(0, cg.zeroUpTo - ordinaryIncome));
  const atFifteen = Math.min(preferential - atZero, Math.max(0, cg.fifteenUpTo - Math.max(ordinaryIncome, cg.zeroUpTo)));
  return 0.15 * atFifteen + 0.2 * (preferential - atZero - atFifteen);
}

/** 3.8% Net Investment Income Tax on the lesser of net investment income and MAGI above threshold. */
export function calculateNiit(fed: FederalTables, status: TableStatus, agi: number, investmentIncome: number): number {
  return 0.038 * Math.min(investmentIncome, Math.max(0, agi - fed.niitThreshold[status]));
}

/** Employee payroll FICA: 6.2% Social Security up to wage base, 1.45% Medicare, plus 0.9% Additional Medicare. */
export function calculateEmployeeFica(fed: FederalTables, status: TableStatus, grossWages: number): number {
  return (
    0.062 * Math.min(grossWages, fed.socialSecurityWageBase) +
    0.0145 * grossWages +
    0.009 * Math.max(0, grossWages - fed.additionalMedicareThreshold[status])
  );
}

/** IRS age-50 and age 60-63 catch-up deferral allowance for 401(k)/403(b)/457(b)/TSP. */
export function k401CatchUpForAge(limits: FederalTables['limits'], age: number | null): number {
  if (age === null) return 0;
  if (age >= 60 && age <= 63) return limits.k401CatchUp60to63;
  if (age >= 50) return limits.k401CatchUp;
  return 0;
}
