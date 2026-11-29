import { router } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';

import { Button } from '@/components/button';
import { Card } from '@/components/card';
import { Icon } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useAccents } from '@/hooks/use-accents';
import { useTheme } from '@/hooks/use-theme';
import { pendingVersion, useUpdates } from '@/lib/desktop';

/**
 * The top bar's update button, shown once there's a new version (in the desktop app and on
 * browsers/phones connected to it): "Update" downloads it in place, showing progress, then
 * "Restart to update" installs it.
 */
export function UpdatePill({ compact }: { compact: boolean }) {
  const theme = useTheme();
  const accent = useAccents().blue;
  const { state, restart, download, install } = useUpdates();
  const [tipVisible, setTipVisible] = useState(false);

  if (restart) {
    const restarting = restart.status === 'restarting';
    const label = restarting
      ? 'Restarting…'
      : restart.status === 'timeout'
        ? 'Reload'
        : compact
          ? 'Retry'
          : 'Retry update';
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={restarting ? `Restarting Meld to install ${restart.version}` : restart.message}
        onPress={() => router.push('/releases')}
        style={({ hovered, pressed }) => [
          styles.pill,
          { backgroundColor: accent.bg, borderColor: hovered ? accent.fg : accent.bg },
          pressed && styles.pressed,
        ]}>
        {restarting ? (
          <ActivityIndicator size="small" color={accent.fg} />
        ) : (
          <Icon name="restart" size={16} strokeWidth={2} color={accent.fg} />
        )}
        <ThemedText type="smallBold" style={[styles.pillText, { color: accent.fg }]}>
          {label}
        </ThemedText>
      </Pressable>
    );
  }
  const version = pendingVersion(state);
  if (!state || !version) return null;

  const ready = state.status === 'ready';
  const downloading = state.status === 'downloading';
  const error = state.status === 'error';
  const percent = downloading ? state.percent : 0;
  const label = ready
    ? compact
      ? 'Restart'
      : 'Restart to update'
    : downloading
      ? compact
        ? `${percent}%`
        : `Downloading… ${percent}%`
      : error
        ? compact
          ? 'Retry'
          : 'Retry update'
        : compact
          ? 'Update'
          : 'Update available';
  const a11y = ready
    ? `Restart Meld to update to ${version}. Your linked accounts, transactions, and settings stay intact.`
    : downloading
      ? `Downloading Meld ${version}, ${percent} percent`
      : `Meld ${version} is available. Download and install it. Your linked accounts, transactions, and settings stay intact.`;
  const tipTitle = ready
    ? `Restart to install Meld ${version}`
    : downloading
      ? `Downloading Meld ${version} (${percent}%)`
      : error
        ? `Meld ${version} update failed`
        : `Update to Meld ${version}`;
  const tipBody = ready
    ? 'Takes a few seconds—your linked accounts, transactions, and settings stay intact. No need to re-link anything.'
    : downloading
      ? 'Click to see what’s new. Keep using Meld meanwhile.'
      : error
        ? 'Click to try downloading again.'
        : 'Downloads in the background. Your linked accounts, transactions, and settings stay intact.';

  function handlePress() {
    if (!state) return;
    if (state.status === 'ready') void install(state.version);
    else if (state.status === 'available' || state.status === 'error') void download();
    else if (state.status === 'downloading') router.push('/releases');
  }

  return (
    <View style={styles.pillWrap}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={a11y}
        onPress={handlePress}
        onHoverIn={() => setTipVisible(true)}
        onHoverOut={() => setTipVisible(false)}
        onFocus={() => setTipVisible(true)}
        onBlur={() => setTipVisible(false)}
        style={({ hovered, pressed }) => [
          styles.pill,
          ready
            ? { backgroundColor: theme.tint, borderColor: theme.tint }
            : { backgroundColor: accent.bg, borderColor: hovered ? accent.fg : accent.bg },
          pressed && styles.pressed,
        ]}>
        {downloading && <View style={[styles.progress, { width: `${percent}%`, backgroundColor: accent.fg }]} />}
        <Icon name={ready ? 'restart' : 'download'} size={16} strokeWidth={2} color={ready ? '#ffffff' : accent.fg} />
        <ThemedText type="smallBold" style={[styles.pillText, { color: ready ? '#ffffff' : accent.fg }]}>
          {label}
        </ThemedText>
      </Pressable>
      {tipVisible && (
        <View
          pointerEvents="none"
          style={[
            styles.tooltip,
            compact && styles.tooltipCompact,
            { backgroundColor: theme.backgroundElement, borderColor: theme.border },
          ]}>
          <ThemedText type="smallBold">{tipTitle}</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            {tipBody}
          </ThemedText>
        </View>
      )}
    </View>
  );
}

/** The release notes page's update card: where updates stand and the button for the next step. */
export function UpdateCard() {
  const theme = useTheme();
  const { state, restart, isRemote, check, download, install, reload } = useUpdates();

  if (restart) {
    if (restart.status === 'restarting') {
      return (
        <Card style={{ borderColor: theme.tint }}>
          <View style={styles.row}>
            <ActivityIndicator color={theme.tint} />
            <View style={styles.rowText}>
              <ThemedText type="cardTitle">Restarting Meld to install {restart.version}…</ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                Waiting for Meld to come back online. This page will reload automatically.
              </ThemedText>
            </View>
          </View>
        </Card>
      );
    }
    if (restart.status === 'timeout') {
      return (
        <Card>
          <View style={styles.row}>
            <ThemedText themeColor="negative" style={styles.rowText}>
              {restart.message}
            </ThemedText>
            <Button label="Reload" size="small" onPress={reload} />
          </View>
        </Card>
      );
    }
    return (
      <Card>
        <View style={styles.row}>
          <ThemedText themeColor="negative" style={styles.rowText}>
            {restart.message}
          </ThemedText>
          <Button label="Try again" size="small" onPress={() => void install(restart.version)} />
        </View>
      </Card>
    );
  }

  if (!state) return null;

  const checkButton = <Button label="Check for updates" variant="secondary" size="small" onPress={() => void check()} />;

  switch (state.status) {
    case 'idle':
    case 'current':
      return (
        <Card>
          <View style={styles.row}>
            <View style={styles.rowText}>
              <ThemedText type="cardTitle">{state.status === 'current' ? 'You’re up to date' : 'Updates'}</ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                Meld checks for new versions on its own while it’s open.
              </ThemedText>
            </View>
            {checkButton}
          </View>
        </Card>
      );
    case 'checking':
      return (
        <Card>
          <View style={styles.row}>
            <ActivityIndicator color={theme.textSecondary} />
            <ThemedText themeColor="textSecondary">Checking for updates…</ThemedText>
          </View>
        </Card>
      );
    case 'error':
      return (
        <Card>
          <View style={styles.row}>
            <ThemedText themeColor="negative" style={styles.rowText}>
              {state.message}
            </ThemedText>
            {state.version ? <Button label="Try again" size="small" onPress={() => void download()} /> : checkButton}
          </View>
        </Card>
      );
    case 'available':
    case 'downloading':
    case 'ready': {
      const ready = state.status === 'ready';
      const downloading = state.status === 'downloading';
      return (
        <Card style={{ borderColor: theme.tint }}>
          <View style={styles.row}>
            <View style={styles.rowText}>
              <ThemedText type="cardTitle">
                {ready
                  ? `Meld ${state.version} is ready to install`
                  : downloading
                    ? `Downloading Meld ${state.version}`
                    : `Meld ${state.version} is available`}
              </ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                {ready
                  ? isRemote
                    ? 'Restarting installs the update on your computer and takes Meld offline for a few seconds. Your linked accounts, transactions, and settings stay intact—no need to re-link anything. It also installs the next time Meld quits.'
                    : 'Restarting takes a few seconds. Your linked accounts, transactions, and settings stay intact—no need to re-link anything. It also installs the next time you quit.'
                  : downloading
                    ? 'Downloading in the background. Keep using Meld meanwhile.'
                    : 'See what’s in it below. Updating keeps your linked accounts, transactions, and settings intact.'}
              </ThemedText>
            </View>
            {ready ? (
              <Button label="Restart to update" size="small" onPress={() => void install(state.version)} />
            ) : downloading ? null : (
              <Button label="Download and install" size="small" onPress={() => void download()} />
            )}
          </View>
          {downloading && (
            <View style={styles.barRow}>
              <View style={[styles.bar, { backgroundColor: theme.backgroundSelected }]}>
                <View style={[styles.barFill, { width: `${state.percent}%`, backgroundColor: theme.tint }]} />
              </View>
              <ThemedText type="small" themeColor="textSecondary" style={styles.barLabel}>
                {state.percent}%
              </ThemedText>
            </View>
          )}
        </Card>
      );
    }
  }
}

const styles = StyleSheet.create({
  pillWrap: { position: 'relative' },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.one + Spacing.half,
    height: 36,
    paddingHorizontal: Spacing.three,
    borderRadius: 18,
    borderWidth: 1,
    overflow: 'hidden',
  },
  pillText: { fontVariant: ['tabular-nums'] },
  tooltip: {
    position: 'absolute',
    top: '100%',
    right: 0,
    marginTop: Spacing.one,
    width: 272,
    gap: Spacing.half,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
    borderWidth: 1,
    borderRadius: Spacing.two,
    shadowColor: '#000',
    shadowOpacity: 0.12,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 6,
  },
  tooltipCompact: { right: -136, width: 248 },
  progress: { position: 'absolute', left: 0, top: 0, bottom: 0, opacity: 0.14 },
  pressed: { opacity: 0.7 },
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three, flexWrap: 'wrap' },
  rowText: { flex: 1, minWidth: 200, gap: Spacing.half },
  barRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three },
  bar: { flex: 1, height: 6, borderRadius: 3, overflow: 'hidden' },
  barFill: { height: '100%', borderRadius: 3 },
  barLabel: { minWidth: 40, textAlign: 'right', fontVariant: ['tabular-nums'] },
});
