import type { ChecklistItem, TaxPlan } from '@meld/shared';
import { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';

import { Button } from '@/components/button';
import { Card } from '@/components/card';
import { Segmented } from '@/components/cashflow/segmented';
import { Icon } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useAccents } from '@/hooks/use-accents';
import { useStartChat } from '@/hooks/use-start-chat';
import { useTheme } from '@/hooks/use-theme';
import { useVizColors } from '@/hooks/use-viz-colors';
import { formatWholeCurrency } from '@/lib/format';
import { useSaveTaxSettings, useSetChecklistDone } from '@/lib/queries';

const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
const longDate = (date: string) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
const countdown = (days: number) => (days === 0 ? 'today' : days === 1 ? 'tomorrow' : `in ${days} days`);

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
            <Row key={item.id} item={item} year={plan.year} />
          ))}
        </View>
      ))}
    </Card>
  );
}

function Row({ item, year }: { item: ChecklistItem; year: number }) {
  const theme = useTheme();
  const green = useAccents().green;
  const toggle = useSetChecklistDone(year);
  const chat = useStartChat();
  return (
    <View style={[styles.row, { borderTopColor: theme.border }, item.done && styles.done]}>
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
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.three, paddingVertical: Spacing.two, borderTopWidth: StyleSheet.hairlineWidth },
  done: { opacity: 0.6 },
  box: { width: 20, height: 20, marginTop: 1, borderRadius: 5, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
  text: { flex: 1, gap: Spacing.half },
  struck: { textDecorationLine: 'line-through' },
  meta: { flexDirection: 'row', flexWrap: 'wrap', columnGap: Spacing.three },
  ask: { flexDirection: 'row', alignItems: 'center', gap: Spacing.half, paddingTop: 1 },
});
