import {
  claimedAnnualBenefit,
  firstRetireAge,
  formatFullRetirementAge,
  fullRetirementAgeMonths,
  SIMULATION_DEFAULTS,
  spendingAt,
  type RetirementInputs,
  type RetirementProjection as Projection,
} from '@meld/shared';
import { Linking, Platform, Pressable, StyleSheet, View, type ViewStyle } from 'react-native';

import { Button } from '@/components/button';
import { Icon } from '@/components/icon';
import { WithTip } from '@/components/info-tip';
import { StatTile, TileRow } from '@/components/investments/common';
import { Input } from '@/components/form-fields';
import { TIPS } from '@/components/plan/retirement-tips';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useAccents } from '@/hooks/use-accents';
import { useTheme } from '@/hooks/use-theme';
import { formatCompactCurrency, formatWholeCurrency } from '@/lib/format';

const SSA_ACCOUNT_URL = 'https://www.ssa.gov/myaccount/';

export function AgeStepper({
  value,
  onChangeText,
  onStep,
  placeholder,
  accessibilityLabel,
  maxLength = 3,
}: {
  value: string;
  onChangeText: (text: string) => void;
  onStep: (delta: number) => void;
  placeholder?: string;
  accessibilityLabel: string;
  maxLength?: number;
}) {
  const theme = useTheme();
  return (
    <View style={styles.stepperRow}>
      <Pressable
        onPress={() => onStep(-1)}
        accessibilityRole="button"
        accessibilityLabel={`Decrease ${accessibilityLabel}`}
        style={({ hovered, pressed }) => [
          styles.stepBtn,
          { backgroundColor: theme.background, borderColor: hovered ? theme.tint : theme.border },
          pressed && styles.pressed,
        ]}>
        <ThemedText type="smallBold">−</ThemedText>
      </Pressable>
      <Input
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        keyboardType="number-pad"
        inputMode="numeric"
        maxLength={maxLength}
        accessibilityLabel={accessibilityLabel}
        style={styles.stepperInput}
      />
      <Pressable
        onPress={() => onStep(1)}
        accessibilityRole="button"
        accessibilityLabel={`Increase ${accessibilityLabel}`}
        style={({ hovered, pressed }) => [
          styles.stepBtn,
          { backgroundColor: theme.background, borderColor: hovered ? theme.tint : theme.border },
          pressed && styles.pressed,
        ]}>
        <ThemedText type="smallBold">+</ThemedText>
      </Pressable>
    </View>
  );
}

/** Unsaved changes: save or throw them away. Sticks to the bottom of the window on the web. */
export function SaveBar({
  dirty,
  problem,
  error,
  saving,
  onSave,
  onDiscard,
  onJumpIssue,
}: {
  dirty: boolean;
  /** Why it can't be saved yet. */
  problem: string | null;
  error: string | null;
  saving: boolean;
  onSave: () => void;
  onDiscard: () => void;
  onJumpIssue?: () => void;
}) {
  const theme = useTheme();
  const message = error ?? (!dirty ? 'Saved.' : (problem ?? 'Unsaved changes. The numbers already show them.'));
  return (
    <ThemedView type="backgroundElement" style={[styles.saveBar, STICKY, { borderColor: dirty ? theme.tint : theme.border }]}>
      <ThemedText
        type="small"
        themeColor={error ? 'negative' : problem && dirty ? 'warning' : 'textSecondary'}
        style={styles.saveMessage}
        accessibilityLiveRegion="polite">
        {message}
      </ThemedText>
      {dirty && (
        <View style={styles.buttons}>
          {problem && onJumpIssue && (
            <Button label="Show issue" variant="secondary" size="small" onPress={onJumpIssue} />
          )}
          <Button label="Discard" variant="secondary" size="small" onPress={onDiscard} disabled={saving} />
          <Button label="Save changes" size="small" disabled={!!problem} loading={saving} onPress={onSave} />
        </View>
      )}
    </ThemedView>
  );
}

/** react-native-web supports sticky positioning; native types don't know it. */
const STICKY = (Platform.OS === 'web' ? { position: 'sticky', bottom: Spacing.three, zIndex: 20 } : {}) as ViewStyle;

/** Spending at key milestone ages, as scannable pills. */
export function SpendingPath({ inputs }: { inputs: RetirementInputs }) {
  const theme = useTheme();
  const start = Math.max(firstRetireAge(inputs), inputs.currentAge);
  const ages = [start, ...[75, 85].filter((a) => a > start && a < inputs.lifeExpectancy)];
  return (
    <View style={styles.pathWrap}>
      <ThemedText type="small" themeColor="textSecondary">
        Projected spending with life events and slowdown:
      </ThemedText>
      <View style={styles.pathPills}>
        {ages.map((a) => (
          <View key={a} style={[styles.pathPill, { backgroundColor: theme.background, borderColor: theme.border }]}>
            <ThemedText type="small" themeColor="textSecondary">
              Age {a}:{' '}
              <ThemedText type="smallBold">{formatWholeCurrency(Math.round(spendingAt(inputs, a)))}/yr</ThemedText>
            </ThemedText>
          </View>
        ))}
      </View>
    </View>
  );
}

export type DetailedSummaryMeta = {
  withdrawalOrderLabel: string;
  rothConversionBracket: number | null;
  stateLabel: string;
};

export function Summary({
  inputs,
  projection: p,
  successRate,
  successPending = false,
  trials = SIMULATION_DEFAULTS.trials,
  stressActive = false,
  onPressStress,
  compactGrid = false,
  studio = false,
  onPressTax,
  detailedMeta,
}: {
  inputs: RetirementInputs;
  projection: Projection;
  successRate: number | null;
  successPending?: boolean;
  trials?: number;
  stressActive?: boolean;
  onPressStress: () => void;
  compactGrid?: boolean;
  studio?: boolean;
  onPressTax?: () => void;
  detailedMeta?: DetailedSummaryMeta | null;
}) {
  const theme = useTheme();
  const accents = useAccents();
  const tileStyle = compactGrid ? styles.studioTile : undefined;
  const firstRetire = firstRetireAge(inputs);
  const staggered = !!inputs.partner && inputs.retirementAge !== inputs.partner.retirementAgeInYours;
  const retired = firstRetire <= inputs.currentAge;
  const saleTotal = p.sales.reduce((sum, s) => sum + s.proceeds, 0);
  const successPct = successRate !== null ? Math.round(successRate * 100) : null;
  const successTone =
    successRate === null ? undefined : successRate >= 0.8 ? 'positive' : successRate >= 0.6 ? 'warning' : 'negative';

  const projectedCaption = retired
    ? 'Counted toward retirement'
    : staggered
      ? `${inputs.retirementAge < inputs.partner!.retirementAgeInYours ? 'When you retire' : `When ${inputs.partner!.name} retires (${inputs.partner!.retirementAge})`} · from ${formatWholeCurrency(inputs.startingBalance)} today`
      : `From ${formatWholeCurrency(inputs.startingBalance)} today`;

  const yourEnd = inputs.yourLifeExpectancy ?? inputs.lifeExpectancy;
  const neededCaption = inputs.partner
    ? inputs.lifeExpectancy > yourEnd
      ? `To ${inputs.partner.name}’s ${inputs.partner.lifeExpectancy} (your ${inputs.lifeExpectancy})`
      : `To your ${yourEnd} & ${inputs.partner.name}’s ${inputs.partner.lifeExpectancy}`
    : `To age ${inputs.lifeExpectancy}`;

  const taxDetails = [
    p.taxSummary ? `~${Math.round(p.taxSummary.effectiveTaxRate * 100)}% effective rate` : null,
    detailedMeta?.withdrawalOrderLabel ?? null,
    detailedMeta?.rothConversionBracket ? `Roth up to ${detailedMeta.rothConversionBracket}%` : null,
    detailedMeta?.stateLabel ?? null,
    p.taxSummary && p.taxSummary.lifetimeEarlyPenalty > 0
      ? `Includes ${formatCompactCurrency(p.taxSummary.lifetimeEarlyPenalty)} early penalty`
      : null,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <View style={styles.summaryWrap}>
      <TileRow>
        <StatTile
          style={tileStyle}
          label={retired ? 'Saved today' : `Projected at ${firstRetire}`}
          tip={TIPS.projected}
          value={p.atRetirement}
          caption={projectedCaption}
        />
        <StatTile
          style={tileStyle}
          label={`Needed at ${firstRetire}`}
          tip={TIPS.needed}
          value={p.needed}
          caption={neededCaption}
        />
        {p.gap <= 0 ? (
          <StatTile
            style={tileStyle}
            label="Status"
            tip={TIPS.status}
            tone="positive"
            value="On track"
            caption={[
              `${formatWholeCurrency(-p.gap)} to spare`,
              p.depletionAge === null ? `lasts past ${inputs.lifeExpectancy}` : `runs short at ${p.depletionAge} before a later sale`,
            ].join(' · ')}
          />
        ) : (
          <StatTile
            style={tileStyle}
            label="Status"
            tip={TIPS.status}
            tone="negative"
            value={`Short ${formatCompactCurrency(p.gap)}`}
            caption={[
              p.depletionAge !== null && `Runs out at ${p.depletionAge}`,
              p.extraMonthly !== null ? `save ${formatWholeCurrency(p.extraMonthly)}/mo more to close it` : 'spend less or work longer',
            ]
              .filter(Boolean)
              .join(' · ')
              .replace(/^./, (c) => c.toUpperCase())}
          />
        )}
        {(successPct !== null || successPending) && (
          <StatTile
            style={tileStyle}
            label="Chance of success"
            tip={TIPS.monteCarlo}
            tone={successTone}
            value={successPct !== null ? `${successPct}%` : '…'}
            caption={
              successPct === null
                ? 'Running Monte Carlo…'
                : stressActive
                  ? `Showing below · ${trials.toLocaleString()} runs`
                  : `Of ${trials.toLocaleString()} runs · Monte Carlo →`
            }
            onPress={onPressStress}
          />
        )}
      </TileRow>
      {p.taxSummary && (
        <View
          style={[
            styles.taxBanner,
            { backgroundColor: accents.purple.bg, borderColor: theme.detailedBorder },
          ]}>
          <View style={styles.taxBannerLeft}>
            <WithTip tip={TIPS.estimatedTaxes}>
              <ThemedText type="smallBold" style={{ color: accents.purple.fg }}>
                Estimated lifetime tax · Detailed
              </ThemedText>
            </WithTip>
            <View style={styles.taxBannerValueRow}>
              <ThemedText
                style={[
                  styles.taxBannerValue,
                  { color: p.taxSummary.lifetimeEarlyPenalty > 0 ? theme.warning : accents.purple.fg },
                ]}>
                {formatWholeCurrency(p.taxSummary.lifetimeTax)}
              </ThemedText>
              <ThemedText type="small" themeColor="textSecondary" style={styles.taxBannerDetails}>
                {taxDetails}
              </ThemedText>
            </View>
          </View>
          {onPressTax && (
            <Pressable
              onPress={onPressTax}
              accessibilityRole="button"
              style={({ hovered, pressed }) => [
                styles.taxBannerPill,
                {
                  backgroundColor: theme.backgroundElement,
                  borderColor: hovered ? accents.purple.fg : theme.detailedBorder,
                },
                pressed && styles.pressed,
              ]}>
              <ThemedText type="smallBold" style={{ color: accents.purple.fg }}>
                {studio ? 'Adjust on right →' : 'Edit tax rules ↓'}
              </ThemedText>
            </Pressable>
          )}
        </View>
      )}

      {p.sales.length > 0 && (
        <View style={[styles.salesStrip, { backgroundColor: theme.backgroundElement, borderColor: theme.border }]}>
          <ThemedText type="small" themeColor="textSecondary">
            Property sales included:{' '}
            <ThemedText type="smallBold">{p.sales.map((s) => `${s.name} at ${s.age}`).join(' · ')}</ThemedText>
            {' · '}
            <ThemedText type="smallBold">+{formatWholeCurrency(saleTotal)}</ThemedText>
          </ThemedText>
        </View>
      )}
    </View>
  );
}

/** Where the Social Security figure comes from, and what each claiming age pays. */
export function SocialSecurity({
  birthYear,
  claimAge,
  fullAnnual: { annual, spousalExcess = 0, estimated },
  income,
  married,
  retirementAge,
  personLabel,
  otherName,
  hasPartner = false,
  onClaimAge,
  onShowIncome,
}: {
  birthYear: number;
  claimAge: number;
  fullAnnual: { annual: number; spousalExcess?: number; estimated: boolean };
  income: number | null;
  married: boolean;
  retirementAge: number;
  personLabel?: string;
  otherName?: string;
  hasPartner?: boolean;
  onClaimAge: (age: number) => void;
  onShowIncome: () => void;
}) {
  const statementLink = (
    <ThemedText type="small" themeColor="tint" onPress={() => Linking.openURL(SSA_ACCOUNT_URL)} accessibilityRole="link">
      ssa.gov
    </ThemedText>
  );
  const totalFull = annual + spousalExcess;
  const whose = personLabel ?? 'your';
  if (totalFull === 0) {
    return (
      <View style={styles.missing}>
        <ThemedText type="small" themeColor="textSecondary">
          {income === null
            ? `Add ${whose} income under Cash Flow → Income and Meld will estimate ${whose} Social Security, or `
            : 'Not counting Social Security. To count it, '}
          type the amount at full retirement age from the statement at {statementLink}.
        </ThemedText>
        {income === null && <Button label="Add income" variant="secondary" size="small" onPress={onShowIncome} />}
      </View>
    );
  }
  const monthly = (age: number) => claimedAnnualBenefit(annual, spousalExcess, birthYear, age) / 12;
  const fullAge = Math.ceil(fullRetirementAgeMonths(birthYear) / 12);
  const ages = [...new Set([62, fullAge, 70])];
  const otherPossessive = otherName === 'you' ? 'your' : otherName ? `${otherName}’s` : 'your partner’s';
  return (
    <View style={styles.missing}>
      <WithTip tip={TIPS.fullRetirementAge}>
        <ThemedText type="small" themeColor="textSecondary" style={styles.shrinkText}>
          Pick when to start · {whose} full retirement age is {formatFullRetirementAge(birthYear)}
        </ThemedText>
      </WithTip>
      <View style={styles.buttons}>
        {ages.map((age) => (
          <Button
            key={age}
            label={`${age === 62 ? 'Earliest' : age === 70 ? 'Latest' : 'Full'} · ${age} · ${formatWholeCurrency(monthly(age))}/mo`}
            variant={age === claimAge ? 'primary' : 'secondary'}
            size="small"
            onPress={() => onClaimAge(age)}
            accessibilityLabel={`Start ${whose} Social Security at ${age}`}
          />
        ))}
      </View>
      <ThemedText type="small" themeColor="textSecondary">
        {estimated ? (
          spousalExcess > 0 ? (
            annual === 0 ? (
              <>
                Estimated spousal benefit from {otherPossessive} income (half of their full benefit, capped at full
                retirement age). For an exact figure, sign in at {statementLink} and type the monthly amount at full
                retirement age.
              </>
            ) : (
              <>
                Estimated from {formatWholeCurrency(income!)} income working to {retirementAge}, including a spousal
                top-up to half of {otherPossessive} full benefit. For an exact figure, sign in at {statementLink} and
                type the monthly amount at full retirement age.
              </>
            )
          ) : hasPartner ? (
            <>
              Estimated from {formatWholeCurrency(income!)} income, working to {retirementAge}. For the exact figure,
              sign in at {statementLink} and type the monthly amount at full retirement age.
            </>
          ) : (
            <>
              Estimated from your {formatWholeCurrency(income!)} income{married ? ' for you and your spouse' : ''}, working
              to {retirementAge}. For your exact figure, sign in at {statementLink} and type the monthly amount at full
              retirement age.
            </>
          )
        ) : (
          <>
            Starting at {claimAge} pays {formatWholeCurrency(monthly(claimAge))} a month for life.
          </>
        )}
      </ThemedText>
    </View>
  );
}

/** Compact pill toggle for expanding a top-bar comparison drawer (Scenarios or Models). */
export function ComparePillButton({
  label = 'Compare',
  expanded,
  accessibilityLabel,
  onPress,
}: {
  label?: string;
  expanded: boolean;
  accessibilityLabel: string;
  onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ expanded }}
      onPress={onPress}
      style={({ hovered, pressed }) => [
        styles.comparePill,
        {
          backgroundColor: expanded ? theme.tint : theme.background,
          borderColor: expanded || hovered ? theme.tint : theme.border,
        },
        pressed && styles.pressed,
      ]}>
      <Icon name="barChart" size={14} color={expanded ? '#FFFFFF' : theme.text} />
      <ThemedText type="smallBold" style={{ color: expanded ? '#FFFFFF' : theme.text }}>
        {label}
      </ThemedText>
      <Icon
        name={expanded ? 'chevronUp' : 'chevronDown'}
        size={13}
        color={expanded ? '#FFFFFF' : theme.textSecondary}
      />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  comparePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    borderWidth: 1,
    borderRadius: Spacing.five,
    paddingVertical: Spacing.one + Spacing.half,
    paddingHorizontal: Spacing.two + Spacing.one,
  },
  missing: { gap: Spacing.two, alignItems: 'flex-start' },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Spacing.two },
  pressed: { opacity: 0.75 },
  stepperRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.one },
  stepBtn: {
    width: 36,
    height: 36,
    borderRadius: Spacing.two,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepperInput: { flex: 1, textAlign: 'center', minWidth: 52 },
  pathWrap: { gap: Spacing.one + Spacing.half },
  pathPills: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  pathPill: {
    borderWidth: 1,
    borderRadius: Spacing.two,
    paddingVertical: Spacing.one,
    paddingHorizontal: Spacing.two,
  },
  shrinkText: { flexShrink: 1 },
  summaryWrap: { gap: Spacing.two },
  studioTile: { flexBasis: '46%', minWidth: 200, padding: Spacing.three },
  taxBanner: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
    borderWidth: 1,
    borderRadius: Spacing.three + Spacing.one,
    paddingVertical: Spacing.two + Spacing.half,
    paddingHorizontal: Spacing.three,
  },
  taxBannerLeft: { flexGrow: 1, flexShrink: 1, minWidth: 220, gap: Spacing.one },
  taxBannerValueRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'baseline',
    columnGap: Spacing.three,
    rowGap: Spacing.half,
  },
  taxBannerValue: { fontSize: 22, lineHeight: 26, fontWeight: '700', letterSpacing: -0.3, fontVariant: ['tabular-nums'] },
  taxBannerDetails: { flexShrink: 1 },
  taxBannerPill: {
    borderWidth: 1,
    borderRadius: Spacing.five,
    paddingVertical: Spacing.one + Spacing.half,
    paddingHorizontal: Spacing.three,
  },
  salesStrip: {
    borderWidth: 1,
    borderRadius: Spacing.three,
    paddingVertical: Spacing.two,
    paddingHorizontal: Spacing.three,
  },
  // Wide enough that on a phone the buttons wrap below rather than squeezing it.
  saveMessage: { flexGrow: 1, flexShrink: 1, flexBasis: 240 },
  saveBar: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: Spacing.three,
    paddingVertical: Spacing.two + Spacing.half,
    paddingHorizontal: Spacing.four,
    borderRadius: Spacing.three + Spacing.one,
    borderWidth: 1,
    shadowColor: '#000',
    shadowOpacity: 0.12,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 4 },
    elevation: 4,
  },
});
