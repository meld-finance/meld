import { useRef, useState, type ComponentRef } from 'react';
import { Modal, Pressable, StyleSheet, TextInput, useWindowDimensions, View } from 'react-native';

import { Button } from '@/components/button';
import { Chip } from '@/components/chip';
import { Icon } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { formatCurrency, formatWholeCurrency } from '@/lib/format';

const MAX_WIDTH = 320;
const EDGE = Spacing.three;
const GAP = Spacing.one;

type Rect = { x: number; y: number; width: number; height: number };

const PRESETS: { label: string; min?: number; max?: number }[] = [
  { label: 'Any' },
  { label: 'Under $25', max: 25 },
  { label: '$25 – $100', min: 25, max: 100 },
  { label: '$100 – $500', min: 100, max: 500 },
  { label: '$500+', min: 500 },
];

function formatBound(n: number): string {
  return Number.isInteger(n) ? formatWholeCurrency(n) : formatCurrency(n);
}

function formatTriggerLabel(minAmount?: number, maxAmount?: number): string {
  if (minAmount === undefined && maxAmount === undefined) return 'Any amount';
  if (minAmount !== undefined && maxAmount !== undefined) return `${formatBound(minAmount)} – ${formatBound(maxAmount)}`;
  if (minAmount !== undefined) return `${formatBound(minAmount)}+`;
  return `Under ${formatBound(maxAmount!)}`;
}

/** Anchored popover for filtering transactions by absolute dollar amount (preserves Dropdown positioning). */
export function AmountFilter({
  minAmount,
  maxAmount,
  onChange,
}: {
  minAmount?: number;
  maxAmount?: number;
  onChange: (range: { minAmount?: number; maxAmount?: number }) => void;
}) {
  const theme = useTheme();
  const window = useWindowDimensions();
  const anchor = useRef<ComponentRef<typeof Pressable>>(null);
  const [at, setAt] = useState<Rect | null>(null);
  const [draftMin, setDraftMin] = useState('');
  const [draftMax, setDraftMax] = useState('');
  const [error, setError] = useState<string | null>(null);

  const active = minAmount !== undefined || maxAmount !== undefined;
  const open = !!at;

  const close = () => {
    setAt(null);
    setError(null);
  };

  const toggle = () => {
    if (at) {
      close();
      return;
    }
    setDraftMin(minAmount !== undefined ? String(minAmount) : '');
    setDraftMax(maxAmount !== undefined ? String(maxAmount) : '');
    setError(null);
    anchor.current?.measureInWindow((x, y, width, height) => setAt({ x, y, width, height }));
  };

  const applyCustom = () => {
    const rawMin = draftMin.trim();
    const rawMax = draftMax.trim();
    const parsedMin = rawMin ? Number(rawMin.replace(/[$,\s]/g, '')) : undefined;
    const parsedMax = rawMax ? Number(rawMax.replace(/[$,\s]/g, '')) : undefined;
    if ((parsedMin !== undefined && (!Number.isFinite(parsedMin) || parsedMin < 0)) ||
        (parsedMax !== undefined && (!Number.isFinite(parsedMax) || parsedMax < 0))) {
      setError('Enter non-negative dollar amounts.');
      return;
    }
    if (parsedMin !== undefined && parsedMax !== undefined && parsedMin > parsedMax) {
      setError('Min amount cannot exceed max amount.');
      return;
    }
    onChange({ minAmount: parsedMin, maxAmount: parsedMax });
    close();
  };

  const place = (() => {
    if (!at) return null;
    const width = Math.min(MAX_WIDTH, window.width - EDGE * 2);
    const fitsRight = at.x + width <= window.width - EDGE;
    const left = fitsRight ? Math.max(EDGE, at.x) : undefined;
    const right = fitsRight ? undefined : Math.max(EDGE, window.width - (at.x + at.width));
    const spaceBelow = window.height - (at.y + at.height + GAP) - EDGE;
    const spaceAbove = at.y - GAP - EDGE;
    const placeUp = spaceBelow < 240 && spaceAbove > spaceBelow;
    return {
      width,
      ...(left !== undefined ? { left } : { right }),
      ...(placeUp ? { bottom: window.height - at.y + GAP } : { top: at.y + at.height + GAP }),
    };
  })();

  return (
    <View style={styles.wrap}>
      <Pressable
        ref={anchor}
        accessibilityRole="button"
        accessibilityLabel="Amount filter"
        accessibilityState={{ expanded: open }}
        onPress={toggle}
        style={({ hovered }) => [
          styles.trigger,
          active
            ? { backgroundColor: theme.backgroundSelected, borderColor: theme.tint }
            : { backgroundColor: theme.backgroundElement, borderColor: hovered || open ? theme.tint : theme.border },
        ]}>
        <ThemedText type={active ? 'smallBold' : 'small'} themeColor={active ? 'tint' : 'text'} numberOfLines={1}>
          {formatTriggerLabel(minAmount, maxAmount)}
        </ThemedText>
        <Icon name="chevronDown" size={16} themeColor={active ? 'tint' : 'textSecondary'} />
      </Pressable>

      <Modal transparent visible={open} onRequestClose={close} animationType="none">
        <Pressable style={StyleSheet.absoluteFill} onPress={close} accessibilityLabel="Close amount filter" />
        {place && (
          <View style={[styles.menu, place, { backgroundColor: theme.backgroundElement, borderColor: theme.border }]}>
            <ThemedText type="smallBold">Amount range</ThemedText>
            <View style={styles.presets}>
              {PRESETS.map((p) => {
                const selected = minAmount === p.min && maxAmount === p.max;
                return (
                  <Chip
                    key={p.label}
                    label={p.label}
                    selected={selected}
                    onPress={() => {
                      onChange({ minAmount: p.min, maxAmount: p.max });
                      close();
                    }}
                  />
                );
              })}
            </View>
            <View style={styles.inputs}>
              <TextInput
                style={[styles.input, { color: theme.text, backgroundColor: theme.background, borderColor: theme.border }]}
                value={draftMin}
                onChangeText={(v) => {
                  setDraftMin(v);
                  setError(null);
                }}
                placeholder="Min ($)"
                placeholderTextColor={theme.textSecondary}
                keyboardType="decimal-pad"
                inputMode="decimal"
                accessibilityLabel="Minimum amount"
                onSubmitEditing={applyCustom}
              />
              <ThemedText type="small" themeColor="textSecondary">
                to
              </ThemedText>
              <TextInput
                style={[styles.input, { color: theme.text, backgroundColor: theme.background, borderColor: theme.border }]}
                value={draftMax}
                onChangeText={(v) => {
                  setDraftMax(v);
                  setError(null);
                }}
                placeholder="Max ($)"
                placeholderTextColor={theme.textSecondary}
                keyboardType="decimal-pad"
                inputMode="decimal"
                accessibilityLabel="Maximum amount"
                onSubmitEditing={applyCustom}
              />
            </View>
            {error && (
              <ThemedText type="small" themeColor="negative">
                {error}
              </ThemedText>
            )}
            <View style={styles.actions}>
              <Button
                label="Clear"
                variant="secondary"
                size="small"
                onPress={() => {
                  onChange({});
                  close();
                }}
              />
              <Button label="Apply" size="small" onPress={applyCustom} />
            </View>
          </View>
        )}
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { position: 'relative', maxWidth: '100%' },
  trigger: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    borderWidth: 1,
    borderRadius: Spacing.two,
    paddingVertical: Spacing.one + Spacing.half,
    paddingHorizontal: Spacing.three,
    minWidth: 132,
  },
  menu: {
    position: 'absolute',
    borderWidth: 1,
    borderRadius: Spacing.three,
    padding: Spacing.three,
    gap: Spacing.two,
    shadowColor: '#000',
    shadowOpacity: 0.16,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 6 },
    elevation: 8,
  },
  presets: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.one + Spacing.half },
  inputs: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  input: {
    flex: 1,
    minWidth: 0,
    borderWidth: 1,
    borderRadius: Spacing.two,
    paddingHorizontal: Spacing.two,
    paddingVertical: Spacing.one + Spacing.half,
    fontSize: 14,
  },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: Spacing.two },
});
