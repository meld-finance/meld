import type { CanonicalAccountType, InstitutionRecipe } from '@meld/connect';
import type { BrowserHandoffStartResponse, ConnectAccessSettings, DirectSyncResult } from '@meld/shared';
import * as DocumentPicker from 'expo-document-picker';
import { useMemo, useRef, useState } from 'react';
import { Linking, Platform, Pressable, StyleSheet, TextInput, View } from 'react-native';

import { InstitutionAvatar } from '@/components/accounts/institution-avatar';
import { Button } from '@/components/button';
import { Card } from '@/components/card';
import { Field, Input, Row, formStyles } from '@/components/form-fields';
import { Icon, type IconName } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useAccents } from '@/hooks/use-accents';
import { useTheme } from '@/hooks/use-theme';
import {
  cancelBrowserHandoffSession,
  fetchBrowserHandoffStatus,
  useConnectRecipes,
  useCreateIbkrFlex,
  useCreateSchwab,
  useImportStatementPdf,
  useImportStatementText,
  useInvalidateFinancialData,
  useOpenVaultSession,
  useStartBrowserHandoff,
} from '@/lib/queries';

export type SelectedInstitution = {
  recipeId?: string;
  name: string;
  domain?: string;
  loginUrl?: string;
  defaultAccountType: CanonicalAccountType;
};

const SEARCH_ALIASES: Record<string, string[]> = {
  'bank-of-america': ['bofa', 'boa', 'merrill'],
  amex: ['amex', 'american express'],
  chase: ['jpmorgan', 'sapphire', 'freedom'],
  fidelity: ['netbenefits', '401k', 'ira'],
  schwab: ['td ameritrade', 'thinkorswim', '401k'],
  vanguard: ['401k', 'ira'],
  empower: ['401k', 'retirement', 'personal capital'],
  ibkr: ['ibkr', 'interactive', 'tws'],
  'navy-federal': ['nfcu', 'credit union'],
  'capital-one': ['capone', 'venture', 'quicksilver'],
  'wells-fargo': ['wf'],
  'apple-card-web': ['apple', 'goldman', 'wallet', 'savings'],
  etrade: ['etrade', 'e*trade', 'morgan stanley'],
};

function matchesQuery(recipe: InstitutionRecipe, rawQuery: string): boolean {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return true;
  if (recipe.name.toLowerCase().includes(q)) return true;
  if (recipe.domains.some((d) => d.toLowerCase().includes(q))) return true;
  const aliases = SEARCH_ALIASES[recipe.id] ?? [];
  return aliases.some((a) => a.includes(q) || q.includes(a));
}

function normalizeHttpsUrl(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const u = new URL(withProto);
    return u.protocol === 'https:' && u.hostname.includes('.') ? u.toString() : null;
  } catch {
    return null;
  }
}

export function InstitutionSearchList({
  onSelect,
  defaultShowAll = false,
}: {
  onSelect: (inst: SelectedInstitution) => void;
  defaultShowAll?: boolean;
}) {
  const theme = useTheme();
  const recipesData = useConnectRecipes().data?.recipes;
  const [query, setQuery] = useState('');
  const [showAll, setShowAll] = useState(defaultShowAll);

  const allRecipes = recipesData ?? [];
  const filtered = useMemo(() => (recipesData ?? []).filter((r) => matchesQuery(r, query)), [recipesData, query]);
  const trimmedQuery = query.trim();
  const visibleRecipes = !trimmedQuery && !showAll ? filtered.slice(0, 8) : filtered;
  const hiddenCount = filtered.length - visibleRecipes.length;
  const looksLikeUrl = /^[a-z0-9.-]+\.[a-z]{2,}(\/.*)?$/i.test(trimmedQuery) || /^https:\/\//i.test(trimmedQuery);
  const exactMatch = filtered.some((r) => r.name.toLowerCase() === trimmedQuery.toLowerCase());

  function selectCustomFromQuery() {
    const maybeUrl = looksLikeUrl ? normalizeHttpsUrl(trimmedQuery) : null;
    let displayName = trimmedQuery;
    let domain: string | undefined;
    if (maybeUrl) {
      const host = new URL(maybeUrl).hostname.replace(/^www\./, '');
      domain = host;
      const base = host.split('.')[0] ?? 'Bank';
      displayName = base.charAt(0).toUpperCase() + base.slice(1);
    }
    onSelect({
      name: displayName || 'Custom Institution',
      domain,
      loginUrl: maybeUrl ?? undefined,
      defaultAccountType: 'depository',
    });
  }

  return (
    <Card>
      <View style={[styles.searchBox, { borderColor: theme.border, backgroundColor: theme.background }]}>
        <Icon name="search" size={18} themeColor="textSecondary" />
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="Search your bank or brokerage…"
          placeholderTextColor={theme.textSecondary}
          autoCapitalize="none"
          autoCorrect={false}
          style={[styles.searchInput, { color: theme.text }]}
        />
        {query.length > 0 && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Clear search"
            onPress={() => setQuery('')}
            hitSlop={8}>
            <Icon name="close" size={16} themeColor="textSecondary" />
          </Pressable>
        )}
      </View>

      <View style={[styles.list, { borderColor: theme.border }]}>
        {visibleRecipes.map((r, idx) => (
          <Pressable
            key={r.id}
            accessibilityRole="button"
            onPress={() =>
              onSelect({
                recipeId: r.id,
                name: r.name,
                domain: r.domains[0],
                loginUrl: r.loginUrl,
                defaultAccountType: r.defaultAccountType,
              })
            }
            style={({ hovered, pressed }) => [
              styles.row,
              idx > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.border },
              {
                backgroundColor: hovered ? theme.backgroundSelected : 'transparent',
                opacity: pressed ? 0.7 : 1,
              },
            ]}>
            <InstitutionAvatar name={r.name} recipeId={r.id} size={38} />
            <View style={styles.rowText}>
              <ThemedText style={styles.instName} numberOfLines={1}>
                {r.name}
              </ThemedText>
              {r.domains[0] && (
                <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
                  {r.domains[0]}
                </ThemedText>
              )}
            </View>
            <Icon name="chevronRight" size={18} themeColor="textSecondary" />
          </Pressable>
        ))}

        {!trimmedQuery && hiddenCount > 0 && (
          <Pressable
            accessibilityRole="button"
            onPress={() => setShowAll(true)}
            style={({ hovered, pressed }) => [
              styles.showMoreRow,
              { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.border },
              {
                backgroundColor: hovered ? theme.backgroundSelected : 'transparent',
                opacity: pressed ? 0.7 : 1,
              },
            ]}>
            <ThemedText type="smallBold" themeColor="tint">
              {`Show all ${allRecipes.length} institutions`}
            </ThemedText>
          </Pressable>
        )}

        {trimmedQuery.length >= 2 && !exactMatch && (
          <Pressable
            accessibilityRole="button"
            onPress={selectCustomFromQuery}
            style={({ hovered, pressed }) => [
              styles.row,
              filtered.length > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.border },
              {
                backgroundColor: hovered ? theme.backgroundSelected : 'transparent',
                opacity: pressed ? 0.7 : 1,
              },
            ]}>
            <InstitutionAvatar name={null} icon="bank" size={38} />
            <View style={styles.rowText}>
              <ThemedText style={styles.instName} numberOfLines={1}>
                {`Connect "${trimmedQuery}"`}
              </ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                Connect any credit union, regional bank, or 401(k) website
              </ThemedText>
            </View>
            <Icon name="chevronRight" size={18} themeColor="textSecondary" />
          </Pressable>
        )}
      </View>
    </Card>
  );
}

function StepRow({
  icon,
  title,
  detail,
}: {
  icon: IconName;
  title: string;
  detail: string;
}) {
  const blue = useAccents().blue;
  return (
    <View style={styles.stepRow}>
      <View style={[styles.stepBadge, { backgroundColor: blue.bg }]}>
        <Icon name={icon} size={16} color={blue.fg} />
      </View>
      <View style={styles.stepText}>
        <ThemedText type="smallBold">{title}</ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          {detail}
        </ThemedText>
      </View>
    </View>
  );
}

export function GuidedInstitutionCard({
  institution,
  access,
  onBack,
  onOpenExtension,
  onSynced,
}: {
  institution: SelectedInstitution;
  access: ConnectAccessSettings | undefined;
  onBack: () => void;
  onOpenExtension: () => void;
  onSynced: (res: DirectSyncResult, label: string) => void;
}) {
  const theme = useTheme();
  const blue = useAccents().blue;
  const openVault = useOpenVaultSession();
  const startHandoff = useStartBrowserHandoff();
  const invalidateFinancialData = useInvalidateFinancialData();
  const importText = useImportStatementText();
  const importPdf = useImportStatementPdf();
  const createIbkr = useCreateIbkrFlex();
  const createSchwab = useCreateSchwab();

  const [customUrl, setCustomUrl] = useState(institution.loginUrl ?? '');
  const [showApiForm, setShowApiForm] = useState(false);
  const [ibkrToken, setIbkrToken] = useState('');
  const [ibkrQueryId, setIbkrQueryId] = useState('');
  const [schwabKey, setSchwabKey] = useState('');
  const [schwabSecret, setSchwabSecret] = useState('');
  const [schwabRefresh, setSchwabRefresh] = useState('');

  const [activeHandoff, setActiveHandoff] = useState<BrowserHandoffStartResponse | null>(null);
  const [handoffProgress, setHandoffProgress] = useState<string | null>(null);
  const [handoffPercent, setHandoffPercent] = useState<number>(5);
  const handoffTokenRef = useRef(0);

  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const vaultAvailable = access?.vaultAvailable ?? false;
  const needsCustomUrl = !institution.recipeId;
  const normalizedUrl = needsCustomUrl ? normalizeHttpsUrl(customUrl) : institution.loginUrl ?? null;
  const canUseBrowserHandoff = Platform.OS === 'web';

  function openExternalUrlInClient(url: string) {
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      window.open(url, '_blank', 'noopener,noreferrer');
    } else {
      void Linking.openURL(url);
    }
  }

  async function handleCancelBrowserSignIn() {
    const current = activeHandoff;
    handoffTokenRef.current += 1;
    setActiveHandoff(null);
    setHandoffProgress(null);
    setHandoffPercent(5);
    if (current) {
      await cancelBrowserHandoffSession(current.sessionId).catch(() => {});
    }
  }

  async function handleLaunchBrowserSignIn() {
    setError(null);
    setStatusNote(null);
    const pollToken = handoffTokenRef.current + 1;
    handoffTokenRef.current = pollToken;

    try {
      const started = await startHandoff.mutateAsync({
        recipeId: institution.recipeId,
        customUrl: needsCustomUrl ? (normalizedUrl ?? undefined) : undefined,
        institutionName: needsCustomUrl ? institution.name : undefined,
      });

      if (!started.openedInDesktopBrowser) {
        openExternalUrlInClient(started.handoffUrl);
      }

      setActiveHandoff(started);
      setHandoffPercent(8);
      setHandoffProgress(`Sign in to ${institution.name} in your browser — Bitwarden, RoboForm & Passkeys work normally.`);

      const deadline = Date.now() + 14 * 60 * 1000;
      while (handoffTokenRef.current === pollToken && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 1150));
        if (handoffTokenRef.current !== pollToken) return;

        const st = await fetchBrowserHandoffStatus(started.sessionId);
        if (handoffTokenRef.current !== pollToken) return;

        if (st.progressNote) {
          setHandoffProgress(st.progressNote);
        }
        if (typeof st.progressPercent === 'number') {
          setHandoffPercent(st.progressPercent);
        }

        if (st.state === 'completed' && st.result) {
          handoffTokenRef.current += 1;
          setActiveHandoff(null);
          setHandoffProgress(null);
          invalidateFinancialData();
          onSynced(st.result, institution.name);
          return;
        }

        if (st.state === 'cancelled') {
          handoffTokenRef.current += 1;
          setActiveHandoff(null);
          setHandoffProgress(null);
          setStatusNote('Browser sign-in cancelled. Click Continue in your browser whenever you are ready.');
          return;
        }

        if (st.state === 'failed') {
          handoffTokenRef.current += 1;
          setActiveHandoff(null);
          setHandoffProgress(null);
          setError(st.error ?? 'Browser sign-in failed.');
          return;
        }
      }
    } catch (err) {
      if (handoffTokenRef.current === pollToken) {
        setActiveHandoff(null);
        setHandoffProgress(null);
      }
      setError((err as Error).message);
    }
  }

  async function handleLaunchVaultSignIn() {
    setError(null);
    setStatusNote(null);
    try {
      const res = await openVault.mutateAsync({
        recipeId: institution.recipeId,
        customUrl: needsCustomUrl ? (normalizedUrl ?? undefined) : undefined,
        institutionName: needsCustomUrl ? institution.name : undefined,
      });
      onSynced(res, institution.name);
    } catch (err) {
      const msg = (err as Error).message;
      if (msg === 'SWITCH_TO_BROWSER') {
        await handleLaunchBrowserSignIn();
        return;
      }
      if (/closed before syncing|cancelled/i.test(msg)) {
        setStatusNote('Private window closed. Use Continue in your browser for Bitwarden or RoboForm autofill.');
      } else {
        setError(msg);
      }
    }
  }

  async function handleQuickFileUpload() {
    setError(null);
    setStatusNote(null);
    const picked = await DocumentPicker.getDocumentAsync({
      type: ['*/*'],
      copyToCacheDirectory: true,
    });
    if (picked.canceled || !picked.assets?.[0]) return;
    const asset = picked.assets[0];
    const name = asset.name || 'statement.ofx';
    const isPdf = name.toLowerCase().endsWith('.pdf') || asset.mimeType === 'application/pdf';

    try {
      if (isPdf) {
        const res = await importPdf.mutateAsync({
          uri: asset.uri,
          name,
          mimeType: asset.mimeType ?? 'application/pdf',
          webFile: (asset as unknown as { file?: File }).file,
        });
        onSynced(res, institution.name);
        return;
      }
      const webFile = (asset as unknown as { file?: File }).file;
      const content = webFile ? await webFile.text() : await (await fetch(asset.uri)).text();
      const res = await importText.mutateAsync({
        filename: name,
        content,
        format: 'auto',
        institutionName: institution.name,
        accountType: institution.defaultAccountType,
      });
      onSynced(res, institution.name);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function handleConnectIbkrApi() {
    setError(null);
    try {
      const res = await createIbkr.mutateAsync({ token: ibkrToken.trim(), queryId: ibkrQueryId.trim() });
      onSynced(res, institution.name);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function handleConnectSchwabApi() {
    setError(null);
    try {
      const res = await createSchwab.mutateAsync({
        appKey: schwabKey.trim(),
        appSecret: schwabSecret.trim(),
        refreshToken: schwabRefresh.trim(),
      });
      onSynced(res, institution.name);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  const uploadingFile = importText.isPending || importPdf.isPending;

  return (
    <Card>
      <Pressable accessibilityRole="button" onPress={onBack} style={styles.backLink}>
        <Icon name="chevronLeft" size={16} themeColor="tint" />
        <ThemedText type="linkPrimary">Choose another institution</ThemedText>
      </Pressable>

      <View style={styles.instHeader}>
        <InstitutionAvatar name={institution.name} recipeId={institution.recipeId} size={46} />
        <View style={styles.rowText}>
          <ThemedText type="cardTitle">{institution.name}</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            {institution.domain ?? 'Direct connection · stored only on this computer'}
          </ThemedText>
        </View>
      </View>

      {needsCustomUrl && (canUseBrowserHandoff || vaultAvailable) && (
        <Field label="Sign-in website (https://)">
          <Input
            value={customUrl}
            onChangeText={setCustomUrl}
            autoCapitalize="none"
            autoCorrect={false}
            placeholder="https://online.yourbank.com"
          />
        </Field>
      )}

      {canUseBrowserHandoff ? (
        <>
          <View style={[styles.stepsContainer, { borderColor: theme.border, backgroundColor: theme.background }]}>
            <StepRow
              icon="lock"
              title={`Sign in to ${institution.name} in your browser`}
              detail="Opens in your default browser so Bitwarden, RoboForm, 1Password, Passkeys, and saved logins autofill as usual."
            />
            <StepRow
              icon="repeat"
              title="Automatic 2-year & investment sync"
              detail="Meld Companion automatically gathers all your accounts, up to 24 months of history, and investment positions, cost basis, and trades."
            />
            <StepRow
              icon="check"
              title="Saved straight to this computer"
              detail="Your credentials stay inside your browser and your financial data never leaves 127.0.0.1."
            />
          </View>

          {activeHandoff ? (
            <View style={[styles.handoffBox, { borderColor: blue.fg, backgroundColor: blue.bg }]}>
              <View style={styles.handoffHeaderRow}>
                <ThemedText type="smallBold" style={{ color: blue.fg, flex: 1 }}>
                  {`Syncing ${institution.name} in your browser`}
                </ThemedText>
                <ThemedText type="smallBold" style={{ color: blue.fg }}>
                  {`${Math.max(5, Math.min(100, Math.round(handoffPercent)))}%`}
                </ThemedText>
              </View>
              <View style={[styles.progressTrack, { backgroundColor: theme.background }]}>
                <View
                  style={[
                    styles.progressFill,
                    {
                      backgroundColor: blue.fg,
                      width: `${Math.max(5, Math.min(100, Math.round(handoffPercent)))}%`,
                    },
                  ]}
                />
              </View>
              <ThemedText type="small" style={{ color: blue.fg }}>
                {handoffProgress ?? 'Waiting for your browser tab to complete sync…'}
              </ThemedText>
              <View style={formStyles.buttons}>
                <Button
                  label="Re-open browser tab"
                  size="small"
                  variant="secondary"
                  onPress={() => openExternalUrlInClient(activeHandoff.handoffUrl)}
                />
                <Button
                  label="Cancel"
                  size="small"
                  variant="secondary"
                  onPress={() => void handleCancelBrowserSignIn()}
                />
              </View>
            </View>
          ) : (
            <Button
              label={
                startHandoff.isPending
                  ? `Opening ${institution.name} in your browser…`
                  : `Continue to ${institution.name} in your browser`
              }
              loading={startHandoff.isPending}
              disabled={needsCustomUrl && !normalizedUrl}
              onPress={() => void handleLaunchBrowserSignIn()}
            />
          )}
        </>
      ) : (
        <>
          <View style={[styles.stepsContainer, { borderColor: theme.border, backgroundColor: theme.background }]}>
            <StepRow
              icon="download"
              title={`Download activity from ${institution.name}`}
              detail="Export a QFX, OFX, CSV, or PDF statement from your account page."
            />
            <StepRow
              icon="check"
              title="Upload it here in one click"
              detail="Meld deduplicates overlapping dates automatically so you can import anytime."
            />
          </View>

          <Button
            label={`Upload ${institution.name} file (.qfx, .ofx, .csv, .pdf)`}
            loading={uploadingFile}
            onPress={() => void handleQuickFileUpload()}
          />
        </>
      )}

      {(institution.recipeId === 'ibkr' || institution.recipeId === 'schwab') && (
        <View style={[styles.altSection, { borderTopColor: theme.border }]}>
          <Pressable
            accessibilityRole="button"
            onPress={() => setShowApiForm((v) => !v)}
            style={styles.inlineToggle}>
            <ThemedText type="smallBold">
              Automatic background sync with personal API token
            </ThemedText>
            <Icon name={showApiForm ? 'chevronUp' : 'chevronDown'} size={16} themeColor="textSecondary" />
          </Pressable>

          {showApiForm && institution.recipeId === 'ibkr' && (
            <View style={styles.apiFields}>
              <ThemedText type="small" themeColor="textSecondary">
                Enter your Flex Web Service Token and Activity Flex Query ID from IBKR Account Management for automatic
                6-hour refreshes.
              </ThemedText>
              <Row>
                <Field label="Flex Token" flex>
                  <Input
                    value={ibkrToken}
                    onChangeText={setIbkrToken}
                    secureTextEntry
                    autoCapitalize="none"
                    autoCorrect={false}
                  />
                </Field>
                <Field label="Flex Query ID" flex>
                  <Input value={ibkrQueryId} onChangeText={setIbkrQueryId} autoCapitalize="none" autoCorrect={false} />
                </Field>
              </Row>
              <View style={formStyles.buttons}>
                <Button
                  label="Enable automatic sync"
                  variant="secondary"
                  loading={createIbkr.isPending}
                  disabled={!ibkrToken.trim() || !ibkrQueryId.trim()}
                  onPress={() => void handleConnectIbkrApi()}
                />
              </View>
            </View>
          )}

          {showApiForm && institution.recipeId === 'schwab' && (
            <View style={styles.apiFields}>
              <ThemedText type="small" themeColor="textSecondary">
                Enter your personal Trader API credentials from developer.schwab.com for automatic 6-hour refreshes.
              </ThemedText>
              <Row>
                <Field label="App Key" flex>
                  <Input value={schwabKey} onChangeText={setSchwabKey} autoCapitalize="none" autoCorrect={false} />
                </Field>
                <Field label="App Secret" flex>
                  <Input
                    value={schwabSecret}
                    onChangeText={setSchwabSecret}
                    secureTextEntry
                    autoCapitalize="none"
                    autoCorrect={false}
                  />
                </Field>
              </Row>
              <Field label="Refresh Token">
                <Input
                  value={schwabRefresh}
                  onChangeText={setSchwabRefresh}
                  secureTextEntry
                  autoCapitalize="none"
                  autoCorrect={false}
                />
              </Field>
              <View style={formStyles.buttons}>
                <Button
                  label="Enable automatic sync"
                  variant="secondary"
                  loading={createSchwab.isPending}
                  disabled={!schwabKey.trim() || !schwabSecret.trim() || !schwabRefresh.trim()}
                  onPress={() => void handleConnectSchwabApi()}
                />
              </View>
            </View>
          )}
        </View>
      )}

      {statusNote && (
        <ThemedText type="small" themeColor="textSecondary">
          {statusNote}
        </ThemedText>
      )}
      {error && (
        <ThemedText type="small" themeColor="negative">
          {error}
        </ThemedText>
      )}

      <View style={[styles.altSection, { borderTopColor: theme.border }]}>
        {vaultAvailable && !activeHandoff && (
          <Pressable
            accessibilityRole="button"
            disabled={openVault.isPending || (needsCustomUrl && !normalizedUrl)}
            onPress={() => void handleLaunchVaultSignIn()}
            style={styles.altLink}>
            <View style={styles.iconFixed}>
              <Icon name="lock" size={16} themeColor="textSecondary" />
            </View>
            <ThemedText type="small" themeColor="textSecondary" style={styles.altLinkText}>
              {openVault.isPending
                ? `Waiting for ${institution.name} private window…`
                : 'Or open in Meld’s isolated private window (no browser extensions)'}
            </ThemedText>
          </Pressable>
        )}

        {canUseBrowserHandoff && (
          <Pressable
            accessibilityRole="button"
            disabled={uploadingFile}
            onPress={() => void handleQuickFileUpload()}
            style={styles.altLink}>
            <View style={styles.iconFixed}>
              <Icon name="fileText" size={16} themeColor="textSecondary" />
            </View>
            <ThemedText type="small" themeColor="textSecondary" style={styles.altLinkText}>
              {uploadingFile
                ? 'Importing statement file…'
                : 'Prefer not to sign in? Upload a QFX, OFX, CSV, or PDF statement instead'}
            </ThemedText>
          </Pressable>
        )}

        {!canUseBrowserHandoff && (
          <Pressable accessibilityRole="button" onPress={onOpenExtension} style={styles.altLink}>
            <View style={styles.iconFixed}>
              <Icon name="link" size={16} themeColor="textSecondary" />
            </View>
            <ThemedText type="small" themeColor="textSecondary" style={styles.altLinkText}>
              On a desktop browser? Pair the Browser Companion extension
            </ThemedText>
          </Pressable>
        )}
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    borderWidth: 1,
    borderRadius: Spacing.two + 2,
    paddingHorizontal: Spacing.three,
    minHeight: 46,
  },
  searchInput: {
    flex: 1,
    fontSize: 15,
    paddingVertical: Spacing.two,
  },
  list: {
    borderWidth: 1,
    borderRadius: Spacing.two + 2,
    overflow: 'hidden',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    paddingVertical: Spacing.two + 2,
    paddingHorizontal: Spacing.three,
  },
  rowText: {
    flex: 1,
    minWidth: 0,
    gap: 1,
  },
  instName: {
    fontWeight: 600,
  },
  backLink: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: Spacing.one,
  },
  instHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
  },
  stepsContainer: {
    borderWidth: 1,
    borderRadius: Spacing.two + 2,
    padding: Spacing.three,
    gap: Spacing.three,
  },
  handoffBox: {
    borderWidth: 1,
    borderRadius: Spacing.two + 2,
    padding: Spacing.three,
    gap: Spacing.two,
  },
  handoffHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  progressTrack: {
    height: 7,
    borderRadius: 999,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: 999,
  },
  stepRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.two + 2,
  },
  stepBadge: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 1,
  },
  stepText: {
    flex: 1,
    gap: 2,
  },
  altSection: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: Spacing.three,
    gap: Spacing.two,
  },
  inlineToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  apiFields: {
    gap: Spacing.two,
    paddingTop: Spacing.one,
  },
  altLink: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  iconFixed: {
    flexShrink: 0,
  },
  altLinkText: {
    flex: 1,
  },
  showMoreRow: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: Spacing.two + 2,
    paddingHorizontal: Spacing.three,
  },
});
