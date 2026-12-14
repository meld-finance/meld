import type { ConnectAccessSettings } from '@meld/shared';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { Button } from '@/components/button';
import { Card } from '@/components/card';
import { formStyles } from '@/components/form-fields';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useRevealOrRotateConnectToken } from '@/lib/queries';

export function ExtensionPairingPanel({ access }: { access: ConnectAccessSettings | undefined }) {
  const theme = useTheme();
  const tokenAction = useRevealOrRotateConnectToken();
  const [revealedToken, setRevealedToken] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function revealToken(rotate = false) {
    setError(null);
    try {
      const res = await tokenAction.mutateAsync({ kind: 'extension', rotate });
      setRevealedToken(res.token);
      setCopied(false);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function copyToken() {
    if (!revealedToken) return;
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      await navigator.clipboard.writeText(revealedToken).catch(() => {});
      setCopied(true);
    }
  }

  return (
    <Card
      title="Browser Companion extension"
      subtitle="Import accounts directly from tabs you are already signed into in Chrome, Brave, Arc, or Edge">
      <ThemedText type="small" themeColor="textSecondary">
        Open <ThemedText type="code">chrome://extensions</ThemedText>, turn on{' '}
        <ThemedText type="smallBold">Developer mode</ThemedText>, and drag{' '}
        <ThemedText type="code">apps/extension/extension</ThemedText> onto the page (or click{' '}
        <ThemedText type="smallBold">Load unpacked</ThemedText>).
      </ThemedText>
      <ThemedText type="small" themeColor="textSecondary">
        When you choose any institution and click{' '}
        <ThemedText type="smallBold">Continue in your browser</ThemedText>, Meld pairs automatically with zero tokens to
        copy. Manual pairing token for standalone Morning Sync:
      </ThemedText>

      <View style={[styles.tokenBox, { borderColor: theme.border, backgroundColor: theme.background }]}>
        <ThemedText type="code" selectable numberOfLines={1} style={styles.tokenText}>
          {revealedToken ?? access?.extensionTokenMasked ?? '••••••••'}
        </ThemedText>
        <View style={formStyles.buttons}>
          {!revealedToken ? (
            <Button
              label="Reveal token"
              size="small"
              variant="secondary"
              loading={tokenAction.isPending}
              onPress={() => void revealToken(false)}
            />
          ) : (
            <Button label={copied ? 'Copied' : 'Copy'} size="small" onPress={() => void copyToken()} />
          )}
          <Button
            label="Rotate"
            size="small"
            variant="secondary"
            loading={tokenAction.isPending}
            onPress={() => void revealToken(true)}
          />
        </View>
      </View>

      {error && (
        <ThemedText type="small" themeColor="negative">
          {error}
        </ThemedText>
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  tokenBox: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
    padding: Spacing.three,
    borderWidth: 1,
    borderRadius: Spacing.two + 2,
  },
  tokenText: { flex: 1, minWidth: 180 },
});
