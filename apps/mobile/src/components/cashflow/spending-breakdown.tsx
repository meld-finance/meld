import type { CategoryChange } from '@meld/shared';
import { useRef, useState, type ComponentRef } from 'react';
import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';

import { Card } from '@/components/card';
import { DonutHovercard, type DonutHovercardItem } from '@/components/cashflow/donut-hovercard';
import { Donut } from '@/components/charts/donut';
import { Icon } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useVizColors } from '@/hooks/use-viz-colors';
import { categoryLabel, formatSharePct, OTHER } from '@/lib/cashflow';
import { formatSubcategory, formatWholeCurrency, plural } from '@/lib/format';

const MAX_HOVER_ROWS = 6;

/**
 * Share of the period's spending by category: a donut with the total inside, plus a value legend.
 * Hovering a slice or legend row previews subcategories; "Other" expands to list its categories.
 */
export function SpendingBreakdown({
  parts,
  others,
  categories,
  total,
  slots,
  periodLabel,
  onSelect,
  style,
}: {
  parts: { category: string; amount: number }[];
  /** The categories folded into "Other", largest first. */
  others: { category: string; amount: number }[];
  /** Full category entries with subcategory breakdowns for slice hovercards. */
  categories: CategoryChange[];
  total: number;
  slots: Map<string, number>;
  periodLabel: string;
  /** Opens a category's details; "Other" isn't one category, so it expands instead. */
  onSelect: (category: string) => void;
  style?: object;
}) {
  const theme = useTheme();
  const viz = useVizColors();
  const window = useWindowDimensions();
  const color = (category: string) => (category === OTHER ? viz.other : viz.categorical[slots.get(category)!]!);
  const [expanded, setExpanded] = useState(false);
  const [hovered, setHovered] = useState<{ key: string; anchor: { x: number; y: number } } | null>(null);
  const hoveredLegendRef = useRef<string | null>(null);
  const rowRefs = useRef(new Map<string, ComponentRef<typeof Pressable>>());
  const sum = parts.reduce((s, p) => s + p.amount, 0) || 1;
  const activePart = hovered ? parts.find((p) => p.category === hovered.key) : undefined;

  function hoverLegend(category: string) {
    hoveredLegendRef.current = category;
    const node = rowRefs.current.get(category);
    node?.measureInWindow((x, y, w) => {
      if (hoveredLegendRef.current !== category || w === 0) return;
      const anchorX = x + w + 296 <= window.width ? x + w : x - 8;
      setHovered({ key: category, anchor: { x: anchorX, y } });
    });
  }

  function unhoverLegend(category: string) {
    if (hoveredLegendRef.current === category) hoveredLegendRef.current = null;
    setHovered((prev) => (prev?.key === category ? null : prev));
  }

  const hoverDetails = (() => {
    if (!activePart || !hovered) return null;
    const isOther = activePart.category === OTHER;
    if (isOther) {
      const items: DonutHovercardItem[] = others.slice(0, MAX_HOVER_ROWS).map((o) => ({
        key: o.category,
        label: categoryLabel(o.category),
        share: formatSharePct(o.amount, sum),
        amount: o.amount,
      }));
      return {
        color: color(OTHER),
        title: 'Other',
        share: formatSharePct(activePart.amount, sum),
        total: activePart.amount,
        items,
        moreCount: Math.max(0, others.length - MAX_HOVER_ROWS),
        moreLabel: 'categories',
        emptyText: undefined,
        footerText: expanded ? 'Click to collapse' : 'Click to expand',
      };
    }

    const cat = categories.find((c) => c.category === activePart.category);
    const activeSubs = (cat?.subcategories ?? []).filter((s) => s.amount > 0);
    const onlyUnlabeled = activeSubs.length === 0 || (activeSubs.length === 1 && activeSubs[0]!.subcategory === null);
    const items: DonutHovercardItem[] = onlyUnlabeled
      ? []
      : activeSubs.slice(0, MAX_HOVER_ROWS).map((s) => ({
          key: s.subcategory ?? '__none',
          label: formatSubcategory(s.subcategory, activePart.category),
          share: formatSharePct(s.amount, cat?.amount || activePart.amount),
          amount: s.amount,
        }));
    return {
      color: color(activePart.category),
      title: categoryLabel(activePart.category),
      share: formatSharePct(activePart.amount, sum),
      total: activePart.amount,
      items,
      moreCount: onlyUnlabeled ? 0 : Math.max(0, activeSubs.length - MAX_HOVER_ROWS),
      moreLabel: 'subcategories',
      emptyText: onlyUnlabeled ? `${plural(cat?.count ?? 0, 'transaction')} · No subcategories` : undefined,
      footerText: 'Click to view details',
    };
  })();

  return (
    <Card title="Spending Breakdown" subtitle={periodLabel} style={style}>
      <View style={styles.donutWrap}>
        <Donut
          parts={parts.map((p) => ({ key: p.category, amount: p.amount, color: color(p.category) }))}
          activeKey={activePart?.category ?? null}
          onHoverKey={(key, anchor) => {
            if (!key || !anchor) {
              if (!hoveredLegendRef.current) setHovered(null);
              return;
            }
            hoveredLegendRef.current = null;
            setHovered({ key, anchor });
          }}
          onSelectKey={(k) => (k === OTHER ? setExpanded((v) => !v) : onSelect(k))}>
          <ThemedText style={styles.total}>
            {formatWholeCurrency(activePart ? activePart.amount : total)}
          </ThemedText>
          <ThemedText type="small" themeColor="textSecondary" style={styles.caption}>
            {activePart ? `${formatSharePct(activePart.amount, sum)} of spending` : 'Total Spending'}
          </ThemedText>
        </Donut>
      </View>

      <View style={styles.legend}>
        {parts.map((p) => {
          const other = p.category === OTHER;
          const isHovered = activePart?.category === p.category;
          return (
            <View key={p.category} style={styles.legend}>
              <Pressable
                ref={(node) => {
                  if (node) rowRefs.current.set(p.category, node);
                  else rowRefs.current.delete(p.category);
                }}
                onHoverIn={() => hoverLegend(p.category)}
                onHoverOut={() => unhoverLegend(p.category)}
                onPress={() => (other ? setExpanded(!expanded) : onSelect(p.category))}
                style={({ pressed }) => [
                  styles.row,
                  isHovered && { backgroundColor: theme.backgroundSelected },
                  pressed && styles.pressed,
                ]}
                accessibilityRole="button"
                accessibilityState={other ? { expanded } : undefined}
                accessibilityLabel={`${categoryLabel(p.category)}: ${formatWholeCurrency(p.amount)}`}>
                <View style={[styles.dot, { backgroundColor: color(p.category) }]} />
                <ThemedText type="small" style={styles.label} numberOfLines={1}>
                  {categoryLabel(p.category)}
                </ThemedText>
                {other && <Icon name={expanded ? 'chevronUp' : 'chevronDown'} size={14} themeColor="textSecondary" />}
                <ThemedText type="small" style={[styles.pct, { color: theme.textSecondary }]}>
                  {Math.round((p.amount / sum) * 100)}%
                </ThemedText>
                <ThemedText type="smallBold" style={styles.amount}>
                  {formatWholeCurrency(p.amount)}
                </ThemedText>
              </Pressable>
              {other &&
                expanded &&
                others.map((o) => (
                  <Pressable
                    key={o.category}
                    onPress={() => onSelect(o.category)}
                    style={({ pressed }) => [styles.row, styles.nested, pressed && styles.pressed]}
                    accessibilityRole="button"
                    accessibilityLabel={`${categoryLabel(o.category)}: ${formatWholeCurrency(o.amount)}`}>
                    <ThemedText type="small" themeColor="textSecondary" style={styles.label} numberOfLines={1}>
                      {categoryLabel(o.category)}
                    </ThemedText>
                    <ThemedText type="small" style={[styles.pct, { color: theme.textSecondary }]}>
                      {Math.round((o.amount / sum) * 100)}%
                    </ThemedText>
                    <ThemedText type="small" style={styles.amount}>
                      {formatWholeCurrency(o.amount)}
                    </ThemedText>
                  </Pressable>
                ))}
            </View>
          );
        })}
      </View>

      <DonutHovercard
        visible={Boolean(hoverDetails)}
        anchor={hovered?.anchor ?? null}
        color={hoverDetails?.color ?? viz.other}
        title={hoverDetails?.title ?? ''}
        share={hoverDetails?.share ?? ''}
        total={hoverDetails?.total ?? 0}
        items={hoverDetails?.items ?? []}
        moreCount={hoverDetails?.moreCount}
        moreLabel={hoverDetails?.moreLabel}
        emptyText={hoverDetails?.emptyText}
        footerText={hoverDetails?.footerText ?? ''}
        onDismiss={() => {
          hoveredLegendRef.current = null;
          setHovered(null);
        }}
      />
    </Card>
  );
}

const styles = StyleSheet.create({
  donutWrap: { alignSelf: 'center' },
  total: { fontSize: 20, lineHeight: 26, fontWeight: 700 },
  caption: { fontSize: 12, lineHeight: 16 },
  legend: { gap: Spacing.two },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    borderRadius: Spacing.one + Spacing.half,
    paddingVertical: Spacing.half,
    paddingHorizontal: Spacing.one,
    marginHorizontal: -Spacing.one,
  },
  dot: { width: 10, height: 10, borderRadius: 5 },
  label: { flex: 1 },
  nested: { paddingLeft: 10 + Spacing.two + Spacing.one },
  pct: { width: 44, textAlign: 'right', fontVariant: ['tabular-nums'] },
  pressed: { opacity: 0.6 },
  amount: { minWidth: 76, textAlign: 'right', fontVariant: ['tabular-nums'] },
});
