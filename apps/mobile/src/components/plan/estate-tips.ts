import type { EstateTarget } from '@meld/shared';

import type { Tip } from '@/components/info-tip';

const NO_DETECT_NOTE =
  'Meld can’t detect beneficiaries or title details from connected institutions or deeds—confirm what’s actually on file and record it here.';

const TRUST_GUIDANCE =
  'Do you need a trust? Not everyone does: POD/TOD designations and joint survivorship are free and skip probate on their own. A revocable living trust is most worthwhile if you own real estate, have minor children, want someone to manage things if you’re incapacitated, have a blended family, or want staggered inheritances.';

/** Plain-English explanations behind the ⓘ hovercards on Estate rows and headers. */
export const ESTATE_TIPS = {
  probateAndOptions: {
    title: 'Probate & transfer options',
    body: `Probate is the court-supervised process that validates a will, pays debts, and transfers assets that don’t already have a beneficiary or survivorship title. It is public record, can tie up assets for 6–18+ months, and adds court and legal fees.\n\nWays to pass assets outside probate: a beneficiary form (retirement, HSA, life insurance), POD/TOD (bank and brokerage accounts), joint title with survivorship, a transfer-on-death deed (for real estate in many states), or a revocable living trust.\n\n${TRUST_GUIDANCE}\n\n${NO_DETECT_NOTE}`,
  },
  retirementMissing: {
    title: 'Retirement beneficiaries & probate',
    body: `A 401(k) or IRA passes by the beneficiary form on file with the plan, not your will.\n\nWithout one, it usually goes to your estate through probate—which adds public court delays and fees, and often forces heirs to empty the account faster (such as a 5-year payout instead of a 10-year window or spousal rollover).\n\n${NO_DETECT_NOTE}`,
  },
  hsaMissing: {
    title: 'How an HSA is inherited & taxed',
    body: `Who you name as HSA beneficiary changes both probate and taxes:\n\n• Spouse named: the HSA becomes their own HSA, tax-free, with no probate.\n• Non-spouse named: it skips probate, stops being an HSA, and the full balance is taxed as ordinary income to them that year (less any of your medical bills they pay within 1 year).\n• Estate named or no beneficiary: it goes through probate AND the balance is taxed as income on your final tax return. (If unmarried, naming a charity also avoids that income tax.)\n\n${NO_DETECT_NOTE}`,
  },
  lifeMissing: {
    title: 'Life insurance beneficiaries',
    body: `With a named beneficiary, the death benefit usually pays out directly in weeks, tax-free and outside probate.\n\nWithout one, it goes to your estate—entering public probate, facing delays and estate fees, and potentially exposing the payout to estate creditors.\n\n${NO_DETECT_NOTE}`,
  },
  educationProbate: {
    title: '529 successor owners',
    body: `A 529 names both a student beneficiary and an account owner. If the owner dies without a successor owner on file, ownership can get stuck in probate before anyone can manage or withdraw funds.\n\nConfirm or name a successor owner with the 529 plan, then record it here.`,
  },
  bankProbate: {
    title: 'POD, joint ownership, or trust?',
    body: `A bank account held solely in your name goes through probate (court supervision, public record, 6–18+ months delay, and fees) unless set up to pass directly.\n\nValid options:\n• Payable on death (POD): a free form at your bank naming who gets the balance on death—they have zero access while you’re alive.\n• Joint with survivorship: co-owner automatically inherits (note they have access now).\n• Revocable trust or By will: mark “By will” if probate is your plan.\n\n${TRUST_GUIDANCE}\n\n${NO_DETECT_NOTE}`,
  },
  taxableProbate: {
    title: 'TOD, joint ownership, or trust?',
    body: `A brokerage account held solely in your name goes through probate (public court process, delays, and fees) unless set up to pass directly.\n\nValid options:\n• Transfer on death (TOD): a free form at your brokerage transferring investments directly in kind—usually with a step-up in cost basis—without giving beneficiaries access now.\n• Joint with survivorship: co-owner automatically inherits.\n• Revocable trust or By will: mark “By will” if probate is your plan.\n\n${TRUST_GUIDANCE}\n\n${NO_DETECT_NOTE}`,
  },
  propertyProbate: {
    title: 'How real estate passes (by deed)',
    body: `Real estate doesn’t use a bank beneficiary form—it passes by how the recorded deed is titled:\n\n• Joint with survivorship (or tenancy by the entirety for spouses in some states): passes automatically to the surviving owner without probate.\n• Revocable living trust: a deed transferring the home into your trust skips probate and covers what happens after both owners pass.\n• Transfer-on-death (TOD) deed: allowed in most US states to pass property outside probate upon death.\n• By will: goes through probate where the property sits.\n\nMeld can’t read your deed—check how it’s recorded and log it here.`,
  },
  otherProbate: {
    title: 'Probate & ownership options',
    body: `Assets solely in your name with no survivorship title or transfer-on-death designation go through probate—a public court process that adds time and fees.\n\nCheck whether this asset is titled jointly with survivorship, held in a trust, or covered by a TOD/beneficiary form, or mark “By will” if probate is your plan.`,
  },
  trustFundingAccount: {
    title: 'Funding your revocable trust',
    body: `Signing a trust isn’t enough on its own—an account left outside it still goes through probate under your pour-over will.\n\nAsk your estate attorney whether to retitle the account to your trust or name the trust as its POD/TOD beneficiary (or confirm it’s joint with survivorship, if that fits your plan). Meld can’t detect trust titling from bank links.`,
  },
  trustFundingProperty: {
    title: 'Deeding property to your trust',
    body: `Real estate stays outside your revocable trust until a new deed transferring title to the trust is signed and recorded with the county—otherwise it goes through probate (unless held jointly with survivorship).\n\nCheck your recorded deed and confirm with your attorney before making changes, then record it here.`,
  },
  noContingent: {
    title: 'Contingent (backup) beneficiaries',
    body: `A contingent beneficiary inherits if your primary beneficiary dies before or at the same time as you.\n\nWithout a backup, the account falls back to your estate and probate—and for retirement accounts or HSAs, can trigger faster forced withdrawals or immediate income tax.`,
  },
  staleReview: {
    title: 'Why re-check beneficiaries',
    body: `Beneficiary forms override your will, even if your will is newer. Marriages, divorces, births, deaths, or firm mergers are common reasons records drift from your wishes.\n\nLog in to the institution (or check your deed) and update the review date here once confirmed.`,
  },
  shares: {
    title: 'Beneficiary shares must total 100%',
    body: `Primary beneficiaries as a group—and contingent beneficiaries as a separate group—each need to add up to 100% so there is no ambiguity over the split.`,
  },
  estateNamed: {
    title: 'Naming your estate as beneficiary',
    body: `Listing “my estate” sends the account into probate instead of directly to heirs, losing the speed and privacy of a named beneficiary—and for retirement accounts or HSAs, often causing worse tax timing.\n\nName people or your trust directly unless your attorney specifically advised otherwise.`,
  },
  minorBeneficiary: {
    title: 'Naming a minor child directly',
    body: `Financial institutions won’t hand money directly to someone under 18 (or 21 in some states). Without a trust or UTMA custodian named, a court typically appoints a conservator to manage the funds until adulthood—adding cost and ongoing court oversight.\n\nAsk an attorney about naming your trust or an UTMA custodian instead.`,
  },
} satisfies Record<string, Tip>;

/** Picks the contextual hovercard matching a target's current `todo`, or null when none applies. */
export function estateTodoTip(target: EstateTarget, hasTrust: boolean): Tip | null {
  if (!target.todo) return null;
  if (target.todo.includes('add up to')) return ESTATE_TIPS.shares;
  if (target.todo.includes('Your estate is named')) return ESTATE_TIPS.estateNamed;
  if (target.todo.includes('is a minor')) return ESTATE_TIPS.minorBeneficiary;

  if (target.status === 'missing') {
    if (target.category === 'retirement') return ESTATE_TIPS.retirementMissing;
    if (target.category === 'hsa') return ESTATE_TIPS.hsaMissing;
    if (target.category === 'life') return ESTATE_TIPS.lifeMissing;
    return ESTATE_TIPS.probateAndOptions;
  }

  if (target.status === 'review') {
    if (target.category === 'education') return ESTATE_TIPS.educationProbate;
    if (hasTrust) {
      return target.category === 'property' ? ESTATE_TIPS.trustFundingProperty : ESTATE_TIPS.trustFundingAccount;
    }
    if (target.category === 'property') return ESTATE_TIPS.propertyProbate;
    if (target.category === 'bank') return ESTATE_TIPS.bankProbate;
    if (target.category === 'taxable') return ESTATE_TIPS.taxableProbate;
    return ESTATE_TIPS.otherProbate;
  }

  if (target.todo.startsWith('No contingent')) return ESTATE_TIPS.noContingent;
  if (target.todo.startsWith('Last checked')) return ESTATE_TIPS.staleReview;
  return ESTATE_TIPS.probateAndOptions;
}
