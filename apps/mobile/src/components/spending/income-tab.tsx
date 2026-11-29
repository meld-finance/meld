import {
  formatInvestmentSubtype,
  householdGrossIncome,
  type IncomeBucketTotals,
  type IncomeSummary,
  type PassiveIncomeAccount,
  type TaxPlan,
  type Transaction,
  type UserProfile,
} from '@meld/shared';
import { router } from 'expo-router';
import { useMemo, useState, type ReactNode } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, StyleSheet, View } from 'react-native';

import { Button } from '@/components/button';
import { Card } from '@/components/card';
import { PeriodControls } from '@/components/cashflow/period-controls';
import { CategoryEditor } from '@/components/category-editor';
import { Icon } from '@/components/icon';
import { StatTile, TabHeading, TileRow } from '@/components/investments/common';
import { Field, Input, Row } from '@/components/plan/profile-tab';
import { Screen } from '@/components/screen';
import { ThemedText } from '@/components/themed-text';
import { VerifiedMark } from '@/components/verified-mark';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useVizColors } from '@/hooks/use-viz-colors';
import { formatPercent, percentChange, periodFor, today, type PeriodMode } from '@/lib/cashflow';
import { currentMonth, formatCurrency, formatDate, formatSubcategory, formatWholeCurrency } from '@/lib/format';
import { useEquity, useIncomeSummary, useProfile, useSaveProfile, useTaxPlan, useTransactions } from '@/lib/queries';

const TOP_SOURCES = 10;
const INCOME = 'INCOME';

const str = (v: number | null | undefined) => (v === null || v === undefined ? '' : String(v));
const int = (s: string) => (s.trim() ? Number(s.replace(/[$,\s]/g, '')) : null);

function formatAccountKind(a: PassiveIncomeAccount): string {
  if (a.accountType === 'depository') {
    const raw = a.accountSubtype?.trim();
    if (!raw) return 'Bank';
    if (raw.toLowerCase() === 'hsa') return 'HSA';
    const label = raw.replace(/_/g, ' ').toLowerCase();
    return label[0]!.toUpperCase() + label.slice(1);
  }
  return formatInvestmentSubtype(a.accountSubtype) ?? 'Brokerage';
}

/** Unified view of bank deposit income, taxable vs. retirement passive yield, and gross earned baseline. */
export function IncomeTab({ header }: { header: ReactNode }) {
  const [mode, setMode] = useState<PeriodMode>('ytd');
  const [month, setMonth] = useState(currentMonth);
  const [subcategory, setSubcategory] = useState<string | undefined>();
  const [editing, setEditing] = useState<Transaction | null>(null);
  const [baselineSaved, setBaselineSaved] = useState(false);

  const p = periodFor(mode, month);
  const currentYear = Number(today().slice(0, 4));
  const selectedYear = Number(p.to.slice(0, 4));

  const summary = useIncomeSummary(p.from, p.to);
  const profile = useProfile();
  const tax = useTaxPlan(selectedYear);
  const equity = useEquity();

  const refreshing = summary.isRefetching || profile.isRefetching || tax.isRefetching;
  const onRefresh = () => void Promise.all([summary.refetch(), profile.refetch(), tax.refetch()]);

  const hasActiveGrants = equity.data?.grants.some((g) => g.status === 'active') ?? false;
  const rsuVestedYtd = tax.data?.detected.rsuVestedYtd ?? 0;
  const rsuRemaining = tax.data?.detected.rsuScheduledRemaining ?? 0;
  const showRsuTile = rsuVestedYtd > 0 || rsuRemaining > 0;

  const profileKey = profile.data
    ? [
        profile.data.annualGrossIncome ?? '',
        profile.data.annualSelfEmploymentIncome ?? '',
        profile.data.partner?.annualGrossIncome ?? '',
        profile.data.partner?.annualSelfEmploymentIncome ?? '',
      ].join(':')
    : 'loading';

  const data = summary.data;

  return (
    <Screen wide refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}>
      {header}
      <PeriodControls
        mode={mode}
        onModeChange={(next) => {
          setMode(next);
          setSubcategory(undefined);
        }}
        month={month}
        onMonthChange={(next) => {
          setMonth(next);
          setSubcategory(undefined);
        }}
        from={p.from}
        to={p.to}
        year={currentYear}
      />

      {summary.isPending ? (
        <ActivityIndicator style={styles.loading} />
      ) : summary.isError ? (
        <ThemedText themeColor="negative">Couldn’t load income: {summary.error.message}</ThemedText>
      ) : (
        <>
          <TileRow>
            <StatTile
              label="Cash flow income (Net)"
              value={data!.deposits.amount}
              change={data!.deposits.previous > 0 ? { previous: data!.deposits.previous, against: p.comparison } : undefined}
              caption="Net deposits hitting cash accounts"
              tip={{
                title: 'Cash flow income (Net)',
                body: 'Money hitting checking and savings categorized as Income (net take-home pay after taxes and payroll deductions, plus bank interest). Transfers between your own accounts are excluded.',
              }}
            />
            <StatTile
              label="Taxable interest & dividends"
              value={data!.passive.taxable.total}
              change={
                data!.passive.taxable.previousTotal > 0
                  ? { previous: data!.passive.taxable.previousTotal, against: p.comparison }
                  : undefined
              }
              caption="Bank + settlement + brokerage"
              tip={{
                title: 'Taxable interest & dividends',
                body: 'Bank interest, taxable brokerage cash-sweep and money-market payouts, bond interest, and stock or fund dividends. Bank interest is also counted inside Cash flow income above.',
              }}
            />
            <StatTile
              label="Retirement & tax-advantaged"
              value={data!.passive.retirement.total}
              change={
                data!.passive.retirement.previousTotal > 0
                  ? { previous: data!.passive.retirement.previousTotal, against: p.comparison }
                  : undefined
              }
              caption="Compounds inside 401(k), IRA, HSA"
              tip={{
                title: 'Retirement & tax-advantaged',
                body: 'Dividends, money-market payouts, and interest inside 401(k), IRA, Roth, HSA, and 529 accounts. These stay inside the account and do not hit Cash flow income.',
              }}
            />
            {showRsuTile && (
              <StatTile
                label={`RSU vesting (${selectedYear})`}
                value={rsuVestedYtd}
                caption={
                  rsuRemaining > 0 ? `+${formatWholeCurrency(rsuRemaining)} scheduled · Equity →` : 'View in Equity →'
                }
                onPress={() => router.push({ pathname: '/accounts', params: { tab: 'investments', view: 'equity' } })}
                tip={{
                  title: 'RSU vesting',
                  body: 'Tracked RSU vests from Accounts → Investments → Equity. Taxes counts RSU vests separately on top of your W-2 cash pay.',
                }}
              />
            )}
          </TileRow>

          {profile.data && (
            <EarnedIncomeBaselineCard
              key={profileKey}
              profile={profile.data}
              tax={tax.data}
              year={selectedYear}
              hasActiveGrants={hasActiveGrants}
              saved={baselineSaved}
              onDirty={() => setBaselineSaved(false)}
              onSaved={() => setBaselineSaved(true)}
            />
          )}

          <PassiveIncomeSection summary={data!} comparison={p.comparison} periodLabel={p.label} />

          <View style={styles.columns}>
            <DepositTypesCard
              summary={data!}
              selected={subcategory}
              onSelect={(s) => setSubcategory(s === subcategory ? undefined : s)}
              style={styles.half}
            />
            <DepositSourcesCard summary={data!} style={styles.half} />
          </View>
        </>
      )}

      <DepositTransactionsCard
        subcategory={subcategory}
        from={p.from}
        to={p.to}
        onClearSubcategory={() => setSubcategory(undefined)}
        onEdit={setEditing}
      />
      <CategoryEditor transaction={editing} onClose={() => setEditing(null)} />
    </Screen>
  );
}

function EarnedIncomeBaselineCard({
  profile,
  tax,
  year,
  hasActiveGrants,
  saved,
  onDirty,
  onSaved,
}: {
  profile: UserProfile;
  tax: TaxPlan | undefined;
  year: number;
  hasActiveGrants: boolean;
  saved: boolean;
  onDirty: () => void;
  onSaved: () => void;
}) {
  const theme = useTheme();
  const save = useSaveProfile();
  const [w2, setW2] = useState(str(profile.annualGrossIncome));
  const [se, setSe] = useState(str(profile.annualSelfEmploymentIncome));
  const [partnerW2, setPartnerW2] = useState(str(profile.partner?.annualGrossIncome));
  const [partnerSe, setPartnerSe] = useState(str(profile.partner?.annualSelfEmploymentIncome));

  const numbers = {
    w2: int(w2),
    se: int(se),
    partnerW2: int(partnerW2),
    partnerSe: int(partnerSe),
  };
  const validMoney = (m: number | null) => m === null || (Number.isFinite(m) && m >= 0);
  const invalid = {
    w2: !validMoney(numbers.w2),
    se: !validMoney(numbers.se),
    partnerW2: profile.partner !== null && !validMoney(numbers.partnerW2),
    partnerSe: profile.partner !== null && !validMoney(numbers.partnerSe),
  };
  const valid = !Object.values(invalid).some(Boolean);

  const draftProfile = {
    annualGrossIncome: invalid.w2 ? null : numbers.w2,
    annualSelfEmploymentIncome: invalid.se ? null : numbers.se,
    partner: profile.partner
      ? {
          ...profile.partner,
          annualGrossIncome: invalid.partnerW2 ? null : numbers.partnerW2,
          annualSelfEmploymentIncome: invalid.partnerSe ? null : numbers.partnerSe,
        }
      : null,
  };
  const householdTotal = householdGrossIncome(draftProfile);

  const detected = tax?.detected;
  const projected = (tax?.elapsed ?? 1) < 1;
  const impliedGross = detected?.estimatedGrossWages ?? 0;
  const currentW2 = profile.partner
    ? (numbers.w2 ?? 0) + (numbers.partnerW2 ?? 0)
    : numbers.w2;
  const hasEnteredW2 = numbers.w2 !== null || (profile.partner !== null && numbers.partnerW2 !== null);
  const w2DiffersFromEstimate =
    impliedGross > 0 &&
    (!hasEnteredW2 || (currentW2 !== null && Math.abs(currentW2 - impliedGross) / impliedGross > 0.15));
  const w2BelowTakeHome =
    hasEnteredW2 &&
    currentW2 !== null &&
    detected !== undefined &&
    detected.projectedPaychecks > 0 &&
    currentW2 < detected.projectedPaychecks;

  function submit() {
    if (!valid) return;
    onDirty();
    save.mutate(
      {
        ...profile,
        annualGrossIncome: numbers.w2,
        annualSelfEmploymentIncome: numbers.se,
        partner: profile.partner
          ? {
              ...profile.partner,
              annualGrossIncome: numbers.partnerW2,
              annualSelfEmploymentIncome: numbers.partnerSe,
            }
          : null,
      },
      { onSuccess: onSaved },
    );
  }

  return (
    <Card
      title="Annual gross earned income (baseline)"
      subtitle="Typical pre-tax compensation used by Tax, Retirement, and Ask Meld — compared alongside your detected bank paychecks.">
      <View style={styles.columns}>
        <View style={styles.baselineInfo}>
          <View style={[styles.compareBox, { backgroundColor: theme.background, borderColor: theme.border }]}>
            {detected && detected.paychecks > 0 ? (
              <>
                <View style={styles.compareRow}>
                  <ThemedText type="small" themeColor="textSecondary">
                    Detected net paychecks ({year})
                  </ThemedText>
                  <ThemedText type="smallBold" style={styles.numericInline}>
                    {formatWholeCurrency(detected.paychecks)}
                    {projected ? ` (~${formatWholeCurrency(Math.round(detected.projectedPaychecks))}/yr pace)` : ''}
                  </ThemedText>
                </View>
                {impliedGross > 0 && (
                  <View style={styles.compareRow}>
                    <ThemedText type="small" themeColor="textSecondary">
                      Implied gross estimate
                    </ThemedText>
                    <View style={styles.estimateActions}>
                      <ThemedText type="smallBold" style={styles.numericInline}>
                        ~{formatWholeCurrency(impliedGross)}/yr
                      </ThemedText>
                      {w2DiffersFromEstimate && !profile.partner && (
                        <Button
                          label="Fill estimate"
                          variant="secondary"
                          size="small"
                          onPress={() => {
                            onDirty();
                            setW2(String(Math.round(impliedGross)));
                          }}
                        />
                      )}
                    </View>
                  </View>
                )}
                {w2BelowTakeHome && (
                  <ThemedText type="small" themeColor="warning">
                    Your entered W-2 gross ({formatWholeCurrency(currentW2)}) is lower than your net paycheck pace (~
                    {formatWholeCurrency(Math.round(detected.projectedPaychecks))}/yr). Check whether both partners or
                    recent raises are included.
                  </ThemedText>
                )}
              </>
            ) : (
              <ThemedText type="small" themeColor="textSecondary">
                No W-2 paycheck deposits detected in {year} yet. Tag regular paychecks as Income → Salary or Wages to
                compare take-home pay here.
              </ThemedText>
            )}
            {detected && detected.contractorDeposits > 0 && (
              <ThemedText type="small" themeColor="textSecondary">
                Detected contractor deposits ({year}): {formatWholeCurrency(detected.contractorDeposits)}
                {projected ? ` (~${formatWholeCurrency(Math.round(detected.projectedContractorDeposits))}/yr pace)` : ''}{' '}
                before expenses. If a brokerage transfer was tagged as Contractor, recategorize it to Transfer in below.
              </ThemedText>
            )}
            {hasActiveGrants && (
              <ThemedText type="small" themeColor="textSecondary">
                Active RSU grants are added automatically from Equity in Taxes — leave RSUs out of W-2 cash pay.
              </ThemedText>
            )}
          </View>

          <View style={styles.explainers}>
            <View style={styles.explainer}>
              <ThemedText type="smallBold">Why gross baseline ≠ paycheck deposits</ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                Bank deposits are net take-home pay after federal/state/FICA taxes, 401(k)/HSA deferrals, health
                insurance, FSA, and ESPP deductions. Meld’s auto-estimate reverses estimated taxes and retirement
                contributions, but can’t see benefit premiums, bonus withholding, or which spouse earned a paycheck in a
                joint account.
              </ThemedText>
            </View>
            <View style={styles.explainer}>
              <ThemedText type="smallBold">Why Meld needs a gross baseline</ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                Pre-tax pay (and per-partner split) drives Plan → Tax (overridable per year), Plan → Retirement (Social
                Security estimates and staggered-retirement bridge pay), and Ask Meld.
              </ThemedText>
            </View>
          </View>
        </View>

        <View style={styles.baselineForm}>
          {profile.partner ? (
            <>
              <ThemedText type="smallBold">You</ThemedText>
              <Row>
                <Field label="W-2 cash pay / yr (gross)" invalid={invalid.w2}>
                  <Input
                    value={w2}
                    onChangeText={(v) => {
                      onDirty();
                      setW2(v);
                    }}
                    placeholder="$"
                    keyboardType="decimal-pad"
                    inputMode="decimal"
                  />
                </Field>
                <Field label="Self-employment profit / yr" invalid={invalid.se}>
                  <Input
                    value={se}
                    onChangeText={(v) => {
                      onDirty();
                      setSe(v);
                    }}
                    placeholder="$0"
                    keyboardType="decimal-pad"
                    inputMode="decimal"
                  />
                </Field>
              </Row>
              <ThemedText type="smallBold">{profile.partner.name?.trim() || 'Partner'}</ThemedText>
              <Row>
                <Field label="W-2 cash pay / yr (gross)" invalid={invalid.partnerW2}>
                  <Input
                    value={partnerW2}
                    onChangeText={(v) => {
                      onDirty();
                      setPartnerW2(v);
                    }}
                    placeholder="$"
                    keyboardType="decimal-pad"
                    inputMode="decimal"
                  />
                </Field>
                <Field label="Self-employment profit / yr" invalid={invalid.partnerSe}>
                  <Input
                    value={partnerSe}
                    onChangeText={(v) => {
                      onDirty();
                      setPartnerSe(v);
                    }}
                    placeholder="$0"
                    keyboardType="decimal-pad"
                    inputMode="decimal"
                  />
                </Field>
              </Row>
            </>
          ) : (
            <>
              <Row>
                <Field label="W-2 cash pay / yr (gross)" invalid={invalid.w2}>
                  <Input
                    value={w2}
                    onChangeText={(v) => {
                      onDirty();
                      setW2(v);
                    }}
                    placeholder={impliedGross > 0 ? `~${formatWholeCurrency(impliedGross)} auto` : '$'}
                    keyboardType="decimal-pad"
                    inputMode="decimal"
                  />
                </Field>
                <Field label="Self-employment profit / yr" invalid={invalid.se}>
                  <Input
                    value={se}
                    onChangeText={(v) => {
                      onDirty();
                      setSe(v);
                    }}
                    placeholder="$0"
                    keyboardType="decimal-pad"
                    inputMode="decimal"
                  />
                </Field>
              </Row>
              <Pressable accessibilityRole="link" onPress={() => router.push({ pathname: '/plan', params: { tab: 'profile' } })}>
                <ThemedText type="small" themeColor="tint">
                  Add a partner in Plan → Profile →
                </ThemedText>
              </Pressable>
            </>
          )}

          {householdTotal !== null && (
            <ThemedText type="small" themeColor="textSecondary">
              Household earned baseline: {formatWholeCurrency(householdTotal)}/yr
            </ThemedText>
          )}
          {save.isError && (
            <ThemedText type="small" themeColor="negative">
              {save.error.message}
            </ThemedText>
          )}
          <View style={styles.buttons}>
            <Button label="Save baseline" size="small" disabled={!valid} loading={save.isPending} onPress={submit} />
            {saved && (
              <ThemedText type="small" themeColor="textSecondary">
                Saved. Tax, Retirement, and Ask Meld will use it.
              </ThemedText>
            )}
          </View>
        </View>
      </View>
    </Card>
  );
}

function PassiveIncomeSection({
  summary,
  comparison,
  periodLabel,
}: {
  summary: IncomeSummary;
  comparison: string;
  periodLabel: string;
}) {
  const theme = useTheme();
  const taxableAccounts = summary.passive.byAccount.filter((a) => a.bucket === 'taxable');
  const retirementAccounts = summary.passive.byAccount.filter((a) => a.bucket === 'retirement');
  const sales = summary.passive.taxableSalesCount;

  return (
    <View style={styles.section}>
      <TabHeading
        title="Interest & investment income"
        subtitle={`${periodLabel} · Bank interest, brokerage settlement / money market payouts, dividends, and bond interest — split by tax treatment.`}
        actions={
          <Button
            label="Portfolio yield →"
            variant="secondary"
            size="small"
            onPress={() => router.push({ pathname: '/accounts', params: { tab: 'investments', view: 'income' } })}
          />
        }
      />

      {summary.deposits.bankInterest > 0 && (
        <ThemedText type="small" themeColor="textSecondary">
          Bank interest ({formatWholeCurrency(summary.deposits.bankInterest)}) is included in Cash flow income above and
          itemized here alongside settlement and brokerage yield so all interest sits in one view.
        </ThemedText>
      )}

      <View style={styles.columns}>
        <BucketCard
          title="Taxable"
          subtitle="Bank accounts and taxable brokerage accounts"
          bucket={summary.passive.taxable}
          accounts={taxableAccounts}
          comparison={comparison}
          retirement={false}
          style={styles.half}
        />
        <BucketCard
          title="Retirement & tax-advantaged"
          subtitle="401(k), IRA, Roth, HSA, and 529 accounts"
          bucket={summary.passive.retirement}
          accounts={retirementAccounts}
          comparison={comparison}
          retirement
          style={styles.half}
        />
      </View>

      <View style={[styles.footerStrip, { backgroundColor: theme.backgroundElement, borderColor: theme.border }]}>
        <ThemedText type="small" themeColor="textSecondary" style={styles.grow}>
          {sales > 0
            ? `${sales} taxable ${sales === 1 ? 'sale' : 'sales'} in this period — realized capital gains aren’t counted here; Meld estimates them from trade history in Plan → Tax and includes total market gains in Accounts → Investments → Performance.`
            : 'Stock sales and realized capital gains aren’t counted in Cash Flow or dividend income; Meld tracks taxable gains in Plan → Tax and total return in Accounts → Investments → Performance.'}
        </ThemedText>
        <Button
          label="Open Tax →"
          variant="secondary"
          size="small"
          onPress={() => router.push({ pathname: '/plan', params: { tab: 'tax' } })}
        />
      </View>
    </View>
  );
}

function BucketCard({
  title,
  subtitle,
  bucket,
  accounts,
  comparison,
  retirement,
  style,
}: {
  title: string;
  subtitle: string;
  bucket: IncomeBucketTotals;
  accounts: PassiveIncomeAccount[];
  comparison: string;
  retirement: boolean;
  style?: object;
}) {
  const theme = useTheme();
  const breakdown: { label: string; amount: number; previous: number; always?: boolean }[] = [
    ...(retirement
      ? bucket.bankInterest > 0 || bucket.previousBankInterest > 0
        ? [{ label: 'HSA bank interest', amount: bucket.bankInterest, previous: bucket.previousBankInterest }]
        : []
      : [{ label: 'Bank interest', amount: bucket.bankInterest, previous: bucket.previousBankInterest, always: true }]),
    { label: 'Settlement & money market', amount: bucket.settlementInterest, previous: bucket.previousSettlementInterest, always: true },
    { label: 'Dividends & distributions', amount: bucket.dividends, previous: bucket.previousDividends, always: true },
    ...(bucket.bondInterest > 0 || bucket.previousBondInterest > 0
      ? [{ label: 'Bond & CD interest', amount: bucket.bondInterest, previous: bucket.previousBondInterest }]
      : []),
  ];

  return (
    <Card title={title} subtitle={subtitle} style={style}>
      <View style={styles.summaryRow}>
        <ThemedText type="title">{formatWholeCurrency(bucket.total)}</ThemedText>
        <Change amount={bucket.total} previous={bucket.previousTotal} income />
      </View>
      <ThemedText type="small" themeColor="textSecondary">
        Paid out: {formatWholeCurrency(bucket.paidOut)} · Reinvested: {formatWholeCurrency(bucket.reinvested)}
        {bucket.previousTotal > 0 ? ` · ${formatWholeCurrency(bucket.previousTotal)} in ${comparison}` : ''}
      </ThemedText>

      <View style={[styles.breakdownList, { borderTopColor: theme.border }]}>
        {breakdown
          .filter((b) => b.always || b.amount > 0 || b.previous > 0)
          .map((b) => (
            <View key={b.label} style={[styles.breakdownRow, { borderBottomColor: theme.border }]}>
              <ThemedText type="small" style={styles.grow}>
                {b.label}
              </ThemedText>
              <Change amount={b.amount} previous={b.previous} income />
              <ThemedText type="smallBold" style={styles.numeric}>
                {formatWholeCurrency(b.amount)}
              </ThemedText>
            </View>
          ))}
      </View>

      {accounts.length > 0 ? (
        <View style={styles.accountTable}>
          <View style={styles.accountHeader}>
            <ThemedText type="small" themeColor="textSecondary" style={styles.grow}>
              Account
            </ThemedText>
            <ThemedText type="small" themeColor="textSecondary" style={styles.tableNumInterest}>
              Interest
            </ThemedText>
            <ThemedText type="small" themeColor="textSecondary" style={styles.tableNumDividends}>
              Dividends
            </ThemedText>
            <ThemedText type="small" themeColor="textSecondary" style={styles.tableNumTotal}>
              Total
            </ThemedText>
          </View>
          {accounts.map((a) => {
            const interest = a.bankInterest + a.settlementInterest + a.bondInterest;
            return (
              <View key={a.accountId} style={[styles.accountRow, { borderTopColor: theme.border }]}>
                <View style={styles.grow}>
                  <ThemedText type="small" numberOfLines={1}>
                    {a.accountName}
                  </ThemedText>
                  <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
                    {formatAccountKind(a)}
                  </ThemedText>
                </View>
                <ThemedText type="small" style={styles.tableNumInterest}>
                  {formatWholeCurrency(interest)}
                </ThemedText>
                <ThemedText type="small" style={styles.tableNumDividends}>
                  {formatWholeCurrency(a.dividends)}
                </ThemedText>
                <ThemedText type="smallBold" style={styles.tableNumTotal}>
                  {formatWholeCurrency(a.total)}
                </ThemedText>
              </View>
            );
          })}
        </View>
      ) : (
        <ThemedText type="small" themeColor="textSecondary">
          No {retirement ? 'retirement account' : 'taxable'} interest or dividends in this period.
        </ThemedText>
      )}
    </Card>
  );
}

function Change({ amount, previous, income }: { amount: number; previous: number; income: boolean }) {
  if (amount === previous) return null;
  const pct = percentChange(amount, previous);
  const up = amount > previous;
  const good = income ? up : !up;
  return (
    <View style={styles.change}>
      <Icon name={up ? 'arrowUp' : 'arrowDown'} size={12} themeColor={good ? 'positive' : 'negative'} strokeWidth={2.25} />
      <ThemedText type="small" themeColor={good ? 'positive' : 'negative'}>
        {pct === null ? 'New' : formatPercent(pct)}
      </ThemedText>
    </View>
  );
}

function DepositTypesCard({
  summary,
  selected,
  onSelect,
  style,
}: {
  summary: IncomeSummary;
  selected?: string;
  onSelect: (subcategory: string) => void;
  style?: object;
}) {
  const theme = useTheme();
  const viz = useVizColors();
  const subcategories = summary.deposits.subcategories;
  const max = Math.max(...subcategories.map((s) => s.amount), 1);

  return (
    <Card title="Cash flow deposits by type" subtitle="Tap one to filter the transactions below" style={style}>
      {subcategories.length === 0 ? (
        <ThemedText type="small" themeColor="textSecondary">
          No cash flow income deposits in this period.
        </ThemedText>
      ) : (
        subcategories.map((s) => {
          const key = s.subcategory;
          const active = key !== null && key === selected;
          const row = (
            <View style={styles.subRow}>
              <View style={styles.labels}>
                <ThemedText type={active ? 'smallBold' : 'small'} style={styles.grow} numberOfLines={1}>
                  {formatSubcategory(key, INCOME)}
                </ThemedText>
                <Change amount={s.amount} previous={s.previous} income />
                <ThemedText type="smallBold" style={styles.numeric}>
                  {formatWholeCurrency(s.amount)}
                </ThemedText>
              </View>
              <View style={[styles.track, { backgroundColor: viz.grid }]}>
                <View
                  style={[
                    styles.fill,
                    { width: `${(Math.max(s.amount, 0) / max) * 100}%`, backgroundColor: active ? theme.tint : viz.series1 },
                  ]}
                />
              </View>
            </View>
          );
          return key === null ? (
            <View key="none">{row}</View>
          ) : (
            <Pressable
              key={key}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              onPress={() => onSelect(key)}
              style={({ pressed }) => pressed && styles.pressed}>
              {row}
            </Pressable>
          );
        })
      )}
    </Card>
  );
}

function DepositSourcesCard({ summary, style }: { summary: IncomeSummary; style?: object }) {
  const theme = useTheme();
  const sources = summary.deposits.sources;
  const top = sources.slice(0, TOP_SOURCES);
  return (
    <Card
      title="By source"
      subtitle={sources.length > 0 ? `${top.length} of ${sources.length} by amount` : 'Cash and checking deposits'}
      style={style}>
      {top.length === 0 ? (
        <ThemedText type="small" themeColor="textSecondary">
          No deposit sources in this period.
        </ThemedText>
      ) : (
        <View>
          {top.map((m) => (
            <View key={m.source} style={[styles.merchantRow, { borderColor: theme.border }]}>
              <View style={styles.grow}>
                <ThemedText type="small" numberOfLines={1}>
                  {m.source}
                </ThemedText>
                <ThemedText type="small" themeColor="textSecondary">
                  {m.count === 1 ? '1 transaction' : `${m.count} transactions`} · {formatWholeCurrency(m.previous)} before
                </ThemedText>
              </View>
              <Change amount={m.amount} previous={m.previous} income />
              <ThemedText type="smallBold" style={styles.numeric}>
                {formatWholeCurrency(m.amount)}
              </ThemedText>
            </View>
          ))}
        </View>
      )}
    </Card>
  );
}

function DepositTransactionsCard({
  subcategory,
  from,
  to,
  onClearSubcategory,
  onEdit,
}: {
  subcategory?: string;
  from: string;
  to: string;
  onClearSubcategory: () => void;
  onEdit: (t: Transaction) => void;
}) {
  const theme = useTheme();
  const query = useTransactions({ category: INCOME, subcategory, from, to, cashflow: 'true' });
  const rows = useMemo(() => query.data?.pages.flatMap((p) => p.transactions) ?? [], [query.data]);
  const total = query.data?.pages[0]?.total ?? 0;

  return (
    <Card
      title="Deposit transactions"
      subtitle={`${subcategory ? `${formatSubcategory(subcategory, INCOME)} · ` : ''}${total.toLocaleString()} · tap one to recategorize`}
      action={subcategory && <Button label="Show all" variant="secondary" size="small" onPress={onClearSubcategory} />}>
      {query.isPending ? (
        <ActivityIndicator />
      ) : query.isError ? (
        <ThemedText themeColor="negative">{query.error.message}</ThemedText>
      ) : rows.length === 0 ? (
        <ThemedText type="small" themeColor="textSecondary">
          No deposit transactions in this period.
        </ThemedText>
      ) : (
        <View>
          {rows.map((t) => {
            const inflow = t.amount < 0;
            return (
              <Pressable
                key={t.id}
                onPress={() => onEdit(t)}
                style={({ pressed }) => [styles.txRow, { borderColor: theme.border }, pressed && styles.pressed]}>
                <VerifiedMark verified={t.categoryVerified} size={16} />
                <View style={styles.grow}>
                  <ThemedText type="small" numberOfLines={1}>
                    {t.merchantName ?? t.name}
                  </ThemedText>
                  <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
                    {formatDate(t.date)} · {formatSubcategory(t.subcategory, t.category)}
                    {t.categoryRuleId ? ' · by rule' : ''} · {t.accountName}
                  </ThemedText>
                </View>
                <ThemedText type="small" themeColor={inflow ? 'positive' : 'text'} style={styles.numeric}>
                  {inflow ? '+' : '−'}
                  {formatCurrency(Math.abs(t.amount), t.currency)}
                </ThemedText>
              </Pressable>
            );
          })}
          {query.hasNextPage && (
            <Button
              label="Load more"
              variant="secondary"
              size="small"
              loading={query.isFetchingNextPage}
              onPress={() => void query.fetchNextPage()}
              style={styles.more}
            />
          )}
        </View>
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  loading: { marginVertical: Spacing.four },
  section: { gap: Spacing.three },
  columns: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.three, alignItems: 'flex-start' },
  half: { flexGrow: 1, flexBasis: 360 },
  baselineInfo: { flexGrow: 3, flexBasis: 340, gap: Spacing.three },
  baselineForm: { flexGrow: 2, flexBasis: 280, gap: Spacing.three },
  compareBox: { borderWidth: 1, borderRadius: Spacing.three, padding: Spacing.three, gap: Spacing.two },
  compareRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: Spacing.two },
  estimateActions: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  explainers: { gap: Spacing.two },
  explainer: { gap: Spacing.half },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Spacing.three },
  summaryRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three },
  change: { flexDirection: 'row', alignItems: 'center', gap: Spacing.half },
  breakdownList: { borderTopWidth: StyleSheet.hairlineWidth },
  breakdownRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    paddingVertical: Spacing.two,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  accountTable: { gap: Spacing.half },
  accountHeader: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, paddingTop: Spacing.one },
  accountRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingVertical: Spacing.two,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  tableNumInterest: { width: 56, textAlign: 'right', fontVariant: ['tabular-nums'] },
  tableNumDividends: { width: 74, textAlign: 'right', fontVariant: ['tabular-nums'] },
  tableNumTotal: { width: 58, textAlign: 'right', fontVariant: ['tabular-nums'] },
  footerStrip: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.three,
    borderWidth: 1,
    borderRadius: Spacing.three,
    padding: Spacing.three,
  },
  subRow: { gap: Spacing.two },
  labels: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three },
  grow: { flex: 1, minWidth: 0 },
  numeric: { minWidth: 72, textAlign: 'right', fontVariant: ['tabular-nums'] },
  numericInline: { fontVariant: ['tabular-nums'] },
  track: { height: 8, borderRadius: 4, overflow: 'hidden' },
  fill: { height: 8, minWidth: 2, borderRadius: 4 },
  merchantRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    paddingVertical: Spacing.two,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  txRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    paddingVertical: Spacing.two + Spacing.half,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  pressed: { opacity: 0.6 },
  more: { alignSelf: 'center', marginTop: Spacing.three },
});
