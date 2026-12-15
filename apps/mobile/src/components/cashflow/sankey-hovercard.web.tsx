import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { StyleSheet, useWindowDimensions, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useVizColors } from '@/hooks/use-viz-colors';
import { formatWholeCurrency } from '@/lib/format';
import type { SankeyHovercardProps } from './sankey-hovercard';

const CARD_WIDTH = 288;
const EDGE = Spacing.three;
const OFFSET = Spacing.three;

/** Floating portal card showing subcategories, sources, or budget status on web Sankey hover. */
export function SankeyHovercard({
  visible,
  anchor,
  color,
  title,
  share,
  total,
  budget,
  items,
  moreCount = 0,
  moreLabel = 'more',
  emptyText,
  footerText,
  onDismiss,
}: SankeyHovercardProps) {
  const theme = useTheme();
  const viz = useVizColors();
  const viewport = useWindowDimensions();
  const [cardHeight, setCardHeight] = useState(220);

  useEffect(() => {
    if (!visible || !onDismiss || typeof document === 'undefined') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onDismiss();
    };
    const dismiss = () => onDismiss();
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('scroll', dismiss, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('scroll', dismiss, true);
    };
  }, [visible, onDismiss]);

  if (!visible || !anchor || typeof document === 'undefined') return null;

  const maxWidth = Math.min(CARD_WIDTH, Math.max(210, viewport.width - EDGE * 2));
  const fitsRight = anchor.x + OFFSET + maxWidth <= viewport.width - EDGE;
  const left = fitsRight ? anchor.x + OFFSET : Math.max(EDGE, anchor.x - OFFSET - maxWidth);
  const maxTop = Math.max(EDGE, viewport.height - EDGE - cardHeight);
  const top = Math.max(EDGE, Math.min(anchor.y - 24, maxTop));

  const budgetFill =
    budget?.state === 'over' ? viz.critical : budget?.state === 'near' ? viz.warning : viz.series1;
  const budgetRatio = budget && budget.target > 0 ? Math.min(budget.spent / budget.target, 1) : 0;

  return createPortal(
    <View
      pointerEvents="none"
      accessibilityRole="summary"
      onLayout={(e) => setCardHeight(e.nativeEvent.layout.height)}
      style={[
        styles.card,
        { left, top, width: maxWidth, backgroundColor: theme.backgroundElement, borderColor: theme.border },
      ]}>
      <View style={[styles.header, { borderBottomColor: theme.border }]}>
        <View style={[styles.dot, { backgroundColor: color }]} />
        <ThemedText type="smallBold" style={styles.grow} numberOfLines={1}>
          {title}
        </ThemedText>
        {share !== '' && (
          <ThemedText type="small" themeColor="textSecondary" style={styles.numeric}>
            {share}
          </ThemedText>
        )}
        <ThemedText type="smallBold" style={styles.numeric}>
          {formatWholeCurrency(total)}
        </ThemedText>
      </View>

      {budget && (
        <View style={styles.budgetBlock}>
          <View style={[styles.track, { backgroundColor: viz.track }]}>
            <View style={[styles.fill, { width: `${budgetRatio * 100}%`, backgroundColor: budgetFill }]} />
          </View>
          <ThemedText
            type="small"
            themeColor={budget.state === 'over' ? 'negative' : budget.state === 'near' ? 'warning' : 'textSecondary'}
            style={styles.budgetText}>
            {budget.statusText}
          </ThemedText>
          {budget.paceNote && (
            <ThemedText type="small" themeColor="textSecondary" style={styles.mutedLine}>
              {budget.paceNote}
            </ThemedText>
          )}
        </View>
      )}

      {items.length > 0 ? (
        <View style={styles.list}>
          {items.map((item) => (
            <View key={item.key} style={styles.row}>
              <ThemedText type="small" style={styles.grow} numberOfLines={1}>
                {item.label}
              </ThemedText>
              <ThemedText type="small" themeColor="textSecondary" style={styles.subShare}>
                {item.share}
              </ThemedText>
              <ThemedText type="small" style={styles.subAmount}>
                {formatWholeCurrency(item.amount)}
              </ThemedText>
            </View>
          ))}
          {moreCount > 0 && (
            <ThemedText type="small" themeColor="textSecondary" style={styles.mutedLine}>
              +{moreCount} more {moreLabel}
            </ThemedText>
          )}
        </View>
      ) : emptyText ? (
        <ThemedText type="small" themeColor="textSecondary">
          {emptyText}
        </ThemedText>
      ) : null}

      {footerText && (
        <ThemedText type="small" themeColor="textSecondary" style={styles.footer}>
          {footerText}
        </ThemedText>
      )}
    </View>,
    document.body,
  );
}

const styles = StyleSheet.create({
  card: {
    position: 'fixed' as unknown as 'absolute',
    zIndex: 9999,
    borderWidth: 1,
    borderRadius: Spacing.three,
    padding: Spacing.three,
    gap: Spacing.two,
    shadowColor: '#000',
    shadowOpacity: 0.18,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 6 },
    elevation: 8,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingBottom: Spacing.two,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  dot: { width: 10, height: 10, borderRadius: 5 },
  grow: { flex: 1, minWidth: 0 },
  budgetBlock: { gap: Spacing.one },
  track: { height: 6, borderRadius: 3, overflow: 'hidden' },
  fill: { height: '100%', borderRadius: 3 },
  budgetText: { fontSize: 12, lineHeight: 16, fontVariant: ['tabular-nums'] },
  list: { gap: Spacing.one },
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  subShare: { width: 38, textAlign: 'right', fontVariant: ['tabular-nums'], fontSize: 12 },
  subAmount: { minWidth: 64, textAlign: 'right', fontVariant: ['tabular-nums'] },
  numeric: { fontVariant: ['tabular-nums'] },
  mutedLine: { fontSize: 12, lineHeight: 16 },
  footer: { fontSize: 12, lineHeight: 16 },
});
