import { accountDisplayName, addDays, daysBetween, fromAccountRef, type ChecklistItem, type HarvestCandidate, type TaxPlan } from '@meld/shared';
import { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';

import { Button } from '@/components/button';
import { Card } from '@/components/card';
import { Segmented } from '@/components/cashflow/segmented';
import { Icon } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { Tooltip } from '@/components/tooltip';
import { Spacing } from '@/constants/theme';
import { useAccents } from '@/hooks/use-accents';
import { useStartChat } from '@/hooks/use-start-chat';
import { useTheme } from '@/hooks/use-theme';
import { useVizColors } from '@/hooks/use-viz-colors';
import { countdown, formatDate, formatWholeCurrency, plural } from '@/lib/format';
import { useSaveTaxSettings, useSetChecklistDone } from '@/lib/queries';

const INITIAL_HOLDINGS_LIMIT = 12;

const longDate = (date: string) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
const percent = (n: number) => `${(Math.round(n * 1000) / 10).toLocaleString('en-US')}%`;
const signed = (n: number) => `${n < 0 ? '−' : ''}${formatWholeCurrency(Math.abs(n))}`;

/** Whether selling a loss holding now would trigger a 30-day wash sale. */
export function hasWashSaleRisk(c: HarvestCandidate): boolean {
  return Boolean(c.recentPurchase || c.recentVest || c.upcomingVest);
}

/** First date outside the 30-day wash-sale window for a holding with a recent or upcoming acquisition. */
export function washSaleClearDate(c: HarvestCandidate): string | null {
  const latest = [c.recentPurchase, c.recentVest, c.upcomingVest]
    .filter((d): d is string => Boolean(d))
    .sort()
    .at(-1);
  return latest ? addDays(latest, 31) : null;
}

/** Splits unrealized loss candidates into immediately harvestable vs. wash-sale-flagged groups. */
export function partitionHarvestCandidates(candidates: HarvestCandidate[]) {
  const losses = candidates.filter((c) => c.gain < 0);
  const ready: HarvestCandidate[] = [];
  const washRisk: HarvestCandidate[] = [];
  for (const c of losses) {
    if (hasWashSaleRisk(c)) washRisk.push(c);
    else ready.push(c);
  }
  const readyTotal = ready.reduce((s, c) => s + Math.max(0, -c.gain), 0);
  const washTotal = washRisk.reduce((s, c) => s + Math.max(0, -c.gain), 0);
  return {
    ready,
    washRisk,
    readyTotal,
    washTotal,
    totalCount: ready.length + washRisk.length,
  };
}

const MISSING: Record<TaxPlan['missing'][number], { label: string; why: string }> = {
  filingStatus: { label: 'Filing status', why: 'sets your brackets, standard deduction and contribution limits' },
  income: {
    label: 'Earned income',
    why: 'the base of the estimate (W-2 is auto-estimated when paychecks are detected, or add W-2 / self-employment profit under Cash Flow → Income)',
  },
};

/**
 * Whether the checklist card shows: when it has items, or when profile details are missing and the
 * year's deadlines (through the filing deadline) aren't all past, so it can say what to fill in.
 */
export function showsChecklist(plan: TaxPlan) {
  return plan.checklist.length > 0 || (plan.missing.length > 0 && plan.asOf <= `${plan.year + 1}-04-15`);
}

/** Countdown and completion counts shared between the full checklist and the Overview action preview. */
export function checklistMeta(plan: TaxPlan) {
  const yearEnd = `${plan.year}-12-31`;
  const toYearEnd = daysBetween(plan.asOf, yearEnd);
  const nextDeadlineDays = plan.checklist.length > 0 ? daysBetween(plan.asOf, plan.checklist[0]!.due) : null;
  const doneCount = plan.checklist.filter((i) => i.done).length;
  return { toYearEnd, nextDeadlineDays, doneCount, totalCount: plan.checklist.length };
}

/** The year's tax moves with a deadline, grouped by date and counting down. */
export function TaxChecklist({
  plan,
  onShowProfile,
  onShowIncome,
}: {
  plan: TaxPlan;
  onShowProfile: () => void;
  onShowIncome: () => void;
}) {
  const theme = useTheme();
  const green = useAccents().green;
  const viz = useVizColors();
  const save = useSaveTaxSettings(plan.year);
  const [filter, setFilter] = useState<'todo' | 'all'>('all');
  const items = plan.checklist;
  if (!showsChecklist(plan)) return null;
  const { toYearEnd, nextDeadlineDays, doneCount: done, totalCount } = checklistMeta(plan);
  const visibleItems = filter === 'todo' && done > 0 && done < totalCount ? items.filter((i) => !i.done) : items;
  const groups = new Map<string, ChecklistItem[]>();
  for (const item of visibleItems) groups.set(item.due, [...(groups.get(item.due) ?? []), item]);
  const contractorProjected = Math.round(plan.detected.projectedContractorDeposits);
  const showUseContractor = plan.missing.includes('income') && contractorProjected > 0;
  const progress = totalCount > 0 ? done / totalCount : 0;

  return (
    <Card
      title={`${plan.year} year-end checklist`}
      subtitle="Common US tax deadlines and planning reminders, by date. Tick them off as you go. Estimates only, not tax advice.">
      <View style={styles.heroWrap}>
        <View style={styles.hero}>
          {toYearEnd >= 0 ? (
            <View>
              <ThemedText style={styles.big}>{toYearEnd === 0 ? 'Today' : `${toYearEnd} day${toYearEnd === 1 ? '' : 's'}`}</ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                {toYearEnd === 0 ? `is the last day of ${plan.year}` : `left in ${plan.year}`}
              </ThemedText>
            </View>
          ) : nextDeadlineDays !== null ? (
            <View>
              <ThemedText style={styles.big}>{`${nextDeadlineDays} days`}</ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                to the next {plan.year} deadline
              </ThemedText>
            </View>
          ) : (
            <View />
          )}
          <View style={styles.heroRight}>
            {done > 0 && done < totalCount && (
              <Segmented
                size="small"
                options={[
                  { value: 'todo', label: `To do (${totalCount - done})` },
                  { value: 'all', label: `All (${totalCount})` },
                ]}
                value={filter}
                onChange={setFilter}
              />
            )}
            {totalCount > 0 && (
              <ThemedText type="small" themeColor="textSecondary">
                {done} of {totalCount} done
              </ThemedText>
            )}
          </View>
        </View>
        {totalCount > 0 && (
          <View
            style={[styles.progressTrack, { backgroundColor: viz.track }]}
            accessibilityRole="progressbar"
            accessibilityValue={{ min: 0, max: totalCount, now: done }}>
            <View style={[styles.progressFill, { width: `${progress * 100}%`, backgroundColor: green.fg }]} />
          </View>
        )}
      </View>
      {plan.missing.length > 0 && (
        <View style={[styles.missing, { borderColor: theme.border }]}>
          <ThemedText type="smallBold">
            {plan.missing.includes('filingStatus')
              ? 'Add these details to fill in the rest'
              : 'Add earned income to fill in the rest'}
          </ThemedText>
          {plan.missing.map((m) => (
            <ThemedText key={m} type="small" themeColor="textSecondary">
              • <ThemedText type="smallBold">{MISSING[m].label}</ThemedText>: {MISSING[m].why}
            </ThemedText>
          ))}
          <ThemedText type="small" themeColor="textSecondary">
            With them, the checklist adds dated moves priced off your estimate: loss and gain harvesting, 401(k), IRA and HSA room, Roth conversions,
            charity, and the Q4 estimated payment or a withholding check.{items.length > 0 ? ' Until then, only deadlines that don’t depend on the estimate are listed.' : ''}
          </ThemedText>
          {showUseContractor && (
            <ThemedText type="small" themeColor="textSecondary">
              Detected {formatWholeCurrency(plan.detected.contractorDeposits)} in contractor deposits
              {plan.elapsed < 1 ? ` (~${formatWholeCurrency(contractorProjected)}/yr pace)` : ''} before business expenses.
            </ThemedText>
          )}
          {save.isError && (
            <ThemedText type="small" themeColor="negative">
              {save.error.message}
            </ThemedText>
          )}
          <View style={styles.missingActions}>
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
        </View>
      )}
      {[...groups].map(([due, group]) => (
        <View key={due} style={styles.group}>
          <ThemedText type="smallBold">
            {longDate(due)} · {countdown(daysBetween(plan.asOf, due))}
          </ThemedText>
          {group.map((item) => (
            <Row key={item.id} item={item} year={plan.year} harvest={item.id === 'harvest-losses' ? plan.harvest : undefined} />
          ))}
        </View>
      ))}
    </Card>
  );
}

/** Displays taxable holdings with unrealized losses grouped into ready vs. wash-sale risk. */
export function HarvestHoldingsList({ candidates }: { candidates: HarvestCandidate[] }) {
  const accents = useAccents();
  const { ready, washRisk, readyTotal, washTotal } = partitionHarvestCandidates(candidates);
  if (ready.length === 0 && washRisk.length === 0) return null;

  return (
    <View style={styles.harvestGroups}>
      {ready.length > 0 && (
        <HarvestGroup
          title="Ready to harvest"
          total={readyTotal}
          dotColor={accents.green.fg}
          candidates={ready}
          washColor={accents.orange.fg}
        />
      )}
      {washRisk.length > 0 && (
        <HarvestGroup
          title="Wash-sale risk"
          subtitle="Purchases or RSU vests within 30 days, in any account, would disallow the loss."
          total={washTotal}
          dotColor={accents.orange.fg}
          candidates={washRisk}
          washColor={accents.orange.fg}
          spaced={ready.length > 0}
        />
      )}
    </View>
  );
}

function HarvestGroup({
  title,
  subtitle,
  total,
  dotColor,
  candidates,
  washColor,
  spaced = false,
}: {
  title: string;
  subtitle?: string;
  total: number;
  dotColor: string;
  candidates: HarvestCandidate[];
  washColor: string;
  spaced?: boolean;
}) {
  const theme = useTheme();
  const [showAll, setShowAll] = useState(false);
  const visible = showAll ? candidates : candidates.slice(0, INITIAL_HOLDINGS_LIMIT);
  const hasMore = candidates.length > INITIAL_HOLDINGS_LIMIT;

  return (
    <View style={[styles.harvestGroup, spaced && [styles.harvestGroupSpaced, { borderTopColor: theme.border }]]}>
      <View style={styles.harvestGroupHeader}>
        <View style={styles.harvestGroupTitleRow}>
          <View style={[styles.harvestGroupDot, { backgroundColor: dotColor }]} />
          <ThemedText type="smallBold">{title}</ThemedText>
        </View>
        <ThemedText type="smallBold" style={styles.num}>
          {formatWholeCurrency(total)}
        </ThemedText>
      </View>
      {subtitle && (
        <ThemedText type="small" themeColor="textSecondary">
          {subtitle}
        </ThemedText>
      )}
      <View>
        {visible.map((c, idx) => {
          const triggers = [
            c.recentPurchase ? `bought ${formatDate(c.recentPurchase)}` : null,
            c.recentVest ? `RSU vested ${formatDate(c.recentVest)}` : null,
            c.upcomingVest ? `RSU vests ${formatDate(c.upcomingVest)}` : null,
          ].filter((s): s is string => Boolean(s));
          const clears = washSaleClearDate(c);
          const washDetail = [triggers.join(' · '), clears ? `clears ${formatDate(clears)}` : null].filter(Boolean).join(' · ');
          const accountLabel = accountDisplayName(fromAccountRef(c));
          const headline = `${c.ticker ?? c.name ?? 'Unknown'} · ${accountLabel}`;

          return (
            <View key={`${c.accountName}|${c.ticker ?? c.name ?? idx}|${idx}`} style={[styles.harvestRow, { borderTopColor: theme.border }]}>
              <View style={styles.harvestRowMain}>
                <Tooltip text={headline}>
                  <ThemedText type="small" numberOfLines={2}>
                    <ThemedText type="smallBold">{c.ticker ?? c.name ?? 'Unknown'}</ThemedText>
                    <ThemedText type="small" themeColor="textSecondary">
                      {' '}
                      · {accountLabel}
                    </ThemedText>
                  </ThemedText>
                </Tooltip>
                <ThemedText type="small" themeColor="textSecondary">
                  {formatWholeCurrency(c.value)} now, {formatWholeCurrency(c.costBasis)} cost ·{' '}
                  {c.shortTermShare > 0 ? `${percent(c.shortTermShare)} short-term` : 'long-term'}
                </ThemedText>
                {washDetail.length > 0 && (
                  <ThemedText type="small" style={{ color: washColor }}>
                    {washDetail}
                  </ThemedText>
                )}
              </View>
              <ThemedText type="smallBold" style={styles.num}>
                {signed(c.gain)}
              </ThemedText>
            </View>
          );
        })}
      </View>
      {hasMore && (
        <Pressable
          accessibilityRole="button"
          onPress={() => setShowAll((prev) => !prev)}
          style={({ hovered, pressed }) => [styles.showAllBtn, hovered && { opacity: 0.8 }, pressed && { opacity: 0.65 }]}>
          <ThemedText type="small" themeColor="tint">
            {showAll ? 'Show fewer' : `Show all ${candidates.length} holdings`}
          </ThemedText>
        </Pressable>
      )}
    </View>
  );
}

function Row({ item, year, harvest }: { item: ChecklistItem; year: number; harvest?: HarvestCandidate[] }) {
  const theme = useTheme();
  const green = useAccents().green;
  const { width: windowWidth } = useWindowDimensions();
  const toggle = useSetChecklistDone(year);
  const chat = useStartChat();
  const [holdingsOpen, setHoldingsOpen] = useState(false);

  const harvestSummary = harvest ? partitionHarvestCandidates(harvest) : null;
  const showHoldings = item.id === 'harvest-losses' && !item.done && Boolean(harvestSummary && harvestSummary.totalCount > 0);
  const toggleLabel = harvestSummary
    ? harvestSummary.ready.length > 0 && harvestSummary.washRisk.length > 0
      ? `${holdingsOpen ? 'Hide' : 'View'} ${plural(harvestSummary.totalCount, 'holding')} (${formatWholeCurrency(harvestSummary.readyTotal)} ready · ${formatWholeCurrency(harvestSummary.washTotal)} wash-sale)`
      : harvestSummary.ready.length > 0
        ? `${holdingsOpen ? 'Hide' : 'View'} ${plural(harvestSummary.totalCount, 'holding')} with losses`
        : `${holdingsOpen ? 'Hide' : 'View'} ${plural(harvestSummary.totalCount, 'holding')} (wash-sale risk)`
    : '';

  return (
    <View style={[styles.rowWrap, { borderTopColor: theme.border }, item.done && styles.done]}>
      <View style={styles.rowTop}>
        <Pressable
          accessibilityRole="checkbox"
          accessibilityState={{ checked: item.done }}
          accessibilityLabel={item.title}
          hitSlop={8}
          onPress={() => toggle.mutate({ id: item.id, done: !item.done })}
          style={[styles.box, { borderColor: item.done ? green.fg : theme.textSecondary, backgroundColor: item.done ? green.fg : 'transparent' }]}>
          {item.done && <Icon name="check" size={14} color={theme.background} strokeWidth={2.5} />}
        </Pressable>
        <View style={styles.text}>
          <ThemedText type="smallBold" style={item.done && styles.struck}>
            {item.title}
          </ThemedText>
          {!item.done && (
            <ThemedText type="small" themeColor="textSecondary">
              {item.detail}
            </ThemedText>
          )}
          <View style={styles.meta}>
            <ThemedText type="small" themeColor="textSecondary">
              {item.dueLabel}
            </ThemedText>
            {item.impact !== null && item.impact > 0 && (
              <ThemedText type="small" style={{ color: green.fg }}>
                Saves about {formatWholeCurrency(item.impact)}
              </ThemedText>
            )}
            {item.general && (
              <ThemedText type="small" themeColor="textSecondary">
                May not apply to you
              </ThemedText>
            )}
            {toggle.isError && (
              <ThemedText type="small" themeColor="negative">
                Couldn’t save: {toggle.error.message}
              </ThemedText>
            )}
          </View>
          {showHoldings && (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: holdingsOpen }}
              onPress={() => setHoldingsOpen((open) => !open)}
              style={({ hovered, pressed }) => [
                styles.holdingsToggle,
                {
                  backgroundColor: theme.backgroundElement,
                  borderColor: hovered ? theme.tint : theme.border,
                  opacity: pressed ? 0.75 : 1,
                },
              ]}>
              <ThemedText type="small" style={styles.holdingsToggleText}>
                {toggleLabel}
              </ThemedText>
              <Icon name={holdingsOpen ? 'chevronUp' : 'chevronDown'} size={14} themeColor="textSecondary" />
            </Pressable>
          )}
        </View>
        {!item.done && (
          <Pressable accessibilityRole="button" accessibilityHint="Ask the assistant about this" disabled={chat.isPending} onPress={() => chat.start(item.question)} hitSlop={8}>
            {chat.isPending ? (
              <ActivityIndicator size="small" />
            ) : (
              <View style={styles.ask}>
                <ThemedText type="small" themeColor="textSecondary">
                  Ask
                </ThemedText>
                <Icon name="chevronRight" size={14} themeColor="textSecondary" />
              </View>
            )}
          </Pressable>
        )}
      </View>
      {showHoldings && holdingsOpen && harvest && (
        <View
          style={[
            styles.holdingsDrawer,
            windowWidth >= 520 && styles.holdingsDrawerIndented,
            { backgroundColor: theme.background, borderColor: theme.border },
          ]}>
          <HarvestHoldingsList candidates={harvest} />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  heroWrap: { gap: Spacing.two },
  hero: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', justifyContent: 'space-between', gap: Spacing.three },
  heroRight: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Spacing.two },
  progressTrack: { height: 6, borderRadius: 3, overflow: 'hidden' },
  progressFill: { height: '100%', borderRadius: 3 },
  big: { fontSize: 28, lineHeight: 36, fontWeight: 700, letterSpacing: -0.4, fontVariant: ['tabular-nums'] },
  missing: { gap: Spacing.one, padding: Spacing.three, borderRadius: Spacing.three, borderWidth: 1 },
  missingActions: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two, paddingTop: Spacing.one },
  group: { gap: Spacing.one },
  rowWrap: { gap: Spacing.two, paddingVertical: Spacing.two, borderTopWidth: StyleSheet.hairlineWidth },
  rowTop: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.three },
  done: { opacity: 0.6 },
  box: { width: 20, height: 20, marginTop: 1, borderRadius: 5, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
  text: { flex: 1, minWidth: 0, gap: Spacing.half },
  struck: { textDecorationLine: 'line-through' },
  meta: { flexDirection: 'row', flexWrap: 'wrap', columnGap: Spacing.three },
  ask: { flexDirection: 'row', alignItems: 'center', gap: Spacing.half, paddingTop: 1 },
  holdingsToggle: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.one + 2,
    marginTop: Spacing.one,
    paddingHorizontal: Spacing.two + 2,
    paddingVertical: Spacing.one,
    borderRadius: Spacing.two,
    borderWidth: 1,
    maxWidth: '100%',
  },
  holdingsToggleText: { flexShrink: 1 },
  holdingsDrawer: {
    borderWidth: 1,
    borderRadius: Spacing.three,
    padding: Spacing.three,
  },
  holdingsDrawerIndented: { marginLeft: 20 + Spacing.three },
  harvestGroups: { gap: Spacing.two },
  harvestGroup: { gap: Spacing.one },
  harvestGroupSpaced: { paddingTop: Spacing.three, borderTopWidth: StyleSheet.hairlineWidth },
  harvestGroupHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: Spacing.two },
  harvestGroupTitleRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, flex: 1, minWidth: 0 },
  harvestGroupDot: { width: 8, height: 8, borderRadius: 4 },
  harvestRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.two,
    paddingVertical: Spacing.two,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  harvestRowMain: { flex: 1, minWidth: 0, gap: 2 },
  num: { minWidth: 84, textAlign: 'right', fontVariant: ['tabular-nums'] },
  showAllBtn: { alignSelf: 'flex-start', paddingTop: Spacing.half },
});
