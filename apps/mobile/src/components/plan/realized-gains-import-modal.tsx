import {
  accountDisplayName,
  summarizeRealizedSalesByAccount,
  type BrokerCsvFormat,
  type RealizedGainsPreview,
  type RealizedSaleItem,
} from '@meld/shared';
import { useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { Button } from '@/components/button';
import { Dropdown } from '@/components/dropdown';
import { Icon } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useAccents } from '@/hooks/use-accents';
import { useTheme } from '@/hooks/use-theme';
import { formatWholeCurrency, plural } from '@/lib/format';
import { pickCsv, type PickedCsv } from '@/lib/pick-csv';
import { useImportRealizedGainsCsv, usePreviewRealizedGainsCsv } from '@/lib/queries';

const UNLINKED_VALUE = '__unlinked__';

const BROKER_NAMES: Record<BrokerCsvFormat, string> = {
  fidelity: 'Fidelity',
  schwab: 'Charles Schwab',
  vanguard: 'Vanguard',
  etrade: 'E*TRADE',
  generic: 'Generic CSV',
};

const signed = (n: number) => `${n < 0 ? '−' : n > 0 ? '+' : ''}${formatWholeCurrency(Math.abs(n))}`;

type Props = {
  visible: boolean;
  year: number;
  estimatedSales?: RealizedSaleItem[];
  onClose: () => void;
};

/** Modal for picking a broker realized-gains CSV, mapping accounts, and importing verified closed lots. */
export function RealizedGainsImportModal({ visible, year, estimatedSales = [], onClose }: Props) {
  const estimatedByAccount = summarizeRealizedSalesByAccount(estimatedSales);
  const theme = useTheme();
  const accents = useAccents();
  const previewMutation = usePreviewRealizedGainsCsv(year);
  const importMutation = useImportRealizedGainsCsv(year);
  const { reset: resetPreview } = previewMutation;
  const { reset: resetImport } = importMutation;

  const [picked, setPicked] = useState<PickedCsv | null>(null);
  const [preview, setPreview] = useState<RealizedGainsPreview | null>(null);
  const [accountMap, setAccountMap] = useState<Record<string, string | null>>({});
  const [pickError, setPickError] = useState<string | null>(null);
  const [sessionImportedCount, setSessionImportedCount] = useState(0);
  const [lastImportedNote, setLastImportedNote] = useState<string | null>(null);
  const [importTarget, setImportTarget] = useState<'close' | 'another' | null>(null);

  const busy = previewMutation.isPending || importMutation.isPending;

  const resetFileState = () => {
    setPicked(null);
    setPreview(null);
    setAccountMap({});
    setPickError(null);
    resetPreview();
    resetImport();
  };

  const resetSession = () => {
    resetFileState();
    setSessionImportedCount(0);
    setLastImportedNote(null);
    setImportTarget(null);
  };

  const handleClose = () => {
    if (busy) return;
    resetSession();
    onClose();
  };

  async function handleChooseFile() {
    if (busy) return;
    setPickError(null);
    resetPreview();
    resetImport();
    let file: PickedCsv | null;
    try {
      file = await pickCsv();
    } catch (err) {
      setPickError(err instanceof Error ? err.message : 'Couldn’t read the selected file.');
      return;
    }
    if (!file) return;
    setLastImportedNote(null);
    setPicked(file);
    previewMutation.mutate(file, {
      onSuccess: (res) => {
        setPreview(res);
        setAccountMap(Object.fromEntries(res.accounts.map((a) => [a.accountKey, a.suggestedAccountId])));
      },
    });
  }

  function handleImport(addAnother: boolean) {
    if (!picked || !preview || preview.totals.lotCount === 0 || busy) return;
    const brokerName = BROKER_NAMES[preview.broker];
    setImportTarget(addAnother ? 'another' : 'close');
    importMutation.mutate(
      { ...picked, accountMap },
      {
        onSuccess: (res) => {
          setImportTarget(null);
          if (addAnother) {
            setSessionImportedCount((c) => c + res.lotCount);
            setLastImportedNote(
              `Imported ${plural(res.lotCount, 'lot')} across ${plural(res.saleCount, 'sale')} from ${brokerName}. Choose your next account CSV or click Done.`,
            );
            resetFileState();
          } else {
            resetSession();
            onClose();
          }
        },
        onError: () => {
          setImportTarget(null);
        },
      },
    );
  }

  const errorMessage =
    pickError ??
    (previewMutation.isError ? previewMutation.error.message : null) ??
    (importMutation.isError ? importMutation.error.message : null);

  const accountOptions = preview
    ? [
        { value: UNLINKED_VALUE, label: 'Unlinked broker account (count separately)' },
        ...preview.availableAccounts.map((a) => ({ value: a.id, label: accountDisplayName(a) })),
      ]
    : [];

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={handleClose}>
      <Pressable style={styles.backdrop} onPress={handleClose}>
        <Pressable style={styles.sheetWrap} onPress={() => {}}>
          <ThemedView type="backgroundElement" style={[styles.sheet, { borderColor: theme.border }]}>
            <View style={styles.header}>
              <View style={styles.titleBlock}>
                <ThemedText type="cardTitle">Import realized gains for {year}</ThemedText>
                <ThemedText type="small" themeColor="textSecondary">
                  Upload a YTD Realized Gain/Loss CSV from your broker to replace Plaid’s average-cost estimate on matched sales.
                </ThemedText>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Close dialog"
                disabled={busy}
                onPress={handleClose}
                hitSlop={8}
                style={({ pressed }) => [styles.closeBtn, pressed && styles.pressed]}>
                <Icon name="close" size={18} themeColor="textSecondary" />
              </Pressable>
            </View>

            <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent}>
              {!preview ? (
                <>
                  <View style={[styles.guideBox, { backgroundColor: theme.background, borderColor: theme.border }]}>
                    <ThemedText type="smallBold">Where to download your CSV</ThemedText>
                    <ThemedText type="small" themeColor="textSecondary">
                      • <ThemedText type="smallBold">Fidelity:</ThemedText> Accounts &amp; Trade → Tax Forms &amp; Information → Tax Info YTD (under Resources) → click Net long-term (or Net short-term) → in the dropdowns, select all accounts and both Short-term &amp; Long-term (Apply) → Download CSV
                    </ThemedText>
                    <ThemedText type="small" themeColor="textSecondary">
                      • <ThemedText type="smallBold">Vanguard:</ThemedText> Portfolio → Cost Basis → Realized gains/losses → expand each account → click Download above that account’s table{' '}
                      <ThemedText type="small" themeColor="textSecondary">(not the top Download center / OFX export)</ThemedText>
                    </ThemedText>
                    <ThemedText type="small" themeColor="textSecondary">
                      • <ThemedText type="smallBold">Schwab:</ThemedText> Accounts → History → Realized Gain/Loss → Export (Details only)
                    </ThemedText>
                    <ThemedText type="small" themeColor="textSecondary">
                      • <ThemedText type="smallBold">E*TRADE &amp; others:</ThemedText> Closed lots / realized gains CSV with sale date, proceeds, cost basis, and term
                    </ThemedText>
                  </View>

                  {estimatedByAccount.length > 0 && (
                    <View style={[styles.guideBox, { backgroundColor: theme.background, borderColor: theme.border }]}>
                      <ThemedText type="smallBold">Accounts still estimated</ThemedText>
                      {estimatedByAccount.map((acct) => (
                        <ThemedText key={acct.key} type="small" themeColor="textSecondary">
                          • {acct.label} ({plural(acct.saleCount, 'sale')})
                        </ThemedText>
                      ))}
                    </View>
                  )}

                  {lastImportedNote && (
                    <View style={[styles.alertBox, { backgroundColor: accents.green.bg, borderColor: accents.green.fg }]}>
                      <ThemedText type="smallBold" style={{ color: accents.green.fg }}>
                        Saved ({plural(sessionImportedCount, 'lot')} imported in this session)
                      </ThemedText>
                      <ThemedText type="small" themeColor="textSecondary">
                        {lastImportedNote}
                      </ThemedText>
                    </View>
                  )}

                  {errorMessage && (
                    <View style={[styles.alertBox, { backgroundColor: accents.orange.bg, borderColor: accents.orange.fg }]}>
                      <ThemedText type="smallBold" style={{ color: accents.orange.fg }}>
                        Couldn’t use this CSV
                      </ThemedText>
                      <ThemedText type="small" themeColor="textSecondary">
                        {errorMessage}
                      </ThemedText>
                    </View>
                  )}
                </>
              ) : (
                <>
                  <View style={[styles.summaryBox, { backgroundColor: theme.background, borderColor: theme.border }]}>
                    <View style={styles.summaryHeader}>
                      <View style={[styles.brokerPill, { backgroundColor: accents.blue.bg }]}>
                        <ThemedText type="smallBold" style={{ color: accents.blue.fg }}>
                          {BROKER_NAMES[preview.broker]}
                        </ThemedText>
                      </View>
                      <ThemedText type="small" themeColor="textSecondary">
                        {plural(preview.totals.lotCount, 'lot')} · {plural(preview.totals.saleCount, 'sale')} in {preview.targetYear}
                      </ThemedText>
                    </View>
                    <View style={styles.totalsGrid}>
                      <Metric label="Proceeds" value={formatWholeCurrency(preview.totals.proceeds)} />
                      <Metric label="Cost basis" value={formatWholeCurrency(preview.totals.costBasis)} />
                      <Metric
                        label="Short-term"
                        value={signed(preview.totals.shortTermGain)}
                        color={preview.totals.shortTermGain < 0 ? theme.negative : preview.totals.shortTermGain > 0 ? theme.positive : undefined}
                      />
                      <Metric
                        label="Long-term"
                        value={signed(preview.totals.longTermGain)}
                        color={preview.totals.longTermGain < 0 ? theme.negative : preview.totals.longTermGain > 0 ? theme.positive : undefined}
                      />
                    </View>
                  </View>

                  {preview.warnings.length > 0 && (
                    <View style={[styles.alertBox, { backgroundColor: accents.orange.bg, borderColor: accents.orange.fg }]}>
                      {preview.warnings.map((w) => (
                        <ThemedText key={w} type="small" themeColor="textSecondary">
                          • {w}
                        </ThemedText>
                      ))}
                    </View>
                  )}

                  {preview.accounts.length > 0 && (
                    <View style={styles.mappingList}>
                      <ThemedText type="smallBold">Match CSV accounts to Meld accounts</ThemedText>
                      {preview.accounts.map((acct) => {
                        const selected = accountMap[acct.accountKey] ?? UNLINKED_VALUE;
                        const net = acct.shortTermGain + acct.longTermGain;
                        return (
                          <View
                            key={acct.accountKey}
                            style={[styles.mappingRow, { backgroundColor: theme.background, borderColor: theme.border }]}>
                            <View style={styles.mappingTop}>
                              <ThemedText type="smallBold">
                                {acct.accountMask ? `Account ••••${acct.accountMask}` : 'Broker account'}
                              </ThemedText>
                              <ThemedText type="smallBold" style={styles.num}>
                                {signed(net)}
                              </ThemedText>
                            </View>
                            <ThemedText type="small" themeColor="textSecondary">
                              {plural(acct.lotCount, 'lot')} ({plural(acct.saleCount, 'sale')})
                              {acct.matchReason ? ` · ${acct.matchReason}` : ''}
                              {acct.matchedPlaidSales > 0 ? ` · ${acct.matchedPlaidSales}/${acct.saleCount} Plaid matched` : ''}
                            </ThemedText>
                            {acct.replacesExistingLots > 0 && (
                              <ThemedText type="small" style={{ color: accents.orange.fg }}>
                                Replaces {plural(acct.replacesExistingLots, 'previously imported lot')} for {preview.targetYear}
                              </ThemedText>
                            )}
                            <Dropdown
                              options={accountOptions}
                              value={selected}
                              onChange={(val) =>
                                setAccountMap((prev) => ({
                                  ...prev,
                                  [acct.accountKey]: val === UNLINKED_VALUE ? null : val,
                                }))
                              }
                              accessibilityLabel={`Map account ${acct.accountMask ?? acct.accountKey}`}
                              searchable={preview.availableAccounts.length > 8}
                              searchPlaceholder="Search accounts…"
                            />
                            {selected === UNLINKED_VALUE && acct.suggestedAccountId !== null && (
                              <ThemedText type="small" style={{ color: accents.orange.fg }}>
                                Leaving this unlinked counts these CSV sales separately from your synced Plaid sales — choose your linked account to avoid double-counting.
                              </ThemedText>
                            )}
                          </View>
                        );
                      })}
                    </View>
                  )}

                </>
              )}
            </ScrollView>

            <View style={[styles.footer, { borderTopColor: theme.border }]}>
              {preview && errorMessage && (
                <ThemedText type="small" themeColor="negative">
                  {errorMessage}
                </ThemedText>
              )}

              {!preview ? (
                <View style={styles.actions}>
                  <Button
                    label={
                      previewMutation.isPending
                        ? 'Reading CSV…'
                        : sessionImportedCount > 0
                          ? 'Choose next CSV file'
                          : 'Choose CSV file'
                    }
                    loading={previewMutation.isPending}
                    onPress={() => void handleChooseFile()}
                  />
                  <Button
                    label={sessionImportedCount > 0 ? 'Done' : 'Cancel'}
                    variant="secondary"
                    disabled={busy}
                    onPress={handleClose}
                  />
                </View>
              ) : (
                <View style={styles.actions}>
                  <Button
                    label={`Import ${plural(preview.totals.lotCount, 'lot')}`}
                    disabled={preview.totals.lotCount === 0 || busy}
                    loading={importTarget === 'close'}
                    onPress={() => handleImport(false)}
                  />
                  <Button
                    label="Import & add another"
                    variant="secondary"
                    disabled={preview.totals.lotCount === 0 || busy}
                    loading={importTarget === 'another'}
                    onPress={() => handleImport(true)}
                  />
                  <Button
                    label="Choose another file"
                    variant="secondary"
                    disabled={busy}
                    onPress={resetFileState}
                  />
                </View>
              )}
            </View>
          </ThemedView>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

function Metric({ label, value, color }: { label: string; value: string; color?: string }) {
  return (
    <View style={styles.metric}>
      <ThemedText type="small" themeColor="textSecondary">
        {label}
      </ThemedText>
      <ThemedText type="smallBold" style={[styles.num, color ? { color } : undefined]}>
        {value}
      </ThemedText>
    </View>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.45)',
    justifyContent: 'center',
    padding: Spacing.three,
  },
  sheetWrap: {
    width: '100%',
    maxWidth: 600,
    maxHeight: '88%',
    alignSelf: 'center',
  },
  sheet: {
    borderRadius: Spacing.three + Spacing.one,
    borderWidth: 1,
    padding: Spacing.four,
    gap: Spacing.three,
    maxHeight: '100%',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.three,
  },
  titleBlock: {
    flex: 1,
    gap: Spacing.one,
  },
  closeBtn: {
    padding: Spacing.one,
  },
  scroll: {
    flexGrow: 0,
    flexShrink: 1,
    minHeight: 0,
  },
  scrollContent: {
    gap: Spacing.three,
  },
  footer: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: Spacing.three,
    gap: Spacing.two,
  },
  guideBox: {
    borderWidth: 1,
    borderRadius: Spacing.three,
    padding: Spacing.three,
    gap: Spacing.one + 2,
  },
  alertBox: {
    borderWidth: 1,
    borderRadius: Spacing.three,
    padding: Spacing.three,
    gap: Spacing.one,
  },
  summaryBox: {
    borderWidth: 1,
    borderRadius: Spacing.three,
    padding: Spacing.three,
    gap: Spacing.two,
  },
  summaryHeader: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  brokerPill: {
    paddingHorizontal: Spacing.two,
    paddingVertical: 2,
    borderRadius: Spacing.four,
  },
  totalsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.three,
  },
  metric: {
    flexGrow: 1,
    flexBasis: 110,
    gap: 2,
  },
  mappingList: {
    gap: Spacing.two,
  },
  mappingRow: {
    borderWidth: 1,
    borderRadius: Spacing.three,
    padding: Spacing.three,
    gap: Spacing.two,
  },
  mappingTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: Spacing.two,
  },
  num: {
    fontVariant: ['tabular-nums'],
  },
  pressed: {
    opacity: 0.7,
  },
});
