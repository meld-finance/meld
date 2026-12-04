import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Tooltip } from '@/components/tooltip';
import { Spacing } from '@/constants/theme';
import { useAccents } from '@/hooks/use-accents';
import { useTheme } from '@/hooks/use-theme';

/** Inline category verification status badge (`✓ By rule`, `✓ Verified`, or `Unverified`). */
export function VerifiedMark({ verified, byRule = false }: { verified: boolean; byRule?: boolean }) {
  const theme = useTheme();
  const accents = useAccents();

  const label = verified ? (byRule ? '✓ By rule' : '✓ Verified') : 'Unverified';
  const tipTitle = verified
    ? byRule
      ? 'Categorized and verified by a rule'
      : 'Category verified'
    : 'Default Plaid category (not yet verified)';
  const tipSubtitle =
    verified && byRule
      ? 'Tap transaction to edit category or rule'
      : verified
        ? 'Tap transaction to recategorize or create a rule'
        : 'Tap transaction to verify, recategorize, or create a rule';

  return (
    <Tooltip text={tipTitle} subtitle={tipSubtitle} onlyWhenTruncated={false}>
      <View
        accessibilityLabel={tipTitle}
        style={[
          styles.badge,
          verified
            ? { backgroundColor: accents.green.bg, borderColor: 'transparent' }
            : { backgroundColor: theme.background, borderColor: theme.border },
        ]}>
        <ThemedText
          type="small"
          style={[styles.text, { color: verified ? accents.green.fg : theme.textSecondary }]}>
          {label}
        </ThemedText>
      </View>
    </Tooltip>
  );
}

const styles = StyleSheet.create({
  badge: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: Spacing.one + Spacing.half,
    paddingVertical: 1,
    alignSelf: 'flex-start',
  },
  text: { fontSize: 11, lineHeight: 16, fontWeight: '600' },
});
