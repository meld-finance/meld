import type { DirectSyncResult } from '@meld/shared';
import { router, useLocalSearchParams } from 'expo-router';
import { useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';

import { Button } from '@/components/button';
import { Card } from '@/components/card';
import { DirectApisPanel } from '@/components/connect/direct-apis-panel';
import { ExtensionPairingPanel } from '@/components/connect/extension-pairing-panel';
import {
  GuidedInstitutionCard,
  InstitutionSearchList,
  type SelectedInstitution,
} from '@/components/connect/institution-flow';
import { PushAndWalletPanel } from '@/components/connect/push-and-wallet-panel';
import { StatementsPanel } from '@/components/connect/statements-panel';
import { formStyles } from '@/components/form-fields';
import { Icon, type IconName } from '@/components/icon';
import { PlaidLinkButton } from '@/components/plaid-link-button';
import { Screen } from '@/components/screen';
import { PlaidGuide, type PlaidKeysForm } from '@/components/setup/plaid-guide';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useAccents } from '@/hooks/use-accents';
import { useTheme } from '@/hooks/use-theme';
import { useConnectAccess, useConnectRecipes } from '@/lib/queries';
import { useSaveSettings, useSettings, useSwitchDemoMode } from '@/lib/setup';

type SecondaryTool = 'statements' | 'extension' | 'push' | 'advanced';

const OTHER_OPTIONS: {
  key: SecondaryTool;
  icon: IconName;
  title: string;
  subtitle: string;
}[] = [
  {
    key: 'statements',
    icon: 'fileText',
    title: 'Upload a statement file',
    subtitle: 'Import a QFX, OFX, CSV, or PDF export from any institution',
  },
  {
    key: 'extension',
    icon: 'link',
    title: 'Use your current browser',
    subtitle: 'Import from open tabs in Chrome, Brave, Arc, or Edge',
  },
  {
    key: 'push',
    icon: 'bell',
    title: 'Real-time Apple Pay & email alerts',
    subtitle: 'Receive instant pending swipes from your phone',
  },
  {
    key: 'advanced',
    icon: 'settings',
    title: 'API tokens, Direct OFX & Plaid',
    subtitle: 'Configure unattended sync for IBKR, Schwab, SimpleFIN, OFX, or Plaid',
  },
];

/**
 * Plaid-simple guided institution connection flow: search for your bank, credit card, or brokerage,
 * follow three plain-English steps, and keep secondary/power-user channels cleanly tucked away.
 */
export default function ConnectScreen() {
  const { bank, all } = useLocalSearchParams<{ bank?: string; all?: string }>();
  const theme = useTheme();
  const settings = useSettings();
  const access = useConnectAccess();
  const recipes = useConnectRecipes().data?.recipes;
  const save = useSaveSettings();
  const switchDemo = useSwitchDemoMode();
  const green = useAccents().green;

  const [selectedBank, setSelectedBank] = useState<SelectedInstitution | null>(null);
  const [dismissedUrlBank, setDismissedUrlBank] = useState(false);
  const [secondaryTool, setSecondaryTool] = useState<SecondaryTool | null>(null);

  const urlMatchedBank = useMemo<SelectedInstitution | null>(() => {
    if (!bank || dismissedUrlBank || !recipes) return null;
    const match = recipes.find((r) => r.id === bank);
    if (!match) return null;
    return {
      recipeId: match.id,
      name: match.name,
      domain: match.domains[0],
      loginUrl: match.loginUrl,
      defaultAccountType: match.defaultAccountType,
    };
  }, [bank, dismissedUrlBank, recipes]);

  const activeBank = selectedBank ?? urlMatchedBank;
  const [showPlaidKeys, setShowPlaidKeys] = useState(false);
  const [keys, setKeys] = useState<PlaidKeysForm>({ clientId: '', productionSecret: '' });
  const [syncBanner, setSyncBanner] = useState<string | null>(null);

  const view = settings.data;
  const isDemo = view?.demo ?? false;
  const fixedPlaid = !!view && (!view.editable || view.fromEnv.includes('plaid'));

  const back = (
    <Pressable
      accessibilityRole="button"
      onPress={() => (router.canGoBack() ? router.back() : router.replace('/accounts'))}
      style={styles.headerBack}>
      <Icon name="chevronLeft" size={16} themeColor="tint" />
      <ThemedText type="linkPrimary">Accounts</ThemedText>
    </Pressable>
  );

  function handleSynced(res: DirectSyncResult, label: string) {
    const parts = [`${res.accounts} account${res.accounts === 1 ? '' : 's'}`];
    if (res.added > 0) parts.push(`${res.added} transaction${res.added === 1 ? '' : 's'}`);
    if (res.holdings > 0) parts.push(`${res.holdings} holding${res.holdings === 1 ? '' : 's'}`);
    if (res.investmentTransactions > 0) {
      parts.push(`${res.investmentTransactions} investment trade${res.investmentTransactions === 1 ? '' : 's'}`);
    }
    if (res.promoted > 0) parts.push(`${res.promoted} pending swipe${res.promoted === 1 ? '' : 's'} reconciled`);
    if (res.statementVerified === true) parts.push('balance verified');
    setSyncBanner(`${label} imported: ${parts.join(', ')}.`);
    setSelectedBank(null);
    setDismissedUrlBank(true);
    setSecondaryTool(null);
  }

  function savePlaidKeys() {
    save.mutate(
      { plaid: { clientId: keys.clientId, productionSecret: keys.productionSecret, sandboxSecret: '', env: 'production' } },
      { onSuccess: () => router.replace('/accounts') },
    );
  }

  return (
    <Screen>
      <View style={styles.body}>
        <View style={styles.pageHeader}>
          <ThemedText type="subtitle" style={styles.pageTitle}>
            Add an account
          </ThemedText>
          {back}
        </View>
        {settings.isPending ? (
          <ActivityIndicator />
        ) : isDemo ? (
          <Card
            title="Ready for your own accounts?"
            subtitle="You are previewing the sample household right now">
            <ThemedText type="small" themeColor="textSecondary">
              Switch to your private database in one click, then search for your bank to connect directly on this
              computer—no Plaid account needed.
            </ThemedText>
            <View style={formStyles.buttons}>
              <Button
                label="Switch to my own accounts"
                loading={switchDemo.isPending}
                onPress={() => switchDemo.mutate({ enabled: false, redirect: null })}
              />
            </View>
            {switchDemo.isError && <ThemedText themeColor="negative">{switchDemo.error.message}</ThemedText>}
          </Card>
        ) : (
          <>
            {syncBanner && (
              <View style={[styles.banner, { backgroundColor: green.bg }]}>
                <View style={styles.bannerLeft}>
                  <Icon name="check" size={18} color={green.fg} />
                  <ThemedText type="smallBold" style={{ color: green.fg, flex: 1 }}>
                    {syncBanner}
                  </ThemedText>
                </View>
                <Button
                  label="View Accounts"
                  size="small"
                  variant="secondary"
                  onPress={() => router.push('/accounts')}
                />
              </View>
            )}

            {activeBank ? (
              <GuidedInstitutionCard
                institution={activeBank}
                access={access.data}
                onBack={() => {
                  setSelectedBank(null);
                  setDismissedUrlBank(true);
                }}
                onOpenExtension={() => {
                  setSelectedBank(null);
                  setDismissedUrlBank(true);
                  setSecondaryTool('extension');
                }}
                onSynced={handleSynced}
              />
            ) : secondaryTool ? (
              <View style={styles.subviewStack}>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setSecondaryTool(null)}
                  style={styles.headerBack}>
                  <Icon name="chevronLeft" size={16} themeColor="tint" />
                  <ThemedText type="linkPrimary">Back to institution search</ThemedText>
                </Pressable>

                {secondaryTool === 'statements' && <StatementsPanel access={access.data} onSynced={handleSynced} />}
                {secondaryTool === 'extension' && <ExtensionPairingPanel access={access.data} />}
                {secondaryTool === 'push' && <PushAndWalletPanel access={access.data} onSynced={handleSynced} />}
                {secondaryTool === 'advanced' && (
                  <View style={styles.subviewStack}>
                    <DirectApisPanel onSynced={handleSynced} />
                    <Card
                      title="Plaid (Optional)"
                      subtitle="Use your own Plaid developer keys if you prefer cloud aggregation">
                      {view?.plaidReady && (
                        <View style={formStyles.buttons}>
                          <PlaidLinkButton
                            label="Open Plaid Link"
                            onLinked={() =>
                              setSyncBanner('Plaid account linked. Transactions will arrive over the next minute.')
                            }
                            onError={(err) => setSyncBanner(err)}
                          />
                        </View>
                      )}
                      {fixedPlaid ? (
                        <ThemedText type="small" themeColor="textSecondary">
                          Plaid keys are configured via <ThemedText type="code">.env</ThemedText>.
                        </ThemedText>
                      ) : !showPlaidKeys ? (
                        <View style={formStyles.buttons}>
                          <Button
                            label={view?.plaidReady ? 'Update Plaid keys' : 'Configure Plaid keys'}
                            variant="secondary"
                            size="small"
                            onPress={() => setShowPlaidKeys(true)}
                          />
                        </View>
                      ) : (
                        <>
                          <PlaidGuide value={keys} onChange={setKeys} />
                          {save.isError && <ThemedText themeColor="negative">{save.error.message}</ThemedText>}
                          <View style={formStyles.buttons}>
                            <View style={formStyles.spacer} />
                            <Button
                              label="Save Plaid keys"
                              onPress={savePlaidKeys}
                              disabled={!keys.clientId || !keys.productionSecret}
                              loading={save.isPending}
                            />
                          </View>
                        </>
                      )}
                    </Card>
                  </View>
                )}
              </View>
            ) : (
              <>
                <ThemedText themeColor="textSecondary">
                  Select your financial institution below. You sign in directly with your bank—Meld never stores your
                  password or sends your data through a third-party server.
                </ThemedText>

                <InstitutionSearchList onSelect={setSelectedBank} defaultShowAll={all === '1'} />

                <View style={styles.otherSection}>
                  <ThemedText type="smallBold">Other ways to import</ThemedText>
                  <View
                    style={[
                      styles.otherList,
                      { borderColor: theme.border, backgroundColor: theme.backgroundElement },
                    ]}>
                    {OTHER_OPTIONS.map((opt, idx) => (
                      <Pressable
                        key={opt.key}
                        accessibilityRole="button"
                        onPress={() => setSecondaryTool(opt.key)}
                        style={({ hovered, pressed }) => [
                          styles.otherRow,
                          idx > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.border },
                          {
                            backgroundColor: hovered ? theme.backgroundSelected : 'transparent',
                            opacity: pressed ? 0.7 : 1,
                          },
                        ]}>
                        <Icon name={opt.icon} size={18} themeColor="textSecondary" />
                        <View style={styles.otherText}>
                          <ThemedText type="smallBold">{opt.title}</ThemedText>
                          <ThemedText type="small" themeColor="textSecondary">
                            {opt.subtitle}
                          </ThemedText>
                        </View>
                        <Icon name="chevronRight" size={16} themeColor="textSecondary" />
                      </Pressable>
                    ))}
                  </View>
                </View>
              </>
            )}
          </>
        )}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  body: {
    gap: Spacing.three,
    maxWidth: 600,
    width: '100%',
    alignSelf: 'center',
  },
  pageHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.three,
  },
  pageTitle: {
    flex: 1,
    minWidth: 0,
  },
  headerBack: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: Spacing.one,
  },
  banner: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
    padding: Spacing.three,
    borderRadius: Spacing.three,
  },
  bannerLeft: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    minWidth: 200,
  },
  subviewStack: {
    gap: Spacing.three,
  },
  otherSection: {
    gap: Spacing.two,
    marginTop: Spacing.one,
  },
  otherList: {
    borderWidth: 1,
    borderRadius: Spacing.three + Spacing.one,
    overflow: 'hidden',
  },
  otherRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    paddingVertical: Spacing.three,
    paddingHorizontal: Spacing.three + 2,
  },
  otherText: {
    flex: 1,
    gap: 2,
  },
});
