import {
  COMPARE_MODEL_TRIALS,
  compareRetirementModels,
  MODEL_TARGET_BASES,
  RETIREMENT_DEFAULTS,
  rmdStartAge,
  RULE_WITHDRAWAL_RATES,
  SIMULATION_DEFAULTS,
  stateName,
  type ModelTargetBasis,
  type PlanningMode,
  type RetirementPlan,
  type RetirementSummary,
  type RothConversionBracket,
  type RuleWithdrawalRate,
  type StrategyRankReason,
  type WithdrawalOrder,
} from '@meld/shared';
import { useMemo, useState, type ReactNode } from 'react';
import { type LayoutChangeEvent, StyleSheet, View } from 'react-native';
import Svg, { Line } from 'react-native-svg';

import { Button } from '@/components/button';
import { Chip } from '@/components/chip';
import { Icon } from '@/components/icon';
import { TipTrigger, WithTip } from '@/components/info-tip';
import { WITHDRAWAL_ORDER_OPTIONS } from '@/components/plan/retirement-detailed';
import { TIPS } from '@/components/plan/retirement-tips';
import { ThemedText } from '@/components/themed-text';
import { Spacing, type Accent, type ThemeColor } from '@/constants/theme';
import { useAccents } from '@/hooks/use-accents';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import { useTheme } from '@/hooks/use-theme';
import { formatCompactCurrency, formatCompactTarget, formatWholeCurrency } from '@/lib/format';
import { modelCompareCache, summarySnapshotKey, useCachedCompute } from '@/lib/retirement-cache';

type Props = {
  plan: RetirementPlan;
  summary: RetirementSummary;
  activeMode: PlanningMode;
  volatility?: number;
  wide?: boolean;
  onSwitchMode: (mode: PlanningMode) => void;
  onApplyOptimal: (order: WithdrawalOrder, bracket: RothConversionBracket | null) => void;
};

type MetricSpec = {
  label: string;
  value: string;
  tone?: ThemeColor;
  subtext?: string;
};

type ModelBadge = {
  label: string;
  accent: Accent;
};

type ModelCardSpec = {
  key: string;
  title: string;
  accent: Accent;
  highlighted?: boolean;
  badges?: ModelBadge[];
  deltaLabel?: string;
  action?: { label: string; onPress: () => void };
  metrics: MetricSpec[];
  caption: string;
  warning?: string;
};

type ComparisonBarItem = {
  key: string;
  label: string;
  accent: Accent;
  needed: number;
  highlighted?: boolean;
  tipTitle: string;
  tipBody: ReactNode;
};

type UnifiedComparisonChartProps = {
  ageLabel: number;
  expectedReturn: number;
  projected: number;
  catchUpProjected?: number | null;
  items: ComparisonBarItem[];
};

const BAR_ROW_HEIGHT = 24;
const BAR_ROW_GAP = 8;
const LINE_OVERHANG = 4;
const LABEL_COL_W = 80;
const VALUE_COL_W = 72;
const BAR_COL_GAP = 8;

const ORDER_LABELS = Object.fromEntries(WITHDRAWAL_ORDER_OPTIONS.map((o) => [o.value, o.label])) as Record<
  WithdrawalOrder,
  string
>;

function formatSignedCompact(delta: number): string {
  const rounded = Math.round(delta);
  if (rounded === 0) return '$0';
  return rounded > 0 ? `+${formatCompactTarget(rounded)}` : `−${formatCompactTarget(Math.abs(rounded))}`;
}

function formatConvSuffix(bracket: RothConversionBracket | null): string {
  return bracket !== null ? ` + up to ${bracket}% Roth conversions` : '';
}

function optimalBadgeLabel(reason: StrategyRankReason): string {
  if (reason === 'lasts_longest') return 'Lasts longest';
  if (reason === 'avoids_penalty') return 'No penalty';
  return 'Lowest tax';
}

function optimalReasonText(reason: StrategyRankReason): string {
  if (reason === 'lasts_longest') return 'makes your projected savings last longest';
  if (reason === 'avoids_penalty') return 'avoids 10% early penalties before age 59½';
  return 'cuts lifetime taxes and future RMDs';
}

function statusMetric(gap: number): MetricSpec {
  if (gap <= 0) {
    return {
      label: 'Status',
      value: 'On track',
      tone: 'positive',
      subtext: gap === 0 ? 'right on target' : `+${formatCompactTarget(-gap)} spare`,
    };
  }
  return {
    label: 'Status',
    value: `Short ${formatCompactTarget(gap)}`,
    tone: 'negative',
  };
}

function barStatusParagraph(gap: number, projected: number): ReactNode {
  if (gap > 0) {
    return (
      <ThemedText type="small" themeColor="textSecondary">
        <ThemedText type="smallBold" themeColor="negative" style={styles.tabular}>
          Shortfall: {formatCompactTarget(gap)}
        </ThemedText>{' '}
        ({formatWholeCurrency(gap)} above your {formatCompactTarget(projected)} projected savings).
      </ThemedText>
    );
  }
  return (
    <ThemedText type="small" themeColor="textSecondary">
      <ThemedText type="smallBold" themeColor="positive" style={styles.tabular}>
        {gap === 0 ? 'Right on target' : `On track: +${formatCompactTarget(-gap)} spare`}
      </ThemedText>{' '}
      (within your {formatCompactTarget(projected)} projected savings).
    </ThemedText>
  );
}

function UnifiedComparisonChart({
  ageLabel,
  expectedReturn,
  projected,
  catchUpProjected,
  items,
}: UnifiedComparisonChartProps) {
  const theme = useTheme();
  const accents = useAccents();
  const isDark = useColorScheme() === 'dark';
  const [containerWidth, setContainerWidth] = useState(0);
  const [plotBounds, setPlotBounds] = useState({ x: 0, width: 0 });
  const [labelWidth, setLabelWidth] = useState(0);

  const rawMax = Math.max(projected, ...items.map((item) => item.needed), 1);
  const maxScale = rawMax * 1.04;
  const projectedPct = projected <= 0 ? 0 : Math.min(98, Math.max(0.5, (projected / maxScale) * 100));

  const goodZoneBg = isDark ? 'rgba(91, 185, 116, 0.11)' : 'rgba(30, 138, 76, 0.08)';
  const shortZoneBg = isDark ? 'rgba(242, 139, 130, 0.10)' : 'rgba(197, 34, 31, 0.07)';
  const rowHoverBg = isDark ? 'rgba(255, 255, 255, 0.045)' : 'rgba(15, 27, 61, 0.035)';

  const onContainerLayout = (e: LayoutChangeEvent) => {
    const next = e.nativeEvent.layout.width;
    setContainerWidth((prev) => (Math.abs(prev - next) < 0.5 ? prev : next));
  };

  const onPlotLayout = (e: LayoutChangeEvent) => {
    const { x, width } = e.nativeEvent.layout;
    setPlotBounds((prev) =>
      Math.abs(prev.x - x) < 0.5 && Math.abs(prev.width - width) < 0.5 ? prev : { x, width },
    );
  };

  const onLabelLayout = (e: LayoutChangeEvent) => {
    const next = e.nativeEvent.layout.width;
    setLabelWidth((prev) => (Math.abs(prev - next) < 0.5 ? prev : next));
  };

  const measured = plotBounds.width > 0;
  const lineX = plotBounds.x + (projectedPct / 100) * plotBounds.width;
  const maxBadgeLeft = Math.max(0, containerWidth - labelWidth);
  const badgeLeft = Math.max(0, Math.min(maxBadgeLeft, lineX - labelWidth / 2));
  const svgHeight =
    items.length * BAR_ROW_HEIGHT + Math.max(0, items.length - 1) * BAR_ROW_GAP + LINE_OVERHANG * 2;

  const projectedTipBody = (
    <>
      <ThemedText type="small" themeColor="textSecondary">
        Your current retirement savings plus planned contributions are projected to grow to{' '}
        {formatWholeCurrency(projected)} by age {ageLabel}, assuming a steady {expectedReturn}% annual return after
        inflation (in today’s dollars).
      </ThemedText>
      <ThemedText type="small" themeColor="textSecondary">
        Target basis only changes the retirement-day targets (the bars)—this pre-retirement projection stays at your steady{' '}
        {expectedReturn}% return. Check the Monte Carlo chart to see random market swings before retirement too.
      </ThemedText>
      {catchUpProjected != null && catchUpProjected > projected && (
        <ThemedText type="small" themeColor="textSecondary">
          In Detailed mode with age-50+ IRS catch-ups enabled, projected savings reach{' '}
          {formatWholeCurrency(catchUpProjected)}.
        </ThemedText>
      )}
    </>
  );

  return (
    <View style={[styles.chartCard, { backgroundColor: theme.background, borderColor: theme.border }]}>
      <View style={styles.chartHeader}>
        <ThemedText type="smallBold" themeColor="textSecondary">
          Target needed at age {ageLabel}
        </ThemedText>
        <View style={styles.territoryLegend}>
          <View style={styles.legendChip}>
            <View style={[styles.zoneSwatch, { backgroundColor: goodZoneBg, borderColor: theme.positive }]} />
            <ThemedText type="small" themeColor="textSecondary" style={styles.chartHint}>
              On track
            </ThemedText>
          </View>
          <View style={styles.legendChip}>
            <View style={[styles.zoneSwatch, { backgroundColor: shortZoneBg, borderColor: theme.negative }]} />
            <ThemedText type="small" themeColor="textSecondary" style={styles.chartHint}>
              Shortfall
            </ThemedText>
          </View>
        </View>
      </View>
      <ThemedText type="small" themeColor="textSecondary" style={styles.chartHint}>
        Hover or tap the projected line or any bar for details.
      </ThemedText>

      <View style={styles.chartPlotWrap}>
        <View style={styles.projectedLabelRow} onLayout={onContainerLayout}>
          <View
            onLayout={onLabelLayout}
            style={[
              styles.projectedPillPos,
              { left: badgeLeft, opacity: measured && labelWidth > 0 ? 1 : 0 },
            ]}>
            <TipTrigger
              title={`Projected at age ${ageLabel} · ${formatCompactTarget(projected)}`}
              body={projectedTipBody}
              accessibilityLabel={`Projected at age ${ageLabel}: ${formatCompactTarget(projected)}`}
              style={({ hovered, open }) => [
                styles.projectedPill,
                {
                  backgroundColor: theme.backgroundElement,
                  borderColor: hovered || open ? theme.tint : theme.border,
                },
              ]}>
              {({ open }) => (
                <View style={styles.projectedPillInner}>
                  <ThemedText type="small" themeColor="textSecondary" numberOfLines={1} style={styles.projectedPillText}>
                    Projected at {ageLabel}:{' '}
                    <ThemedText type="smallBold" style={styles.projectedPillValue}>
                      {formatCompactTarget(projected)}
                    </ThemedText>
                  </ThemedText>
                  <Icon name="info" size={12} themeColor={open ? 'tint' : 'textSecondary'} strokeWidth={2} />
                </View>
              )}
            </TipTrigger>
          </View>
        </View>

        <View style={styles.barsArea}>
          {measured && (
            <View
              pointerEvents="none"
              style={[styles.territoryLayer, { left: plotBounds.x, width: plotBounds.width }]}>
              <View style={{ width: `${projectedPct}%`, backgroundColor: goodZoneBg }} />
              <View style={{ flex: 1, backgroundColor: shortZoneBg }} />
            </View>
          )}

          {items.map((item, index) => {
            const widthPct = item.needed <= 0 ? 0 : Math.min(100, Math.max(1.5, (item.needed / maxScale) * 100));
            const barColor = accents[item.accent].fg;
            return (
              <TipTrigger
                key={item.key}
                title={item.tipTitle}
                body={item.tipBody}
                accessibilityLabel={`${item.label}: ${formatCompactTarget(item.needed)} needed`}
                style={({ hovered, open }) => [styles.barRow, (hovered || open) && { backgroundColor: rowHoverBg }]}>
                <View style={styles.barLabelCol}>
                  <View style={[styles.barDot, { backgroundColor: barColor }]} />
                  <ThemedText
                    type={item.highlighted ? 'smallBold' : 'small'}
                    numberOfLines={1}
                    style={styles.barLabel}>
                    {item.label}
                  </ThemedText>
                </View>

                <View style={styles.barPlotCol} onLayout={index === 0 ? onPlotLayout : undefined}>
                  <View
                    style={[
                      styles.barFill,
                      {
                        backgroundColor: barColor,
                        width: item.needed <= 0 ? 2 : `${widthPct}%`,
                      },
                    ]}
                  />
                </View>

                <View style={styles.barValueCol}>
                  <ThemedText type="smallBold" numberOfLines={1} style={styles.barValue}>
                    {formatCompactTarget(item.needed)}
                  </ThemedText>
                </View>
              </TipTrigger>
            );
          })}

          {measured && (
            <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.linesOverlay]}>
              <View
                style={[
                  styles.zeroBaseline,
                  { left: plotBounds.x, backgroundColor: theme.border },
                ]}
              />
              <View style={[styles.projectedLineWrap, { left: lineX - 2, height: svgHeight }]}>
                <Svg width={4} height={svgHeight}>
                  <Line
                    x1={2}
                    y1={0}
                    x2={2}
                    y2={svgHeight}
                    stroke={theme.background}
                    strokeWidth={3.5}
                    strokeOpacity={0.85}
                  />
                  <Line
                    x1={2}
                    y1={0}
                    x2={2}
                    y2={svgHeight}
                    stroke={theme.text}
                    strokeWidth={1.75}
                    strokeDasharray="4 3"
                    strokeLinecap="round"
                  />
                </Svg>
              </View>
            </View>
          )}
        </View>
      </View>

      {catchUpProjected != null && catchUpProjected > projected && (
        <ThemedText type="small" themeColor="textSecondary" style={styles.chartHint}>
          Detailed projected savings are {formatCompactTarget(catchUpProjected)} including age-50+ catch-ups.
        </ThemedText>
      )}
    </View>
  );
}

function ModelRowCard({ spec, wide = false }: { spec: ModelCardSpec; wide?: boolean }) {
  const theme = useTheme();
  const accents = useAccents();
  const color = accents[spec.accent];

  return (
    <View
      style={[
        styles.rowCard,
        wide && styles.rowCardWide,
        {
          backgroundColor: theme.background,
          borderColor: spec.highlighted ? color.fg : theme.border,
          borderLeftWidth: 3,
          borderLeftColor: color.fg,
        },
      ]}>
      <View style={styles.rowHeader}>
        <View style={styles.rowTitleGroup}>
          <View style={[styles.dot, { backgroundColor: color.fg }]} />
          <ThemedText type="smallBold">{spec.title}</ThemedText>
          {spec.badges?.map((b) => (
            <View key={b.label} style={[styles.badge, { backgroundColor: accents[b.accent].bg }]}>
              <ThemedText type="smallBold" style={[styles.badgeText, { color: accents[b.accent].fg }]}>
                {b.label}
              </ThemedText>
            </View>
          ))}
          {spec.deltaLabel && (
            <View style={[styles.deltaPill, { backgroundColor: theme.backgroundElement, borderColor: theme.border }]}>
              <ThemedText type="small" themeColor="textSecondary" style={styles.deltaText}>
                {spec.deltaLabel}
              </ThemedText>
            </View>
          )}
        </View>
        {spec.action && (
          <Button label={spec.action.label} size="small" variant="secondary" onPress={spec.action.onPress} />
        )}
      </View>

      <View style={styles.metricsRow}>
        {spec.metrics.map((m) => (
          <View key={m.label} style={styles.metricCell}>
            <ThemedText type="small" themeColor="textSecondary" style={styles.metricLabel}>
              {m.label}
            </ThemedText>
            <ThemedText type="smallBold" themeColor={m.tone} style={styles.metricValue}>
              {m.value}
            </ThemedText>
            {m.subtext && (
              <ThemedText type="small" themeColor="textSecondary" style={styles.metricSub}>
                {m.subtext}
              </ThemedText>
            )}
          </View>
        ))}
      </View>

      <ThemedText type="small" themeColor="textSecondary" style={styles.rowCaption}>
        {spec.caption}
      </ThemedText>
      {spec.warning && (
        <ThemedText type="small" themeColor="warning" style={styles.rowCaption}>
          {spec.warning}
        </ThemedText>
      )}
    </View>
  );
}

/**
 * Side-by-side comparison of the user's live retirement plan across the 4% rule of thumb,
 * Simple (no tax), Detailed (tax-aware), and Detailed (best tax withdrawal/conversion strategy).
 */
export function RetirementModelCompare({
  plan,
  summary,
  activeMode,
  volatility = SIMULATION_DEFAULTS.volatility,
  wide = false,
  onSwitchMode,
  onApplyOptimal,
}: Props) {
  const accents = useAccents();
  const [rate, setRate] = useState<RuleWithdrawalRate>(4);
  const [targetBasis, setTargetBasis] = useState<ModelTargetBasis>(90);

  // Debounce live edits (250ms), cache across drawer opens, and defer cold compute off the paint frame.
  const debouncedPlanKey = useDebouncedValue(JSON.stringify(plan), 250);
  const summaryKey = summarySnapshotKey(summary);
  const compareKey = useMemo(
    () => JSON.stringify({ debouncedPlanKey, summaryKey, rate, targetBasis, volatility }),
    [debouncedPlanKey, summaryKey, rate, targetBasis, volatility],
  );
  const { value: comparison, isPending } = useCachedCompute(
    modelCompareCache,
    compareKey,
    () => {
      const parsedPlan = JSON.parse(debouncedPlanKey) as RetirementPlan;
      return compareRetirementModels(parsedPlan, summary, {
        withdrawalRate: rate,
        targetBasis,
        includeMonteCarlo: false,
        includeOptimal: true,
        simulation: { ...SIMULATION_DEFAULTS, trials: COMPARE_MODEL_TRIALS, volatility },
      });
    },
    0,
  );

  if (!comparison) {
    return isPending ? (
      <ThemedText type="small" themeColor="textSecondary">
        Comparing models…
      </ThemedText>
    ) : null;
  }

  const { ruleOfThumb: rule, simple, detailed, detailedOptimal, detailedAlreadyOptimal, deltas } = comparison;
  const ageLabel = comparison.firstRetireAge;
  const startRmd = summary.defaults.birthYear !== null ? rmdStartAge(summary.defaults.birthYear) : 75;
  const expectedReturn = plan.expectedReturn ?? RETIREMENT_DEFAULTS.expectedReturn;
  const effectiveTaxState = plan.retirementState ?? summary.defaults.state;
  const stateIntro = effectiveTaxState
    ? `Adds federal & ${stateName(effectiveTaxState) ?? effectiveTaxState} tax`
    : 'Adds federal tax (no state set)';
  const basisClause =
    targetBasis === 'steady'
      ? `Steady ${expectedReturn}% return (no market-crash buffer)`
      : `Sized for ${targetBasis}% survival (${volatility}% volatility)`;

  const targetBasisPhrase =
    targetBasis === 'steady'
      ? `at a steady ${expectedReturn}% return`
      : `with ${targetBasis}% Monte Carlo confidence (${volatility}% volatility)`;

  const chartItems: ComparisonBarItem[] = [
    {
      key: 'rule',
      label: `${rule.withdrawalRate}% rule`,
      accent: 'orange',
      needed: rule.needed,
      tipTitle: `${rule.withdrawalRate}% rule · ${formatCompactTarget(rule.needed)}`,
      tipBody: (
        <>
          <ThemedText type="small" themeColor="textSecondary">
            The {rule.withdrawalRate}% rule ({rule.multiple}× first-year spending) estimates you’ll need{' '}
            {formatWholeCurrency(rule.needed)} at age {ageLabel} to retire through age {comparison.lifeExpectancy}{' '}
            (built around ~90% historical survival over 30 years, ignoring Social Security, pensions, and taxes).
          </ThemedText>
          {barStatusParagraph(rule.gap, rule.atRetirement)}
        </>
      ),
    },
    {
      key: 'simple',
      label: 'Simple',
      accent: 'blue',
      needed: simple.needed,
      highlighted: activeMode === 'simple',
      tipTitle: `Simple (no tax) · ${formatCompactTarget(simple.needed)}`,
      tipBody: (
        <>
          <ThemedText type="small" themeColor="textSecondary">
            Simple mode (counting Social Security, pensions, life events, and property sales, with $0 retirement tax)
            estimates you’ll need {formatWholeCurrency(simple.needed)} at age {ageLabel} to retire through age{' '}
            {comparison.lifeExpectancy} {targetBasisPhrase}.
          </ThemedText>
          {barStatusParagraph(simple.gap, simple.atRetirement)}
        </>
      ),
    },
    {
      key: 'detailed',
      label: 'Detailed',
      accent: 'purple',
      needed: detailed.needed,
      highlighted: activeMode === 'detailed',
      tipTitle: `Detailed (tax-aware) · ${formatCompactTarget(detailed.needed)}`,
      tipBody: (
        <>
          <ThemedText type="small" themeColor="textSecondary">
            Detailed mode ({stateIntro.toLowerCase()}, 3 tax buckets, age-{startRmd} RMDs, and{' '}
            {ORDER_LABELS[detailed.withdrawalOrder]}
            {formatConvSuffix(detailed.rothConversionBracket)}) estimates you’ll need{' '}
            {formatWholeCurrency(detailed.needed)} at age {ageLabel} to retire through age {comparison.lifeExpectancy}{' '}
            {targetBasisPhrase}.
          </ThemedText>
          {barStatusParagraph(detailed.gap, detailed.atRetirement)}
        </>
      ),
    },
    ...(detailedOptimal
      ? [
          {
            key: 'optimal',
            label: 'Best tax',
            accent: 'green' as Accent,
            needed: detailedOptimal.needed,
            tipTitle: `Detailed (best tax strategy) · ${formatCompactTarget(detailedOptimal.needed)}`,
            tipBody: (
              <>
                <ThemedText type="small" themeColor="textSecondary">
                  Using {ORDER_LABELS[detailedOptimal.withdrawalOrder]}
                  {formatConvSuffix(detailedOptimal.rothConversionBracket)} estimates you’ll need{' '}
                  {formatWholeCurrency(detailedOptimal.needed)} at age {ageLabel} to retire through age{' '}
                  {comparison.lifeExpectancy} {targetBasisPhrase}
                  {detailedOptimal.taxSavedVsCurrent > 0
                    ? `, saving ${formatCompactCurrency(detailedOptimal.taxSavedVsCurrent)} in projected lifetime tax`
                    : ''}
                  .
                </ThemedText>
                {barStatusParagraph(detailedOptimal.gap, detailedOptimal.atRetirement)}
              </>
            ),
          },
        ]
      : []),
  ];

  const ruleCaption = [
    `Quick benchmark: ${rule.multiple}× first-year spending (${formatWholeCurrency(rule.spendingAtRetirement)}/yr). Ignores Social Security, pensions, life events, and taxes.`,
    rule.steadyGuaranteedIncome > 0
      ? `Netting SS & pensions lowers it to ${formatWholeCurrency(rule.neededNetOfGuaranteedIncome)}${
          rule.hasSocialSecurityLag ? ' (ignoring claiming gap)' : ''
        }.`
      : null,
  ]
    .filter(Boolean)
    .join(' ');

  const steadySubtext = (needed: number, steadyNeeded: number) =>
    targetBasis !== 'steady' && steadyNeeded !== needed ? `Steady: ${formatCompactTarget(steadyNeeded)}` : undefined;

  const optimalCaption = detailedOptimal
    ? deltas.optimalVsDetailed !== null && deltas.optimalVsDetailed > 0
      ? `Best withdrawal & Roth conversion strategy on your projected plan: ${ORDER_LABELS[detailedOptimal.withdrawalOrder]}${formatConvSuffix(detailedOptimal.rothConversionBracket)} — ${optimalReasonText(detailedOptimal.reason)}. Paying tax earlier saves ${formatCompactCurrency(detailedOptimal.taxSavedVsCurrent)} lifetime tax, though it raises this crash-buffer target by +${formatCompactTarget(deltas.optimalVsDetailed)}.`
      : `Best withdrawal & Roth conversion strategy on your projected plan: ${ORDER_LABELS[detailedOptimal.withdrawalOrder]}${formatConvSuffix(detailedOptimal.rothConversionBracket)} — ${optimalReasonText(detailedOptimal.reason)}.`
    : '';

  const rows: ModelCardSpec[] = [
    {
      key: 'rule',
      title: `${rule.withdrawalRate}% rule`,
      accent: 'orange',
      badges: [{ label: 'Rule of thumb', accent: 'orange' }],
      metrics: [
        { label: `Needed at ${ageLabel}`, value: formatWholeCurrency(rule.needed) },
        statusMetric(rule.gap),
        { label: 'Safe spending', value: `${formatWholeCurrency(rule.safeMonthlySpending)}/mo` },
      ],
      caption: ruleCaption,
    },
    {
      key: 'simple',
      title: 'Simple (no tax)',
      accent: 'blue',
      highlighted: activeMode === 'simple',
      badges: activeMode === 'simple' ? [{ label: 'Active', accent: 'blue' }] : undefined,
      deltaLabel: `${formatSignedCompact(deltas.simpleVsRule)} vs ${rule.withdrawalRate}% rule`,
      action: activeMode !== 'simple' ? { label: 'Use Simple', onPress: () => onSwitchMode('simple') } : undefined,
      metrics: [
        {
          label: `Needed at ${ageLabel}`,
          value: formatWholeCurrency(simple.needed),
          subtext: steadySubtext(simple.needed, simple.steadyNeeded),
        },
        statusMetric(simple.gap),
      ],
      caption: `Models your Social Security, pensions, life events, spending slowdown, and property sales — assumes $0 retirement taxes. ${basisClause}.`,
    },
    {
      key: 'detailed',
      title: 'Detailed (tax-aware)',
      accent: 'purple',
      highlighted: activeMode === 'detailed',
      badges: [
        ...(activeMode === 'detailed' ? [{ label: 'Active', accent: 'purple' as Accent }] : []),
        ...(detailedAlreadyOptimal ? [{ label: 'Best tax strategy', accent: 'green' as Accent }] : []),
      ],
      deltaLabel: `${formatSignedCompact(deltas.detailedVsSimple)} vs Simple`,
      action: activeMode !== 'detailed' ? { label: 'Use Detailed', onPress: () => onSwitchMode('detailed') } : undefined,
      metrics: [
        {
          label: `Needed at ${ageLabel}`,
          value: formatWholeCurrency(detailed.needed),
          subtext: steadySubtext(detailed.needed, detailed.steadyNeeded),
        },
        statusMetric(detailed.gap),
        {
          label: 'Est. lifetime tax',
          value: `${formatCompactCurrency(detailed.lifetimeTax)} (~${Math.round(detailed.effectiveTaxRate * 100)}%)`,
        },
      ],
      caption: `Same cash flow as Simple, plus ${stateIntro.replace(/^Adds /, '')}, 3 tax buckets, age-${startRmd} RMDs, and ${ORDER_LABELS[detailed.withdrawalOrder]}${formatConvSuffix(detailed.rothConversionBracket)}. ${basisClause}.`,
      warning:
        detailed.lifetimeEarlyPenalty > 0
          ? `Includes ${formatWholeCurrency(detailed.lifetimeEarlyPenalty)} in 10% early penalties before age 59½.`
          : undefined,
    },
    ...(detailedOptimal
      ? [
          {
            key: 'optimal',
            title: 'Detailed (best tax strategy)',
            accent: 'green' as Accent,
            badges: [{ label: optimalBadgeLabel(detailedOptimal.reason), accent: 'green' as Accent }],
            deltaLabel:
              deltas.optimalVsDetailed !== null && deltas.optimalVsDetailed !== 0
                ? `${formatSignedCompact(deltas.optimalVsDetailed)} vs Detailed`
                : `Saves ${formatCompactCurrency(detailedOptimal.taxSavedVsCurrent)} tax`,
            action: {
              label: 'Apply strategy',
              onPress: () => onApplyOptimal(detailedOptimal.withdrawalOrder, detailedOptimal.rothConversionBracket),
            },
            metrics: [
              {
                label: `Needed at ${ageLabel}`,
                value: formatWholeCurrency(detailedOptimal.needed),
                subtext: steadySubtext(detailedOptimal.needed, detailedOptimal.steadyNeeded),
              },
              statusMetric(detailedOptimal.gap),
              {
                label: 'Est. lifetime tax',
                value: formatCompactCurrency(detailedOptimal.lifetimeTax),
                tone: 'positive' as ThemeColor,
                subtext:
                  detailedOptimal.taxSavedVsCurrent > 0
                    ? `saves ${formatCompactCurrency(detailedOptimal.taxSavedVsCurrent)}`
                    : undefined,
              },
            ],
            caption: optimalCaption,
          } satisfies ModelCardSpec,
        ]
      : []),
  ];

  const horizonNote =
    comparison.horizonYears > 35
      ? ' · consider 3.5% for 35+ yrs'
      : comparison.horizonYears < 25
        ? ' · 4.5% often works under 25 yrs'
        : '';

  return (
    <View style={styles.container}>
      <View style={styles.controls}>
        <View style={styles.controlGroup}>
          <WithTip tip={TIPS.targetBasis}>
            <ThemedText type="smallBold">Target basis</ThemedText>
          </WithTip>
          <View style={styles.chipRow}>
            {MODEL_TARGET_BASES.map((b) => (
              <Chip
                key={String(b)}
                label={b === 'steady' ? 'Steady' : `${b}%`}
                selected={targetBasis === b}
                onPress={() => setTargetBasis(b)}
              />
            ))}
          </View>
        </View>
        <View style={styles.controlGroup}>
          <WithTip tip={TIPS.ruleOf4}>
            <ThemedText type="smallBold">Rule of thumb</ThemedText>
          </WithTip>
          <View style={styles.chipRow}>
            {RULE_WITHDRAWAL_RATES.map((r) => {
              const mult = r === 3.5 ? '28.6×' : r === 4 ? '25×' : '22.2×';
              return (
                <Chip
                  key={r}
                  label={`${r}% · ${mult}`}
                  selected={rate === r}
                  accentColor={accents.orange.fg}
                  onPress={() => setRate(r)}
                />
              );
            })}
          </View>
        </View>
      </View>

      <View style={styles.contextStrip}>
        <ThemedText type="small" themeColor="textSecondary">
          {comparison.horizonYears}-yr horizon · age {comparison.firstRetireAge}→{comparison.lifeExpectancy}
          {horizonNote}
        </ThemedText>
        {rule.impliedWithdrawalRate !== null && (
          <ThemedText type="small" themeColor="textSecondary">
            Plan’s initial draw:{' '}
            <ThemedText type="smallBold" style={styles.tabular}>
              {rule.impliedWithdrawalRate}%
            </ThemedText>{' '}
            of projected savings
          </ThemedText>
        )}
      </View>

      <UnifiedComparisonChart
        ageLabel={ageLabel}
        expectedReturn={expectedReturn}
        projected={rule.atRetirement}
        catchUpProjected={detailed.atRetirement > rule.atRetirement ? detailed.atRetirement : null}
        items={chartItems}
      />

      <View style={[styles.rowList, wide && styles.rowListWide]}>
        {rows.map((spec) => (
          <ModelRowCard key={spec.key} spec={spec} wide={wide} />
        ))}
      </View>

      <ThemedText type="small" themeColor="textSecondary">
        The {rate}% rule treats taxes as part of spending; Meld’s spending is after-tax and Detailed mode adds taxes on
        top. Monte Carlo targets use {COMPARE_MODEL_TRIALS} random market runs ({volatility}% volatility).
      </ThemedText>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: Spacing.two + Spacing.half },
  tabular: { fontVariant: ['tabular-nums'] },
  controls: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two + Spacing.half,
  },
  controlGroup: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: Spacing.two,
    flexShrink: 1,
    maxWidth: '100%',
  },
  chipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: Spacing.one + Spacing.half,
    flexShrink: 1,
    maxWidth: '100%',
  },
  contextStrip: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  chartCard: {
    borderWidth: 1,
    borderRadius: Spacing.three,
    padding: Spacing.three,
    gap: Spacing.two,
  },
  chartHeader: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.one,
  },
  territoryLegend: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: Spacing.two + Spacing.half,
  },
  legendChip: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  zoneSwatch: { width: 10, height: 10, borderRadius: 3, borderWidth: 1 },
  chartHint: { fontSize: 12, lineHeight: 16 },
  chartPlotWrap: { gap: 2 },
  projectedLabelRow: {
    position: 'relative',
    height: 24,
    width: '100%',
  },
  projectedPillPos: {
    position: 'absolute',
    top: 0,
    zIndex: 5,
  },
  projectedPill: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  projectedPillInner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  projectedPillText: { fontSize: 11.5, lineHeight: 16 },
  projectedPillValue: { fontSize: 11.5, lineHeight: 16, fontVariant: ['tabular-nums'] },
  barsArea: {
    position: 'relative',
    paddingVertical: LINE_OVERHANG,
    gap: BAR_ROW_GAP,
  },
  territoryLayer: {
    position: 'absolute',
    top: LINE_OVERHANG,
    bottom: LINE_OVERHANG,
    borderRadius: 6,
    overflow: 'hidden',
    flexDirection: 'row',
    zIndex: 0,
  },
  linesOverlay: {
    zIndex: 2,
  },
  barRow: {
    zIndex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    height: BAR_ROW_HEIGHT,
    gap: BAR_COL_GAP,
    borderRadius: 4,
  },
  barLabelCol: {
    width: LABEL_COL_W,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  barDot: { width: 6, height: 6, borderRadius: 3, flexShrink: 0 },
  barLabel: { fontSize: 12.5, lineHeight: 16, flexShrink: 1 },
  barPlotCol: {
    flex: 1,
    height: '100%',
    justifyContent: 'center',
  },
  barFill: {
    height: 14,
    borderTopLeftRadius: 1,
    borderBottomLeftRadius: 1,
    borderTopRightRadius: 4,
    borderBottomRightRadius: 4,
  },
  barValueCol: {
    width: VALUE_COL_W,
    alignItems: 'flex-end',
  },
  barValue: { fontSize: 12.5, lineHeight: 16, fontVariant: ['tabular-nums'] },
  zeroBaseline: {
    position: 'absolute',
    top: LINE_OVERHANG,
    bottom: LINE_OVERHANG,
    width: 1,
  },
  projectedLineWrap: {
    position: 'absolute',
    top: 0,
    width: 4,
  },
  rowList: { gap: Spacing.two + Spacing.half },
  rowListWide: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'stretch',
  },
  rowCard: {
    borderWidth: 1,
    borderRadius: Spacing.three,
    padding: Spacing.three,
    gap: Spacing.two,
  },
  rowCardWide: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: '48%',
    minWidth: 320,
  },
  rowHeader: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  rowTitleGroup: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 190,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: Spacing.one + Spacing.half,
  },
  dot: { width: 8, height: 8, borderRadius: 4 },
  badge: { borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 },
  badgeText: { fontSize: 11, lineHeight: 14 },
  deltaPill: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 1,
  },
  deltaText: { fontSize: 11, lineHeight: 15, fontVariant: ['tabular-nums'] },
  metricsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.three,
  },
  metricCell: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 115,
    minWidth: 105,
    gap: 1,
  },
  metricLabel: { fontSize: 12, lineHeight: 16 },
  metricValue: { fontVariant: ['tabular-nums'] },
  metricSub: { fontSize: 11.5, lineHeight: 15, fontVariant: ['tabular-nums'] },
  rowCaption: { lineHeight: 19 },
});
