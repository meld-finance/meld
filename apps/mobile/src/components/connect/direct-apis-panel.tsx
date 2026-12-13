import type { DirectSyncResult } from '@meld/shared';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { Button } from '@/components/button';
import { Card } from '@/components/card';
import { Chip } from '@/components/chip';
import { Field, Input, Row, formStyles } from '@/components/form-fields';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import {
  useConnectRecipes,
  useCreateDirectOfx,
  useCreateIbkrFlex,
  useCreateSchwab,
  useCreateSimpleFin,
} from '@/lib/queries';

type DirectMethod = 'ibkr' | 'schwab' | 'ofx' | 'simplefin';

export function DirectApisPanel({
  onSynced,
}: {
  onSynced: (res: DirectSyncResult, label: string) => void;
}) {
  const [method, setMethod] = useState<DirectMethod>('ibkr');
  const [error, setError] = useState<string | null>(null);

  const presets = useConnectRecipes().data?.directOfxPresets ?? [];
  const createIbkr = useCreateIbkrFlex();
  const createSchwab = useCreateSchwab();
  const createOfx = useCreateDirectOfx();
  const createSimpleFin = useCreateSimpleFin();

  // IBKR state
  const [ibkrToken, setIbkrToken] = useState('');
  const [ibkrQueryId, setIbkrQueryId] = useState('');

  // Schwab state
  const [schwabKey, setSchwabKey] = useState('');
  const [schwabSecret, setSchwabSecret] = useState('');
  const [schwabRefreshToken, setSchwabRefreshToken] = useState('');

  // Direct OFX state
  const [ofxInst, setOfxInst] = useState('');
  const [ofxUrl, setOfxUrl] = useState('');
  const [ofxOrg, setOfxOrg] = useState('');
  const [ofxFid, setOfxFid] = useState('');
  const [ofxBrokerId, setOfxBrokerId] = useState('');
  const [ofxKind, setOfxKind] = useState<'checking' | 'savings' | 'credit' | 'investment'>('investment');
  const [ofxAccountId, setOfxAccountId] = useState('');
  const [ofxRoutingId, setOfxRoutingId] = useState('');
  const [ofxUser, setOfxUser] = useState('');
  const [ofxPass, setOfxPass] = useState('');

  // SimpleFIN state
  const [sfinToken, setSfinToken] = useState('');

  function applyOfxPreset(presetId: string) {
    const p = presets.find((x) => x.id === presetId);
    if (!p) return;
    setOfxInst(p.name.replace(/\s*\(Direct OFX\)$/, ''));
    setOfxUrl(p.url);
    setOfxOrg(p.org);
    setOfxFid(p.fid);
    setOfxBrokerId(p.brokerId ?? '');
    setOfxKind(p.kind === 'investment' ? 'investment' : p.kind === 'credit' ? 'credit' : 'checking');
  }

  async function submitIbkr() {
    setError(null);
    try {
      const res = await createIbkr.mutateAsync({ token: ibkrToken.trim(), queryId: ibkrQueryId.trim() });
      setIbkrToken('');
      setIbkrQueryId('');
      onSynced(res, 'Interactive Brokers');
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function submitSchwab() {
    setError(null);
    try {
      const res = await createSchwab.mutateAsync({
        appKey: schwabKey.trim(),
        appSecret: schwabSecret.trim(),
        refreshToken: schwabRefreshToken.trim(),
      });
      setSchwabSecret('');
      setSchwabRefreshToken('');
      onSynced(res, 'Charles Schwab');
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function submitOfx() {
    setError(null);
    try {
      const res = await createOfx.mutateAsync({
        institutionName: ofxInst.trim(),
        url: ofxUrl.trim(),
        org: ofxOrg.trim(),
        fid: ofxFid.trim(),
        brokerId: ofxBrokerId.trim() || undefined,
        accountKind: ofxKind,
        accountId: ofxAccountId.trim(),
        routingId: ofxRoutingId.trim() || undefined,
        username: ofxUser.trim(),
        password: ofxPass,
      });
      setOfxPass('');
      onSynced(res, ofxInst.trim());
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function submitSimpleFin() {
    setError(null);
    try {
      const res = await createSimpleFin.mutateAsync({ tokenOrAccessUrl: sfinToken.trim() });
      setSfinToken('');
      onSynced(res, 'SimpleFIN Bridge');
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <View style={styles.stack}>
      <View style={formStyles.chips}>
        <Chip label="Interactive Brokers (Flex)" selected={method === 'ibkr'} onPress={() => setMethod('ibkr')} />
        <Chip label="Charles Schwab API" selected={method === 'schwab'} onPress={() => setMethod('schwab')} />
        <Chip label="Direct OFX (Fidelity / Vanguard / CUs)" selected={method === 'ofx'} onPress={() => setMethod('ofx')} />
        <Chip label="SimpleFIN Bridge" selected={method === 'simplefin'} onPress={() => setMethod('simplefin')} />
      </View>

      {method === 'ibkr' && (
        <Card
          title="Interactive Brokers (Official Flex Web Service)"
          subtitle="24/7 unattended sync of positions, exact cost basis, cash sweeps, trades & dividends">
          <ThemedText type="small" themeColor="textSecondary">
            In IBKR Account Management, open <ThemedText type="smallBold">Performance &amp; Reports → Flex Queries</ThemedText>,
            create an Activity Flex Query (XML format) with Account Info, Open Positions, Trades, and Cash Transactions,
            and copy your <ThemedText type="smallBold">Flex Web Service Token</ThemedText> and <ThemedText type="smallBold">Query ID</ThemedText>.
          </ThemedText>
          <Row>
            <Field label="Flex Web Service Token" flex>
              <Input
                value={ibkrToken}
                onChangeText={setIbkrToken}
                secureTextEntry
                autoCapitalize="none"
                autoCorrect={false}
                placeholder="Paste Flex token"
              />
            </Field>
            <Field label="Flex Query ID" flex>
              <Input
                value={ibkrQueryId}
                onChangeText={setIbkrQueryId}
                autoCapitalize="none"
                autoCorrect={false}
                placeholder="e.g. 981234"
              />
            </Field>
          </Row>
          <View style={formStyles.buttons}>
            <Button
              label="Connect Interactive Brokers"
              loading={createIbkr.isPending}
              disabled={!ibkrToken.trim() || !ibkrQueryId.trim()}
              onPress={() => void submitIbkr()}
            />
          </View>
        </Card>
      )}

      {method === 'schwab' && (
        <Card
          title="Charles Schwab (Individual Developer API)"
          subtitle="First-party OAuth2 sync via developer.schwab.com — no third-party aggregator">
          <ThemedText type="small" themeColor="textSecondary">
            Register a free personal Trader API app at <ThemedText type="code">developer.schwab.com</ThemedText>, then enter
            your App Key, App Secret, and OAuth Refresh Token. Meld encrypts them locally with AES-256-GCM and refreshes
            tokens automatically every 6 hours.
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
              value={schwabRefreshToken}
              onChangeText={setSchwabRefreshToken}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
            />
          </Field>
          <View style={formStyles.buttons}>
            <Button
              label="Connect Charles Schwab"
              loading={createSchwab.isPending}
              disabled={!schwabKey.trim() || !schwabSecret.trim() || !schwabRefreshToken.trim()}
              onPress={() => void submitSchwab()}
            />
          </View>
        </Card>
      )}

      {method === 'ofx' && (
        <Card
          title="Direct OFX 1.x / 2.x Connect"
          subtitle="Direct HTTPS OFX protocol for brokerages, credit cards, and credit unions">
          {presets.length > 0 && (
            <View style={formStyles.chips}>
              {presets.map((p) => (
                <Chip key={p.id} label={p.name} selected={ofxUrl === p.url} onPress={() => applyOfxPreset(p.id)} />
              ))}
            </View>
          )}
          <View style={formStyles.chips}>
            {(['checking', 'savings', 'credit', 'investment'] as const).map((k) => (
              <Chip key={k} label={k} selected={ofxKind === k} onPress={() => setOfxKind(k)} />
            ))}
          </View>
          <Row>
            <Field label="Institution name" flex>
              <Input value={ofxInst} onChangeText={setOfxInst} placeholder="e.g. Fidelity" />
            </Field>
            <Field label="OFX Server URL" flex>
              <Input value={ofxUrl} onChangeText={setOfxUrl} autoCapitalize="none" autoCorrect={false} placeholder="https://ofx.institution.com" />
            </Field>
          </Row>
          <Row>
            <Field label="OFX ORG" flex>
              <Input value={ofxOrg} onChangeText={setOfxOrg} autoCapitalize="none" placeholder="fidelity.com" />
            </Field>
            <Field label="OFX FID" flex>
              <Input value={ofxFid} onChangeText={setOfxFid} autoCapitalize="none" placeholder="7776" />
            </Field>
            {ofxKind === 'investment' ? (
              <Field label="Broker ID" flex>
                <Input value={ofxBrokerId} onChangeText={setOfxBrokerId} autoCapitalize="none" placeholder="fidelity.com" />
              </Field>
            ) : ofxKind !== 'credit' ? (
              <Field label="Routing number" flex>
                <Input value={ofxRoutingId} onChangeText={setOfxRoutingId} placeholder="021000021" />
              </Field>
            ) : null}
          </Row>
          <Row>
            <Field label="Account number" flex>
              <Input value={ofxAccountId} onChangeText={setOfxAccountId} autoCapitalize="none" />
            </Field>
            <Field label="Username" flex>
              <Input value={ofxUser} onChangeText={setOfxUser} autoCapitalize="none" autoCorrect={false} />
            </Field>
            <Field label="Password / App Password" flex>
              <Input value={ofxPass} onChangeText={setOfxPass} secureTextEntry />
            </Field>
          </Row>
          <View style={formStyles.buttons}>
            <Button
              label="Connect Direct OFX"
              loading={createOfx.isPending}
              disabled={!ofxInst.trim() || !ofxUrl.trim() || !ofxAccountId.trim() || !ofxUser.trim() || !ofxPass}
              onPress={() => void submitOfx()}
            />
          </View>
        </Card>
      )}

      {method === 'simplefin' && (
        <Card
          title="SimpleFIN Bridge"
          subtitle="Optional lightweight open-protocol bridge ($15/yr) compatible with Actual & Firefly III">
          <ThemedText type="small" themeColor="textSecondary">
            Paste a one-time SimpleFIN Setup Token (Meld claims it and encrypts the resulting Access URL locally) or an
            existing Access URL.
          </ThemedText>
          <Field label="SimpleFIN Setup Token or Access URL">
            <Input
              value={sfinToken}
              onChangeText={setSfinToken}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              placeholder="Paste base64 setup token or https://... access URL"
            />
          </Field>
          <View style={formStyles.buttons}>
            <Button
              label="Connect SimpleFIN"
              loading={createSimpleFin.isPending}
              disabled={!sfinToken.trim()}
              onPress={() => void submitSimpleFin()}
            />
          </View>
        </Card>
      )}

      {error && <ThemedText type="small" themeColor="negative">{error}</ThemedText>}
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { gap: Spacing.three },
});
