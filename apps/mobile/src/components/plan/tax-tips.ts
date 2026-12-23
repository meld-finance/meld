import type { Tip } from '@/components/info-tip';

/** Plain-language hovercard explanations for Plan → Tax inputs. */
export function buildTaxInputTips(year: number, partnerLabel: string | null): Record<string, Tip> {
  const hasPartner = partnerLabel !== null;
  return {
    yourWages: {
      title: 'W-2 cash pay (gross)',
      body: hasPartner
        ? `Your gross W-2 salary, bonuses, and cash payouts for ${year} before pre-tax 401(k), HSA, or medical deductions—leaving out RSU vests.\n\nLeave blank to use your Cash Flow → Income baseline, or enter $0 for a sabbatical. Overriding your pay keeps ${partnerLabel}’s baseline untouched.`
        : `Your gross W-2 salary, bonuses, and cash payouts for ${year} before pre-tax 401(k), HSA, or medical deductions—leaving out RSU vests tracked in Equity.\n\nLeave blank to use your Cash Flow → Income baseline (or auto-estimated paychecks), or enter $0 to override W-2 wages to $0.`,
    },
    partnerWages: {
      title: `${partnerLabel ?? 'Partner'}’s W-2 cash pay (gross)`,
      body: `${partnerLabel ?? 'Your partner'}’s gross W-2 salary, bonuses, and cash payouts for ${year} before pre-tax deductions—leaving out tracked RSU vests.\n\nLeave blank to keep ${partnerLabel ?? 'their'} Cash Flow → Income baseline automatically while overriding your own income.`,
    },
    yourSelfEmployment: {
      title: 'Self-employment profit',
      body: hasPartner
        ? `Your net 1099, freelance, or Schedule C business profit for ${year} after business expenses. Added on top of W-2 pay, never subtracted.\n\nLeave blank to use your Cash Flow → Income baseline without changing ${partnerLabel}’s baseline.`
        : `Your net 1099, freelance, or Schedule C business profit for ${year} after business expenses. Added on top of W-2 pay, never subtracted.\n\nMeld doesn’t auto-apply detected contractor deposits because business expenses aren’t visible in bank transactions.`,
    },
    partnerSelfEmployment: {
      title: `${partnerLabel ?? 'Partner'}’s self-employment profit`,
      body: `${partnerLabel ?? 'Your partner'}’s net 1099 or Schedule C business profit for ${year} after business expenses.\n\nLeave blank to fall back to ${partnerLabel ?? 'their'} Cash Flow → Income baseline.`,
    },
    additionalRsu: {
      title: 'Other vested RSUs (not in Equity)',
      body: `Add ${year} W-2 Box 1 RSU vest income that isn’t tracked under Accounts → Investments → Equity—for example, shares that vested at a former employer before you left.\n\nDon’t include vests already tracked in Equity or already folded into W-2 cash pay above. Include any tax withheld on these vests under Taxes paid below.`,
    },
    otherIncome: {
      title: 'Other taxable income',
      body: `Ordinary taxable income for ${year} that isn’t in W-2 wages or synced accounts—such as traditional IRA withdrawals, Roth conversions, or net rental profit.`,
    },
    pretax401k: {
      title: 'Pre-tax 401(k) / 403(b)',
      body: `Total employee pre-tax 401(k), 403(b), or TSP deferrals for ${year} (both spouses combined).\n\nExclude employer match, Roth 401(k), and after-tax / mega backdoor 401(k) contributions. Entering your paystub total here is helpful if synced 401(k) deposits lump match or after-tax money together.`,
    },
    pretaxBenefits: {
      title: 'Pre-tax benefits (Section 125)',
      body: `Annual pre-tax payroll deductions for ${year} such as medical, dental, and vision premiums, healthcare or dependent-care FSA, and commuter benefits (often marked with * on paystubs).\n\nExcluded from both federal/state taxable wages and Medicare wages.`,
    },
    hsaContributions: {
      title: 'HSA contributions',
      body: `Total ${year} HSA contributions from payroll deductions, employer seed money, and direct contributions combined.\n\nFederally deductible; California and New Jersey add HSA contributions back to state taxable income.`,
    },
    withholdingMode: {
      title: 'Withholding basis',
      body: `Choose how Meld turns the withholding you enter into a full-year projection:\n\n• YTD pace projects steady withholding to Dec 31 based on the share of ${year} elapsed (separating lumpy Equity RSU vests).\n• Full-year / final uses the exact dollar amount you enter without annualizing—best if you left a job mid-year, had uneven bonuses, or are entering final W-2 totals.`,
    },
    federalWithheld: {
      title: 'Federal income tax withheld',
      body: `Federal income tax withheld from paychecks and RSU vests for ${year} (Box 2 on W-2, both spouses combined).\n\nDo not include Social Security or Medicare (FICA) payroll taxes.`,
    },
    stateWithheld: {
      title: 'State income tax withheld',
      body: `State income tax withheld from paychecks and RSU vests for ${year} (Box 17 on W-2, both spouses combined).\n\nDo not include state disability or paid family leave payroll taxes (such as CA SDI/VPDI).`,
    },
    estimatedPayments: {
      title: 'Estimated tax payments',
      body: `Direct quarterly estimated tax payments (Form 1040-ES or state equivalents) already made for ${year}. Counted at face value and never annualized.`,
    },
    propertyTax: {
      title: 'Property tax',
      body: `Annual real estate property taxes paid in ${year}. Combined with estimated state income tax up to the federal SALT cap when checking whether itemizing beats the standard deduction.`,
    },
    otherItemized: {
      title: 'Other itemized deductions',
      body: `Mortgage interest, charitable gifts, and other non-SALT itemized deductions for ${year}. Meld automatically takes whichever is larger: your itemized total or the standard deduction.`,
    },
    stateFlatRate: {
      title: 'Custom state & local rate (%)',
      body: `Optional effective combined rate on federal AGI that replaces Meld’s built-in state brackets.\n\nUseful if you owe city, county, or municipal income taxes (such as NYC, Maryland counties, or PA/OH/IN locals). Leave blank to use built-in state tables.`,
    },
  };
}
