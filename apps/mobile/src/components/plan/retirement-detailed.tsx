import {
  compareDetailedTaxStrategies,
  is457bSubtype,
  rmdStartAge,
  stateName,
  US_STATES,
  type ContributionSplit,
  type DetailedStrategyComparison,
  type RetirementInputs,
  type RetirementPlan,
  type RetirementProjection,
  type RetirementSummary,
  type RothConversionBracket,
  type StrategyRankReason,
  type WithdrawalOrder,
} from '@meld/shared';
import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, Switch, View } from 'react-native';

import { Button } from '@/components/button';
import { Card } from '@/components/card';
import { Chip } from '@/components/chip';
import { Dropdown } from '@/components/dropdown';
import { Field, Input, Row } from '@/components/form-fields';
import { Icon } from '@/components/icon';
import { WithTip } from '@/components/info-tip';
import { TIPS } from '@/components/plan/retirement-tips';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useAccents } from '@/hooks/use-accents';
import { useTheme } from '@/hooks/use-theme';
import { formatCompactCurrency, formatWholeCurrency } from '@/lib/format';
import { getOrCompute, strategyCompareCache } from '@/lib/retirement-cache';

export const WITHDRAWAL_ORDER_OPTIONS: { value: WithdrawalOrder; label: string; desc: string }[] = [
  {
    value: 'taxable_first',
    label: 'Taxable first',
    desc: 'Spend brokerage cash first, then pre-tax (401(k)/IRA), saving tax-free Roth for last.',
  },
  {
    value: 'bracket_fill',
    label: 'Fill low tax bracket',
    desc: 'Draw pre-tax up to the 12% bracket (or conversion ceiling) first, then taxable, then Roth.',
  },
  {
    value: 'pretax_first',
    label: 'Pre-tax first',
    desc: 'Spend traditional 401(k)/IRA accounts first to shrink future required withdrawals (RMDs).',
  },
  {
    value: 'pro_rata',
    label: 'Proportional',
    desc: 'Draw evenly across pre-tax, Roth, and taxable accounts in proportion to their balances.',
  },
];

const CONVERSION_OPTIONS: { value: RothConversionBracket | null; label: string }[] = [
  { value: null, label: 'Off' },
  { value: 12, label: 'Up to 12%' },
  { value: 22, label: 'Up to 22%' },
  { value: 24, label: 'Up to 24%' },
];

const STATE_OPTIONS = [
  { value: '', label: 'Same as Profile' },
  ...US_STATES.map((s) => ({ value: s.code, label: `${s.name} (${s.code})` })),
];

const ORDER_LABELS = Object.fromEntries(WITHDRAWAL_ORDER_OPTIONS.map((o) => [o.value, o.label])) as Record<WithdrawalOrder, string>;
const CONVERSION_LABELS = new Map<RothConversionBracket | null, string>(
  CONVERSION_OPTIONS.map((o) => [o.value, o.label]),
);

function formatTaxShort(tax: number): string {
  const rounded = Math.round(tax);
  if (rounded >= 999_500) return `$${(rounded / 1_000_000).toFixed(2)}M`;
  if (rounded >= 100_000) return `$${Math.round(rounded / 1_000)}K`;
  return formatWholeCurrency(rounded);
}

function orderBadgeLabel(reason: StrategyRankReason): string {
  if (reason === 'lasts_longest') return 'Lasts longest';
  if (reason === 'avoids_penalty') return 'No penalty';
  return 'Lowest tax';
}

function strategySummaryLabel(order: WithdrawalOrder, bracket: RothConversionBracket | null): string {
  const orderName = ORDER_LABELS[order];
  const convName = CONVERSION_LABELS.get(bracket) ?? 'Off';
  return bracket === null ? `${orderName} (no conversions)` : `${orderName} + ${convName} conversions`;
}

function describeOverallRecommendation(cmp: DetailedStrategyComparison): {
  alreadyBest: boolean;
  headline: string;
  detail: string;
  tradeoff: string | null;
} | null {
  const overall = cmp.bestOverall;
  if (!overall) return null;
  const best = overall.outcome;
  const cur = cmp.current;
  const sameSurvival = best.depletionAge === cur.depletionAge;
  const samePenaltyStatus = (best.lifetimeEarlyPenalty === 0) === (cur.lifetimeEarlyPenalty === 0);
  const alreadyBest = sameSurvival && samePenaltyStatus && cur.lifetimeTax - best.lifetimeTax <= 1_000;

  if (alreadyBest) {
    const reasonText =
      overall.reason === 'lasts_longest'
        ? 'lasts the longest'
        : overall.reason === 'avoids_penalty'
          ? `avoids early penalties (${formatWholeCurrency(cur.lifetimeTax)} est. lifetime tax)`
          : `gives the lowest est. lifetime tax (${formatWholeCurrency(cur.lifetimeTax)})`;
    return {
      alreadyBest: true,
      headline: 'Best for your plan',
      detail: `Current setup ${reasonText}.`,
      tradeoff: null,
    };
  }

  const name = strategySummaryLabel(best.withdrawalOrder, best.rothConversionBracket);
  let detail: string;
  if (best.depletionAge === null && cur.depletionAge !== null) {
    detail = `${name} avoids running short at age ${cur.depletionAge}.`;
  } else if (best.depletionAge !== null && cur.depletionAge !== null && best.depletionAge > cur.depletionAge) {
    detail = `${name} stretches your savings to age ${best.depletionAge} (vs. ${cur.depletionAge}).`;
  } else if (cur.lifetimeEarlyPenalty > 0 && best.lifetimeEarlyPenalty === 0) {
    const saved = cur.lifetimeTax - best.lifetimeTax;
    detail =
      saved > 1_000
        ? `${name} avoids ${formatWholeCurrency(cur.lifetimeEarlyPenalty)} in early penalties and lowers est. tax by ${formatWholeCurrency(saved)}.`
        : `${name} avoids ${formatWholeCurrency(cur.lifetimeEarlyPenalty)} in early penalties before 59½.`;
  } else {
    const saved = Math.max(0, cur.lifetimeTax - best.lifetimeTax);
    detail = `${name} lowers est. lifetime tax by ${formatWholeCurrency(saved)} (to ${formatWholeCurrency(best.lifetimeTax)}).`;
  }

  const tradeoff =
    best.rothConversionBracket !== null && best.endingBalance < cur.endingBalance - 10_000
      ? 'Paying conversion taxes earlier cuts lifetime taxes and future RMDs, with a slightly lower ending balance from earlier tax payments.'
      : null;

  return {
    alreadyBest: false,
    headline: 'Recommended for your plan',
    detail,
    tradeoff,
  };
}

export type DetailedSettingsDraft = {
  withdrawalOrder: WithdrawalOrder;
  rothConversionBracket: RothConversionBracket | null;
  contributionSplit: ContributionSplit | null;
  includeCatchUps: boolean;
  retirementState: string | null;
  taxableBasisText: string;
  rothBasisText: string;
  penaltyFreeEarlyAccess: boolean;
};

/** Detailed mode settings: drawdown strategy, Roth conversions, contribution mix, and early-access rules. */
export function RetirementDetailedSettings({
  draft,
  summary,
  inputs,
  projection,
  firstRetireAge,
  invalidTaxableBasis,
  invalidRothBasis,
  onChange,
  onShowProfile,
}: {
  draft: DetailedSettingsDraft;
  summary: RetirementSummary;
  inputs: RetirementInputs | null;
  projection: RetirementProjection | null;
  firstRetireAge: number;
  invalidTaxableBasis: boolean;
  invalidRothBasis: boolean;
  onChange: (patch: Partial<DetailedSettingsDraft>) => void;
  onShowProfile: () => void;
}) {
  const theme = useTheme();
  const accents = useAccents();
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const d = summary.defaults;
  const included = summary.accounts.filter((a) => a.included);
  const pretax457b = included
    .filter((a) => a.taxTreatment === 'tax_deferred' && is457bSubtype(a.subtype))
    .reduce((s, a) => s + a.value, 0);
  const effectiveState = draft.retirementState ?? d.state;
  const startRmd = d.birthYear !== null ? rmdStartAge(d.birthYear) : 75;
  const split = draft.contributionSplit;
  const showAdvanced =
    advancedOpen ||
    firstRetireAge < 60 ||
    !!draft.taxableBasisText.trim() ||
    !!draft.rothBasisText.trim() ||
    draft.penaltyFreeEarlyAccess ||
    invalidTaxableBasis ||
    invalidRothBasis;

  const comparison = useMemo(
    () =>
      inputs?.detailed
        ? getOrCompute(strategyCompareCache, JSON.stringify(inputs), () => compareDetailedTaxStrategies(inputs))
        : null,
    [inputs],
  );
  const recommendation = useMemo(() => (comparison ? describeOverallRecommendation(comparison) : null), [comparison]);
  const bestConvOutcome =
    comparison?.bestConversion
      ? comparison.byConversion.find((c) => c.rothConversionBracket === comparison.bestConversion!.bracket) ?? null
      : null;
  const offConvOutcome = comparison?.byConversion.find((c) => c.rothConversionBracket === null) ?? null;

  const setSplitField = (key: keyof ContributionSplit, raw: string) => {
    const val = raw.trim() ? Number(raw.replace(/[^0-9.]/g, '')) : 0;
    const clamped = Number.isFinite(val) ? Math.min(100, Math.max(0, Math.round(val))) : 0;
    const base = split ?? { pretax: 70, roth: 20, taxable: 10 };
    onChange({ contributionSplit: { ...base, [key]: clamped } });
  };
  const splitTotal = split ? split.pretax + split.roth + split.taxable : null;

  return (
    <View style={styles.wrap}>
      {projection?.taxSummary && (
        <View style={[styles.readoutCard, { backgroundColor: theme.backgroundElement, borderColor: theme.detailedBorder }]}>
          <View style={styles.readoutMetrics}>
            <View style={styles.readoutItem}>
              <WithTip tip={TIPS.estimatedTaxes}>
                <ThemedText type="small" themeColor="textSecondary">
                  Est. lifetime tax
                </ThemedText>
              </WithTip>
              <ThemedText type="smallBold" style={[styles.readoutValue, { color: accents.purple.fg }]}>
                {formatCompactCurrency(projection.taxSummary.lifetimeTax)} (~
                {Math.round(projection.taxSummary.effectiveTaxRate * 100)}%)
              </ThemedText>
            </View>
            <View style={styles.readoutItem}>
              <ThemedText type="small" themeColor="textSecondary">
                Total RMDs (age {startRmd}+)
              </ThemedText>
              <ThemedText type="smallBold" style={styles.readoutValue}>
                {formatCompactCurrency(projection.taxSummary.lifetimeRmd)}
              </ThemedText>
            </View>
            {projection.taxSummary.lifetimeRothConversions > 0 && (
              <View style={styles.readoutItem}>
                <ThemedText type="small" themeColor="textSecondary">
                  Roth conversions
                </ThemedText>
                <ThemedText type="smallBold" style={styles.readoutValue}>
                  {formatCompactCurrency(projection.taxSummary.lifetimeRothConversions)}
                </ThemedText>
              </View>
            )}
            {projection.taxSummary.lifetimeEarlyPenalty > 0 && (
              <View style={styles.readoutItem}>
                <ThemedText type="small" themeColor="warning">
                  Early penalties (&lt;59½)
                </ThemedText>
                <ThemedText type="smallBold" themeColor="warning" style={styles.readoutValue}>
                  {formatCompactCurrency(projection.taxSummary.lifetimeEarlyPenalty)}
                </ThemedText>
              </View>
            )}
          </View>
          <ThemedText type="small" themeColor="textSecondary">
            Using {d.filingStatus ? d.filingStatus.replace(/_/g, ' ') : 'single'} brackets
            {effectiveState ? ` and ${stateName(effectiveState) ?? effectiveState} state tax` : ' (federal only)'}.
          </ThemedText>
        </View>
      )}

      <Card
        title="Withdrawal order & Roth conversions"
        tip={TIPS.withdrawalOrder}
        subtitle="Choose which account bucket you draw from first once retired.">
        {recommendation && comparison?.bestOverall ? (
          <View
            style={[
              styles.recBanner,
              {
                backgroundColor: recommendation.alreadyBest ? accents.green.bg : accents.purple.bg,
                borderColor: recommendation.alreadyBest ? 'transparent' : theme.detailedBorder,
              },
            ]}>
            <View style={styles.recMain}>
              <View style={styles.recIcon}>
                <Icon
                  name={recommendation.alreadyBest ? 'check' : 'sparkles'}
                  size={16}
                  color={recommendation.alreadyBest ? accents.green.fg : accents.purple.fg}
                />
              </View>
              <View style={styles.recTextWrap}>
                <ThemedText
                  type="smallBold"
                  style={{ color: recommendation.alreadyBest ? accents.green.fg : accents.purple.fg }}>
                  {recommendation.headline}
                </ThemedText>
                <ThemedText type="small">{recommendation.detail}</ThemedText>
                {recommendation.tradeoff && (
                  <ThemedText type="small" themeColor="textSecondary">
                    {recommendation.tradeoff}
                  </ThemedText>
                )}
              </View>
            </View>
            {!recommendation.alreadyBest && (
              <Button
                label="Apply"
                size="small"
                variant="secondary"
                onPress={() =>
                  onChange({
                    withdrawalOrder: comparison.bestOverall!.outcome.withdrawalOrder,
                    rothConversionBracket: comparison.bestOverall!.outcome.rothConversionBracket,
                  })
                }
              />
            )}
          </View>
        ) : comparison ? (
          <ThemedText type="small" themeColor="textSecondary">
            All withdrawal and conversion options produce similar estimated taxes for your current account mix.
          </ThemedText>
        ) : null}

        <View style={styles.orderList}>
          {WITHDRAWAL_ORDER_OPTIONS.map((opt) => {
            const selected = draft.withdrawalOrder === opt.value;
            const outcome = comparison?.byOrder.find((o) => o.withdrawalOrder === opt.value) ?? null;
            const isBest = comparison?.bestOrder?.order === opt.value;
            return (
              <Pressable
                key={opt.value}
                onPress={() => onChange({ withdrawalOrder: opt.value })}
                accessibilityRole="radio"
                accessibilityState={{ checked: selected }}
                style={({ hovered, pressed }) => [
                  styles.orderOption,
                  {
                    backgroundColor: selected ? accents.purple.bg : theme.backgroundElement,
                    borderColor: selected ? accents.purple.fg : hovered ? theme.textSecondary : theme.border,
                  },
                  pressed && styles.pressed,
                ]}>
                <View style={styles.orderHead}>
                  <View style={styles.orderHeadLeft}>
                    <View
                      style={[
                        styles.radio,
                        { borderColor: selected ? accents.purple.fg : theme.border },
                      ]}>
                      {selected && <View style={[styles.radioDot, { backgroundColor: accents.purple.fg }]} />}
                    </View>
                    <ThemedText type="smallBold">{opt.label}</ThemedText>
                    {isBest && comparison?.bestOrder && (
                      <View style={[styles.badge, { backgroundColor: accents.green.bg }]}>
                        <ThemedText type="smallBold" style={[styles.badgeText, { color: accents.green.fg }]}>
                          {orderBadgeLabel(comparison.bestOrder.reason)}
                        </ThemedText>
                      </View>
                    )}
                  </View>
                  {outcome && (
                    <ThemedText
                      type="small"
                      themeColor={outcome.depletionAge !== null ? 'negative' : 'textSecondary'}
                      style={styles.orderMetric}>
                      {outcome.depletionAge !== null
                        ? `Runs short at ${outcome.depletionAge} · ${formatTaxShort(outcome.lifetimeTax)} tax`
                        : `${formatWholeCurrency(outcome.lifetimeTax)} tax`}
                    </ThemedText>
                  )}
                </View>
                <ThemedText type="small" themeColor="textSecondary" style={styles.orderDesc}>
                  {opt.desc}
                </ThemedText>
                {outcome && outcome.lifetimeEarlyPenalty > 0 && (
                  <ThemedText type="small" themeColor="warning" style={styles.orderDesc}>
                    Includes {formatWholeCurrency(outcome.lifetimeEarlyPenalty)} in 10% early penalties before 59½.
                  </ThemedText>
                )}
              </Pressable>
            );
          })}
        </View>

        <View style={[styles.divider, { borderTopColor: theme.border }]}>
          <WithTip tip={TIPS.rothConversions}>
            <ThemedText type="smallBold">Annual Roth conversions in retirement</ThemedText>
          </WithTip>
          <ThemedText type="small" themeColor="textSecondary">
            Optionally convert pre-tax savings into Roth during lower-income retirement years to shrink future age-{startRmd} RMDs.
          </ThemedText>
          <View style={styles.conversionGrid} accessibilityRole="radiogroup">
            {CONVERSION_OPTIONS.map((opt) => {
              const selected = draft.rothConversionBracket === opt.value;
              const outcome = comparison?.byConversion.find((c) => c.rothConversionBracket === opt.value) ?? null;
              const isBest = comparison?.bestConversion?.bracket === opt.value;
              return (
                <Pressable
                  key={String(opt.value)}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: selected }}
                  onPress={() => onChange({ rothConversionBracket: opt.value })}
                  style={({ hovered, pressed }) => [
                    styles.conversionPill,
                    {
                      backgroundColor: selected
                        ? accents.purple.fg
                        : hovered
                          ? theme.backgroundSelected
                          : theme.background,
                      borderColor: selected ? accents.purple.fg : isBest ? accents.green.fg : theme.border,
                    },
                    pressed && styles.pressed,
                  ]}>
                  <View style={styles.conversionHead}>
                    <ThemedText
                      type={selected ? 'smallBold' : 'small'}
                      style={{ color: selected ? '#ffffff' : theme.text }}>
                      {opt.label}
                    </ThemedText>
                    {isBest && (
                      <View
                        style={[
                          styles.miniBadge,
                          { backgroundColor: selected ? 'rgba(255,255,255,0.22)' : accents.green.bg },
                        ]}>
                        <ThemedText
                          type="smallBold"
                          style={[styles.miniBadgeText, { color: selected ? '#ffffff' : accents.green.fg }]}>
                          Best
                        </ThemedText>
                      </View>
                    )}
                  </View>
                  {outcome && (
                    <ThemedText
                      type="small"
                      style={[
                        styles.conversionTax,
                        { color: selected ? 'rgba(255,255,255,0.88)' : theme.textSecondary },
                      ]}>
                      {formatTaxShort(outcome.lifetimeTax)} tax
                    </ThemedText>
                  )}
                </Pressable>
              );
            })}
          </View>
          {comparison?.bestConversion && bestConvOutcome && (
            <ThemedText type="small" themeColor="textSecondary">
              {comparison.bestConversion.bracket === null
                ? `Off already gives the lowest est. tax for ${ORDER_LABELS[draft.withdrawalOrder]}.`
                : offConvOutcome && offConvOutcome.lifetimeTax - bestConvOutcome.lifetimeTax > 1_000
                  ? `Lowest est. tax with ${ORDER_LABELS[draft.withdrawalOrder]}: ${CONVERSION_LABELS.get(comparison.bestConversion.bracket)} (${formatWholeCurrency(bestConvOutcome.lifetimeTax)} — saves ${formatWholeCurrency(offConvOutcome.lifetimeTax - bestConvOutcome.lifetimeTax)} vs. Off).`
                  : `Best horizon with ${ORDER_LABELS[draft.withdrawalOrder]}: ${CONVERSION_LABELS.get(comparison.bestConversion.bracket)}.`}
            </ThemedText>
          )}
        </View>
      </Card>

      <Card
        title="Tax location & future contributions"
        tip={TIPS.contributionSplit}
        subtitle="Retirement state, ongoing contribution mix, and optional IRS rule overrides.">
        <Field label="Retirement tax state" tip={TIPS.retirementState}>
          <Dropdown
            accessibilityLabel="Retirement tax state"
            value={draft.retirementState ?? ''}
            onChange={(v) => onChange({ retirementState: v || null })}
            options={STATE_OPTIONS}
          />
          {!d.state && !draft.retirementState && (
            <ThemedText type="small" themeColor="textSecondary">
              No state set on your{' '}
              <ThemedText type="small" themeColor="tint" accessibilityRole="link" onPress={onShowProfile}>
                Profile
              </ThemedText>{' '}
              yet — estimating federal tax only.
            </ThemedText>
          )}
        </Field>

        <View style={[styles.divider, { borderTopColor: theme.border }]}>
          <WithTip tip={TIPS.contributionSplit}>
            <ThemedText type="smallBold">Future contribution mix while working</ThemedText>
          </WithTip>
          <View style={styles.chips}>
            <Chip
              label="Match my accounts"
              selected={split === null}
              accentColor={accents.purple.fg}
              onPress={() => onChange({ contributionSplit: null })}
            />
            <Chip
              label="70 / 20 / 10"
              selected={split?.pretax === 70 && split?.roth === 20 && split?.taxable === 10}
              accentColor={accents.purple.fg}
              onPress={() => onChange({ contributionSplit: { pretax: 70, roth: 20, taxable: 10 } })}
            />
            <Chip
              label="50 / 40 / 10"
              selected={split?.pretax === 50 && split?.roth === 40 && split?.taxable === 10}
              accentColor={accents.purple.fg}
              onPress={() => onChange({ contributionSplit: { pretax: 50, roth: 40, taxable: 10 } })}
            />
          </View>

          {split !== null ? (
            <>
              <Row>
                <Field label="Pre-tax %" flex>
                  <Input
                    value={String(split.pretax)}
                    onChangeText={(v) => setSplitField('pretax', v)}
                    keyboardType="number-pad"
                    inputMode="numeric"
                    accessibilityLabel="Pre-tax contribution percent"
                  />
                </Field>
                <Field label="Roth %" flex>
                  <Input
                    value={String(split.roth)}
                    onChangeText={(v) => setSplitField('roth', v)}
                    keyboardType="number-pad"
                    inputMode="numeric"
                    accessibilityLabel="Roth contribution percent"
                  />
                </Field>
                <Field label="Taxable %" flex>
                  <Input
                    value={String(split.taxable)}
                    onChangeText={(v) => setSplitField('taxable', v)}
                    keyboardType="number-pad"
                    inputMode="numeric"
                    accessibilityLabel="Taxable contribution percent"
                  />
                </Field>
              </Row>
              {splitTotal !== null && splitTotal !== 100 && (
                <ThemedText type="small" themeColor="textSecondary">
                  Total is {splitTotal}% — Meld scales these proportionally to 100%.
                </ThemedText>
              )}
            </>
          ) : (
            <ThemedText type="small" themeColor="textSecondary">
              Splitting new contributions automatically in the same proportions as your current retirement accounts.
            </ThemedText>
          )}
        </View>

        <View style={[styles.switchRow, { borderTopColor: theme.border }]}>
          <View style={styles.switchText}>
            <WithTip tip={TIPS.catchUps}>
              <ThemedText type="smallBold">Include age 50+ catch-up limits</ThemedText>
            </WithTip>
            <ThemedText type="small" themeColor="textSecondary">
              Adds +$8,000/yr at age 50+ and +$11,250/yr at ages 60–63 while working.
            </ThemedText>
          </View>
          <Switch
            value={draft.includeCatchUps}
            onValueChange={(v) => onChange({ includeCatchUps: v })}
            accessibilityLabel="Include age 50+ catch-up contributions"
          />
        </View>

        <View style={[styles.advBox, { borderColor: theme.border, backgroundColor: theme.background }]}>
          <Pressable
            onPress={() => setAdvancedOpen((v) => !v)}
            accessibilityRole="button"
            accessibilityState={{ expanded: showAdvanced }}
            style={styles.advHeader}>
            <ThemedText type="smallBold" style={styles.advTitle}>
              Advanced overrides (cost basis, early access &lt;59½)
            </ThemedText>
            <Icon name={showAdvanced ? 'chevronUp' : 'chevronDown'} size={15} themeColor="textSecondary" />
          </Pressable>
          {showAdvanced && (
            <View style={[styles.advBody, { borderTopColor: theme.border }]}>
              <Row>
                <Field label="Taxable cost basis, %" invalid={invalidTaxableBasis} tip={TIPS.taxableBasis} flex>
                  <Input
                    value={draft.taxableBasisText}
                    onChangeText={(v) => onChange({ taxableBasisText: v })}
                    placeholder={
                      d.taxableBasisPercent !== null
                        ? `${Math.round(d.taxableBasisPercent)}% · from holdings`
                        : '50% · default'
                    }
                    keyboardType="decimal-pad"
                    inputMode="decimal"
                  />
                </Field>
                <Field label="Past Roth contributions" invalid={invalidRothBasis} tip={TIPS.earlyAccess} flex>
                  <Input
                    value={draft.rothBasisText}
                    onChangeText={(v) => onChange({ rothBasisText: v })}
                    placeholder="$0 · penalty-free before 59½"
                    keyboardType="decimal-pad"
                    inputMode="decimal"
                  />
                </Field>
              </Row>

              <View style={[styles.switchRow, { borderTopColor: theme.border }]}>
                <View style={styles.switchText}>
                  <WithTip tip={TIPS.earlyAccess}>
                    <ThemedText type="smallBold">Penalty-free pre-tax access before 59½</ThemedText>
                  </WithTip>
                  <ThemedText type="small" themeColor="textSecondary">
                    {pretax457b > 0
                      ? `Your ${formatWholeCurrency(pretax457b)} 457(b) is already penalty-free after leaving work. Turn this on if you also plan to use Rule of 55 or 72(t).`
                      : firstRetireAge < 60
                        ? 'Turn on if you plan to use the Rule of 55 or 72(t) scheduled withdrawals; otherwise Meld adds the 10% IRS early penalty before age 60.'
                        : 'Applies only if retiring before age 60 (Rule of 55 or 72(t) scheduled withdrawals).'}
                  </ThemedText>
                </View>
                <Switch
                  value={draft.penaltyFreeEarlyAccess}
                  onValueChange={(v) => onChange({ penaltyFreeEarlyAccess: v })}
                  accessibilityLabel="Penalty-free early access before 59 and a half"
                />
              </View>
            </View>
          )}
        </View>
      </Card>
    </View>
  );
}

/** Order-independent comparison of Detailed settings against the saved plan. */
export function sameDetailedSettings(
  draft: {
    planningMode: RetirementPlan['planningMode'];
    withdrawalOrder: WithdrawalOrder;
    rothConversionBracket: RothConversionBracket | null;
    contributionSplit: ContributionSplit | null;
    includeCatchUps: boolean;
    retirementState: string | null;
    taxableBasisPercent: number | null;
    rothContributionBasis: number | null;
    penaltyFreeEarlyAccess: boolean;
  },
  saved: RetirementPlan,
): boolean {
  return (
    draft.planningMode === saved.planningMode &&
    draft.withdrawalOrder === saved.withdrawalOrder &&
    draft.rothConversionBracket === saved.rothConversionBracket &&
    draft.includeCatchUps === saved.includeCatchUps &&
    draft.retirementState === saved.retirementState &&
    draft.taxableBasisPercent === saved.taxableBasisPercent &&
    draft.rothContributionBasis === saved.rothContributionBasis &&
    draft.penaltyFreeEarlyAccess === saved.penaltyFreeEarlyAccess &&
    JSON.stringify(draft.contributionSplit) === JSON.stringify(saved.contributionSplit)
  );
}

const styles = StyleSheet.create({
  wrap: { gap: Spacing.three },
  readoutCard: {
    borderWidth: 1,
    borderRadius: Spacing.three + Spacing.one,
    padding: Spacing.three,
    gap: Spacing.one + Spacing.half,
  },
  readoutMetrics: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    gap: Spacing.three,
  },
  readoutItem: { gap: 2 },
  readoutValue: { fontVariant: ['tabular-nums'] },
  orderList: { gap: Spacing.two },
  recBanner: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: Spacing.two + Spacing.half,
    borderWidth: 1,
    borderRadius: Spacing.three,
    padding: Spacing.three,
  },
  recMain: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.two + Spacing.half,
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 230,
    minWidth: 0,
  },
  recIcon: { paddingTop: 2 },
  recTextWrap: { flex: 1, minWidth: 0, gap: 2 },
  orderOption: {
    borderWidth: 1,
    borderRadius: Spacing.three,
    padding: Spacing.two + Spacing.half,
    gap: 4,
  },
  orderHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
  orderHeadLeft: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, flexWrap: 'wrap' },
  orderMetric: { fontSize: 12, lineHeight: 17, fontVariant: ['tabular-nums'] },
  badge: { borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 },
  badgeText: { fontSize: 11, lineHeight: 14 },
  orderDesc: { paddingLeft: 24 },
  conversionGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  conversionPill: {
    flexGrow: 1,
    flexBasis: 165,
    borderWidth: 1,
    borderRadius: Spacing.three,
    paddingVertical: Spacing.two,
    paddingHorizontal: Spacing.three,
    gap: 2,
  },
  conversionHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: Spacing.one },
  conversionTax: { fontSize: 12, lineHeight: 16, fontVariant: ['tabular-nums'] },
  miniBadge: { borderRadius: 999, paddingHorizontal: 6, paddingVertical: 1 },
  miniBadgeText: { fontSize: 10, lineHeight: 13 },
  radio: {
    width: 16,
    height: 16,
    borderRadius: 8,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  radioDot: { width: 8, height: 8, borderRadius: 4 },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: Spacing.three, gap: Spacing.two },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.three,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: Spacing.three,
  },
  switchText: { flex: 1, flexShrink: 1, gap: 2 },
  advBox: { borderWidth: 1, borderRadius: Spacing.three },
  advHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
    padding: Spacing.three,
  },
  advTitle: { flex: 1, flexShrink: 1 },
  advBody: {
    borderTopWidth: StyleSheet.hairlineWidth,
    padding: Spacing.three,
    gap: Spacing.three,
  },
  pressed: { opacity: 0.78 },
});
