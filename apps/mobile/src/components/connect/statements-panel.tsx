import type { CanonicalAccountType } from '@meld/connect';
import type { ConnectAccessSettings, DirectSyncResult } from '@meld/shared';
import * as DocumentPicker from 'expo-document-picker';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { Button } from '@/components/button';
import { Card } from '@/components/card';
import { Chip } from '@/components/chip';
import { Field, Input, Row, formStyles } from '@/components/form-fields';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useFeatures, useImportStatementPdf, useImportStatementText } from '@/lib/queries';

const ACCOUNT_TYPES: { value: CanonicalAccountType; label: string }[] = [
  { value: 'depository', label: 'Checking / Savings' },
  { value: 'credit', label: 'Credit Card' },
  { value: 'investment', label: 'Investment / 401(k)' },
  { value: 'mortgage', label: 'Mortgage' },
  { value: 'loan', label: 'Loan' },
];

export function StatementsPanel({
  access,
  onSynced,
}: {
  access: ConnectAccessSettings | undefined;
  onSynced: (res: DirectSyncResult, label: string) => void;
}) {
  const theme = useTheme();
  const features = useFeatures();
  const importText = useImportStatementText();
  const importPdf = useImportStatementPdf();

  const [institutionName, setInstitutionName] = useState('');
  const [accountName, setAccountName] = useState('');
  const [accountMask, setAccountMask] = useState('');
  const [accountType, setAccountType] = useState<CanonicalAccountType>('depository');
  const [openingBalance, setOpeningBalance] = useState('');
  const [closingBalance, setClosingBalance] = useState('');
  const [pastedText, setPastedText] = useState('');
  const [error, setError] = useState<string | null>(null);

  const parseOptionalMoney = (val: string): number | null => {
    const cleaned = val.replace(/[$,\s]/g, '');
    if (!cleaned) return null;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : null;
  };

  async function pickAndImportFile() {
    setError(null);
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
        onSynced(res, name);
        return;
      }

      const webFile = (asset as unknown as { file?: File }).file;
      const content = webFile ? await webFile.text() : await (await fetch(asset.uri)).text();
      const res = await importText.mutateAsync({
        filename: name,
        content,
        format: 'auto',
        institutionName: institutionName.trim() || undefined,
        accountName: accountName.trim() || undefined,
        accountMask: accountMask.trim() || undefined,
        accountType,
        openingBalance: parseOptionalMoney(openingBalance),
        closingBalance: parseOptionalMoney(closingBalance),
      });
      onSynced(res, name);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function importPasted() {
    setError(null);
    try {
      const res = await importText.mutateAsync({
        filename: 'pasted-statement.csv',
        content: pastedText,
        format: 'auto',
        institutionName: institutionName.trim() || undefined,
        accountName: accountName.trim() || undefined,
        accountMask: accountMask.trim() || undefined,
        accountType,
        openingBalance: parseOptionalMoney(openingBalance),
        closingBalance: parseOptionalMoney(closingBalance),
      });
      setPastedText('');
      onSynced(res, accountName.trim() || 'Pasted Statement');
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <View style={styles.stack}>
      <Card
        title="Upload OFX, QFX, CSV, FDX, or PDF Statement"
        subtitle="Penny-exact accounting truth that reconciles pending alerts and never expires">
        <ThemedText type="small" themeColor="textSecondary">
          OFX/QFX, CSV, and FDX files are parsed locally offline with deterministic <ThemedText type="code">FITID</ThemedText>{' '}
          deduplication (re-uploading overlapping date ranges never creates duplicates).
          {features.data?.cloudAI
            ? ' PDF statements extract balances, transactions, holdings, and loan APRs.'
            : ' Configure an AI key in Settings if you also want PDF statement extraction.'}
        </ThemedText>

        <View style={formStyles.chips}>
          {ACCOUNT_TYPES.map((t) => (
            <Chip
              key={t.value}
              label={t.label}
              selected={accountType === t.value}
              onPress={() => setAccountType(t.value)}
            />
          ))}
        </View>

        <Row>
          <Field label="Institution (optional for OFX/QFX)" flex>
            <Input value={institutionName} onChangeText={setInstitutionName} placeholder="e.g. Chase, Fidelity, Vanguard" />
          </Field>
          <Field label="Account label (optional)" flex>
            <Input value={accountName} onChangeText={setAccountName} placeholder="e.g. Sapphire Reserve" />
          </Field>
          <Field label="Last 4 digits (optional)">
            <Input value={accountMask} onChangeText={setAccountMask} maxLength={4} placeholder="9012" />
          </Field>
        </Row>

        <Row>
          <Field label="Statement opening balance (optional penny check)" flex>
            <Input value={openingBalance} onChangeText={setOpeningBalance} placeholder="e.g. 4250.00" />
          </Field>
          <Field label="Statement closing balance (optional)" flex>
            <Input value={closingBalance} onChangeText={setClosingBalance} placeholder="e.g. 5120.45" />
          </Field>
        </Row>

        <View style={formStyles.buttons}>
          <Button
            label="Choose statement file (.qfx, .ofx, .csv, .fdx, .pdf)"
            loading={importText.isPending || importPdf.isPending}
            onPress={() => void pickAndImportFile()}
          />
        </View>

        <Field label="Or paste raw CSV / OFX / FDX text directly">
          <Input
            value={pastedText}
            onChangeText={setPastedText}
            multiline
            style={styles.pasteBox}
            placeholder={'Date,Description,Amount\n2026-12-01,TRADER JOES,-54.20'}
          />
        </Field>
        {pastedText.trim().length > 10 && (
          <View style={formStyles.buttons}>
            <Button
              label="Import pasted statement"
              variant="secondary"
              loading={importText.isPending}
              onPress={() => void importPasted()}
            />
          </View>
        )}

        {error && <ThemedText type="small" themeColor="negative">{error}</ThemedText>}
      </Card>

      {access?.dropzoneDir ? (
        <Card
          title="Watched Statement Dropzone Folder"
          subtitle="Drop downloaded bank files here from Finder, Explorer, or iOS Share Sheet">
          <ThemedText type="small" themeColor="textSecondary">
            Meld watches this local folder automatically while running, ingests any <ThemedText type="code">.qfx</ThemedText>,{' '}
            <ThemedText type="code">.ofx</ThemedText>, <ThemedText type="code">.csv</ThemedText>,{' '}
            <ThemedText type="code">.fdx</ThemedText>, or <ThemedText type="code">.pdf</ThemedText> file within seconds,
            and moves it into <ThemedText type="code">processed/</ThemedText>:
          </ThemedText>
          <View style={[styles.pathBox, { borderColor: theme.border, backgroundColor: theme.background }]}>
            <ThemedText type="code" selectable>
              {access.dropzoneDir}
            </ThemedText>
          </View>
        </Card>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { gap: Spacing.three },
  pasteBox: { minHeight: 96, textAlignVertical: 'top' },
  pathBox: {
    padding: Spacing.three,
    borderWidth: 1,
    borderRadius: Spacing.two + 2,
  },
});
