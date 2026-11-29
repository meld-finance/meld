import {
  GITHUB_ISSUES_URL,
  GITHUB_SECURITY_ADVISORY_URL,
  buildBugIssueUrl,
  buildFeatureIssueUrl,
  buildFeedbackFormUrl,
} from '@meld/shared';
import { router } from 'expo-router';
import { Linking, Pressable, StyleSheet, View } from 'react-native';

import { Button } from '@/components/button';
import { Card } from '@/components/card';
import { Icon, type IconName } from '@/components/icon';
import { Screen } from '@/components/screen';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useAccents } from '@/hooks/use-accents';
import { useTheme } from '@/hooks/use-theme';
import { desktop, desktopInstallMethod } from '@/lib/desktop';
import { useFeatures } from '@/lib/queries';

/** Send feedback: Tally form (no account needed) and GitHub Issues, with privacy reminders. */
export default function FeedbackScreen() {
  const accents = useAccents();
  const bridge = desktop();
  const features = useFeatures();
  const version = bridge?.version || features.data?.version || null;
  const install = desktopInstallMethod(bridge);

  const formUrl = buildFeedbackFormUrl({ version, install, source: 'app' });
  const bugUrl = buildBugIssueUrl({ version, install });
  const featureUrl = buildFeatureIssueUrl();

  const back = (
    <Pressable onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))}>
      <ThemedText type="linkPrimary">‹ Back</ThemedText>
    </Pressable>
  );

  const prefillNote =
    version && install
      ? `Opens Tally in your browser with Meld ${version} (${install}) pre-filled. No financial data is ever included.`
      : version
        ? `Opens Tally in your browser with Meld ${version} pre-filled. No financial data is ever included.`
        : 'Opens Tally in your browser. No financial data is ever included.';

  const bugDescription = version
    ? `Something in Meld isn’t working as expected. Opens GitHub with your version${install ? ' and platform' : ''} pre-filled.`
    : 'Something in Meld isn’t working as expected.';

  return (
    <Screen title="Send feedback" actions={back}>
      <ThemedText themeColor="textSecondary">
        Found a bug, have an idea, or want to tell us how Meld is working for you? Pick whichever option is easiest.
      </ThemedText>

      <Card title="Quick feedback form" subtitle="No account needed · sent privately to Meld’s maintainer">
        <ThemedText type="small" themeColor="textSecondary">
          Report a bug, suggest a feature, or share which areas you use most and an overall rating through Tally.
        </ThemedText>
        <View style={styles.actions}>
          <Button label="Open feedback form" onPress={() => void Linking.openURL(formUrl)} />
        </View>
        <ThemedText type="small" themeColor="textSecondary">
          {prefillNote}
        </ThemedText>
      </Card>

      <Card title="GitHub Issues" subtitle="Public · requires a GitHub account">
        <ThemedText type="small" themeColor="textSecondary">
          Best when you want to track a bug fix, join discussion, or search existing issues.
        </ThemedText>
        <View style={styles.choices}>
          <ChoiceRow
            icon="bug"
            badgeBg={accents.orange.bg}
            badgeFg={accents.orange.fg}
            title="Report a bug"
            description={bugDescription}
            onPress={() => void Linking.openURL(bugUrl)}
          />
          <ChoiceRow
            icon="sparkles"
            badgeBg={accents.blue.bg}
            badgeFg={accents.blue.fg}
            title="Suggest a feature"
            description="Share a workflow, question, or capability you’d like Meld to handle."
            onPress={() => void Linking.openURL(featureUrl)}
          />
        </View>
        <ThemedText
          type="small"
          themeColor="tint"
          accessibilityRole="link"
          style={styles.browseLink}
          onPress={() => void Linking.openURL(GITHUB_ISSUES_URL)}>
          Browse all issues on GitHub ›
        </ThemedText>
      </Card>

      <Card title="Privacy & security">
        <ThemedText type="small" themeColor="textSecondary">
          Never include real account numbers, balances, Plaid keys, .env contents, or unredacted logs—especially on
          public GitHub issues.
        </ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          Found a security vulnerability?{' '}
          <ThemedText
            type="small"
            themeColor="tint"
            accessibilityRole="link"
            onPress={() => void Linking.openURL(GITHUB_SECURITY_ADVISORY_URL)}>
            Report it privately on GitHub
          </ThemedText>{' '}
          rather than in a public issue or feedback form.
        </ThemedText>
      </Card>

      {version && (
        <ThemedText type="small" themeColor="textSecondary" style={styles.version} selectable>
          Meld {version}
          {install ? ` · ${install}` : ''}
        </ThemedText>
      )}
    </Screen>
  );
}

function ChoiceRow({
  icon,
  badgeBg,
  badgeFg,
  title,
  description,
  onPress,
}: {
  icon: IconName;
  badgeBg: string;
  badgeFg: string;
  title: string;
  description: string;
  onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={title}
      onPress={onPress}
      style={({ hovered, pressed }) => [
        styles.choice,
        {
          borderColor: hovered ? badgeFg : theme.border,
          backgroundColor: hovered ? theme.backgroundSelected : theme.background,
          opacity: pressed ? 0.8 : 1,
        },
      ]}>
      <View style={[styles.choiceBadge, { backgroundColor: badgeBg }]}>
        <Icon name={icon} size={18} color={badgeFg} />
      </View>
      <View style={styles.choiceText}>
        <ThemedText type="smallBold">{title}</ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          {description}
        </ThemedText>
      </View>
      <Icon name="arrowUpRight" size={16} themeColor="textSecondary" />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
  },
  choices: {
    gap: Spacing.two,
  },
  choice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    borderWidth: 1,
    borderRadius: Spacing.three,
    padding: Spacing.three,
  },
  choiceBadge: {
    width: 36,
    height: 36,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  choiceText: {
    flex: 1,
    gap: Spacing.half,
  },
  browseLink: {
    alignSelf: 'flex-start',
  },
  version: {
    opacity: 0.75,
    alignSelf: 'center',
  },
});
