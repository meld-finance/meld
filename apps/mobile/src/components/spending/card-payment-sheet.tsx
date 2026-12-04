import {
  accountDisplayName,
  accountTitle,
  addDays,
  daysBetween,
  fromAccountRef,
  UNCATEGORIZED,
  type CardPaymentBreakdown,
  type Transaction,
} from '@meld/shared';
import { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';

import { Button } from '@/components/button';
import { Chip } from '@/components/chip';
import { Icon } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Tooltip } from '@/components/tooltip';
import { VerifiedMark } from '@/components/verified-mark';
import { Spacing } from '@/constants/theme';
import { useAccents } from '@/hooks/use-accents';
import { useTheme } from '@/hooks/use-theme';
import { formatCategory, formatCurrency, formatDate, formatSubcategory } from '@/lib/format';
import { useCardPaymentBreakdown } from '@/lib/queries';

type Props = {
  payment: Transaction | null;
  suspended: boolean;
  onClose: () => void;
  onEditTransaction: (t: Transaction) => void;
  onOpenCardAccount: (cardAccountId: string) => void;
};

type SortMode = 'largest' | 'date';
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isValidIsoDate(s: string): boolean {
  if (!ISO_DATE_RE.test(s)) return false;
  const parsed = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === s;
}

/** Zoomed-in billing-cycle drawer/modal preserving the user's place in the checking transaction list. */
export function CardPaymentSheet({ payment, suspended, onClose, onEditTransaction, onOpenCardAccount }: Props) {
  const theme = useTheme();
  const accents = useAccents();
  const { width, height } = useWindowDimensions();

  const [paymentId, setPaymentId] = useState<string | null>(payment?.id ?? null);
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState<SortMode>('largest');
  const [selectedCategory, setSelectedCategory] = useState<string | undefined>();
  const [customRange, setCustomRange] = useState<{ from: string; to: string } | undefined>();
  const [editingDates, setEditingDates] = useState(false);
  const [draftFrom, setDraftFrom] = useState('');
  const [draftTo, setDraftTo] = useState('');
  const [dateError, setDateError] = useState<string | null>(null);

  if ((payment?.id ?? null) !== paymentId) {
    setPaymentId(payment?.id ?? null);
    setSearch('');
    setSortBy('largest');
    setSelectedCategory(undefined);
    setCustomRange(undefined);
    setEditingDates(false);
    setDraftFrom('');
    setDraftTo('');
    setDateError(null);
  }

  const breakdown = useCardPaymentBreakdown(payment?.id ?? null, customRange);
  const data = breakdown.data;

  useEffect(() => {
    if (Platform.OS !== 'web' || payment === null || suspended || typeof document === 'undefined') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [payment, suspended, onClose]);

  const sheetHeight = width >= 760 ? Math.min(Math.round(height * 0.88), 820) : Math.round(height * 0.92);
  const maxWidth = width >= 760 ? 760 : 560;

  const filtered = useMemo(() => {
    if (!data) return [];
    const needle = search.trim().toLowerCase();
    const list = data.transactions.filter((t) => {
      if (selectedCategory) {
        const cat = t.category ?? UNCATEGORIZED;
        if (cat !== selectedCategory) return false;
      }
      if (needle) {
        const hay = `${t.merchantName ?? ''} ${t.name}`.toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      return true;
    });
    if (sortBy === 'largest') {
      return [...list].sort((a, b) => b.amount - a.amount || b.date.localeCompare(a.date));
    }
    return [...list].sort((a, b) => b.date.localeCompare(a.date) || b.amount - a.amount);
  }, [data, search, selectedCategory, sortBy]);

  const filteredNet = useMemo(
    () => Math.round(filtered.reduce((s, t) => s + t.amount * 100, 0)) / 100,
    [filtered],
  );

  if (!payment) return null;

  const checkingShort = accountTitle(fromAccountRef(payment));
  const checkingFull = accountDisplayName(fromAccountRef(payment));
  const cardRef = data?.card ?? payment.linkedCardPayment;
  const cardTitle = cardRef ? accountDisplayName(fromAccountRef(cardRef)) : 'Credit card';

  const shiftCycle = (days: number) => {
    const baseFrom = customRange?.from ?? data?.cycle.from;
    const baseTo = customRange?.to ?? data?.cycle.to;
    if (!baseFrom || !baseTo) return;
    const nextFrom = addDays(baseFrom, days);
    const nextTo = addDays(baseTo, days);
    setEditingDates(false);
    setDateError(null);
    setCustomRange({ from: nextFrom, to: nextTo });
  };

  const openDateEditor = () => {
    if (editingDates) {
      setEditingDates(false);
      setDateError(null);
      return;
    }
    setDraftFrom(customRange?.from ?? data?.cycle.from ?? '');
    setDraftTo(customRange?.to ?? data?.cycle.to ?? '');
    setDateError(null);
    setEditingDates(true);
  };

  const applyCustomDates = () => {
    const f = draftFrom.trim();
    const t = draftTo.trim();
    if (!isValidIsoDate(f) || !isValidIsoDate(t)) {
      setDateError('Use YYYY-MM-DD dates.');
      return;
    }
    if (f > t) {
      setDateError('Start date must be on or before end date.');
      return;
    }
    if (daysBetween(f, t) > 366) {
      setDateError('Date range cannot exceed 366 days.');
      return;
    }
    setDateError(null);
    setEditingDates(false);
    setCustomRange({ from: f, to: t });
  };

  return (
    <Modal visible={!suspended} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose}>
        <Pressable
          style={[styles.sheetWrap, { maxWidth }]}
          onPress={(e) => {
            e.stopPropagation?.();
          }}>
          <ThemedView style={[styles.sheet, { height: sheetHeight, borderColor: theme.border }]}>
            {/* Context header */}
            <View style={styles.topBar}>
              <Pressable onPress={onClose} style={({ pressed }) => [styles.backBtn, pressed && styles.pressed]}>
                <ThemedText type="linkPrimary" numberOfLines={1}>
                  ← Back to {checkingShort}
                </ThemedText>
              </Pressable>
              <Pressable
                accessibilityLabel="Close card payment breakdown"
                onPress={onClose}
                style={({ pressed }) => [styles.closeBtn, pressed && styles.pressed]}>
                <Icon name="close" size={18} themeColor="textSecondary" />
              </Pressable>
            </View>

            <View style={styles.titleBlock}>
              <ThemedText type="cardTitle">
                {cardTitle}
              </ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                Paid {formatCurrency(payment.amount, payment.currency)} from {checkingFull} on {formatDate(payment.date)}
              </ThemedText>
            </View>

            {breakdown.isPending ? (
              <View style={styles.centerState}>
                <ActivityIndicator />
                <ThemedText type="small" themeColor="textSecondary">
                  Loading billing cycle…
                </ThemedText>
              </View>
            ) : breakdown.isError || !data ? (
              <View style={styles.centerState}>
                <ThemedText type="small" themeColor="negative">
                  Couldn’t load card charges: {breakdown.error?.message ?? 'Unknown error'}
                </ThemedText>
                <View style={styles.rowGap}>
                  <Button label="Retry" variant="secondary" size="small" onPress={() => void breakdown.refetch()} />
                  {customRange && (
                    <Button
                      label="Reset dates"
                      variant="secondary"
                      size="small"
                      onPress={() => setCustomRange(undefined)}
                    />
                  )}
                </View>
              </View>
            ) : (
              <>
                <ReconciliationBar data={data} currency={payment.currency} accents={accents} theme={theme} />

                {/* Cycle window bar */}
                <View style={[styles.cycleBar, { borderColor: theme.border, backgroundColor: theme.background }]}>
                  <View style={styles.cycleControls}>
                    <Button label="‹ −1 wk" variant="secondary" size="small" onPress={() => shiftCycle(-7)} />
                    <Pressable onPress={openDateEditor} style={({ pressed }) => [styles.dateTrigger, pressed && styles.pressed]}>
                      <Icon name="calendar" size={14} themeColor="tint" />
                      <ThemedText type="smallBold" themeColor="tint">
                        {formatDate(data.cycle.from)} – {formatDate(data.cycle.to)}
                      </ThemedText>
                    </Pressable>
                    <Button label="+1 wk ›" variant="secondary" size="small" onPress={() => shiftCycle(7)} />
                    {customRange && (
                      <Button
                        label="Reset"
                        variant="secondary"
                        size="small"
                        onPress={() => {
                          setCustomRange(undefined);
                          setEditingDates(false);
                          setDateError(null);
                        }}
                      />
                    )}
                  </View>

                  {editingDates && (
                    <View style={styles.dateEditor}>
                      <View style={styles.dateInputs}>
                        <TextInput
                          style={[styles.dateInput, { color: theme.text, backgroundColor: theme.backgroundElement, borderColor: theme.border }]}
                          value={draftFrom}
                          onChangeText={setDraftFrom}
                          placeholder="YYYY-MM-DD"
                          placeholderTextColor={theme.textSecondary}
                          accessibilityLabel="Cycle start date"
                          autoCapitalize="none"
                          autoCorrect={false}
                        />
                        <ThemedText type="small" themeColor="textSecondary">
                          to
                        </ThemedText>
                        <TextInput
                          style={[styles.dateInput, { color: theme.text, backgroundColor: theme.backgroundElement, borderColor: theme.border }]}
                          value={draftTo}
                          onChangeText={setDraftTo}
                          placeholder="YYYY-MM-DD"
                          placeholderTextColor={theme.textSecondary}
                          accessibilityLabel="Cycle end date"
                          autoCapitalize="none"
                          autoCorrect={false}
                          onSubmitEditing={applyCustomDates}
                        />
                        <Button label="Apply" size="small" onPress={applyCustomDates} />
                      </View>
                      {dateError && (
                        <ThemedText type="small" themeColor="negative">
                          {dateError}
                        </ThemedText>
                      )}
                    </View>
                  )}
                </View>

                {/* Controls bar */}
                <View style={styles.controls}>
                  <View style={styles.searchSortRow}>
                    <TextInput
                      style={[
                        styles.searchInput,
                        { color: theme.text, backgroundColor: theme.background, borderColor: theme.border },
                      ]}
                      placeholder="Search charges in this cycle"
                      placeholderTextColor={theme.textSecondary}
                      value={search}
                      onChangeText={setSearch}
                      clearButtonMode="while-editing"
                    />
                    <View style={styles.sortChips}>
                      <Chip label="Largest" selected={sortBy === 'largest'} onPress={() => setSortBy('largest')} />
                      <Chip label="Date" selected={sortBy === 'date'} onPress={() => setSortBy('date')} />
                    </View>
                  </View>

                  {data.categories.length > 0 && (
                    <ScrollView
                      horizontal
                      showsHorizontalScrollIndicator={false}
                      style={styles.catScroll}
                      contentContainerStyle={styles.catRow}>
                      <Chip
                        label={`All (${data.transactions.length})`}
                        selected={!selectedCategory}
                        onPress={() => setSelectedCategory(undefined)}
                      />
                      {data.categories.map((c) => (
                        <Chip
                          key={c.category}
                          label={`${formatCategory(c.category)} (${formatCurrency(c.amount, payment.currency)})`}
                          selected={selectedCategory === c.category}
                          onPress={() =>
                            setSelectedCategory(selectedCategory === c.category ? undefined : c.category)
                          }
                        />
                      ))}
                    </ScrollView>
                  )}
                </View>

                {/* Scrollable transaction list */}
                <FlatList
                  style={styles.list}
                  data={filtered}
                  keyExtractor={(t) => t.id}
                  renderItem={({ item }) => (
                    <SheetTransactionRow transaction={item} onPress={() => onEditTransaction(item)} />
                  )}
                  ItemSeparatorComponent={() => <View style={[styles.separator, { backgroundColor: theme.border }]} />}
                  ListHeaderComponent={
                    search.trim() || selectedCategory ? (
                      <ThemedText type="small" themeColor="textSecondary" style={styles.filterSummary}>
                        Showing {filtered.length} of {data.transactions.length} ·{' '}
                        {formatCurrency(filteredNet, payment.currency)}
                      </ThemedText>
                    ) : undefined
                  }
                  ListEmptyComponent={
                    <ThemedText type="small" themeColor="textSecondary" style={styles.emptyText}>
                      {search.trim() || selectedCategory
                        ? 'No charges match your filter.'
                        : 'No card transactions found in this cycle.'}
                    </ThemedText>
                  }
                />
              </>
            )}

            {/* Footer */}
            <View style={[styles.footer, { borderTopColor: theme.border }]}>
              <Button label={`← Back to ${checkingShort}`} size="small" onPress={onClose} />
              {cardRef && (
                <Pressable
                  onPress={() => onOpenCardAccount(cardRef.accountId)}
                  style={({ pressed }) => [pressed && styles.pressed]}>
                  <ThemedText type="linkPrimary">View card history →</ThemedText>
                </Pressable>
              )}
            </View>
          </ThemedView>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

function ReconciliationBar({
  data,
  currency,
  accents,
  theme,
}: {
  data: CardPaymentBreakdown;
  currency: string;
  accents: ReturnType<typeof useAccents>;
  theme: ReturnType<typeof useTheme>;
}) {
  const { confidence, difference, historyIncomplete } = data.cycle;
  const exact = confidence === 'exact';
  const diffStr =
    Math.abs(difference) >= 0.01
      ? ` · ${difference > 0 ? '+' : '−'}${formatCurrency(Math.abs(difference), currency)}`
      : '';
  const pillLabel =
    confidence === 'exact'
      ? '✓ Matches payment'
      : confidence === 'statement'
        ? `Statement cycle${diffStr}`
        : confidence === 'custom'
          ? `Custom range${diffStr}`
          : `Est. cycle${diffStr}`;
  const pillColors = exact ? accents.green : accents.orange;

  const note =
    confidence === 'statement' && Math.abs(difference) >= 0.01
      ? 'Showing the card’s statement cycle. Total differs because of a carried balance, partial payment, or mid-cycle credit.'
      : confidence === 'estimated'
        ? 'This bank doesn’t report statement dates, so this cycle is estimated. Use the arrows above to adjust.'
        : confidence === 'custom'
          ? 'Showing your custom date window.'
          : null;

  return (
    <View style={[styles.reconcileBox, { backgroundColor: theme.workspaceTray, borderColor: theme.workspaceTrayBorder }]}>
      <View style={styles.reconcileRow}>
        <ThemedText type="small">
          Payment <ThemedText type="smallBold">{formatCurrency(data.payment.amount, currency)}</ThemedText>
        </ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          ·
        </ThemedText>
        <ThemedText type="small">
          Cycle net <ThemedText type="smallBold">{formatCurrency(data.netTotal, currency)}</ThemedText>
          {data.creditsTotal > 0
            ? ` (${formatCurrency(data.chargesTotal, currency)} charges − ${formatCurrency(data.creditsTotal, currency)} credits)`
            : ''}
        </ThemedText>
        <View style={[styles.badge, { backgroundColor: pillColors.bg }]}>
          <ThemedText type="small" style={[styles.badgeText, { color: pillColors.fg }]}>
            {pillLabel}
          </ThemedText>
        </View>
      </View>
      {note && (
        <ThemedText type="small" themeColor="textSecondary">
          {note}
        </ThemedText>
      )}
      {historyIncomplete && (
        <ThemedText type="small" themeColor="warning">
          Card history starts partway through this cycle, so earlier charges may be missing.
        </ThemedText>
      )}
    </View>
  );
}

function SheetTransactionRow({ transaction: t, onPress }: { transaction: Transaction; onPress: () => void }) {
  const inflow = t.amount < 0;
  const meta = `${formatDate(t.date)} · ${formatCategory(t.category)}${
    t.subcategory ? ` › ${formatSubcategory(t.subcategory, t.category)}` : ''
  }${t.pending ? ' · Pending' : ''}`;
  return (
    <Pressable onPress={onPress} style={({ pressed }) => [styles.txnRow, pressed && styles.pressed]}>
      <View style={styles.txnMeta}>
        <ThemedText numberOfLines={1}>{t.merchantName ?? t.name}</ThemedText>
        <View style={styles.txnMetaRow}>
          <Tooltip text={meta}>
            <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
              {meta}
            </ThemedText>
          </Tooltip>
          <VerifiedMark verified={t.categoryVerified} byRule={Boolean(t.categoryRuleId)} />
        </View>
      </View>
      <ThemedText themeColor={inflow ? 'positive' : 'text'}>
        {inflow ? '+' : '−'}
        {formatCurrency(Math.abs(t.amount), t.currency)}
      </ThemedText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    justifyContent: 'center',
    padding: Spacing.three,
  },
  sheetWrap: {
    width: '100%',
    alignSelf: 'center',
  },
  sheet: {
    borderRadius: Spacing.three,
    borderWidth: 1,
    padding: Spacing.three,
    gap: Spacing.two,
    overflow: 'hidden',
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  backBtn: { flex: 1, minWidth: 0 },
  closeBtn: { padding: Spacing.one },
  titleBlock: { gap: Spacing.half },
  centerState: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: Spacing.two },
  rowGap: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  reconcileBox: {
    borderWidth: 1,
    borderRadius: Spacing.two,
    padding: Spacing.two + Spacing.half,
    gap: Spacing.one,
  },
  reconcileRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: Spacing.one + Spacing.half,
  },
  badge: {
    paddingHorizontal: Spacing.two,
    paddingVertical: Spacing.half,
    borderRadius: Spacing.four,
  },
  badgeText: { fontSize: 12, lineHeight: 18, fontWeight: '600' },
  cycleBar: {
    borderWidth: 1,
    borderRadius: Spacing.two,
    padding: Spacing.two,
    gap: Spacing.two,
  },
  cycleControls: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  dateTrigger: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.one + Spacing.half,
    paddingHorizontal: Spacing.two,
    paddingVertical: Spacing.one,
  },
  dateEditor: { gap: Spacing.one + Spacing.half },
  dateInputs: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Spacing.two },
  dateInput: {
    minWidth: 120,
    flexGrow: 1,
    borderWidth: 1,
    borderRadius: Spacing.two,
    paddingHorizontal: Spacing.two + Spacing.half,
    paddingVertical: Spacing.one + Spacing.half,
  },
  controls: { gap: Spacing.two },
  searchSortRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Spacing.two },
  searchInput: {
    flex: 1,
    minWidth: 180,
    borderWidth: 1,
    borderRadius: Spacing.two,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
  },
  sortChips: { flexDirection: 'row', gap: Spacing.one + Spacing.half },
  catScroll: { flexGrow: 0 },
  catRow: { gap: Spacing.two, alignItems: 'center' },
  list: { flex: 1, minHeight: 0 },
  filterSummary: { marginBottom: Spacing.one + Spacing.half },
  emptyText: { paddingVertical: Spacing.four },
  txnRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.three,
    paddingVertical: Spacing.two + Spacing.half,
  },
  txnMeta: { flex: 1, minWidth: 0 },
  txnMetaRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Spacing.two, marginTop: Spacing.half },
  separator: { height: StyleSheet.hairlineWidth },
  footer: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
    paddingTop: Spacing.two,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  pressed: { opacity: 0.65 },
});
