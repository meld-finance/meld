import { z } from 'zod';
import { US_STATE_CODES } from './tax-tables';

export const FilingStatus = z.enum([
  'single',
  'married_joint',
  'married_separate',
  'head_of_household',
  'qualifying_widow',
]);
export type FilingStatus = z.infer<typeof FilingStatus>;

/** A child, by birth year so their age stays current. */
export const Child = z.object({
  /** Stable across edits, so spending changes can follow a child. */
  id: z.string().min(1).max(40),
  name: z.string().trim().max(60).nullable(),
  birthYear: z.number().int().min(1900).max(2100),
});
export type Child = z.infer<typeof Child>;

/** A child's name, or their place in the list. */
export function childName(children: Child[], id: string): string {
  const i = children.findIndex((c) => c.id === id);
  return children[i]?.name || `Child ${i + 1}`;
}

/** A spouse or partner, optional, for staggered retirement and separate Social Security. */
export const Partner = z.object({
  name: z.string().trim().max(60).nullable(),
  birthYear: z.number().int().min(1900).max(2100).nullable(),
  /** Annual W-2 cash pay (salary & bonus, gross; excludes tracked RSU vests and self-employment). */
  annualGrossIncome: z.number().nonnegative().nullable(),
  /** Annual self-employment / 1099 net profit (added on top of W-2 pay). */
  annualSelfEmploymentIncome: z.number().nonnegative().nullable().default(null),
});
export type Partner = z.infer<typeof Partner>;

/** A partner's display name, falling back to "Partner". */
export function partnerName(partner: Pick<Partner, 'name'> | null | undefined): string {
  return partner?.name?.trim() || 'Partner';
}

/** Inputs the AI needs for tax and insurance reasoning. Every field is optional. */
export const UserProfile = z.object({
  displayName: z.string().trim().max(100).nullable(),
  birthYear: z.number().int().min(1900).max(2100).nullable(),
  filingStatus: FilingStatus.nullable(),
  /** Two-letter US state code. */
  state: z
    .string()
    .trim()
    .toUpperCase()
    .refine((v) => US_STATE_CODES.has(v), 'Use a valid two-letter US state code')
    .nullable(),
  dependents: z.number().int().min(0).max(20).nullable(),
  children: z.array(Child).max(20),
  /** Annual W-2 cash pay (salary & bonus, gross; excludes tracked RSU vests and self-employment). */
  annualGrossIncome: z.number().nonnegative().nullable(),
  /** Annual self-employment / 1099 net profit (added on top of W-2 pay). */
  annualSelfEmploymentIncome: z.number().nonnegative().nullable().default(null),
  partner: Partner.nullable().default(null),
  occupation: z.string().trim().max(200).nullable(),
  /** Free-form: 401k match, HSA eligibility, ESPP, etc. */
  employerBenefits: z.string().trim().max(4000).nullable(),
  goals: z.string().trim().max(4000).nullable(),
});
export type UserProfile = z.infer<typeof UserProfile>;

function sumNullable(...values: (number | null | undefined)[]): number | null {
  const present = values.filter((v): v is number => v !== null && v !== undefined);
  return present.length ? present.reduce((sum, v) => sum + v, 0) : null;
}

/** Your combined W-2 + self-employment earned income, or null if neither is entered. */
export function yourEarnedIncome(
  profile: Pick<UserProfile, 'annualGrossIncome'> & { annualSelfEmploymentIncome?: number | null },
): number | null {
  return sumNullable(profile.annualGrossIncome, profile.annualSelfEmploymentIncome);
}

/** Partner's combined W-2 + self-employment earned income, or null if neither is entered. */
export function partnerEarnedIncome(
  partner: (Pick<Partner, 'annualGrossIncome'> & { annualSelfEmploymentIncome?: number | null }) | null | undefined,
): number | null {
  if (!partner) return null;
  return sumNullable(partner.annualGrossIncome, partner.annualSelfEmploymentIncome);
}

/** Combined household W-2 cash pay across you and your partner, or null if neither is entered. */
export function householdW2Income(profile: Pick<UserProfile, 'annualGrossIncome' | 'partner'>): number | null {
  return sumNullable(profile.annualGrossIncome, profile.partner?.annualGrossIncome);
}

/** Combined household self-employment / 1099 profit across you and your partner, or null if neither is entered. */
export function householdSelfEmploymentIncome(profile: {
  annualSelfEmploymentIncome?: number | null;
  partner?: { annualSelfEmploymentIncome?: number | null } | null;
}): number | null {
  return sumNullable(profile.annualSelfEmploymentIncome, profile.partner?.annualSelfEmploymentIncome);
}

/** Combined household earned income (W-2 + self-employment across you and your partner), or null if none is entered. */
export function householdGrossIncome(
  profile: Pick<UserProfile, 'annualGrossIncome'> & {
    annualSelfEmploymentIncome?: number | null;
    partner?: (Pick<Partner, 'annualGrossIncome'> & { annualSelfEmploymentIncome?: number | null }) | null;
  },
): number | null {
  return sumNullable(yourEarnedIncome(profile), partnerEarnedIncome(profile.partner));
}
