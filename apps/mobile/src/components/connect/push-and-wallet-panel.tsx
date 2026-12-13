import type { ConnectAccessSettings, DirectSyncResult } from '@meld/shared';
import { useState } from 'react';
import { Platform, StyleSheet, View } from 'react-native';

import { Button } from '@/components/button';
import { Card } from '@/components/card';
import { Field, Input, Row, formStyles } from '@/components/form-fields';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import {
  buildApplePayShortcutSpec,
  buildEmailAlertWebhookSpec,
  isNativeFinanceKitAvailable,
} from '@/lib/financekit';
import {
  useRevealOrRotateConnectToken,
  useSendApplePayAlert,
  useSendEmailAlert,
  useSyncFinanceKit,
} from '@/lib/queries';

export function PushAndWalletPanel({
  access,
  onSynced,
}: {
  access: ConnectAccessSettings | undefined;
  onSynced: (res: DirectSyncResult, label: string) => void;
}) {
  const theme = useTheme();
  const tokenAction = useRevealOrRotateConnectToken();
  const sendApplePay = useSendApplePayAlert();
  const sendEmail = useSendEmailAlert();
  const syncFk = useSyncFinanceKit();

  const [webhookToken, setWebhookToken] = useState<string | null>(null);
  const [cardOrAccount, setCardOrAccount] = useState('');
  const [merchant, setMerchant] = useState('');
  const [amount, setAmount] = useState('');

  const [emailSubject, setEmailSubject] = useState('');
  const [emailBody, setEmailBody] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const activeToken = webhookToken ?? '<REVEAL_TOKEN_BELOW>';
  const applePaySpec = buildApplePayShortcutSpec(activeToken);
  const emailSpec = buildEmailAlertWebhookSpec(activeToken);
  const fkNative = isNativeFinanceKitAvailable();

  async function revealWebhookToken(rotate = false) {
    setError(null);
    try {
      const res = await tokenAction.mutateAsync({ kind: 'webhook', rotate });
      setWebhookToken(res.token);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function testApplePay() {
    setError(null);
    setNotice(null);
    try {
      const res = await sendApplePay.mutateAsync({
        cardOrAccount: cardOrAccount.trim() || 'Chase Sapphire ••9012',
        merchant: merchant.trim(),
        amount: amount.trim(),
      });
      setMerchant('');
      setAmount('');
      onSynced(res, 'Apple Pay Tap');
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function ingestEmailAlert() {
    setError(null);
    setNotice(null);
    try {
      const res = await sendEmail.mutateAsync({
        subject: emailSubject.trim() || 'Transaction Alert',
        bodyText: emailBody.trim(),
      });
      if ('skipped' in res) {
        setNotice('No transaction amount or balance summary was detected in that email text.');
        return;
      }
      setEmailSubject('');
      setEmailBody('');
      onSynced(res, 'Bank Email Alert');
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function runFinanceKit() {
    setError(null);
    try {
      const results = await syncFk.mutateAsync(730);
      if (results[0]) onSynced(results[0], 'Apple FinanceKit');
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <View style={styles.stack}>
      <Card
        title="Scoped Push & Tailscale Webhook Token"
        subtitle="Shared by iOS Apple Pay Shortcuts, Bank Alert Email forwarders, and FinanceKit push">
        <ThemedText type="small" themeColor="textSecondary">
          This encrypted token grants append-only ingestion access without exposing your Meld login passphrase. Pair your
          phone over Tailscale so your iPhone can push transactions to Meld from anywhere.
        </ThemedText>
        <View style={[styles.codeBox, { borderColor: theme.border, backgroundColor: theme.background }]}>
          <ThemedText type="code" selectable numberOfLines={1} style={styles.flexText}>
            {webhookToken ?? access?.webhookTokenMasked ?? '••••••••'}
          </ThemedText>
          <View style={formStyles.buttons}>
            <Button
              label={webhookToken ? 'Refresh' : 'Reveal token'}
              size="small"
              variant="secondary"
              loading={tokenAction.isPending}
              onPress={() => void revealWebhookToken(false)}
            />
            <Button
              label="Rotate"
              size="small"
              variant="secondary"
              loading={tokenAction.isPending}
              onPress={() => void revealWebhookToken(true)}
            />
          </View>
        </View>
      </Card>

      <Card
        title="Instant Apple Pay Taps (iOS Shortcuts → Tailscale)"
        subtitle="Receive pending swipes in under 2 seconds — days before Plaid posts them">
        <ThemedText type="small" themeColor="textSecondary">
          In the iPhone <ThemedText type="smallBold">Shortcuts</ThemedText> app: <ThemedText type="smallBold">Automation → + → Transaction</ThemedText> (choose
          all Wallet cards, <ThemedText type="smallBold">Run Immediately</ThemedText>) → add <ThemedText type="smallBold">Get Contents of URL</ThemedText> (<ThemedText type="code">POST</ThemedText>):
        </ThemedText>
        <View style={[styles.codeBlock, { borderColor: theme.border, backgroundColor: theme.background }]}>
          <ThemedText type="code" selectable>
            {`URL: ${applePaySpec.endpoint}\nAuthorization: Bearer ${activeToken}\nJSON Body:\n${applePaySpec.sampleBody}`}
          </ThemedText>
        </View>
        <ThemedText type="small" themeColor="textSecondary">
          When your monthly statement or Vault/QFX sync arrives later, Meld automatically merges the posted transaction
          (even with restaurant tips added!) into this pending tap and keeps your category and notes.
        </ThemedText>

        <Row>
          <Field label="Card label (e.g. Sapphire ••9012)" flex>
            <Input value={cardOrAccount} onChangeText={setCardOrAccount} placeholder="Chase Sapphire ••9012" />
          </Field>
          <Field label="Merchant" flex>
            <Input value={merchant} onChangeText={setMerchant} placeholder="Tartine Bakery" />
          </Field>
          <Field label="Amount ($)">
            <Input value={amount} onChangeText={setAmount} placeholder="18.50" />
          </Field>
        </Row>
        <View style={formStyles.buttons}>
          <Button
            label="Record / test instant swipe"
            variant="secondary"
            loading={sendApplePay.isPending}
            disabled={!merchant.trim() || !amount.trim()}
            onPress={() => void testApplePay()}
          />
        </View>
      </Card>

      <Card
        title="Real-Time Bank Alert Emails (Zero Bank Logins)"
        subtitle="Turn on your bank’s purchase & deposit email alerts — never disconnects or asks for 2FA">
        <ThemedText type="small" themeColor="textSecondary">
          Forward transaction alert emails from Chase, Amex, Capital One, Citi, BofA, Wells Fargo, Discover, Schwab, or
          Fidelity to <ThemedText type="code">{emailSpec.endpoint}</ThemedText>, or paste an alert email below to ingest it now:
        </ThemedText>
        <Field label="Alert email subject">
          <Input
            value={emailSubject}
            onChangeText={setEmailSubject}
            placeholder="Your $42.18 transaction with TRADER JOES"
          />
        </Field>
        <Field label="Alert email body">
          <Input
            value={emailBody}
            onChangeText={setEmailBody}
            multiline
            style={styles.bodyBox}
            placeholder="A charge of $42.18 at TRADER JOES on card ending in 4821 was authorized on 12/12/2026."
          />
        </Field>
        <View style={formStyles.buttons}>
          <Button
            label="Ingest alert email"
            variant="secondary"
            loading={sendEmail.isPending}
            disabled={!emailBody.trim()}
            onPress={() => void ingestEmailAlert()}
          />
        </View>
      </Card>

      <Card
        title="Apple FinanceKit (Apple Card, Apple Cash & Apple Savings)"
        subtitle="100% on-device Wallet sync over Tailscale">
        <ThemedText type="small" themeColor="textSecondary">
          {fkNative
            ? 'Read Apple Card, Apple Cash, and Apple Savings directly from iOS FinanceKit on this iPhone and sync them to Meld.'
            : Platform.OS === 'ios'
              ? 'Running in mobile Safari/PWA. Install the native iOS companion build with FinanceKit entitlement for 1-tap background sync, or export OFX/CSV from Wallet → Apple Card → Statements → Export Transactions.'
              : 'On your iPhone, Apple FinanceKit reads Apple Card, Apple Cash, and Apple Savings directly on-device and pushes to Meld over Tailscale. You can also sign in to card.apple.com in Meld Vault or drop exported OFX/CSV statements.'}
        </ThemedText>
        {fkNative && (
          <View style={formStyles.buttons}>
            <Button label="Sync Apple Wallet (FinanceKit)" loading={syncFk.isPending} onPress={() => void runFinanceKit()} />
          </View>
        )}
      </Card>

      {notice && <ThemedText type="small" themeColor="textSecondary">{notice}</ThemedText>}
      {error && <ThemedText type="small" themeColor="negative">{error}</ThemedText>}
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { gap: Spacing.three },
  codeBox: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
    padding: Spacing.three,
    borderWidth: 1,
    borderRadius: Spacing.two + 2,
  },
  codeBlock: {
    padding: Spacing.three,
    borderWidth: 1,
    borderRadius: Spacing.two + 2,
  },
  flexText: { flex: 1, minWidth: 180 },
  bodyBox: { minHeight: 76, textAlignVertical: 'top' },
});
