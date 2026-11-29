import { INVESTMENT_SUBTYPE_OPTIONS } from '@meld/shared';

import { Dropdown } from '@/components/dropdown';

const OPTIONS = INVESTMENT_SUBTYPE_OPTIONS.map((o) => ({
  value: o.value as string,
  label: `${o.label} · ${o.bucketLabel}`,
}));

const HINTS_BY_VALUE = new Map<string, string>(INVESTMENT_SUBTYPE_OPTIONS.map((o) => [o.value.toLowerCase(), o.hint]));

/** Returns a short one-line tax/withdrawal summary for an investment subtype value. */
export function getInvestmentSubtypeHint(value: string | null): string | null {
  if (!value) return null;
  return HINTS_BY_VALUE.get(value.toLowerCase()) ?? null;
}

/** Searchable dropdown for picking or overriding an investment account's plan type. */
export function SubtypePicker({
  value,
  onChange,
  accessibilityLabel = 'Account type',
  defaultOptionLabel,
  openUp,
}: {
  value: string;
  onChange: (value: string) => void;
  accessibilityLabel?: string;
  defaultOptionLabel?: string;
  openUp?: boolean;
}) {
  const options = defaultOptionLabel ? [{ value: '', label: defaultOptionLabel }, ...OPTIONS] : OPTIONS;
  return (
    <Dropdown
      options={options}
      value={value}
      onChange={onChange}
      accessibilityLabel={accessibilityLabel}
      openUp={openUp}
      searchable
      searchPlaceholder="Search plan types (401k, 403b, 457b, Roth…)"
    />
  );
}
