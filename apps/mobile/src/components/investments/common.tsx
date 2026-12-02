import { createContext, useContext, type ReactNode } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, useWindowDimensions, View, type ViewStyle } from 'react-native';

import { Icon, type IconName } from '@/components/icon';
import { WithTip, type Tip } from '@/components/info-tip';
import { ThemedText } from '@/components/themed-text';
import { Spacing, type Accent } from '@/constants/theme';
import { useAccents } from '@/hooks/use-accents';
import { useStartChat } from '@/hooks/use-start-chat';
import { useTheme } from '@/hooks/use-theme';
import { formatPercent, percentChange } from '@/lib/cashflow';
import { formatShare, type ExposureRow } from '@/lib/investments';
import { formatWholeCurrency } from '@/lib/format';

export function TabHeading({
  title,
  subtitle,
  tip,
  actions,
}: {
  title: string;
  subtitle: string;
  tip?: Tip;
  actions?: ReactNode;
}) {
  return (
    <View style={styles.heading}>
      <View style={styles.headingText}>
        <WithTip tip={tip}>
          <ThemedText type="cardTitle" style={styles.headingTitle}>
            {title}
          </ThemedText>
        </WithTip>
        <ThemedText type="small" themeColor="textSecondary">
          {subtitle}
        </ThemedText>
      </View>
      {actions && <View style={styles.headingActions}>{actions}</View>}
    </View>
  );
}

const TileRowContext = createContext<{ minTileWidth: number }>({ minTileWidth: 230 });

export function TileRow({ children, minTileWidth = 230 }: { children: ReactNode; minTileWidth?: number }) {
  return (
    <TileRowContext.Provider value={{ minTileWidth }}>
      <View style={styles.tiles}>{children}</View>
    </TileRowContext.Provider>
  );
}

/** A headline figure, with either a caption or a change against an earlier value. */
export function StatTile({
  label,
  value,
  caption,
  change,
  tip,
  tone,
  onPress,
  style,
}: {
  label: string;
  /** A number is shown as whole dollars. */
  value: number | string;
  caption?: string;
  change?: { previous: number; against: string };
  /** A plain-words explanation behind an ⓘ next to the label. */
  tip?: Tip;
  /** Colors the value, for a status. */
  tone?: 'positive' | 'negative' | 'warning';
  /** Makes the tile body tappable (kept separate from `WithTip` so buttons never nest). */
  onPress?: () => void;
  style?: ViewStyle;
}) {
  const theme = useTheme();
  const { minTileWidth } = useContext(TileRowContext);
  const amount = typeof value === 'number' ? value : 0;
  const pct = change ? percentChange(amount, change.previous) : null;
  const up = change ? amount >= change.previous : true;
  const display = typeof value === 'number' ? formatWholeCurrency(value) : value;
  const valueSize = display.length >= 14 ? styles.valueCompact : display.length >= 11 ? styles.valueMedium : undefined;
  const metrics = (
    <>
      <ThemedText style={[styles.value, valueSize]} themeColor={tone} adjustsFontSizeToFit minimumFontScale={0.75}>
        {display}
      </ThemedText>
      {change && pct !== null ? (
        <View style={styles.change}>
          <Icon name={up ? 'arrowUp' : 'arrowDown'} size={14} themeColor={up ? 'positive' : 'negative'} strokeWidth={2.25} />
          <ThemedText type="smallBold" themeColor={up ? 'positive' : 'negative'}>
            {formatPercent(pct)}
          </ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            vs. {change.against}
          </ThemedText>
        </View>
      ) : (
        <ThemedText type="small" themeColor={onPress ? 'tint' : 'textSecondary'}>
          {change ? `Nothing to compare for ${change.against}` : caption}
        </ThemedText>
      )}
    </>
  );
  return (
    <View style={[styles.tile, { flexBasis: minTileWidth, backgroundColor: theme.backgroundElement, borderColor: theme.border }, style]}>
      <WithTip tip={tip}>
        <ThemedText type="small" themeColor="textSecondary">
          {label}
        </ThemedText>
      </WithTip>
      {onPress ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${label}: ${display}. ${caption ?? ''}`}
          onPress={onPress}
          style={({ hovered, pressed }) => [styles.tileAction, hovered && styles.tileHovered, pressed && styles.tilePressed]}>
          {metrics}
        </Pressable>
      ) : (
        metrics
      )}
    </View>
  );
}

/** A takeaway across the page; tapping asks the assistant about it. */
export function InsightCallout({
  title,
  body,
  question,
  icon = 'sparkles',
  accent = 'blue',
  action,
}: {
  title?: string;
  body: string;
  question: string;
  icon?: IconName;
  accent?: Accent;
  /** A button label; without one the whole callout is the button. */
  action?: string;
}) {
  const theme = useTheme();
  const color = useAccents()[accent];
  const chat = useStartChat();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityHint="Ask the assistant about this"
      disabled={chat.isPending}
      onPress={() => chat.start(question)}
      style={({ hovered, pressed }) => [
        styles.callout,
        { backgroundColor: color.bg, borderColor: hovered ? color.fg : theme.border },
        pressed && styles.pressed,
      ]}>
      <Icon name={icon} size={24} color={color.fg} />
      <View style={styles.calloutText}>
        {title && <ThemedText type="smallBold">{title}</ThemedText>}
        <ThemedText type="small" themeColor="textSecondary">
          {body}
        </ThemedText>
        {chat.error && (
          <ThemedText type="small" themeColor="negative">
            {chat.error.message}
          </ThemedText>
        )}
      </View>
      {chat.isPending ? (
        <ActivityIndicator size="small" color={color.fg} />
      ) : action ? (
        <View style={[styles.calloutButton, { backgroundColor: theme.backgroundElement, borderColor: theme.border }]}>
          <ThemedText type="smallBold" style={{ color: color.fg }}>
            {action}
          </ThemedText>
          <Icon name="chevronRight" size={14} color={color.fg} />
        </View>
      ) : (
        <Icon name="chevronRight" size={18} themeColor="textSecondary" />
      )}
    </Pressable>
  );
}

/** Labeled bars with share and amount; bars are scaled to the largest row. */
export function ExposureBars({
  rows,
  total,
  colorOf,
}: {
  rows: ExposureRow[];
  /** What each share is a share of. */
  total: number;
  colorOf: (row: ExposureRow, index: number) => string;
}) {
  const theme = useTheme();
  const { width } = useWindowDimensions();
  const compact = width < 520;
  const max = Math.max(...rows.map((r) => r.amount), 1);
  return (
    <View style={styles.bars}>
      {rows.map((r, i) => {
        const color = colorOf(r, i);
        const pct = `${(r.amount / max) * 100}%` as const;
        if (compact) {
          return (
            <View
              key={r.key}
              style={styles.barItemCompact}
              accessible
              accessibilityLabel={`${r.label}: ${formatShare(r.amount, total)}, ${formatWholeCurrency(r.amount)}`}>
              <View style={styles.barRowCompact}>
                <View style={[styles.badge, { backgroundColor: color }]}>
                  <ThemedText style={styles.badgeText}>{r.label[0]}</ThemedText>
                </View>
                <ThemedText type="small" style={styles.barLabelCompact} numberOfLines={1}>
                  {r.label}
                </ThemedText>
                <ThemedText type="small" themeColor="textSecondary" style={styles.shareCompact}>
                  {formatShare(r.amount, total)}
                </ThemedText>
                <ThemedText type="smallBold" style={styles.amountCompact}>
                  {formatWholeCurrency(r.amount)}
                </ThemedText>
              </View>
              <View style={[styles.trackCompact, { backgroundColor: theme.backgroundSelected }]}>
                <View style={[styles.bar, { width: pct, backgroundColor: color }]} />
              </View>
            </View>
          );
        }
        return (
          <View key={r.key} style={styles.barRow} accessible accessibilityLabel={`${r.label}: ${formatShare(r.amount, total)}, ${formatWholeCurrency(r.amount)}`}>
            <View style={[styles.badge, { backgroundColor: color }]}>
              <ThemedText style={styles.badgeText}>{r.label[0]}</ThemedText>
            </View>
            <ThemedText type="small" style={styles.barLabel} numberOfLines={1}>
              {r.label}
            </ThemedText>
            <View style={[styles.track, { backgroundColor: theme.backgroundSelected }]}>
              <View style={[styles.bar, { width: pct, backgroundColor: color }]} />
            </View>
            <ThemedText type="small" style={styles.share}>
              {formatShare(r.amount, total)}
            </ThemedText>
            <ThemedText type="smallBold" style={styles.amount}>
              {formatWholeCurrency(r.amount)}
            </ThemedText>
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  heading: { zIndex: 2, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', justifyContent: 'space-between', gap: Spacing.three },
  headingText: { flexShrink: 1, flexBasis: 360, flexGrow: 1, gap: Spacing.half },
  headingTitle: { fontSize: 22, lineHeight: 30, fontWeight: 700 },
  headingActions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Spacing.two, maxWidth: '100%' },
  tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.three },
  tile: {
    flexGrow: 1,
    flexShrink: 1,
    maxWidth: '100%',
    gap: Spacing.one,
    padding: Spacing.three + Spacing.one,
    borderRadius: Spacing.three + Spacing.one,
    borderWidth: 1,
  },
  value: { fontSize: 28, lineHeight: 36, fontWeight: 700, letterSpacing: -0.4, fontVariant: ['tabular-nums'] },
  valueMedium: { fontSize: 24, lineHeight: 32 },
  valueCompact: { fontSize: 21, lineHeight: 28 },
  change: { flexDirection: 'row', alignItems: 'center', gap: Spacing.one, flexWrap: 'wrap' },
  callout: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    padding: Spacing.three,
    paddingHorizontal: Spacing.four,
    borderRadius: Spacing.three + Spacing.one,
    borderWidth: 1,
  },
  calloutText: { flex: 1, gap: Spacing.half },
  calloutButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.one,
    borderWidth: 1,
    borderRadius: Spacing.five,
    paddingVertical: Spacing.one + Spacing.half,
    paddingHorizontal: Spacing.three,
  },
  pressed: { opacity: 0.7 },
  tileAction: { gap: Spacing.one },
  tileHovered: { opacity: 0.85 },
  tilePressed: { opacity: 0.7 },
  bars: { gap: Spacing.three },
  barRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three },
  barItemCompact: { gap: Spacing.one },
  barRowCompact: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  barLabelCompact: { flex: 1, minWidth: 0 },
  shareCompact: { fontVariant: ['tabular-nums'] },
  amountCompact: { textAlign: 'right', fontVariant: ['tabular-nums'] },
  trackCompact: { height: 8, borderRadius: 4, overflow: 'hidden', marginLeft: 28 + Spacing.two },
  badge: { width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  badgeText: { color: '#ffffff', fontSize: 13, lineHeight: 16, fontWeight: 700 },
  barLabel: { width: 180, flexShrink: 1 },
  track: { flex: 1, height: 10, borderRadius: 5, overflow: 'hidden', minWidth: 60 },
  bar: { height: '100%', borderRadius: 5, minWidth: 2 },
  share: { width: 48, textAlign: 'right', fontVariant: ['tabular-nums'] },
  amount: { minWidth: 92, textAlign: 'right', fontVariant: ['tabular-nums'] },
});
