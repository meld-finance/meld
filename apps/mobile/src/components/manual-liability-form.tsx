import {
  calculateMonthlyPayment,
  computeAssetEquity,
  deriveMaturityDate,
  ownedValue,
  principalAndInterestPayment,
  type Account,
  type AccountDetail,
  type InterestRateType,
  type LiabilityDetails,
  type ManualLoanType,
} from '@meld/shared';
import { useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, Switch, TextInput, View, type TextInputProps } from 'react-native';

import { Button } from '@/components/button';
import { Chip } from '@/components/chip';
import { Dropdown } from '@/components/dropdown';
import { formStyles, parseAmount, parseDate, Row } from '@/components/form-fields';
import { Icon } from '@/components/icon';
import { WithTip, type Tip } from '@/components/info-tip';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { confirm } from '@/lib/confirm';
import { formatCurrency, formatWholeCurrency, today } from '@/lib/format';
import {
  useCreateManualLiability,
  useDeleteManualLiability,
  useManualAssets,
  useUpdateManualLiability,
} from '@/lib/queries';

type LoanTypeCopy = {
  showEscrow: boolean;
  showLinkedAsset: boolean;
  preferredAssetKind: 'home' | 'vehicle' | null;
  defaultRateType: InterestRateType;
  paymentLabel: string;
  paymentPlaceholder: string;
  namePlaceholder: string;
  lenderPlaceholder: string;
  balancePlaceholder: string;
  ratePlaceholder: string;
  termPlaceholder: string;
  origPrincipalPlaceholder: string;
  linkedAssetLabel: string;
  notesPlaceholder: string;
  tips: Record<
    | 'loanType'
    | 'name'
    | 'lender'
    | 'currentBalance'
    | 'balanceAsOf'
    | 'interestRate'
    | 'rateType'
    | 'payment'
    | 'monthlyEscrow'
    | 'originationDate'
    | 'termYears'
    | 'maturityDate'
    | 'originationPrincipal'
    | 'nextPaymentDueDate'
    | 'linkedAsset'
    | 'autoAmortize'
    | 'balanceReminder'
    | 'mask'
    | 'ownershipPercent'
    | 'notes',
    Tip
  >;
};

function getLoanCopy(loanType: ManualLoanType): LoanTypeCopy {
  const isMortgage = loanType === 'mortgage';
  const isHeloc = loanType === 'heloc';
  const isAuto = loanType === 'auto';
  const isStudent = loanType === 'student';
  const isPersonal = loanType === 'personal';

  const paymentLabel = isMortgage ? 'Monthly payment (P&I)' : 'Monthly payment';

  const namePlaceholder = isMortgage
    ? 'e.g. Primary mortgage'
    : isHeloc
      ? 'e.g. Home equity line'
      : isAuto
        ? 'e.g. 2023 RAV4 auto loan'
        : isStudent
          ? 'e.g. Federal student loans'
          : isPersonal
            ? 'e.g. Personal loan'
            : 'e.g. Family loan';

  const lenderPlaceholder = isMortgage
    ? 'e.g. Mr. Cooper, PennyMac'
    : isHeloc
      ? 'e.g. Chase, Third Federal'
      : isAuto
        ? 'e.g. Toyota Financial, local CU'
        : isStudent
          ? 'e.g. MOHELA, Nelnet, Aidvantage'
          : isPersonal
            ? 'e.g. SoFi, LightStream, Marcus'
            : 'e.g. Lender or servicer';

  const balancePlaceholder = isMortgage
    ? 'e.g. 420000'
    : isHeloc
      ? 'e.g. 45000'
      : isAuto
        ? 'e.g. 22000'
        : isStudent
          ? 'e.g. 35000'
          : 'e.g. 12000';

  const ratePlaceholder = isMortgage
    ? 'e.g. 6.25'
    : isHeloc
      ? 'e.g. 8.25'
      : isAuto
        ? 'e.g. 5.49'
        : isStudent
          ? 'e.g. 5.5'
          : isPersonal
            ? 'e.g. 9.5'
            : 'e.g. 6.0';

  const termPlaceholder = isMortgage
    ? 'e.g. 30'
    : isHeloc
      ? 'e.g. 10'
      : isAuto
        ? 'e.g. 5'
        : isStudent
          ? 'e.g. 10'
          : isPersonal
            ? 'e.g. 3'
            : 'e.g. 5';

  const origPrincipalPlaceholder = isMortgage
    ? 'e.g. 500000'
    : isHeloc
      ? 'e.g. 100000'
      : isAuto
        ? 'e.g. 32000'
        : isStudent
          ? 'e.g. 45000'
          : 'e.g. 20000';

  const linkedAssetLabel =
    isMortgage || isHeloc
      ? 'Linked home / property'
      : isAuto
        ? 'Linked vehicle'
        : 'Linked property or asset';

  const notesPlaceholder = isMortgage
    ? 'Servicer portal, PMI drop-off balance, refi target…'
    : isHeloc
      ? 'Draw period end date, rate floor/cap, servicer portal…'
      : isAuto
        ? 'Lienholder info, GAP coverage, payoff notes…'
        : isStudent
          ? 'Loan group, IDR or forgiveness plan notes…'
          : 'Prepayment terms, lender portal, payoff notes…';

  return {
    showEscrow: isMortgage,
    showLinkedAsset: isMortgage || isHeloc || isAuto || loanType === 'other',
    preferredAssetKind: isMortgage || isHeloc ? 'home' : isAuto ? 'vehicle' : null,
    defaultRateType: isHeloc ? 'variable' : 'fixed',
    paymentLabel,
    paymentPlaceholder: isMortgage ? 'Principal + interest' : 'Scheduled monthly amount',
    namePlaceholder,
    lenderPlaceholder,
    balancePlaceholder,
    ratePlaceholder,
    termPlaceholder,
    origPrincipalPlaceholder,
    linkedAssetLabel,
    notesPlaceholder,
    tips: {
      loanType: {
        title: 'Loan type',
        body: isMortgage
          ? 'Mortgages reduce net worth, link to your home for equity & LTV, appear under Plan → Retirement → Properties, and are listed under Debts in your estate packet.'
          : isHeloc
            ? 'HELOCs are tracked as home-equity lines of credit. Link yours to your home to see combined equity and LTV alongside your primary mortgage.'
            : isAuto
              ? 'Auto loans reduce net worth, can link to a vehicle under Property & other to show vehicle equity, and appear under Debts in your estate packet.'
              : isStudent
                ? 'Student loans reduce net worth, calculate payoff timelines from your APR and payment, and appear under Debts in your estate packet.'
                : 'Tracked under Loans & mortgages, included in net worth, payoff estimates, autopay coverage checks, and Debts in your estate packet.',
      },
      name: {
        title: 'Loan name',
        body: `A nickname shown across Accounts, Net Worth, Estate, and linked checking transactions — for example, “${namePlaceholder.replace(/^e\.g\.\s*/, '')}”.`,
      },
      lender: {
        title: 'Lender or servicer',
        body: `The company you send payments to (${lenderPlaceholder.replace(/^e\.g\.\s*/, 'such as ')}). Also helps Meld spot matching payments coming out of your checking account.`,
      },
      currentBalance: {
        title: 'Current principal balance',
        body: isHeloc
          ? 'The current amount drawn and owed on the line today from your latest statement (not your total credit limit). Subtracted from your net worth and linked home equity.'
          : isMortgage
            ? 'The unpaid mortgage principal left today from your latest statement, excluding future interest. Subtracted from your net worth and your linked home’s equity.'
            : isAuto
              ? 'The unpaid loan payoff principal left today from your latest statement, excluding future interest. Subtracted from your net worth and any linked vehicle’s equity.'
              : 'The unpaid loan principal left today from your latest statement, excluding future interest. Subtracted from your net worth.',
      },
      balanceAsOf: {
        title: 'Balance as of',
        body: 'The date your entered principal balance was accurate (for example, your latest statement date). Monthly auto-amortization and balance update reminders count forward from this date.',
      },
      interestRate: {
        title: 'Interest rate (APR)',
        body: isMortgage
          ? 'Your annual percentage rate — enter 6.25 for 6.25% APR. Used to split payments between interest and principal, estimate payoff dates, and project remaining mortgage debt in Retirement.'
          : isHeloc
            ? 'Your current annual percentage rate — enter 8.25 for 8.25% APR. Most HELOCs have variable rates; update this whenever your rate changes so payoff estimates stay accurate.'
            : 'Your annual percentage rate. Used to estimate how much of each monthly payment goes toward interest vs. principal and when the loan will be paid off.',
      },
      rateType: {
        title: 'Fixed vs. variable rate',
        body: isHeloc
          ? 'Most HELOCs have a variable rate tied to the prime rate, though some lenders let you lock a fixed rate on a draw. Update the APR whenever a variable rate adjusts.'
          : 'Fixed rates stay the same for the life of the loan. Variable rates can adjust over time — update the APR here whenever your rate resets.',
      },
      payment: {
        title: paymentLabel,
        body: isMortgage
          ? 'The principal-and-interest portion of your monthly mortgage payment — excluding property taxes and homeowner’s insurance (escrow).\n\nMeld uses P&I for payoff timelines, monthly auto-amortization, and Retirement projections so escrow doesn’t make your mortgage look like it pays off faster than it does.'
          : isHeloc
            ? 'The amount you typically pay toward this HELOC each month. Used to estimate your payoff timeline and track autopay coverage. If your payment only covers interest, Meld will note that the balance won’t go down.'
            : 'Your regular monthly loan payment. Used to estimate your payoff date and total remaining interest, run monthly auto-amortization, and match outgoing checking payments.',
      },
      monthlyEscrow: {
        title: 'Monthly escrow',
        body: 'Optional monthly amount your mortgage servicer collects for property taxes and homeowner’s insurance. Added to P&I for your total monthly cash payment and checking-account matching, but excluded from principal paydown.',
      },
      originationDate: {
        title: 'Origination date',
        body: 'The date the loan closed or started. Paired with the loan term, Meld calculates your scheduled maturity (payoff) date automatically.',
      },
      termYears: {
        title: 'Loan term (years)',
        body: isMortgage
          ? 'Original length of the mortgage (typically 30 or 15 years). Used to suggest standard monthly P&I and derive your maturity date.'
          : isHeloc
            ? 'Optional repayment period in years (for example, 10 or 20 years). Used to derive a scheduled maturity date if you enter an origination date.'
            : isAuto
              ? 'Original length of the auto loan in years (for example, 5 years for 60 months, or 6 for 72 months). Used to suggest monthly payments and derive your payoff date.'
              : 'Original length of the loan in years. Used to suggest standard monthly payments and derive your scheduled maturity date.',
      },
      maturityDate: {
        title: 'Maturity date',
        body: 'The scheduled final payoff date of the loan. Filled in automatically if you provide an origination date and term, or type the date directly from your statement.',
      },
      originationPrincipal: {
        title: 'Original principal',
        body: isHeloc
          ? 'Optional original draw amount or initial balance when you opened the line.'
          : 'The original amount borrowed when the loan began. Optional — helps verify the standard monthly payment and track how far you’ve paid the loan down.',
      },
      nextPaymentDueDate: {
        title: 'Next payment due',
        body: 'Your upcoming monthly due date. Surfaces this loan in Home → Coming up and lets Cash Flow → Recurring check whether your checking account covers autopay.',
      },
      linkedAsset: {
        title: linkedAssetLabel,
        body: isMortgage
          ? 'Connects this mortgage to a home you added under Property & other.\n\nMeld automatically calculates your home equity ($ and %) and loan-to-value (LTV) across all loans tied to that home, and pre-selects this mortgage in Plan → Retirement → Properties.'
          : isHeloc
            ? 'Connects this HELOC to a home you added under Property & other. Meld combines this balance with your primary mortgage to show total home equity and combined LTV.'
            : isAuto
              ? 'Connects this auto loan to a vehicle you added under Property & other so Meld shows your vehicle equity (estimated value minus loan balance).'
              : 'Optional link to a manual asset under Property & other to show equity against that asset.',
      },
      autoAmortize: {
        title: 'Auto-amortize monthly',
        body: isHeloc
          ? 'Each month after your last confirmed date, Meld estimates interest from your APR and subtracts the rest of your monthly payment from the balance.\n\nIf you make variable draws or interest-only payments on your HELOC, leave this off and use a balance reminder instead.'
          : isMortgage
            ? 'Each month after your last confirmed date, Meld calculates that month’s interest from your APR and subtracts the remaining P&I payment from your principal balance (excluding escrow).\n\nIf you link a checking payment for that month, Meld skips auto-amortizing that cycle so principal isn’t reduced twice. You can override the balance anytime.'
            : 'Each month after your last confirmed date, Meld calculates that month’s interest from your APR and subtracts the remaining monthly payment from your principal balance.\n\nIf you link a checking payment for that month, Meld skips auto-amortizing that cycle so principal isn’t reduced twice. You can override the balance anytime.',
      },
      balanceReminder: {
        title: 'Balance update reminder',
        body: 'Raises a gentle in-app alert if you haven’t confirmed or updated the balance within your chosen interval (monthly or quarterly). Clears automatically once you confirm or update the balance.',
      },
      mask: {
        title: 'Last 4 digits',
        body: 'Optional last 4 digits of your loan number to tell accounts apart. To store the full loan number (encrypted) for your family packet, add it from this loan’s Family packet section after saving.',
      },
      ownershipPercent: {
        title: 'Your ownership %',
        body: isMortgage
          ? 'For a joint mortgage (such as 50/50 with a co-owner), enter your share. Net worth, home equity, retirement, and estate totals count only your share.'
          : isHeloc || isAuto
            ? 'For a joint loan, enter your share (e.g. 50). Net worth, linked asset equity, and estate totals count only your share.'
            : 'For a joint or co-signed loan, enter your share (e.g. 50). Net worth and estate totals count only your share.',
      },
      notes: {
        title: 'Notes',
        body: `Private notes stored locally on this loan — handy for ${notesPlaceholder.charAt(0).toLowerCase()}${notesPlaceholder.slice(1).replace(/…$/, '')}.`,
      },
    },
  };
}

const LOAN_TYPES: { type: ManualLoanType; label: string }[] = [
  { type: 'mortgage', label: 'Mortgage' },
  { type: 'auto', label: 'Auto' },
  { type: 'student', label: 'Student' },
  { type: 'personal', label: 'Personal' },
  { type: 'heloc', label: 'HELOC' },
  { type: 'other', label: 'Other' },
];

const RATE_TYPES: { value: InterestRateType; label: string }[] = [
  { value: 'fixed', label: 'Fixed' },
  { value: 'variable', label: 'Variable' },
];

const REMINDER_OPTIONS: { days: number | null; label: string }[] = [
  { days: null, label: 'Off' },
  { days: 30, label: 'Monthly' },
  { days: 90, label: 'Quarterly' },
];

const NO_ASSET = '__none__';

const str = (n: number | null | undefined) => (n === null || n === undefined ? '' : String(n));

function initialLoanType(account?: Account, liability?: LiabilityDetails | null): ManualLoanType {
  if (!account && !liability) return 'mortgage';
  if (liability?.loanType) return liability.loanType;
  if (account?.type === 'mortgage' || liability?.kind === 'mortgage') return 'mortgage';
  if (liability?.kind === 'student' || account?.subtype === 'student') return 'student';
  if (liability?.kind === 'line_of_credit' || account?.subtype === 'heloc') return 'heloc';
  if (account?.subtype === 'auto') return 'auto';
  if (account?.subtype === 'personal') return 'personal';
  return 'other';
}

function hasExtraDetails(account?: Account, liability?: LiabilityDetails | null): boolean {
  if (!account && !liability) return false;
  return Boolean(
    liability?.originationDate ||
      liability?.termMonths ||
      liability?.maturityDate ||
      liability?.originationPrincipal ||
      liability?.nextPaymentDueDate ||
      account?.mask ||
      account?.ownershipPercent != null ||
      liability?.notes,
  );
}

/** High-contrast field wrapper for modal and card forms. */
function LoanField({
  label,
  tip,
  invalid,
  needed,
  flex,
  children,
}: {
  label: string;
  tip?: Tip;
  invalid?: boolean;
  needed?: boolean;
  flex?: boolean;
  children: ReactNode;
}) {
  const color = invalid ? 'negative' : needed ? 'warning' : 'textProse';
  return (
    <View style={[styles.field, flex && styles.flex]}>
      <WithTip tip={tip}>
        <ThemedText type="small" themeColor={color} style={styles.fieldLabel}>
          {label}
          {invalid ? ' · check this' : needed ? ' · needed' : ''}
        </ThemedText>
      </WithTip>
      {children}
    </View>
  );
}

/** Bordered text input so fields stand out cleanly in both light and dark themes. */
function LoanInput({ style, invalid, needed, ...props }: TextInputProps & { invalid?: boolean; needed?: boolean }) {
  const theme = useTheme();
  const borderColor = invalid ? theme.negative : needed ? theme.warning : theme.border;
  return (
    <TextInput
      placeholderTextColor={theme.textSecondary}
      style={[
        styles.input,
        props.multiline && styles.multiline,
        {
          color: theme.text,
          backgroundColor: theme.background,
          borderColor,
        },
        style,
      ]}
      {...props}
    />
  );
}

/** Creates or edits a manually tracked loan or mortgage (when a servicer can't be linked through Plaid). */
export function ManualLiabilityForm({
  account,
  liability,
  onDone,
  onDeleted,
}: {
  account?: Account;
  liability?: LiabilityDetails | null;
  onDone: (saved?: AccountDetail) => void;
  onDeleted?: () => void;
}) {
  const theme = useTheme();
  const create = useCreateManualLiability();
  const update = useUpdateManualLiability();
  const remove = useDeleteManualLiability();
  const assetsQuery = useManualAssets();

  const editing = Boolean(account);
  const initialPi = principalAndInterestPayment(liability);

  const [loanType, setLoanType] = useState<ManualLoanType>(() => initialLoanType(account, liability));
  const [name, setName] = useState(account?.name ?? '');
  const [lender, setLender] = useState(account?.institutionName ?? '');
  const [mask, setMask] = useState(account?.mask ?? '');
  const [balance, setBalance] = useState(str(account?.currentBalance));
  const [balanceAsOf, setBalanceAsOf] = useState(liability?.balanceAsOf ?? today());
  const [rate, setRate] = useState(str(liability?.interestRatePct));
  const [rateType, setRateType] = useState<InterestRateType | null>(
    liability?.interestRateType ?? getLoanCopy(initialLoanType(account, liability)).defaultRateType,
  );
  const [rateTypeTouched, setRateTypeTouched] = useState(Boolean(editing));
  const [piText, setPiText] = useState(str(initialPi));
  const [escrowText, setEscrowText] = useState(str(liability?.monthlyEscrow));
  const [originationDate, setOriginationDate] = useState(liability?.originationDate ?? '');
  const [termYears, setTermYears] = useState(
    liability?.termMonths ? String(Math.round((liability.termMonths / 12) * 100) / 100) : '',
  );
  const [maturityDate, setMaturityDate] = useState(liability?.maturityDate ?? '');
  const [originationPrincipal, setOriginationPrincipal] = useState(str(liability?.originationPrincipal));
  const [nextDueDate, setNextDueDate] = useState(liability?.nextPaymentDueDate ?? '');
  const [linkedAssetId, setLinkedAssetId] = useState<string | null>(liability?.linkedManualAssetId ?? null);
  const [share, setShare] = useState(account?.ownershipPercent != null ? String(account.ownershipPercent) : '');
  const [autoAmortize, setAutoAmortize] = useState(liability?.autoAmortize ?? false);
  const [reminderDays, setReminderDays] = useState<number | null>(
    editing ? (liability?.balanceUpdateReminderDays ?? null) : 30,
  );
  const [notes, setNotes] = useState(liability?.notes ?? '');
  const [showMore, setShowMore] = useState(() => hasExtraDetails(account, liability));

  const copy = getLoanCopy(loanType);
  const showEscrow = copy.showEscrow || Boolean(editing && liability?.monthlyEscrow && liability.monthlyEscrow > 0);

  const parsedBalance = parseAmount(balance);
  const parsedBalanceAsOf = parseDate(balanceAsOf);
  const parsedRate = parseAmount(rate);
  const parsedPi = parseAmount(piText);
  const parsedEscrow = parseAmount(escrowText);
  const parsedOrigDate = parseDate(originationDate);
  const parsedTermYears = parseAmount(termYears);
  const parsedMaturityDate = parseDate(maturityDate);
  const parsedOrigPrincipal = parseAmount(originationPrincipal);
  const parsedNextDue = parseDate(nextDueDate);
  const parsedShare = parseAmount(share);

  const termMonths =
    parsedTermYears !== null && parsedTermYears !== undefined && parsedTermYears > 0
      ? Math.round(parsedTermYears * 12)
      : null;

  const canAutoAmortize =
    parsedRate !== null && parsedRate !== undefined && parsedPi !== null && parsedPi !== undefined && parsedPi > 0;

  const bad = {
    name: name.trim().length === 0,
    balance: parsedBalance === null || parsedBalance === undefined,
    balanceAsOf: parsedBalanceAsOf === undefined,
    rate: parsedRate === undefined || (parsedRate !== null && parsedRate > 100),
    pi: parsedPi === undefined || (parsedPi !== null && parsedPi <= 0),
    escrow: showEscrow && parsedEscrow === undefined,
    origDate: parsedOrigDate === undefined,
    termYears:
      parsedTermYears === undefined ||
      (parsedTermYears !== null && (parsedTermYears <= 0 || Math.round(parsedTermYears * 12) > 600)),
    maturityDate: parsedMaturityDate === undefined,
    origPrincipal: parsedOrigPrincipal === undefined || (parsedOrigPrincipal !== null && parsedOrigPrincipal <= 0),
    nextDue: parsedNextDue === undefined,
    share: parsedShare === undefined || (parsedShare !== null && (parsedShare <= 0 || parsedShare > 100)),
    autoAmortize: autoAmortize && !canAutoAmortize,
  };

  const hasMoreErrors =
    bad.balanceAsOf || bad.origDate || bad.termYears || bad.maturityDate || bad.origPrincipal || bad.nextDue || bad.share;
  const moreOpen = showMore || hasMoreErrors;
  const valid = !Object.values(bad).some(Boolean);
  const derivedMaturity = deriveMaturityDate(parsedOrigDate ?? null, termMonths, parsedMaturityDate ?? null);

  const basePrincipal = parsedOrigPrincipal && parsedOrigPrincipal > 0 ? parsedOrigPrincipal : parsedBalance;
  const suggestedPi =
    basePrincipal && basePrincipal > 0 && parsedRate !== null && parsedRate !== undefined && termMonths
      ? calculateMonthlyPayment(basePrincipal, parsedRate, termMonths)
      : null;

  const effectiveEscrow = showEscrow ? parsedEscrow : null;
  const totalMonthly =
    showEscrow && parsedPi !== null && parsedPi !== undefined && effectiveEscrow !== null && effectiveEscrow !== undefined && effectiveEscrow > 0
      ? parsedPi + effectiveEscrow
      : null;

  // Only offer assets that make sense for this loan type (homes for mortgages/HELOCs, vehicles for auto loans).
  const assets = assetsQuery.data ?? [];
  const matchingAssets = assets.filter((a) => {
    if (a.id === linkedAssetId) return true;
    if (loanType === 'mortgage' || loanType === 'heloc') return a.kind === 'home' || a.kind === 'other';
    if (loanType === 'auto') return a.kind === 'vehicle' || a.kind === 'other';
    if (loanType === 'other') return true;
    return false;
  });
  const sortedAssets = [...matchingAssets].sort((a, b) => {
    if (copy.preferredAssetKind) {
      const aPref = a.kind === copy.preferredAssetKind ? 0 : 1;
      const bPref = b.kind === copy.preferredAssetKind ? 0 : 1;
      if (aPref !== bPref) return aPref - bPref;
    }
    return a.name.localeCompare(b.name);
  });
  const showLinkedAsset =
    (copy.showLinkedAsset || Boolean(editing && liability?.linkedManualAssetId)) && sortedAssets.length > 0;
  const assetOptions = [
    { value: NO_ASSET, label: 'None' },
    ...sortedAssets.map((a) => ({
      value: a.id,
      label: `${a.name} (${formatWholeCurrency(ownedValue(a))})`,
    })),
  ];

  const activeLinkedAssetId = showLinkedAsset && sortedAssets.some((a) => a.id === linkedAssetId) ? linkedAssetId : null;
  const linkedAsset = activeLinkedAssetId ? sortedAssets.find((a) => a.id === activeLinkedAssetId) ?? null : null;
  const equityPreview =
    linkedAsset && parsedBalance !== null && parsedBalance !== undefined
      ? computeAssetEquity(ownedValue(linkedAsset), [Math.round(parsedBalance * (parsedShare ?? 100)) / 100])
      : null;

  const saving = create.isPending || update.isPending;
  const error = create.error ?? update.error ?? remove.error;

  function submit() {
    if (!valid || parsedBalance === null || parsedBalance === undefined) return;
    const payload = {
      name: name.trim(),
      lender: lender.trim() || null,
      loanType,
      currentBalance: parsedBalance,
      balanceAsOf: parsedBalanceAsOf ?? today(),
      interestRatePct: parsedRate ?? null,
      interestRateType: parsedRate !== null && parsedRate !== undefined ? rateType : null,
      principalAndInterest: parsedPi ?? null,
      monthlyEscrow: showEscrow ? (parsedEscrow ?? null) : null,
      nextPaymentDueDate: parsedNextDue ?? null,
      originationDate: parsedOrigDate ?? null,
      originationPrincipal: parsedOrigPrincipal ?? null,
      termMonths,
      maturityDate: parsedMaturityDate ?? derivedMaturity,
      linkedManualAssetId: activeLinkedAssetId,
      ownershipPercent: parsedShare === 100 ? null : (parsedShare ?? null),
      mask: mask.trim() || null,
      autoAmortize: canAutoAmortize && autoAmortize,
      balanceUpdateReminderDays: reminderDays,
      notes: notes.trim() || null,
    };

    if (account) {
      update.mutate({ id: account.id, ...payload }, { onSuccess: (saved) => onDone(saved) });
    } else {
      create.mutate(payload, { onSuccess: (saved) => onDone(saved) });
    }
  }

  async function del() {
    if (!account) return;
    const ok = await confirm(
      `Remove ${account.name}?`,
      'It will no longer count toward net worth, retirement planning, or your estate packet.',
      'Remove',
    );
    if (!ok) return;
    remove.mutate(account.id, { onSuccess: () => (onDeleted ? onDeleted() : onDone()) });
  }

  const paymentShort = loanType === 'mortgage' ? 'monthly P&I' : 'monthly payment';

  return (
    <View style={styles.form}>
      {/* Section 1: Essentials */}
      <View style={styles.group}>
        <LoanField label="Loan type" tip={copy.tips.loanType}>
          <View style={formStyles.chips}>
            {LOAN_TYPES.map((t) => (
              <Chip
                key={t.type}
                label={t.label}
                selected={loanType === t.type}
                onPress={() => {
                  setLoanType(t.type);
                  if (!editing && !rateTypeTouched) {
                    setRateType(getLoanCopy(t.type).defaultRateType);
                  }
                }}
              />
            ))}
          </View>
        </LoanField>

        <Row>
          <LoanField label="Loan name" tip={copy.tips.name} invalid={name.length > 0 && bad.name} flex>
            <LoanInput
              placeholder={copy.namePlaceholder}
              value={name}
              onChangeText={setName}
              invalid={name.length > 0 && bad.name}
              autoFocus={!editing}
            />
          </LoanField>
          <LoanField label="Lender / servicer" tip={copy.tips.lender} flex>
            <LoanInput placeholder={copy.lenderPlaceholder} value={lender} onChangeText={setLender} />
          </LoanField>
        </Row>

        <Row>
          <LoanField
            label="Current principal balance"
            tip={copy.tips.currentBalance}
            invalid={balance.length > 0 && bad.balance}
            flex>
            <LoanInput
              placeholder={copy.balancePlaceholder}
              value={balance}
              onChangeText={setBalance}
              invalid={balance.length > 0 && bad.balance}
              keyboardType="decimal-pad"
              inputMode="decimal"
            />
          </LoanField>
          <LoanField
            label="Interest rate (% APR)"
            tip={copy.tips.interestRate}
            invalid={bad.rate}
            needed={bad.autoAmortize && parsedRate === null}
            flex>
            <LoanInput
              placeholder={copy.ratePlaceholder}
              value={rate}
              onChangeText={setRate}
              invalid={bad.rate}
              needed={bad.autoAmortize && parsedRate === null}
              keyboardType="decimal-pad"
              inputMode="decimal"
            />
          </LoanField>
          <LoanField label="Rate type" tip={copy.tips.rateType}>
            <View style={formStyles.chips}>
              {RATE_TYPES.map((rt) => (
                <Chip
                  key={rt.value}
                  label={rt.label}
                  selected={rateType === rt.value}
                  onPress={() => {
                    setRateTypeTouched(true);
                    setRateType(rt.value);
                  }}
                />
              ))}
            </View>
          </LoanField>
        </Row>

        <Row>
          <LoanField
            label={copy.paymentLabel}
            tip={copy.tips.payment}
            invalid={bad.pi}
            needed={bad.autoAmortize && parsedPi === null}
            flex>
            <LoanInput
              placeholder={copy.paymentPlaceholder}
              value={piText}
              onChangeText={setPiText}
              invalid={bad.pi}
              needed={bad.autoAmortize && parsedPi === null}
              keyboardType="decimal-pad"
              inputMode="decimal"
            />
          </LoanField>
          {showEscrow && (
            <LoanField label="Monthly escrow" tip={copy.tips.monthlyEscrow} invalid={bad.escrow} flex>
              <LoanInput
                placeholder="Optional · tax & insurance"
                value={escrowText}
                onChangeText={setEscrowText}
                invalid={bad.escrow}
                keyboardType="decimal-pad"
                inputMode="decimal"
              />
            </LoanField>
          )}
        </Row>

        {suggestedPi !== null && (!piText.trim() || Math.abs((parsedPi ?? 0) - suggestedPi) > 1) && (
          <View style={styles.hintRow}>
            <ThemedText type="small" themeColor="textSecondary" style={styles.grow}>
              Standard {loanType === 'mortgage' ? 'P&I' : 'monthly payment'} for{' '}
              {formatWholeCurrency(parsedOrigPrincipal ?? parsedBalance ?? 0)} at {parsedRate}% over {termYears} yr:{' '}
              {formatCurrency(suggestedPi)}/mo
            </ThemedText>
            <Button label="Use" variant="secondary" size="small" onPress={() => setPiText(String(suggestedPi))} />
          </View>
        )}

        {totalMonthly !== null && effectiveEscrow !== null && effectiveEscrow !== undefined && (
          <ThemedText type="small" themeColor="textSecondary">
            Total monthly payment: {formatCurrency(totalMonthly)} ({formatCurrency(parsedPi ?? 0)} P&amp;I +{' '}
            {formatCurrency(effectiveEscrow)} escrow)
          </ThemedText>
        )}
      </View>

      {/* Section 2: Linked asset (only for asset-backed loan types when matching manual assets exist) */}
      {showLinkedAsset && (
        <View style={[styles.dividerGroup, { borderTopColor: theme.border }]}>
          <LoanField label={copy.linkedAssetLabel} tip={copy.tips.linkedAsset}>
            <Dropdown
              accessibilityLabel={copy.linkedAssetLabel}
              value={activeLinkedAssetId ?? NO_ASSET}
              onChange={(v) => setLinkedAssetId(v === NO_ASSET ? null : v)}
              options={assetOptions}
            />
          </LoanField>
          {equityPreview && linkedAsset && (
            <ThemedText type="small" themeColor="textSecondary">
              {linkedAsset.name}: {formatWholeCurrency(equityPreview.assetValue)} value −{' '}
              {formatWholeCurrency(equityPreview.totalDebt)} loan ={' '}
              <ThemedText type="smallBold" themeColor={equityPreview.equity >= 0 ? 'positive' : 'negative'}>
                {formatWholeCurrency(equityPreview.equity)} equity
              </ThemedText>
              {equityPreview.equityPct !== null ? ` (${equityPreview.equityPct}%)` : ''}
            </ThemedText>
          )}
        </View>
      )}

      {/* Section 3: Tracking & reminders */}
      <View style={[styles.dividerGroup, { borderTopColor: theme.border }]}>
        <Row>
          <View style={[styles.toggleRow, styles.flex]}>
            <View style={styles.grow}>
              <WithTip tip={copy.tips.autoAmortize}>
                <ThemedText type="smallBold">Auto-amortize monthly</ThemedText>
              </WithTip>
              <ThemedText type="small" themeColor={bad.autoAmortize ? 'warning' : 'textSecondary'}>
                {bad.autoAmortize
                  ? `Enter an interest rate and ${paymentShort} above to run auto-amortization.`
                  : `Reduces principal each month using APR & ${loanType === 'mortgage' ? 'P&I' : 'payment'}.`}
              </ThemedText>
            </View>
            <Switch
              value={autoAmortize}
              onValueChange={setAutoAmortize}
              accessibilityLabel="Auto-amortize monthly"
            />
          </View>
          <LoanField label="Balance reminder" tip={copy.tips.balanceReminder}>
            <View style={formStyles.chips}>
              {REMINDER_OPTIONS.map((opt) => (
                <Chip
                  key={opt.label}
                  label={opt.label}
                  selected={reminderDays === opt.days}
                  onPress={() => setReminderDays(opt.days)}
                />
              ))}
            </View>
          </LoanField>
        </Row>
      </View>

      {/* Section 4: Progressive disclosure for optional schedule, ownership & notes */}
      <View style={[styles.dividerGroup, { borderTopColor: theme.border }]}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: moreOpen }}
          onPress={() => setShowMore((o) => !o)}
          style={({ hovered, pressed }) => [
            styles.disclosureBtn,
            { backgroundColor: hovered ? theme.backgroundSelected : theme.background, borderColor: theme.border },
            pressed && styles.pressed,
          ]}>
          <View style={styles.grow}>
            <ThemedText type="smallBold">Term, dates, ownership &amp; notes</ThemedText>
            <ThemedText type="small" themeColor="textSecondary">
              Optional · origination date, term, maturity, due date, last 4, joint share
            </ThemedText>
          </View>
          <Icon name={moreOpen ? 'chevronUp' : 'chevronDown'} size={16} themeColor="textSecondary" />
        </Pressable>

        {moreOpen && (
          <View style={styles.group}>
            <Row>
              <LoanField label="Origination date" tip={copy.tips.originationDate} invalid={bad.origDate} flex>
                <LoanInput
                  placeholder="YYYY-MM-DD"
                  value={originationDate}
                  onChangeText={setOriginationDate}
                  invalid={bad.origDate}
                />
              </LoanField>
              <LoanField label="Term (years)" tip={copy.tips.termYears} invalid={bad.termYears} flex>
                <LoanInput
                  placeholder={copy.termPlaceholder}
                  value={termYears}
                  onChangeText={setTermYears}
                  invalid={bad.termYears}
                  keyboardType="decimal-pad"
                  inputMode="decimal"
                />
              </LoanField>
              <LoanField label="Maturity date" tip={copy.tips.maturityDate} invalid={bad.maturityDate} flex>
                <LoanInput
                  placeholder={derivedMaturity ?? 'YYYY-MM-DD'}
                  value={maturityDate}
                  onChangeText={setMaturityDate}
                  invalid={bad.maturityDate}
                />
              </LoanField>
            </Row>

            <Row>
              <LoanField label="Original principal" tip={copy.tips.originationPrincipal} invalid={bad.origPrincipal} flex>
                <LoanInput
                  placeholder={copy.origPrincipalPlaceholder}
                  value={originationPrincipal}
                  onChangeText={setOriginationPrincipal}
                  invalid={bad.origPrincipal}
                  keyboardType="decimal-pad"
                  inputMode="decimal"
                />
              </LoanField>
              <LoanField label="Next payment due" tip={copy.tips.nextPaymentDueDate} invalid={bad.nextDue} flex>
                <LoanInput
                  placeholder="YYYY-MM-DD"
                  value={nextDueDate}
                  onChangeText={setNextDueDate}
                  invalid={bad.nextDue}
                />
              </LoanField>
              <LoanField label="Balance as of" tip={copy.tips.balanceAsOf} invalid={bad.balanceAsOf} flex>
                <LoanInput
                  placeholder="YYYY-MM-DD"
                  value={balanceAsOf}
                  onChangeText={setBalanceAsOf}
                  invalid={bad.balanceAsOf}
                />
              </LoanField>
            </Row>

            <Row>
              <LoanField label="Last 4 digits" tip={copy.tips.mask} flex>
                <LoanInput placeholder="e.g. 4821" value={mask} onChangeText={setMask} maxLength={10} />
              </LoanField>
              <LoanField label="Your ownership %" tip={copy.tips.ownershipPercent} invalid={bad.share} flex>
                <LoanInput
                  placeholder="Default 100"
                  value={share}
                  onChangeText={setShare}
                  invalid={bad.share}
                  keyboardType="decimal-pad"
                  inputMode="decimal"
                />
              </LoanField>
            </Row>

            <LoanField label="Notes" tip={copy.tips.notes}>
              <LoanInput placeholder={copy.notesPlaceholder} value={notes} onChangeText={setNotes} multiline />
            </LoanField>
          </View>
        )}
      </View>

      {error && (
        <ThemedText type="small" themeColor="negative">
          {error.message}
        </ThemedText>
      )}

      <View style={[formStyles.buttons, styles.footer, { borderTopColor: theme.border }]}>
        <Button label={editing ? 'Save changes' : 'Add loan'} disabled={!valid} loading={saving} onPress={submit} />
        <Button label="Cancel" variant="secondary" onPress={() => onDone()} />
        <View style={formStyles.spacer} />
        {editing && <Button label="Remove" variant="danger" loading={remove.isPending} onPress={del} />}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  form: { gap: Spacing.three },
  group: { gap: Spacing.two + Spacing.half },
  dividerGroup: {
    gap: Spacing.two + Spacing.half,
    paddingTop: Spacing.two + Spacing.half,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  field: { gap: Spacing.one, minWidth: 150 },
  fieldLabel: { fontWeight: '500', flexShrink: 1 },
  flex: { flex: 1 },
  input: {
    borderWidth: 1,
    borderRadius: Spacing.two,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
    minHeight: 38,
  },
  multiline: { minHeight: 72, textAlignVertical: 'top' },
  hintRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  grow: { flex: 1, minWidth: 0 },
  toggleRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three, minWidth: 240 },
  disclosureBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    borderWidth: 1,
    borderRadius: Spacing.two + Spacing.half,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
  },
  footer: {
    paddingTop: Spacing.two + Spacing.half,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  pressed: { opacity: 0.75 },
});
