import { isLiabilityType, netCashValue, ownedBalance, ownedValue, type AccountType, type NetWorthSummary } from '@meld/shared';
import { round2 } from './format';

type BalanceInput = { type: AccountType; currentBalance: number | null; ownershipPercent?: number | null };
type ManualInput = Parameters<typeof ownedValue>[0];

/** Extracts non-null net cash surrender values from insurance policy rows. */
export function insuranceCashValues(policies: readonly Parameters<typeof netCashValue>[0][]): number[] {
  return policies.flatMap((p) => {
    const v = netCashValue(p);
    return v === null ? [] : [v];
  });
}

/**
 * Shared accounts and manual assets count only your ownership share; manual assets count at their
 * depreciated current value. Life insurance counts at its
 * surrender value (already net of policy loans, so loans aren't a liability here).
 * Plaid reports liabilities (credit, loans, mortgages) as positive amounts owed,
 * so they're summed separately and subtracted.
 */
export function computeNetWorth(
  accounts: BalanceInput[],
  manualAssets: ManualInput[],
  insuranceCashValues: number[] = [],
): NetWorthSummary {
  const byType = new Map<NetWorthSummary['byType'][number]['type'], number>();
  let assets = 0;
  let liabilities = 0;

  for (const a of accounts) {
    const balance = ownedBalance(a);
    byType.set(a.type, (byType.get(a.type) ?? 0) + balance);
    if (isLiabilityType(a.type)) liabilities += balance;
    else assets += balance;
  }
  const manualTotal = manualAssets.reduce((sum, m) => sum + ownedValue(m), 0);
  if (manualAssets.length) byType.set('manual', manualTotal);
  assets += manualTotal;
  const insuranceTotal = insuranceCashValues.reduce((sum, v) => sum + v, 0);
  if (insuranceCashValues.length) byType.set('insurance', insuranceTotal);
  assets += insuranceTotal;

  return {
    assets: round2(assets),
    liabilities: round2(liabilities),
    netWorth: round2(assets - liabilities),
    byType: [...byType].map(([type, total]) => ({ type, total: round2(total) })),
  };
}

/** Local calendar date as YYYY-MM-DD. */
export function localDate(d = new Date()): string {
  return d.toLocaleDateString('en-CA');
}
