import { accountDisplayName, fromAccountRef, type Transaction } from '@meld/shared';
import { useMemo } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';

import { Button } from '@/components/button';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useAccents } from '@/hooks/use-accents';
import { useTheme } from '@/hooks/use-theme';
import { formatCategory, formatCurrency, formatDate, plural } from '@/lib/format';
import { useCardPaymentBreakdown } from '@/lib/queries';

type Props = {
  payment: Transaction;
  onOpenSheet: () => void;
  onEditTransaction: (t: Transaction) => void;
  onEditPayment: () => void;
};

/** Inline preview under a checking card-payment row showing cycle totals, categories, and largest charges. */
export function CardPaymentPeek({ payment, onOpenSheet, onEditTransaction, onEditPayment }: Props) {
  const theme = useTheme();
  const accents = useAccents();
  const breakdown = useCardPaymentBreakdown(payment.id);
  const data = breakdown.data;

  const topCharges = useMemo(() => {
    if (!data) return [];
    return data.transactions
      .filter((t) => t.amount > 0)
      .sort((a, b) => b.amount - a.amount || b.date.localeCompare(a.date))
      .slice(0, 5);
  }, [data]);

  const chargeCount = useMemo(
    () => (data ? data.transactions.filter((t) => t.amount > 0).length : 0),
    [data],
  );

  const badge = (() => {
    if (!data) return null;
    if (data.cycle.confidence === 'exact') {
      return { label: '✓ Matches payment', bg: accents.green.bg, fg: accents.green.fg };
    }
    const diff = data.cycle.difference;
    const diffPart =
      Math.abs(diff) >= 0.01
        ? ` · ${diff > 0 ? '+' : '−'}${formatCurrency(Math.abs(diff), payment.currency)}`
        : '';
    const prefix = data.cycle.confidence === 'statement' ? 'Statement cycle' : 'Est. cycle';
    return { label: `${prefix}${diffPart}`, bg: accents.orange.bg, fg: accents.orange.fg };
  })();

  return (
    <View
      style={[
        styles.container,
        {
          backgroundColor: theme.workspaceTray,
          borderColor: theme.workspaceTrayBorder,
          borderLeftColor: theme.tint,
        },
      ]}>
      {breakdown.isPending ? (
        <View style={styles.loadingRow}>
          <ActivityIndicator size="small" />
          <ThemedText type="small" themeColor="textSecondary">
            Loading card charges…
          </ThemedText>
        </View>
      ) : breakdown.isError || !data ? (
        <View style={styles.errorBox}>
          <ThemedText type="small" themeColor="negative">
            Couldn’t load card charges: {breakdown.error?.message ?? 'Unknown error'}
          </ThemedText>
          <View style={styles.footer}>
            <Button label="Retry" variant="secondary" size="small" onPress={() => void breakdown.refetch()} />
            <Button label="Edit payment category" variant="secondary" size="small" onPress={onEditPayment} />
          </View>
        </View>
      ) : (
        <>
          <View style={styles.headerRow}>
            <View style={styles.headerText}>
              <ThemedText type="smallBold" numberOfLines={1}>
                {accountDisplayName(fromAccountRef(data.card))}
              </ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                {formatDate(data.cycle.from)} – {formatDate(data.cycle.to)} ·{' '}
                {chargeCount > 0 || data.transactions.length === 0
                  ? plural(chargeCount, 'charge')
                  : plural(data.transactions.length, 'credit')}
              </ThemedText>
            </View>
            {badge && (
              <View style={[styles.badge, { backgroundColor: badge.bg }]}>
                <ThemedText type="small" style={[styles.badgeText, { color: badge.fg }]}>
                  {badge.label}
                </ThemedText>
              </View>
            )}
          </View>

          {data.cycle.historyIncomplete && (
            <ThemedText type="small" themeColor="warning">
              Card history starts partway through this cycle, so earlier charges may be missing.
            </ThemedText>
          )}

          {data.categories.length > 0 && (
            <View style={styles.categoryRow}>
              {data.categories.slice(0, 4).map((c) => (
                <View
                  key={c.category}
                  style={[styles.categoryChip, { backgroundColor: theme.backgroundElement, borderColor: theme.border }]}>
                  <ThemedText type="small" themeColor="textSecondary">
                    {formatCategory(c.category)} · {formatCurrency(c.amount, payment.currency)}
                  </ThemedText>
                </View>
              ))}
            </View>
          )}

          <View style={styles.chargesSection}>
            <ThemedText type="small" themeColor="textSecondary">
              Biggest charges
            </ThemedText>
            {topCharges.length === 0 ? (
              <ThemedText type="small" themeColor="textSecondary">
                No charges found in this window.
              </ThemedText>
            ) : (
              topCharges.map((t, i) => (
                <Pressable
                  key={t.id}
                  onPress={() => onEditTransaction(t)}
                  style={({ pressed }) => [
                    styles.chargeRow,
                    i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.border },
                    pressed && styles.pressed,
                  ]}>
                  <View style={styles.chargeMeta}>
                    <ThemedText type="smallBold" numberOfLines={1}>
                      {t.merchantName ?? t.name}
                    </ThemedText>
                    <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
                      {formatDate(t.date)} · {formatCategory(t.category)}
                    </ThemedText>
                  </View>
                  <ThemedText type="smallBold">
                    −{formatCurrency(t.amount, t.currency)}
                  </ThemedText>
                </Pressable>
              ))
            )}
            {data.creditsTotal > 0 && (
              <ThemedText type="small" themeColor="textSecondary">
                Includes {formatCurrency(data.creditsTotal, payment.currency)} in refunds/credits
              </ThemedText>
            )}
          </View>

          <View style={styles.footer}>
            <Button
              label={
                data.transactions.length > 0 ? `View all charges (${data.transactions.length})` : 'Inspect cycle'
              }
              size="small"
              onPress={onOpenSheet}
            />
            <Button label="Edit payment category" variant="secondary" size="small" onPress={onEditPayment} />
          </View>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    borderWidth: 1,
    borderLeftWidth: 3,
    borderRadius: Spacing.two,
    padding: Spacing.three,
    marginBottom: Spacing.two,
    gap: Spacing.two,
  },
  loadingRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  errorBox: { gap: Spacing.two },
  headerRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: Spacing.two,
  },
  headerText: { flex: 1, minWidth: 180 },
  badge: {
    paddingHorizontal: Spacing.two,
    paddingVertical: Spacing.half,
    borderRadius: Spacing.four,
  },
  badgeText: { fontSize: 12, lineHeight: 18, fontWeight: '600' },
  categoryRow: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.one + Spacing.half },
  categoryChip: {
    borderWidth: 1,
    borderRadius: Spacing.one + Spacing.half,
    paddingHorizontal: Spacing.two,
    paddingVertical: Spacing.half,
  },
  chargesSection: { gap: Spacing.one },
  chargeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.three,
    paddingVertical: Spacing.one + Spacing.half,
  },
  chargeMeta: { flex: 1, minWidth: 0 },
  pressed: { opacity: 0.65 },
  footer: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two, marginTop: Spacing.one },
});
