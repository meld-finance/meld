import { Pressable, StyleSheet, View } from 'react-native';

import { Segmented } from '@/components/cashflow/segmented';
import { Icon } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { formatLongDate, type PeriodMode } from '@/lib/cashflow';
import { currentMonth, shiftMonth } from '@/lib/format';

/** Period selector (Monthly / last year / YTD) paired with the date range pill. */
export function PeriodControls({
  mode,
  onModeChange,
  month,
  onMonthChange,
  from,
  to,
  year,
}: {
  mode: PeriodMode;
  onModeChange: (m: PeriodMode) => void;
  month: string;
  onMonthChange: (m: string) => void;
  from: string;
  to: string;
  year: number;
}) {
  return (
    <View style={styles.controls}>
      <Segmented
        value={mode}
        onChange={onModeChange}
        options={[
          { value: 'month', label: 'Monthly' },
          { value: 'lastYear', label: String(year - 1) },
          { value: 'ytd', label: `YTD ${year}` },
        ]}
      />
      <DateRange
        from={from}
        to={to}
        onPrev={mode === 'month' ? () => onMonthChange(shiftMonth(month, -1)) : undefined}
        onNext={mode === 'month' && month < currentMonth() ? () => onMonthChange(shiftMonth(month, 1)) : undefined}
      />
    </View>
  );
}

/** The period's dates; in monthly mode, arrows step between months. */
function DateRange({ from, to, onPrev, onNext }: { from: string; to: string; onPrev?: () => void; onNext?: () => void }) {
  const theme = useTheme();
  const monthly = onPrev !== undefined;
  return (
    <View style={[styles.range, { backgroundColor: theme.backgroundElement, borderColor: theme.border }]}>
      {monthly && <Arrow icon="chevronLeft" label="Previous month" onPress={onPrev} />}
      <Icon name="calendar" size={18} themeColor="textSecondary" />
      <ThemedText type="small" style={styles.rangeText} numberOfLines={1}>
        {formatLongDate(from)} – {formatLongDate(to)}
      </ThemedText>
      {monthly && <Arrow icon="chevronRight" label="Next month" onPress={onNext} />}
    </View>
  );
}

function Arrow({ icon, label, onPress }: { icon: 'chevronLeft' | 'chevronRight'; label: string; onPress?: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={!onPress}
      onPress={onPress}
      style={({ pressed }) => [styles.arrow, !onPress && styles.disabled, pressed && styles.pressed]}>
      <Icon name={icon} size={16} themeColor="textSecondary" />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  controls: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Spacing.three, maxWidth: '100%', flexShrink: 1 },
  range: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    maxWidth: '100%',
    borderWidth: 1,
    borderRadius: Spacing.three,
    paddingVertical: Spacing.two + Spacing.half,
    paddingHorizontal: Spacing.three,
  },
  rangeText: { flexShrink: 1 },
  arrow: { padding: Spacing.one },
  disabled: { opacity: 0.3 },
  pressed: { opacity: 0.7 },
});
