import { EMPTY_TAX_SETTINGS, type FederalTax, type HarvestCandidate, type TaxPlan, type TaxSettings, type TaxSuggestion } from '@meld/shared';
import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { Button } from '@/components/button';
import { Card } from '@/components/card';
import { Segmented } from '@/components/cashflow/segmented';
import { Chip } from '@/components/chip';
import { Icon } from '@/components/icon';
import { InsightCallout, StatTile, TabHeading, TileRow } from '@/components/investments/common';
import { Field, Input, Row } from '@/components/plan/profile-tab';
import { showsChecklist, TaxChecklist } from '@/components/plan/tax-checklist';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useAccents } from '@/hooks/use-accents';
import { useTheme } from '@/hooks/use-theme';
import { useVizColors } from '@/hooks/use-viz-colors';
import { formatDate, formatWholeCurrency } from '@/lib/format';
import { useSaveTaxSettings, useTaxPlan } from '@/lib/queries';

const thisYear = new Date().getFullYear();
const YEARS = [
  { value: String(thisYear - 1), label: String(thisYear - 1) },
  { value: String(thisYear), label: String(thisYear) },
];

const percent = (n: number | null) => (n === null ? '—' : `${(Math.round(n * 1000) / 10).toLocaleString('en-US')}%`);
const signed = (n: number) => `${n < 0 ? '−' : ''}${formatWholeCurrency(Math.abs(n))}`;

/** An estimate of the year's income tax, and moves that would lower it. */
export function TaxTab({ onShowProfile, onShowIncome }: { onShowProfile: () => void; onShowIncome: () => void }) {
  const [year, setYear] = useState(String(thisYear));
  const plan = useTaxPlan(Number(year));
  return (
    <>
      <TabHeading
        title="Taxes"
        subtitle="A simple ballpark estimate of US federal and state income tax from your profile, synced accounts and the inputs below. Built for straightforward W-2 and investment situations — not tax advice."
        actions={<Segmented size="small" options={YEARS} value={year} onChange={setYear} />}
      />
      {plan.isPending ? (
        <ThemedText themeColor="textSecondary">Loading…</ThemedText>
      ) : plan.isError ? (
        <ThemedText themeColor="negative">Couldn’t load your tax estimate: {plan.error.message}</ThemedText>
      ) : (
        <TaxPlanView key={plan.data.year} plan={plan.data} onShowProfile={onShowProfile} onShowIncome={onShowIncome} />
      )}
    </>
  );
}

function TaxPlanView({
  plan,
  onShowProfile,
  onShowIncome,
}: {
  plan: TaxPlan;
  onShowProfile: () => void;
  onShowIncome: () => void;
}) {
  const accent = useAccents().orange;
  const { federal, state } = plan;
  const save = useSaveTaxSettings(plan.year);
  const [inputsOpen, setInputsOpen] = useState(() => JSON.stringify(plan.settings) === JSON.stringify(EMPTY_TAX_SETTINGS));
  const [inputsSaved, setInputsSaved] = useState(false);
  const contractorProjected = Math.round(plan.detected.projectedContractorDeposits);
  const showUseContractor = plan.missing.includes('income') && contractorProjected > 0;
  const unclear = plan.unclearAccounts;
  const missingSubtitle =
    plan.missing.length === 1 && plan.missing[0] === 'filingStatus'
      ? 'The estimate needs your filing status from your profile.'
      : plan.missing.includes('filingStatus')
        ? 'The estimate needs your filing status from your profile and earned income from Cash Flow → Income (W-2 pay is auto-estimated when paychecks are detected).'
        : 'Add your W-2 cash pay or self-employment profit under Cash Flow → Income (or enter them in Tax inputs below).';

  return (
    <>
      {unclear.length > 0 && (
        <Card style={{ borderColor: accent.fg }}>
          <View style={styles.unclearBanner}>
            <View style={[styles.unclearIcon, { backgroundColor: accent.bg }]}>
              <Icon name="info" size={18} color={accent.fg} />
            </View>
            <View style={styles.unclearBody}>
              <ThemedText type="smallBold">
                {unclear.length === 1
                  ? `Confirm account type for ${unclear[0]!.name}`
                  : `Confirm account types for ${unclear.length} investment accounts`}
              </ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                Plaid didn’t report a specific plan type for {unclear.map((a) => a.name).join(', ')}. Confirming whether{' '}
                {unclear.length === 1 ? 'it’s' : 'they’re'} a 401(k), 403(b), 457(b), IRA, Roth, or brokerage updates
                taxable dividend/gain detection and contribution limit tracking.
              </ThemedText>
              <View style={styles.buttons}>
                <Button
                  label="Set account type"
                  variant="secondary"
                  size="small"
                  onPress={() =>
                    router.push(
                      unclear.length === 1
                        ? { pathname: '/account/[id]', params: { id: unclear[0]!.id } }
                        : '/accounts',
                    )
                  }
                />
              </View>
            </View>
          </View>
        </Card>
      )}

      {plan.missing.length > 0 && showsChecklist(plan) && (
        <TaxChecklist plan={plan} onShowProfile={onShowProfile} onShowIncome={onShowIncome} />
      )}

      {plan.missing.length > 0 && !showsChecklist(plan) && (
        <Card title="A couple of details first" subtitle={missingSubtitle}>
          {showUseContractor && (
            <ThemedText type="small" themeColor="textSecondary">
              Detected {formatWholeCurrency(plan.detected.contractorDeposits)} in contractor deposits
              {plan.elapsed < 1 ? ` (~${formatWholeCurrency(contractorProjected)}/yr pace)` : ''} before business expenses.
            </ThemedText>
          )}
          {save.isError && <ThemedText themeColor="negative">{save.error.message}</ThemedText>}
          <View style={styles.buttons}>
            {plan.missing.includes('filingStatus') && <Button label="Open profile" size="small" onPress={onShowProfile} />}
            {plan.missing.includes('income') && (
              <Button
                label="Set earned income"
                size="small"
                variant={plan.missing.includes('filingStatus') ? 'secondary' : 'primary'}
                onPress={onShowIncome}
              />
            )}
            {showUseContractor && (
              <Button
                label={`Use detected (${formatWholeCurrency(contractorProjected)})`}
                variant="secondary"
                size="small"
                loading={save.isPending}
                onPress={() => save.mutate({ ...plan.settings, selfEmploymentIncome: contractorProjected })}
              />
            )}
          </View>
        </Card>
      )}

      {federal && plan.totalTax !== null && (
        <>
          <TileRow>
            <StatTile
              label={`Estimated ${plan.year} tax`}
              value={plan.totalTax}
              caption={`Federal ${formatWholeCurrency(federal.total)}${state ? ` · ${state.state} ${formatWholeCurrency(state.total)}` : ''}`}
            />
            <StatTile label="Effective rate" value={percent(plan.effectiveRate)} caption="Total tax over gross income" />
            <StatTile
              label="Marginal rate"
              value={percent(plan.marginalRate)}
              caption={`${percent(federal.bracketRate)} federal bracket${state && state.method !== 'none' ? ` · ${percent(state.bracketRate)} ${state.state}` : ''}`}
            />
            <StatTile
              label={plan.balanceDue === null ? 'At filing' : plan.balanceDue > 0 ? 'Projected to owe' : 'Projected refund'}
              value={plan.balanceDue === null ? '—' : formatWholeCurrency(Math.abs(plan.balanceDue))}
              caption={plan.balanceDue === null ? 'Enter withholding below to see' : 'After withholding at this pace'}
            />
          </TileRow>

          {!state && (
            <Card
              title="Add your state to include state tax"
              subtitle="Meld covers all 50 US states and DC. Set your state in Profile to add a state tax estimate (optional — leave blank for federal only).">
              <View style={styles.buttons}>
                <Button label="Set state in profile" size="small" variant="secondary" onPress={onShowProfile} />
              </View>
            </Card>
          )}

          <TaxChecklist plan={plan} onShowProfile={onShowProfile} onShowIncome={onShowIncome} />

          <Suggestions suggestions={plan.suggestions} />

          <View style={styles.columns}>
            <IncomeCard plan={plan} onShowIncome={onShowIncome} style={styles.half} />
            <TaxCard plan={plan} style={styles.half} />
          </View>

          <BracketLadder federal={federal} year={plan.federalTablesYear ?? plan.year} />
        </>
      )}

      {plan.harvest.length > 0 && <HarvestCard candidates={plan.harvest} />}

      <TaxInputs
        key={JSON.stringify(plan.settings)}
        plan={plan}
        open={inputsOpen}
        onToggle={() => setInputsOpen((o) => !o)}
        saved={inputsSaved}
        onSaved={setInputsSaved}
      />

      <LimitationsCard />

      {plan.notes.length > 0 && (
        <View style={styles.notes}>
          {plan.notes.map((n) => (
            <ThemedText key={n} type="small" themeColor="textSecondary">
              {n}
            </ThemedText>
          ))}
        </View>
      )}
    </>
  );
}

const ICONS = { warning: 'info', save: 'sparkles', info: 'info' } as const;
const ACCENTS = { warning: 'orange', save: 'green', info: 'blue' } as const;

function Suggestions({ suggestions }: { suggestions: TaxSuggestion[] }) {
  if (!suggestions.length) return null;
  return (
    <View style={styles.suggestions}>
      <ThemedText type="cardTitle">Common planning checks</ThemedText>
      <ThemedText type="small" themeColor="textSecondary">
        Simple rules applied to your numbers for common W-2 and investment moves—estimates only, not tax advice. Confirm with tax software or a CPA before acting.
      </ThemedText>
      {suggestions.map((s) => (
        <InsightCallout
          key={s.id}
          icon={ICONS[s.kind]}
          accent={ACCENTS[s.kind]}
          title={s.impact !== null && s.impact > 0 ? `${s.title} · saves about ${formatWholeCurrency(s.impact)}` : s.title}
          body={s.detail}
          question={s.question}
          action="Ask"
        />
      ))}
    </View>
  );
}

function IncomeCard({ plan, onShowIncome, style }: { plan: TaxPlan; onShowIncome: () => void; style?: object }) {
  const theme = useTheme();
  const save = useSaveTaxSettings(plan.year);
  const income = plan.income!;
  const d = plan.detected;
  const projected = plan.elapsed < 1;
  const contractorProjected = Math.round(d.projectedContractorDeposits);
  const enteredGross =
    plan.incomeSources.wages === 'override'
      ? (plan.settings.wagesOverride ?? 0)
      : plan.incomeSources.wages === 'profile'
        ? (plan.incomeSources.profileWages ?? 0)
        : 0;
  const showContractorStrip = d.contractorDeposits > 0 && income.selfEmployment === 0;
  const showPaycheckMismatchStrip =
    d.paychecks > 0 &&
    plan.incomeSources.wages !== 'estimated' &&
    enteredGross < d.projectedPaychecks &&
    d.estimatedGrossWages > 0;

  const k401Note = income.pretax401k > 0 ? `, less ${formatWholeCurrency(income.pretax401k)} pre-tax 401(k)` : '';
  const wagesNote =
    plan.incomeSources.wages === 'estimated'
      ? `Auto-estimated (~${formatWholeCurrency(d.estimatedGrossWages)} gross from ${formatWholeCurrency(d.paychecks)} net paychecks${k401Note})`
      : plan.incomeSources.wages === 'override'
        ? `${plan.year} override (${formatWholeCurrency(plan.settings.wagesOverride ?? 0)} gross${k401Note})`
        : plan.incomeSources.wages === 'profile'
          ? `From Income baseline (${formatWholeCurrency(plan.incomeSources.profileWages ?? 0)} gross${k401Note})`
          : undefined;
  const showWagesRow = income.wages !== 0 || d.paychecks > 0 || plan.incomeSources.wages !== 'none';

  const rows: [string, number, string?, boolean?][] = [
    ['Wages', income.wages, wagesNote, showWagesRow],
    [
      'RSU vesting',
      income.rsuVesting,
      `${formatWholeCurrency(d.rsuVestedYtd)} vested so far, ${formatWholeCurrency(d.rsuScheduledRemaining)} scheduled · from Equity`,
    ],
    [
      'Self-employment',
      income.selfEmployment,
      plan.incomeSources.selfEmployment === 'override' ? `${plan.year} override` : 'From Income baseline',
    ],
    ['Interest', income.interest, `${formatWholeCurrency(d.interest)} so far`],
    ['Qualified dividends', income.qualifiedDividends, `${formatWholeCurrency(d.qualifiedDividends)} so far, taxable accounts`],
    ['Ordinary dividends', income.ordinaryDividends, `${formatWholeCurrency(d.ordinaryDividends)} so far`],
    [
      'Short-term gains',
      income.shortTermGains,
      plan.settings.realizedGainsOverride ? 'From your broker' : `${signed(d.realizedShortTerm)} realized`,
    ],
    [
      'Long-term gains',
      income.longTermGains,
      plan.settings.realizedGainsOverride
        ? 'From your broker, plus fund distributions'
        : `${signed(d.realizedLongTerm)} realized, ${formatWholeCurrency(d.capitalGainDistributions)} fund distributions`,
    ],
    ['Other income', income.other],
    ['HSA (deducted)', -income.hsa],
  ];

  const comparisonParts = [
    !showPaycheckMismatchStrip && d.paychecks > 0 ? `${formatWholeCurrency(d.paychecks)} of paychecks` : null,
    !showContractorStrip && d.contractorDeposits > 0 ? `${formatWholeCurrency(d.contractorDeposits)} of contractor deposits` : null,
  ].filter(Boolean);

  return (
    <Card title={`Income for ${plan.year}`} subtitle={projected ? `Projected for the full year from what’s in through ${formatDate(plan.asOf)}` : undefined} style={style}>
      <View>
        {rows
          .filter(([, amount, , force]) => force || amount !== 0)
          .map(([label, amount, note]) => (
            <Line key={label} label={label} value={signed(amount)} note={note} />
          ))}
        <Line label="Federal AGI" value={formatWholeCurrency(plan.federal!.agi)} strong />
      </View>
      {showContractorStrip && (
        <View style={[styles.depositStrip, { backgroundColor: theme.background, borderColor: theme.border }]}>
          <ThemedText type="small" themeColor="textSecondary">
            Detected {formatWholeCurrency(d.contractorDeposits)} in contractor deposits
            {projected ? ` (~${formatWholeCurrency(contractorProjected)}/yr pace)` : ''} before business expenses.
          </ThemedText>
          <View style={styles.buttons}>
            <Button
              label={`Use detected (${formatWholeCurrency(contractorProjected)})`}
              variant="secondary"
              size="small"
              loading={save.isPending}
              onPress={() => save.mutate({ ...plan.settings, selfEmploymentIncome: contractorProjected })}
            />
          </View>
        </View>
      )}
      {showPaycheckMismatchStrip && (
        <View style={[styles.depositStrip, { backgroundColor: theme.background, borderColor: theme.border }]}>
          <ThemedText type="small" themeColor="textSecondary">
            Detected {formatWholeCurrency(d.paychecks)} in net paychecks
            {projected ? ` (~${formatWholeCurrency(Math.round(d.projectedPaychecks))}/yr pace)` : ''}, which exceeds your{' '}
            {formatWholeCurrency(enteredGross)} W-2 gross.
          </ThemedText>
          <View style={styles.buttons}>
            <Button
              label={`Use ~${formatWholeCurrency(d.estimatedGrossWages)} gross estimate`}
              variant="secondary"
              size="small"
              loading={save.isPending}
              onPress={() => save.mutate({ ...plan.settings, wagesOverride: d.estimatedGrossWages })}
            />
            <Button label="Edit gross income" variant="secondary" size="small" onPress={onShowIncome} />
          </View>
        </View>
      )}
      {save.isError && <ThemedText type="small" themeColor="negative">{save.error.message}</ThemedText>}
      {comparisonParts.length > 0 && (
        <ThemedText type="small" themeColor="textSecondary">
          For comparison, bank deposits so far this year: {comparisonParts.join(' and ')} (net deposits after withholding).
        </ThemedText>
      )}
    </Card>
  );
}

function TaxCard({ plan, style }: { plan: TaxPlan; style?: object }) {
  const f = plan.federal!;
  const s = plan.state;
  const parts: [string, number][] = [
    ['Ordinary income tax', f.ordinaryTax],
    ['Capital gains and qualified dividends', f.capitalGainsTax],
    ['Net investment income tax', f.netInvestmentIncomeTax],
    ['Additional Medicare tax', f.additionalMedicareTax],
    ['Self-employment tax', f.selfEmploymentTax],
    ['Child tax credit', -f.childTaxCredit],
  ];
  return (
    <Card title="How it adds up" subtitle={plan.federalTablesYear ? `Using ${plan.federalTablesYear} federal tables` : undefined} style={style}>
      <View>
        <Line label={f.itemized ? 'Itemized deductions' : 'Standard deduction'} value={signed(-f.deduction)} />
        <Line label="Taxable income" value={formatWholeCurrency(f.taxableIncome)} strong />
        {parts
          .filter(([, amount]) => amount !== 0)
          .map(([label, amount]) => (
            <Line key={label} label={label} value={signed(amount)} />
          ))}
        <Line label="Federal tax" value={formatWholeCurrency(f.total)} strong />
        {s && (
          <>
            <Line
              label={`${s.state} tax`}
              value={formatWholeCurrency(s.total)}
              note={
                s.method === 'none'
                  ? 'No state income tax on wages'
                  : s.method === 'flat'
                    ? `Your ${percent(s.bracketRate)} custom state/local rate on federal AGI`
                    : `On ${formatWholeCurrency(s.taxableIncome)} taxable${s.tablesYear ? `, ${s.tablesYear} brackets` : ''}`
              }
              strong
            />
          </>
        )}
        <Line label="Total" value={formatWholeCurrency(plan.totalTax)} strong />
      </View>
    </Card>
  );
}

function Line({ label, value, note, strong }: { label: string; value: string; note?: string; strong?: boolean }) {
  const theme = useTheme();
  return (
    <View style={[styles.line, { borderTopColor: theme.border }]}>
      <View style={styles.lineLabel}>
        <ThemedText type={strong ? 'smallBold' : 'small'}>{label}</ThemedText>
        {note && (
          <ThemedText type="small" themeColor="textSecondary">
            {note}
          </ThemedText>
        )}
      </View>
      <ThemedText type={strong ? 'smallBold' : 'small'} style={styles.num}>
        {value}
      </ThemedText>
    </View>
  );
}

/** Each federal bracket, filled as far as your ordinary income reaches. */
function BracketLadder({ federal, year }: { federal: FederalTax; year: number }) {
  const viz = useVizColors();
  const theme = useTheme();
  const shown = federal.brackets.filter((b, i) => b.taxed > 0 || federal.brackets[i - 1]?.taxed);
  return (
    <Card
      title="Where your income lands"
      subtitle={`${year} federal brackets for ordinary income. Long-term gains and qualified dividends stack on top at 0/15/20%.`}>
      <View style={styles.ladder}>
        {shown.map((b) => {
          const width = b.upTo === null ? null : b.upTo - b.from;
          const fill = width === null ? (b.taxed > 0 ? 1 : 0) : b.taxed / width;
          const current = b.rate === federal.bracketRate;
          const range = b.upTo === null ? `over ${formatWholeCurrency(b.from)}` : `${formatWholeCurrency(b.from)}–${formatWholeCurrency(b.upTo)}`;
          return (
            <View
              key={b.rate}
              style={styles.rung}
              accessible
              accessibilityLabel={`${percent(b.rate)} bracket, ${range}: ${formatWholeCurrency(b.taxed)} of your income`}>
              <ThemedText type={current ? 'smallBold' : 'small'} style={styles.rate}>
                {percent(b.rate)}
              </ThemedText>
              <View style={[styles.track, { backgroundColor: viz.track }]}>
                <View style={[styles.fill, { width: `${Math.min(1, fill) * 100}%`, backgroundColor: viz.series1 }]} />
              </View>
              <ThemedText type="small" themeColor="textSecondary" style={styles.range} numberOfLines={1}>
                {range}
              </ThemedText>
              <ThemedText type={current ? 'smallBold' : 'small'} style={styles.num}>
                {formatWholeCurrency(b.taxed)}
              </ThemedText>
            </View>
          );
        })}
      </View>
      <ThemedText type="small" themeColor="textSecondary" style={{ borderTopColor: theme.border }}>
        {federal.bracketRoom === null
          ? 'You’re in the top bracket.'
          : `${formatWholeCurrency(federal.bracketRoom)} more ordinary income stays in the ${percent(federal.bracketRate)} bracket.`}
        {federal.zeroRateGainRoom > 0 ? ` Up to ${formatWholeCurrency(federal.zeroRateGainRoom)} of long-term gains would be taxed at 0%.` : ''}
      </ThemedText>
    </Card>
  );
}

function HarvestCard({ candidates }: { candidates: HarvestCandidate[] }) {
  const total = candidates.reduce((s, c) => s + c.gain, 0);
  return (
    <Card
      title="Holdings with losses"
      subtitle={`${formatWholeCurrency(-total)} of unrealized losses in taxable accounts. Purchases in the last 30 days, in any account, would make a sale a wash sale.`}>
      <View>
        {candidates.slice(0, 12).map((c) => (
          <Line
            key={`${c.accountName}|${c.ticker ?? c.name}`}
            label={`${c.ticker ?? c.name ?? 'Unknown'} · ${c.accountName}`}
            value={signed(c.gain)}
            note={[
              `${formatWholeCurrency(c.value)} now, ${formatWholeCurrency(c.costBasis)} cost`,
              c.shortTermShare > 0 ? `${percent(c.shortTermShare)} short-term` : 'long-term',
              c.recentPurchase ? `bought ${formatDate(c.recentPurchase)}: wash-sale risk` : null,
              c.recentVest ? `RSU vested ${formatDate(c.recentVest)}: wash-sale risk` : null,
              c.upcomingVest ? `RSU vests ${formatDate(c.upcomingVest)}: wash-sale risk` : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          />
        ))}
      </View>
    </Card>
  );
}

// --- Inputs ------------------------------------------------------------------------

type MoneyField = Exclude<keyof TaxSettings, 'hsaCoverage' | 'coveredByWorkplacePlan' | 'realizedGainsOverride'>;

const MONEY_FIELDS: { key: MoneyField; label: string; group: 'earned' | 'pretax' | 'paid' | 'deductions' }[] = [
  { key: 'wagesOverride', label: 'W-2 cash pay (gross)', group: 'earned' },
  { key: 'selfEmploymentIncome', label: 'Self-employment profit', group: 'earned' },
  { key: 'otherIncome', label: 'Other taxable income', group: 'earned' },
  { key: 'pretax401k', label: 'Pre-tax 401(k), full year', group: 'pretax' },
  { key: 'hsaContributions', label: 'HSA contributions, full year', group: 'pretax' },
  { key: 'federalWithheld', label: 'Federal withheld so far', group: 'paid' },
  { key: 'stateWithheld', label: 'State withheld so far', group: 'paid' },
  { key: 'federalEstimatedPayments', label: 'Federal estimated payments', group: 'paid' },
  { key: 'stateEstimatedPayments', label: 'State estimated payments', group: 'paid' },
  { key: 'propertyTax', label: 'Property tax', group: 'deductions' },
  { key: 'otherItemized', label: 'Mortgage interest, charity, other itemized', group: 'deductions' },
  { key: 'stateFlatRate', label: 'Custom state & local rate (%)', group: 'deductions' },
];

const str = (v: number | null) => (v === null ? '' : String(v));
const num = (s: string) => (s.trim() ? Number(s.replace(/[$,%\s]/g, '').replace('−', '-')) : null);

function TaxInputs({
  plan,
  open,
  onToggle,
  saved,
  onSaved,
}: {
  plan: TaxPlan;
  open: boolean;
  onToggle: () => void;
  saved: boolean;
  onSaved: (v: boolean) => void;
}) {
  const initial = plan.settings;
  const save = useSaveTaxSettings(plan.year);
  const [text, setText] = useState(() => Object.fromEntries(MONEY_FIELDS.map((f) => [f.key, str(initial[f.key])])) as Record<MoneyField, string>);
  const [hsaCoverage, setHsaCoverage] = useState(initial.hsaCoverage);
  const [covered, setCovered] = useState(initial.coveredByWorkplacePlan);
  const [shortTerm, setShortTerm] = useState(str(initial.realizedGainsOverride?.shortTerm ?? null));
  const [longTerm, setLongTerm] = useState(str(initial.realizedGainsOverride?.longTerm ?? null));

  const values = Object.fromEntries(MONEY_FIELDS.map((f) => [f.key, num(text[f.key])])) as Record<MoneyField, number | null>;
  const invalid = Object.fromEntries(
    MONEY_FIELDS.map((f) => {
      const v = values[f.key];
      return [f.key, v !== null && !(Number.isFinite(v) && v >= 0 && (f.key !== 'stateFlatRate' || v <= 20))];
    }),
  ) as Record<MoneyField, boolean>;
  const gains = { shortTerm: num(shortTerm), longTerm: num(longTerm) };
  const invalidGains = [gains.shortTerm, gains.longTerm].some((g) => g !== null && !Number.isFinite(g));
  const valid = !Object.values(invalid).some(Boolean) && !invalidGains;

  // Hints show what Meld will use when a field is left blank.
  const d = plan.detected;
  const contractorProjected = Math.round(d.projectedContractorDeposits);
  const placeholders: Partial<Record<MoneyField, string>> = {
    wagesOverride:
      plan.incomeSources.profileWages !== null
        ? `${formatWholeCurrency(plan.incomeSources.profileWages)} (from Income baseline)`
        : d.estimatedGrossWages > 0
          ? `~${formatWholeCurrency(d.estimatedGrossWages)} (auto-estimated)`
          : '$',
    selfEmploymentIncome:
      plan.incomeSources.profileSelfEmployment !== null
        ? `${formatWholeCurrency(plan.incomeSources.profileSelfEmployment)} (from Income baseline)`
        : '$0',
    otherIncome: 'IRA withdrawals, conversions, rent',
    pretax401k: plan.income ? `${formatWholeCurrency(plan.income.pretax401k)} (projected)` : undefined,
    hsaContributions: d.hsaContributions ? `${formatWholeCurrency(d.hsaContributions)} (so far)` : undefined,
    stateFlatRate:
      plan.state?.method === 'tables'
        ? 'Auto (built-in tables)'
        : plan.state?.method === 'none'
          ? '0% (no state income tax)'
          : '%',
  };

  function submit() {
    if (!valid) return;
    onSaved(false);
    const settings: TaxSettings = {
      ...values,
      hsaCoverage,
      coveredByWorkplacePlan: covered,
      realizedGainsOverride:
        gains.shortTerm === null && gains.longTerm === null ? null : { shortTerm: gains.shortTerm ?? 0, longTerm: gains.longTerm ?? 0 },
    };
    save.mutate(settings, { onSuccess: () => onSaved(true) });
  }

  const fields = (group: 'earned' | 'pretax' | 'paid' | 'deductions') => (
    <Row>
      {MONEY_FIELDS.filter((f) => f.group === group).map((f) => (
        <Field key={f.key} label={f.label} invalid={invalid[f.key]}>
          <Input
            value={text[f.key]}
            onChangeText={(v) => {
              onSaved(false);
              setText((all) => ({ ...all, [f.key]: v }));
            }}
            placeholder={placeholders[f.key] ?? (f.key === 'stateFlatRate' ? '%' : '$')}
            keyboardType="decimal-pad"
            inputMode="decimal"
          />
          {f.key === 'selfEmploymentIncome' && d.contractorDeposits > 0 && (
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                onSaved(false);
                setText((all) => ({ ...all, selfEmploymentIncome: String(contractorProjected) }));
              }}>
              <ThemedText type="small" themeColor="tint">
                Fill detected ({formatWholeCurrency(contractorProjected)})
              </ThemedText>
            </Pressable>
          )}
        </Field>
      ))}
    </Row>
  );

  return (
    <Card
      title={`Tax inputs for ${plan.year}`}
      subtitle="Overrides for this tax year and inputs Meld can’t see in your accounts. Leave blank to use your Profile or auto-detected figures."
      action={<Button label={open ? 'Hide' : 'Edit'} variant="secondary" size="small" onPress={onToggle} />}>
      {open && (
        <>
          <ThemedText type="smallBold">Income and pre-tax savings</ThemedText>
          {fields('earned')}
          {fields('pretax')}
          <Row>
            <Field label="HSA coverage">
              <View style={styles.chips}>
                <Chip label="Self-only" selected={hsaCoverage === 'self'} onPress={() => setHsaCoverage(hsaCoverage === 'self' ? null : 'self')} />
                <Chip label="Family" selected={hsaCoverage === 'family'} onPress={() => setHsaCoverage(hsaCoverage === 'family' ? null : 'family')} />
              </View>
            </Field>
            <Field label="Workplace retirement plan">
              <View style={styles.chips}>
                <Chip label="Covered" selected={covered === true} onPress={() => setCovered(covered === true ? null : true)} />
                <Chip label="Not covered" selected={covered === false} onPress={() => setCovered(covered === false ? null : false)} />
              </View>
            </Field>
          </Row>
          <ThemedText type="smallBold">Paid so far</ThemedText>
          {fields('paid')}
          <ThemedText type="smallBold">Deductions</ThemedText>
          {fields('deductions')}
          <ThemedText type="smallBold">Realized gains from your broker</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            Replaces Meld’s estimate of {signed(d.realizedShortTerm)} short-term and {signed(d.realizedLongTerm)} long-term. Losses are negative.
          </ThemedText>
          <Row>
            <Field label="Short-term" invalid={gains.shortTerm !== null && !Number.isFinite(gains.shortTerm)}>
              <Input value={shortTerm} onChangeText={setShortTerm} placeholder="$" keyboardType="numbers-and-punctuation" inputMode="decimal" />
            </Field>
            <Field label="Long-term" invalid={gains.longTerm !== null && !Number.isFinite(gains.longTerm)}>
              <Input value={longTerm} onChangeText={setLongTerm} placeholder="$" keyboardType="numbers-and-punctuation" inputMode="decimal" />
            </Field>
          </Row>
          {save.isError && <ThemedText themeColor="negative">{save.error.message}</ThemedText>}
          <View style={styles.buttons}>
            <Button label="Save and update estimate" disabled={!valid} loading={save.isPending} onPress={submit} />
            {saved && (
              <ThemedText type="small" themeColor="textSecondary">
                Saved.
              </ThemedText>
            )}
          </View>
        </>
      )}
    </Card>
  );
}

const LIMITATIONS = [
  ['Pass-through & business filings', 'K-1s (partnerships, S-corps, trusts), Schedule C business expenses, QBI (§199A), and rental depreciation or passive loss rules.'],
  ['Complex investments & equity', 'REIT §199A or return-of-capital splits, AMT, ISOs / ESPP dispositions, prior-year capital loss carryforwards, and specific broker tax lots (Meld estimates average cost).'],
  ['Local & specialized state rules', 'City and county income taxes (NYC, Maryland counties, PA/OH/IN locals — use the custom rate override above), multi-state returns, state-specific credits/deductions, and Washington’s capital gains tax.'],
  ['Non-US tax systems', 'Meld models US federal and state income taxes only.'],
] as const;

function LimitationsCard() {
  return (
    <Card
      title="What this simple estimate doesn’t cover"
      subtitle="If any of these apply to your return, treat Meld’s numbers as rough context and use tax software or a CPA.">
      <View style={styles.limitations}>
        {LIMITATIONS.map(([title, body]) => (
          <ThemedText key={title} type="small" themeColor="textSecondary">
            • <ThemedText type="smallBold">{title}:</ThemedText> {body}
          </ThemedText>
        ))}
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  columns: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', gap: Spacing.three },
  half: { flexGrow: 1, flexShrink: 1, flexBasis: 420, maxWidth: '100%', minWidth: 0 },
  suggestions: { gap: Spacing.two },
  line: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.two,
    paddingVertical: Spacing.two,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  lineLabel: { flex: 1, minWidth: 0, gap: Spacing.half },
  num: { minWidth: 84, textAlign: 'right', fontVariant: ['tabular-nums'] },
  ladder: { gap: Spacing.two },
  rung: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  rate: { width: 44 },
  track: { flex: 1, height: 8, borderRadius: 4, overflow: 'hidden' },
  fill: { height: '100%', borderRadius: 4 },
  range: { width: 150, textAlign: 'right' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Spacing.three },
  unclearBanner: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.two + Spacing.half },
  unclearIcon: { width: 32, height: 32, borderRadius: Spacing.two, alignItems: 'center', justifyContent: 'center', marginTop: 1 },
  unclearBody: { flex: 1, minWidth: 0, gap: Spacing.two },
  depositStrip: { gap: Spacing.two, padding: Spacing.three, borderRadius: Spacing.three, borderWidth: 1 },
  limitations: { gap: Spacing.one },
  notes: { gap: Spacing.one },
});
