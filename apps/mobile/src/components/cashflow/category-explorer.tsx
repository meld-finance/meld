import type { CashflowPeriod, CategoryChange, IncomeCategoryChange } from '@meld/shared';
import { Link } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { Button } from '@/components/button';
import { Card } from '@/components/card';
import { ChangeIndicator } from '@/components/cashflow/category-detail-cards';
import { Icon } from '@/components/icon';
import { TabHeading } from '@/components/investments/common';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useAccents } from '@/hooks/use-accents';
import { useTheme } from '@/hooks/use-theme';
import { useVizColors } from '@/hooks/use-viz-colors';
import { formatSharePct, type Period } from '@/lib/cashflow';
import { formatCategory, formatSubcategory, formatWholeCurrency, plural } from '@/lib/format';

type Props = {
  period: CashflowPeriod;
  p: Period;
  slots: Map<string, number>;
  width: number;
  onSelectCategory: (category: string, subcategory?: string) => void;
  onOpenIncome?: () => void;
};

const COMPACT_WIDTH = 520;
const NONE_KEY = '__none';

function activeSubcategories(c: CategoryChange) {
  return c.subcategories.filter((s) => s.amount > 0);
}

function isSpendingExpandable(c: CategoryChange): boolean {
  const subs = activeSubcategories(c);
  return subs.length > 1 || (subs.length === 1 && subs[0]!.subcategory !== null);
}

function incomeKey(ic: IncomeCategoryChange): string {
  return ic.subcategory ?? NONE_KEY;
}

/** Side-by-side spending & income breakdown with expandable subcategories and deposit sources. */
export function CategoryExplorer({ period, p, slots, width, onSelectCategory, onOpenIncome }: Props) {
  const theme = useTheme();
  const viz = useVizColors();
  const accents = useAccents();

  const [expandedSpending, setExpandedSpending] = useState<Set<string>>(() => new Set());
  const [expandedIncome, setExpandedIncome] = useState<Set<string>>(() => new Set());

  const activeSpending = period.categories.filter((c) => c.amount > 0);
  const activeIncome = period.incomeCategories.filter((ic) => ic.amount > 0);

  const expandableSpendingKeys = activeSpending.filter(isSpendingExpandable).map((c) => c.category);
  const expandableIncomeKeys = activeIncome
    .filter((ic) => ic.sources.some((s) => s.amount > 0))
    .map(incomeKey);

  const hasExpandable = expandableSpendingKeys.length > 0 || expandableIncomeKeys.length > 0;
  const allExpanded =
    hasExpandable &&
    expandableSpendingKeys.every((k) => expandedSpending.has(k)) &&
    expandableIncomeKeys.every((k) => expandedIncome.has(k));

  function toggleAll() {
    if (allExpanded) {
      setExpandedSpending(new Set());
      setExpandedIncome(new Set());
      return;
    }
    setExpandedSpending(new Set(expandableSpendingKeys));
    setExpandedIncome(new Set(expandableIncomeKeys));
  }

  function toggleSpending(key: string) {
    setExpandedSpending((prev) => toggleKey(prev, key));
  }

  function toggleIncome(key: string) {
    setExpandedIncome((prev) => toggleKey(prev, key));
  }

  const compact = width < COMPACT_WIDTH;
  const hasSpendingPrior = period.previousSpending > 0;
  const hasIncomePrior = period.previousIncome > 0;
  const spendingTotal = period.spending > 0 ? period.spending : activeSpending.reduce((s, c) => s + c.amount, 0);
  const incomeTotal = period.income > 0 ? period.income : activeIncome.reduce((s, ic) => s + ic.amount, 0);
  const incomePalette = [viz.trend, accents.teal.fg, accents.blue.fg, accents.purple.fg, accents.orange.fg];
  const net = period.income - period.spending;

  return (
    <View style={styles.section}>
      <TabHeading
        title="Spending & Income by Category"
        subtitle={`${p.label} · compared with ${p.comparison} · Expand any category to explore subcategories`}
        actions={
          hasExpandable ? (
            <Button
              label={allExpanded ? 'Collapse all' : 'Expand all'}
              variant="secondary"
              size="small"
              onPress={toggleAll}
            />
          ) : undefined
        }
      />

      <View style={styles.columns}>
        <Card style={styles.column}>
          <CardHeader
            title="Spending"
            subtitle={activeSpending.length ? `${plural(activeSpending.length, 'category', 'categories')} · ${p.label}` : p.label}
            total={period.spending}
            previous={period.previousSpending}
            income={false}
          />
          {activeSpending.length === 0 ? (
            <View style={styles.empty}>
              <ThemedText type="small" themeColor="textSecondary">
                No spending in this period.
              </ThemedText>
              <Link href={{ pathname: '/spending', params: { tab: 'transactions' } }}>
                <ThemedText type="small" themeColor="tint">
                  Transactions →
                </ThemedText>
              </Link>
            </View>
          ) : (
            <View style={styles.table}>
              {!compact && <TableHeader label="Category" showPrior={hasSpendingPrior} />}
              {activeSpending.map((c, idx) => {
                const subs = activeSubcategories(c);
                const expandable = isSpendingExpandable(c);
                const expanded = expandable && expandedSpending.has(c.category);
                const catColor = viz.categorical[slots.get(c.category) ?? -1] ?? viz.other;
                const share = formatSharePct(c.amount, spendingTotal);
                const barPct = spendingTotal > 0 ? Math.min((c.amount / spendingTotal) * 100, 100) : 0;
                const meta = expandable
                  ? `${plural(subs.length, 'subcategory', 'subcategories')} · ${plural(c.count, 'transaction')}`
                  : plural(c.count, 'transaction');

                return (
                  <View
                    key={c.category}
                    style={[styles.group, idx > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.border }]}>
                    <ExplorerRow
                      name={formatCategory(c.category)}
                      meta={meta}
                      dotColor={catColor}
                      share={share}
                      amount={c.amount}
                      previous={c.previous}
                      showPrior={hasSpendingPrior}
                      income={false}
                      compact={compact}
                      expandable={expandable}
                      expanded={expanded}
                      barPct={barPct}
                      barColor={catColor}
                      onPress={() => (expandable ? toggleSpending(c.category) : onSelectCategory(c.category))}
                    />
                    {expanded && (
                      <View style={[styles.nestedWrap, { borderLeftColor: theme.border }]}>
                        {subs.map((s) => (
                          <ExplorerRow
                            key={s.subcategory ?? NONE_KEY}
                            nested
                            name={formatSubcategory(s.subcategory, c.category)}
                            meta={plural(s.count, 'transaction')}
                            share={formatSharePct(s.amount, spendingTotal)}
                            amount={s.amount}
                            previous={s.previous}
                            showPrior={hasSpendingPrior}
                            income={false}
                            compact={compact}
                            onPress={() => onSelectCategory(c.category, s.subcategory ?? undefined)}
                          />
                        ))}
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => onSelectCategory(c.category)}
                          style={({ hovered, pressed }) => [
                            styles.drillLink,
                            hovered && { backgroundColor: theme.backgroundSelected },
                            pressed && styles.pressed,
                          ]}>
                          <ThemedText type="small" themeColor="tint">
                            View all {formatCategory(c.category)} merchants & transactions →
                          </ThemedText>
                        </Pressable>
                      </View>
                    )}
                  </View>
                );
              })}
            </View>
          )}
        </Card>

        <Card style={styles.column}>
          <CardHeader
            title="Income"
            subtitle={
              activeIncome.length
                ? `${plural(activeIncome.length, 'type')} · Net cash flow deposits · ${p.label}`
                : `Net cash flow deposits · ${p.label}`
            }
            total={period.income}
            previous={period.previousIncome}
            income
          />
          {activeIncome.length === 0 ? (
            <View style={styles.empty}>
              <ThemedText type="small" themeColor="textSecondary">
                No cash flow income deposits in this period.
              </ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                Deposits categorized as Income appear here. Recategorize any deposit on Transactions or view interest and investment yield on Income.
              </ThemedText>
              <View style={styles.emptyLinks}>
                {onOpenIncome && (
                  <Pressable accessibilityRole="button" onPress={onOpenIncome} style={({ pressed }) => pressed && styles.pressed}>
                    <ThemedText type="small" themeColor="tint">
                      Open Income tab →
                    </ThemedText>
                  </Pressable>
                )}
                <Link href={{ pathname: '/spending', params: { tab: 'transactions' } }}>
                  <ThemedText type="small" themeColor="tint">
                    Transactions →
                  </ThemedText>
                </Link>
              </View>
            </View>
          ) : (
            <View style={styles.table}>
              {!compact && <TableHeader label="Income type" showPrior={hasIncomePrior} />}
              {activeIncome.map((ic, idx) => {
                const key = incomeKey(ic);
                const sources = ic.sources.filter((s) => s.amount > 0);
                const expandable = sources.length > 0;
                const expanded = expandable && expandedIncome.has(key);
                const icColor = incomePalette[idx % incomePalette.length]!;
                const label = formatSubcategory(ic.subcategory, 'INCOME');
                const share = formatSharePct(ic.amount, incomeTotal);
                const barPct = incomeTotal > 0 ? Math.min((ic.amount / incomeTotal) * 100, 100) : 0;
                const meta = expandable
                  ? `${plural(sources.length, 'source')} · ${plural(ic.count, 'deposit')}`
                  : plural(ic.count, 'deposit');

                return (
                  <View
                    key={key}
                    style={[styles.group, idx > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.border }]}>
                    <ExplorerRow
                      name={label}
                      meta={meta}
                      dotColor={icColor}
                      share={share}
                      amount={ic.amount}
                      previous={ic.previous}
                      showPrior={hasIncomePrior}
                      income
                      compact={compact}
                      expandable={expandable}
                      expanded={expanded}
                      barPct={barPct}
                      barColor={icColor}
                      onPress={() =>
                        expandable ? toggleIncome(key) : onSelectCategory('INCOME', ic.subcategory ?? undefined)
                      }
                    />
                    {expanded && (
                      <View style={[styles.nestedWrap, { borderLeftColor: theme.border }]}>
                        {sources.map((s) => (
                          <ExplorerRow
                            key={s.source}
                            nested
                            name={s.source}
                            meta={plural(s.count, 'deposit')}
                            share={formatSharePct(s.amount, incomeTotal)}
                            amount={s.amount}
                            previous={s.previous}
                            showPrior={hasIncomePrior}
                            income
                            compact={compact}
                            onPress={() => onSelectCategory('INCOME', ic.subcategory ?? undefined)}
                          />
                        ))}
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => onSelectCategory('INCOME', ic.subcategory ?? undefined)}
                          style={({ hovered, pressed }) => [
                            styles.drillLink,
                            hovered && { backgroundColor: theme.backgroundSelected },
                            pressed && styles.pressed,
                          ]}>
                          <ThemedText type="small" themeColor="tint">
                            View {label} deposits →
                          </ThemedText>
                        </Pressable>
                      </View>
                    )}
                  </View>
                );
              })}
            </View>
          )}

          <View style={[styles.incomeFooter, { borderTopColor: theme.border }]}>
            <View style={styles.netSummary}>
              <ThemedText type="small" themeColor="textSecondary">
                Net cash flow
              </ThemedText>
              <ThemedText type="smallBold" themeColor={net >= 0 ? 'positive' : 'negative'} style={styles.numericInline}>
                {net >= 0 ? '+' : '−'}
                {formatWholeCurrency(Math.abs(net))}
              </ThemedText>
              {period.income > 0 && net > 0 && (
                <ThemedText type="small" themeColor="textSecondary">
                  ({Math.round((net / period.income) * 100)}% saved)
                </ThemedText>
              )}
            </View>
            {onOpenIncome && (
              <Pressable accessibilityRole="button" onPress={onOpenIncome} style={({ pressed }) => pressed && styles.pressed}>
                <ThemedText type="small" themeColor="tint">
                  Full income view →
                </ThemedText>
              </Pressable>
            )}
          </View>
        </Card>
      </View>
    </View>
  );
}

function CardHeader({
  title,
  subtitle,
  total,
  previous,
  income,
}: {
  title: string;
  subtitle: string;
  total: number;
  previous: number;
  income: boolean;
}) {
  return (
    <View style={styles.cardHeader}>
      <View style={styles.grow}>
        <ThemedText type="cardTitle">{title}</ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          {subtitle}
        </ThemedText>
      </View>
      <View style={styles.cardTotal}>
        <ThemedText style={styles.totalAmount}>{formatWholeCurrency(total)}</ThemedText>
        {previous > 0 && <ChangeIndicator amount={total} previous={previous} income={income} />}
      </View>
    </View>
  );
}

function toggleKey(prev: Set<string>, key: string): Set<string> {
  const next = new Set(prev);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
}

function TableHeader({ label, showPrior }: { label: string; showPrior: boolean }) {
  const theme = useTheme();
  return (
    <View style={[styles.tableHeader, { borderBottomColor: theme.border }]}>
      <ThemedText type="small" themeColor="textSecondary" style={styles.grow}>
        {label}
      </ThemedText>
      <ThemedText type="small" themeColor="textSecondary" style={styles.shareCol}>
        Share
      </ThemedText>
      {showPrior && (
        <ThemedText type="small" themeColor="textSecondary" style={styles.priorCol}>
          vs. prior
        </ThemedText>
      )}
      <ThemedText type="small" themeColor="textSecondary" style={styles.amountCol}>
        Amount
      </ThemedText>
      <View style={styles.trailSpacer} />
    </View>
  );
}

function ExplorerRow({
  name,
  meta,
  dotColor,
  share,
  amount,
  previous,
  showPrior,
  income,
  compact,
  expandable = false,
  expanded = false,
  nested = false,
  barPct,
  barColor,
  onPress,
}: {
  name: string;
  meta: string;
  dotColor?: string;
  share: string;
  amount: number;
  previous: number;
  showPrior: boolean;
  income: boolean;
  compact: boolean;
  expandable?: boolean;
  expanded?: boolean;
  nested?: boolean;
  barPct?: number;
  barColor?: string;
  onPress: () => void;
}) {
  const theme = useTheme();
  const viz = useVizColors();
  const showTrailChevron = nested || !expandable;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={expandable ? { expanded } : undefined}
      accessibilityLabel={`${name}: ${formatWholeCurrency(amount)} (${share})`}
      onPress={onPress}
      style={({ hovered, pressed }) => [
        nested ? styles.nestedRow : styles.parentRow,
        hovered && { backgroundColor: theme.backgroundSelected },
        pressed && styles.pressed,
      ]}>
      <View style={styles.rowTop}>
        {!nested && (
          <View style={styles.chevronSlot}>
            {expandable && (
              <Icon name={expanded ? 'chevronDown' : 'chevronRight'} size={15} themeColor="textSecondary" />
            )}
          </View>
        )}
        {dotColor && <View style={[styles.dot, { backgroundColor: dotColor }]} />}

        <View style={styles.grow}>
          <ThemedText type={expanded ? 'smallBold' : 'small'} numberOfLines={1}>
            {name}
          </ThemedText>
          {compact ? (
            <View style={styles.compactMeta}>
              <ThemedText type="small" themeColor="textSecondary" style={styles.compactMetaText}>
                {share} · {meta}
              </ThemedText>
              {showPrior && <ChangeIndicator amount={amount} previous={previous} income={income} />}
            </View>
          ) : (
            <ThemedText type="small" themeColor="textSecondary" style={styles.metaText} numberOfLines={1}>
              {meta}
            </ThemedText>
          )}
        </View>

        {!compact && (
          <>
            <ThemedText type="small" themeColor="textSecondary" style={styles.shareCol}>
              {share}
            </ThemedText>
            {showPrior && (
              <View style={styles.priorCol}>
                <ChangeIndicator amount={amount} previous={previous} income={income} />
              </View>
            )}
          </>
        )}

        <ThemedText type={nested ? 'small' : 'smallBold'} style={compact ? styles.compactAmount : styles.amountCol}>
          {formatWholeCurrency(amount)}
        </ThemedText>

        <View style={styles.trailSpacer}>
          {showTrailChevron && <Icon name="chevronRight" size={13} themeColor="textSecondary" />}
        </View>
      </View>

      {barPct !== undefined && barColor && (
        <View style={[styles.barWrap, !nested && styles.parentBarIndent]}>
          <View style={[styles.track, { backgroundColor: viz.grid }]}>
            <View style={[styles.fill, { width: `${barPct}%`, backgroundColor: barColor }]} />
          </View>
        </View>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  section: { gap: Spacing.three },
  columns: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.three, alignItems: 'flex-start' },
  column: { flexGrow: 1, flexShrink: 1, flexBasis: 440, maxWidth: '100%', minWidth: 0 },
  cardHeader: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: Spacing.three },
  cardTotal: { alignItems: 'flex-end', gap: Spacing.half },
  totalAmount: { fontSize: 20, lineHeight: 26, fontWeight: 700, fontVariant: ['tabular-nums'] },
  empty: { gap: Spacing.two, paddingVertical: Spacing.two },
  emptyLinks: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.three },
  table: { gap: 0 },
  tableHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingBottom: Spacing.two,
    borderBottomWidth: 1,
  },
  group: { paddingVertical: Spacing.one },
  parentRow: {
    borderRadius: Spacing.two,
    paddingVertical: Spacing.two,
    paddingHorizontal: Spacing.one,
    gap: Spacing.one + Spacing.half,
  },
  nestedWrap: {
    marginLeft: Spacing.two,
    marginBottom: Spacing.two,
    paddingLeft: Spacing.three,
    borderLeftWidth: 2,
    gap: Spacing.half,
  },
  nestedRow: {
    borderRadius: Spacing.two,
    paddingVertical: Spacing.one + Spacing.half,
    paddingHorizontal: Spacing.one,
  },
  rowTop: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  chevronSlot: { width: 15, alignItems: 'center', justifyContent: 'center' },
  dot: { width: 10, height: 10, borderRadius: 5 },
  grow: { flex: 1, minWidth: 0 },
  metaText: { fontSize: 12, lineHeight: 16 },
  compactMeta: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Spacing.two },
  compactMetaText: { fontSize: 12, lineHeight: 16 },
  shareCol: { width: 44, textAlign: 'right', fontVariant: ['tabular-nums'] },
  priorCol: { width: 70, alignItems: 'flex-end', textAlign: 'right' },
  amountCol: { width: 82, textAlign: 'right', fontVariant: ['tabular-nums'] },
  compactAmount: { textAlign: 'right', fontVariant: ['tabular-nums'] },
  trailSpacer: { width: 14, alignItems: 'center', justifyContent: 'center' },
  barWrap: { width: '100%' },
  parentBarIndent: { paddingLeft: 15 + Spacing.two, paddingRight: 14 + Spacing.two },
  track: { height: 4, borderRadius: 2, overflow: 'hidden' },
  fill: { height: 4, minWidth: 2, borderRadius: 2 },
  drillLink: {
    alignSelf: 'flex-start',
    borderRadius: Spacing.two,
    paddingVertical: Spacing.one,
    paddingHorizontal: Spacing.one,
    marginTop: Spacing.half,
  },
  incomeFooter: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
    paddingTop: Spacing.three,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  netSummary: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Spacing.two },
  numericInline: { fontVariant: ['tabular-nums'] },
  pressed: { opacity: 0.7 },
});
