import { accountDisplayName, fromAccountRef, type DetectedEquityVest, type EquityGrant, type EquityTimelineBucket, type EquityVest } from '@meld/shared';
import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';

import { Button } from '@/components/button';
import { Card } from '@/components/card';
import { Chip } from '@/components/chip';
import { Segmented } from '@/components/cashflow/segmented';
import { niceMax } from '@/components/charts/scale';
import { StackedColumnChart } from '@/components/charts/stacked-columns';
import { Input, parseAmount } from '@/components/form-fields';
import { Icon } from '@/components/icon';
import { InsightCallout, StatTile, TabHeading, TileRow } from '@/components/investments/common';
import { ThemedText } from '@/components/themed-text';
import { Tooltip } from '@/components/tooltip';
import { Spacing } from '@/constants/theme';
import { useAccents } from '@/hooks/use-accents';
import { useTheme } from '@/hooks/use-theme';
import { useVizColors } from '@/hooks/use-viz-colors';
import { formatCompactCurrency, formatCurrency, formatDate, formatWholeCurrency } from '@/lib/format';
import { useConfirmDetectedVest, useConfirmEquityVest, useDismissDetectedVest, useEquity } from '@/lib/queries';

type TimelineMode = 'quarterly' | 'yearly';
type ValueMode = 'gross' | 'net';

const PLOT_HEIGHT = 220;
const BAR_MAX = 40;

function formatShares(shares: number): string {
  return Number.isInteger(shares) ? shares.toLocaleString('en-US') : shares.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

export function EquityTab() {
  const equity = useEquity();
  const data = equity.data;

  const heading = (
    <TabHeading
      title="Your equity"
      subtitle="Restricted stock units (RSUs) and vesting schedules. Unvested RSUs stay out of net worth until shares vest."
      actions={<Button label="Add grant" size="small" onPress={() => router.push('/equity/new')} />}
    />
  );

  if (equity.isPending) {
    return (
      <>
        {heading}
        <ThemedText themeColor="textSecondary">Loading…</ThemedText>
      </>
    );
  }

  if (equity.isError) {
    return (
      <>
        {heading}
        <ThemedText themeColor="negative">Couldn’t load equity grants: {equity.error.message}</ThemedText>
      </>
    );
  }

  const detectedVests = data?.detectedVests ?? [];

  if (!data || data.grants.length === 0) {
    return (
      <>
        {heading}
        {detectedVests.length > 0 && <DetectedVestsCard items={detectedVests} grants={[]} />}
        <Card title="No RSU grants yet">
          <ThemedText type="small" themeColor="textSecondary">
            Track your unvested RSU grants and vesting calendar here without inflating today’s net worth. Meld prices public
            tickers automatically, estimates supplemental tax withholding gaps in Plan → Tax, and lets you include unvested
            employer stock in Concentration.
          </ThemedText>
          <View style={styles.emptyActions}>
            <Button label="Add RSU grant" size="small" onPress={() => router.push('/equity/new')} />
          </View>
        </Card>
      </>
    );
  }

  const pendingVests = data.grants.flatMap((g) => g.vests.filter((v) => v.needsConfirmation).map((v) => ({ grant: g, vest: v })));
  const activeGrants = data.grants.filter((g) => g.status !== 'forfeited');

  return (
    <>
      {heading}

      <TileRow>
        <StatTile
          label="Unvested value"
          value={data.totalUnvestedGross}
          caption={
            data.unpricedGrants > 0
              ? `Est. ${formatWholeCurrency(data.totalUnvestedNet)} net · ${data.unpricedGrants} unpriced`
              : `Est. ${formatWholeCurrency(data.totalUnvestedNet)} after withholding`
          }
          tip={{
            title: 'Unvested RSUs',
            body: 'Market value of scheduled unvested RSUs. Excluded from net worth until shares vest.',
          }}
        />
        <StatTile
          label="Vesting next 12 mo"
          value={data.next12MonthsGross}
          caption={`Est. ${formatWholeCurrency(data.next12MonthsNet)} net`}
        />
        <StatTile
          label="Next vest"
          value={
            data.nextVest
              ? data.nextVest.grossValue !== null
                ? data.nextVest.grossValue
                : `${formatShares(data.nextVest.shares)} sh`
              : '—'
          }
          caption={
            data.nextVest
              ? `${formatDate(data.nextVest.vestDate)} · ${data.nextVest.ticker ?? data.nextVest.employer} (${formatShares(data.nextVest.shares)} sh)`
              : 'No scheduled vests'
          }
        />
        <StatTile
          label="Vested this year"
          value={data.ytdVestedGross}
          caption={
            data.remainingThisYearGross > 0
              ? `+${formatWholeCurrency(data.remainingThisYearGross)} scheduled later this year`
              : 'Gross W-2 RSU income YTD'
          }
        />
      </TileRow>

      {pendingVests.length > 0 && <ConfirmVestsCard items={pendingVests} />}
      {detectedVests.length > 0 && <DetectedVestsCard items={detectedVests} grants={activeGrants} />}

      {(data.quarterlyTimeline.length > 0 || data.yearlyTimeline.length > 0) && (
        <VestingScheduleCard quarterly={data.quarterlyTimeline} yearly={data.yearlyTimeline} grants={activeGrants} />
      )}

      <GrantsCard grants={data.grants} />

      <InsightCallout
        title="Want to plan around your RSUs?"
        body="Ask Meld about supplemental tax withholding gaps, sell-on-vest diversification, or how your income drops at your vesting cliff."
        question="How should I plan for my upcoming RSU vests, tax withholding, and employer stock concentration?"
      />
    </>
  );
}

function ConfirmVestsCard({ items }: { items: { grant: EquityGrant; vest: EquityVest }[] }) {
  const theme = useTheme();
  const accents = useAccents();
  const accent = accents.orange;
  const matchAccent = accents.teal;
  const confirm = useConfirmEquityVest();
  const [drafts, setDrafts] = useState<Record<string, { price: string; tax: string }>>({});

  const getDraft = (v: EquityVest) => {
    const prefillPrice = v.suggestedMatch?.vestPrice ?? v.price;
    const prefillTax = v.suggestedMatch?.taxWithheld ?? v.estimatedWithholding;
    return {
      price: drafts[v.id]?.price ?? (prefillPrice !== null ? String(Math.round(prefillPrice * 100) / 100) : ''),
      tax: drafts[v.id]?.tax ?? (prefillTax !== null ? String(Math.round(prefillTax * 100) / 100) : ''),
    };
  };

  const setDraft = (id: string, patch: Partial<{ price: string; tax: string }>) => {
    setDrafts((prev) => ({ ...prev, [id]: { ...prev[id], ...patch } as { price: string; tax: string } }));
  };

  const submitVest = (v: EquityVest, status: 'vested' | 'forfeited') => {
    const d = getDraft(v);
    const price = status === 'vested' ? parseAmount(d.price) : null;
    const tax = status === 'vested' ? parseAmount(d.tax) : null;
    if (status === 'vested' && (price === undefined || tax === undefined)) return;
    confirm.mutate({
      vestId: v.id,
      input: {
        status,
        vestPrice: price && price > 0 ? price : null,
        sharesWithheld: status === 'vested' ? (v.suggestedMatch?.sharesWithheld ?? null) : null,
        taxWithheld: tax ?? null,
        matchedTxnId: status === 'vested' ? (v.suggestedMatch?.txnId ?? null) : null,
      },
    });
  };

  return (
    <Card
      title="Confirm recent vests"
      subtitle="These vest dates have passed. Confirm the vest-date price and tax withheld to keep Plan → Tax accurate."
      style={{ borderColor: accent.fg }}>
      {confirm.error && (
        <ThemedText type="small" themeColor="negative">
          {confirm.error.message}
        </ThemedText>
      )}
      {items.map(({ grant, vest }, idx) => {
        const d = getDraft(vest);
        const match = vest.suggestedMatch;
        const priceNum = parseAmount(d.price);
        const taxNum = parseAmount(d.tax);
        const invalid = priceNum === undefined || taxNum === undefined || (priceNum !== null && priceNum <= 0);
        return (
          <View
            key={vest.id}
            style={[styles.confirmRow, idx > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.border, paddingTop: Spacing.three }]}>
            <View style={styles.confirmMeta}>
              <ThemedText type="smallBold">
                {grant.employer} · {grant.name}
                {grant.ticker ? ` (${grant.ticker})` : ''}
              </ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                {formatDate(vest.vestDate)} · {formatShares(vest.shares)} shares
              </ThemedText>
              {match && (
                <View style={[styles.matchPill, { backgroundColor: matchAccent.bg }]}>
                  <ThemedText type="small" style={{ color: matchAccent.fg }}>
                    Matched {accountDisplayName(fromAccountRef(match))} · {match.reason}
                  </ThemedText>
                </View>
              )}
            </View>
            <View style={styles.confirmInputs}>
              <View style={styles.miniField}>
                <ThemedText type="small" themeColor="textSecondary">
                  Price / sh
                </ThemedText>
                <Input
                  value={d.price}
                  onChangeText={(price) => setDraft(vest.id, { price })}
                  placeholder="$"
                  keyboardType="decimal-pad"
                  inputMode="decimal"
                  style={styles.miniInput}
                />
              </View>
              <View style={styles.miniField}>
                <ThemedText type="small" themeColor="textSecondary">
                  Tax withheld
                </ThemedText>
                <Input
                  value={d.tax}
                  onChangeText={(tax) => setDraft(vest.id, { tax })}
                  placeholder="$"
                  keyboardType="decimal-pad"
                  inputMode="decimal"
                  style={styles.miniInput}
                />
              </View>
              <View style={styles.confirmButtons}>
                <Button
                  label="Confirm"
                  size="small"
                  disabled={invalid || confirm.isPending}
                  onPress={() => submitVest(vest, 'vested')}
                />
                <Button
                  label="Forfeit"
                  variant="secondary"
                  size="small"
                  disabled={confirm.isPending}
                  onPress={() => submitVest(vest, 'forfeited')}
                />
              </View>
            </View>
          </View>
        );
      })}
    </Card>
  );
}

type DetectedDraft = {
  shares: string;
  price: string;
  tax: string;
  employer: string;
  targetGrantId: string | null;
};

function DetectedVestsCard({ items, grants }: { items: DetectedEquityVest[]; grants: EquityGrant[] }) {
  const theme = useTheme();
  const accent = useAccents().blue;
  const confirmDetected = useConfirmDetectedVest();
  const dismissDetected = useDismissDetectedVest();
  const [drafts, setDrafts] = useState<Record<string, DetectedDraft>>({});

  const defaultEmployer = (d: DetectedEquityVest) => d.securityName?.trim() || d.ticker || 'Employer';

  const getDraft = (d: DetectedEquityVest): DetectedDraft => ({
    shares: drafts[d.key]?.shares ?? String(d.suggestedGrossShares),
    price: drafts[d.key]?.price ?? (d.price !== null ? String(Math.round(d.price * 100) / 100) : ''),
    tax: drafts[d.key]?.tax ?? (d.taxWithheld !== null ? String(Math.round(d.taxWithheld * 100) / 100) : ''),
    employer: drafts[d.key]?.employer ?? defaultEmployer(d),
    targetGrantId: drafts[d.key] !== undefined ? drafts[d.key]!.targetGrantId : d.suggestedGrantId,
  });

  const setDraft = (d: DetectedEquityVest, patch: Partial<DetectedDraft>) => {
    setDrafts((prev) => ({ ...prev, [d.key]: { ...getDraft(d), ...patch } }));
  };

  const busy = confirmDetected.isPending || dismissDetected.isPending;

  return (
    <Card
      title="Possible vests detected"
      subtitle="Spotted from synced brokerage activity and vested-share changes. Verify gross shares (before tax withholding) and record as RSU income, or dismiss if it wasn’t a vest."
      style={{ borderColor: accent.fg }}>
      {(confirmDetected.error || dismissDetected.error) && (
        <ThemedText type="small" themeColor="negative">
          {(confirmDetected.error ?? dismissDetected.error)!.message}
        </ThemedText>
      )}
      {items.map((item, idx) => {
        const draft = getDraft(item);
        const sharesNum = parseAmount(draft.shares);
        const priceNum = parseAmount(draft.price);
        const taxNum = parseAmount(draft.tax);
        const employerTrim = draft.employer.trim();
        const attaching = draft.targetGrantId !== null;
        const invalid =
          sharesNum === undefined ||
          sharesNum === null ||
          sharesNum <= 0 ||
          priceNum === undefined ||
          (priceNum !== null && priceNum <= 0) ||
          taxNum === undefined ||
          (!attaching && !employerTrim);

        const itemTicker = item.ticker?.trim().toUpperCase() || null;
        const matchingGrants = grants.filter((g) => {
          const grantTicker = g.ticker?.trim().toUpperCase() || null;
          if (itemTicker && grantTicker) return itemTicker === grantTicker;
          return g.linkedAccountId === item.accountId;
        });
        const acctLabel = accountDisplayName(fromAccountRef(item));

        const record = () => {
          if (invalid || sharesNum === null || sharesNum === undefined) return;
          confirmDetected.mutate({
            key: item.key,
            action: attaching ? 'attach_grant' : 'create_grant',
            grantId: attaching ? draft.targetGrantId : null,
            employer: attaching ? undefined : employerTrim,
            grantName: attaching ? undefined : `${item.date.slice(0, 4)} ${item.ticker ?? employerTrim} vest`,
            ticker: item.ticker,
            accountId: item.accountId,
            vestDate: item.date,
            shares: sharesNum,
            vestPrice: priceNum && priceNum > 0 ? priceNum : null,
            sharesWithheld: item.sharesWithheld,
            taxWithheld: taxNum ?? null,
            matchedTxnId: item.matchedTxnId,
          });
        };

        return (
          <View
            key={item.key}
            style={[
              styles.confirmRow,
              idx > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.border, paddingTop: Spacing.three },
            ]}>
            <View style={styles.confirmMeta}>
              <ThemedText type="smallBold">
                {item.ticker ? `${item.ticker}${item.securityName ? ` · ${item.securityName}` : ''}` : item.securityName ?? 'Stock delivery'}
              </ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                {formatDate(item.date)} · {formatShares(item.sharesDelivered)} sh delivered · {acctLabel}
              </ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                {item.reason}
              </ThemedText>
            </View>

            {matchingGrants.length > 0 && (
              <View style={styles.chipRow}>
                {matchingGrants.map((g) => (
                  <Chip
                    key={g.id}
                    label={`Add to ${g.employer} · ${g.name}`}
                    selected={draft.targetGrantId === g.id}
                    onPress={() => setDraft(item, { targetGrantId: g.id })}
                  />
                ))}
                <Chip
                  label="New grant"
                  selected={draft.targetGrantId === null}
                  onPress={() => setDraft(item, { targetGrantId: null })}
                />
              </View>
            )}

            <View style={styles.confirmInputs}>
              {!attaching && (
                <View style={styles.employerField}>
                  <ThemedText type="small" themeColor="textSecondary">
                    Employer
                  </ThemedText>
                  <Input
                    value={draft.employer}
                    onChangeText={(employer) => setDraft(item, { employer })}
                    placeholder="Employer"
                    style={styles.miniInput}
                  />
                </View>
              )}
              <View style={styles.miniField}>
                <ThemedText type="small" themeColor="textSecondary">
                  Gross shares
                </ThemedText>
                <Input
                  value={draft.shares}
                  onChangeText={(shares) => setDraft(item, { shares })}
                  placeholder="Shares"
                  keyboardType="decimal-pad"
                  inputMode="decimal"
                  style={styles.miniInput}
                />
              </View>
              <View style={styles.miniField}>
                <ThemedText type="small" themeColor="textSecondary">
                  Price / sh
                </ThemedText>
                <Input
                  value={draft.price}
                  onChangeText={(price) => setDraft(item, { price })}
                  placeholder="$"
                  keyboardType="decimal-pad"
                  inputMode="decimal"
                  style={styles.miniInput}
                />
              </View>
              <View style={styles.miniField}>
                <ThemedText type="small" themeColor="textSecondary">
                  Tax withheld
                </ThemedText>
                <Input
                  value={draft.tax}
                  onChangeText={(tax) => setDraft(item, { tax })}
                  placeholder="$"
                  keyboardType="decimal-pad"
                  inputMode="decimal"
                  style={styles.miniInput}
                />
              </View>
              <View style={styles.confirmButtons}>
                <Button label="Record vest" size="small" disabled={invalid || busy} onPress={record} />
                <Button
                  label="Not a vest"
                  variant="secondary"
                  size="small"
                  disabled={busy}
                  onPress={() => dismissDetected.mutate({ key: item.key, reason: 'not_a_vest' })}
                />
              </View>
            </View>
          </View>
        );
      })}
    </Card>
  );
}

function VestingScheduleCard({
  quarterly,
  yearly,
  grants,
}: {
  quarterly: EquityTimelineBucket[];
  yearly: EquityTimelineBucket[];
  grants: EquityGrant[];
}) {
  const viz = useVizColors();
  const [period, setPeriod] = useState<TimelineMode>('quarterly');
  const [valueMode, setValueMode] = useState<ValueMode>('gross');
  const [active, setActive] = useState<number | null>(null);

  const buckets = period === 'quarterly' ? quarterly : yearly;
  const colorMap = new Map(grants.map((g, i) => [g.id, viz.categorical[i % viz.categorical.length]!]));

  const amountOf = (b: { totalGross: number; totalNet: number }) => (valueMode === 'gross' ? b.totalGross : b.totalNet);
  const sliceAmount = (s: { gross: number; net: number }) => (valueMode === 'gross' ? s.gross : s.net);

  const scale = niceMax(Math.max(...buckets.map(amountOf), 0));
  const ticks = [scale, scale / 2, 0].map((t) => (t ? formatCompactCurrency(t) : '$0'));

  const defaultIdx = Math.max(0, buckets.findIndex((b) => amountOf(b) > 0));
  const safeIdx = active !== null && active < buckets.length ? active : defaultIdx;
  const shown = buckets[safeIdx];
  const labelStride = period === 'quarterly' && buckets.length > 8 ? Math.ceil(buckets.length / 6) : 1;

  return (
    <Card
      title="Vesting schedule"
      subtitle="Projected RSU value over time by grant. Empty bars highlight when grants finish vesting."
      action={
        <View style={styles.chartActions}>
          <Segmented
            size="small"
            value={period}
            onChange={(next) => {
              setPeriod(next);
              setActive(null);
            }}
            options={[
              { value: 'quarterly', label: 'Quarterly' },
              { value: 'yearly', label: 'Yearly' },
            ]}
          />
          <Segmented
            size="small"
            value={valueMode}
            onChange={setValueMode}
            options={[
              { value: 'gross', label: 'Gross' },
              { value: 'net', label: 'Est. net' },
            ]}
          />
        </View>
      }>
      {shown && (
        <ThemedText type="small" themeColor="textSecondary">
          {shown.label} · {formatWholeCurrency(amountOf(shown))} {valueMode === 'gross' ? 'gross' : 'est. net'} · {formatShares(shown.totalShares)} shares
        </ThemedText>
      )}

      <StackedColumnChart
        plotHeight={PLOT_HEIGHT}
        barMax={BAR_MAX}
        stackMaxWidth={BAR_MAX + Spacing.two * 2}
        stackPadHorizontal={Spacing.one}
        minSegmentHeight={2}
        ticks={ticks}
        active={active}
        onActiveChange={setActive}
        compactLabels
        columns={buckets.map((b, i) => {
          const visible = b.byGrant.filter((s) => sliceAmount(s) > 0);
          const showLabel = i % labelStride === 0 || i === buckets.length - 1;
          const [head, tail] = period === 'quarterly' ? b.label.split(' ') : [b.label, ''];
          return {
            key: b.key,
            denom: scale,
            segments: [...visible].reverse().map((s) => ({
              key: s.grantId,
              value: sliceAmount(s),
              color: colorMap.get(s.grantId) ?? viz.series1,
            })),
            labelTop: showLabel ? (head ?? '') : '',
            ...(tail ? { labelBottom: showLabel ? tail : '' } : {}),
            accessibilityLabel: `${b.label}: ${formatWholeCurrency(amountOf(b))}, ${formatShares(b.totalShares)} shares`,
          };
        })}
      />

      <View style={styles.legend}>
        {grants
          .filter((g) => g.unvestedShares > 0)
          .map((g) => {
            const slice = shown?.byGrant.find((s) => s.grantId === g.id);
            return (
              <View key={g.id} style={styles.legendItem}>
                <View style={[styles.swatch, { backgroundColor: colorMap.get(g.id) ?? viz.series1 }]} />
                <ThemedText type="small" themeColor="textSecondary">
                  {g.ticker ? `${g.ticker} · ` : ''}{g.name}
                </ThemedText>
                {slice && (
                  <ThemedText type="small" style={styles.numeric}>
                    {formatWholeCurrency(sliceAmount(slice))}
                  </ThemedText>
                )}
              </View>
            );
          })}
      </View>
    </Card>
  );
}

function GrantsCard({ grants }: { grants: EquityGrant[] }) {
  const theme = useTheme();
  const viz = useVizColors();
  const { width } = useWindowDimensions();
  const compact = width < 560;
  return (
    <Card title="Grants" subtitle="Tap a grant to edit its schedule, attach a grant PDF, or record vested tranches.">
      {grants.map((g, i) => {
        const vestedPct = g.totalShares > 0 ? Math.min(1, g.vestedShares / g.totalShares) : 0;
        const priceLabel =
          g.currentPrice !== null
            ? `${formatCurrency(g.currentPrice)}/sh · ${g.priceSource === 'market' ? 'Market' : 'Manual'}`
            : 'No share price';
        const linkedLabel = g.linkedAccountName
          ? accountDisplayName({
              name: g.linkedAccountName,
              officialName: g.linkedAccountOfficialName,
              institutionName: g.linkedAccountInstitutionName,
              mask: g.linkedAccountMask,
            })
          : null;
        const statusMeta = [
          g.grantNumberMask && `••${g.grantNumberMask}`,
          g.status === 'completed' ? 'Completed' : g.status === 'forfeited' ? 'Forfeited' : null,
          linkedLabel,
          priceLabel,
        ].filter(Boolean);
        const statusText = statusMeta.join(' · ');
        const headlineValue =
          g.status === 'forfeited'
            ? 'Forfeited'
            : g.status === 'completed'
              ? 'Vested'
              : g.unvestedGrossValue !== null
                ? formatWholeCurrency(g.unvestedGrossValue)
                : `${formatShares(g.unvestedShares)} sh`;
        const secondaryValue =
          g.status === 'active' && g.unvestedNetValue !== null
            ? `est. ${formatWholeCurrency(g.unvestedNetValue)} net`
            : g.nextVestDate
              ? `Next ${formatDate(g.nextVestDate)}`
              : `Granted ${formatDate(g.grantDate)}`;

        return (
          <Pressable
            key={g.id}
            onPress={() => router.push({ pathname: '/equity/[id]', params: { id: g.id } })}
            style={({ hovered, pressed }) => [
              compact ? styles.grantRowCompact : styles.grantRow,
              i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.border },
              hovered && { backgroundColor: theme.backgroundSelected },
              pressed && styles.pressed,
            ]}>
            {compact ? (
              <>
                <View style={styles.grantCompactTop}>
                  <View style={[styles.badge, { backgroundColor: theme.backgroundSelected }]}>
                    <ThemedText type="smallBold" themeColor="tint">
                      {(g.ticker ?? g.employer).slice(0, 4)}
                    </ThemedText>
                  </View>
                  <View style={styles.grantBody}>
                    <ThemedText type="smallBold" numberOfLines={1}>
                      {g.employer} · {g.name}
                    </ThemedText>
                    <Tooltip text={statusText}>
                      <ThemedText type="small" themeColor="textSecondary" numberOfLines={2}>
                        {statusText}
                      </ThemedText>
                    </Tooltip>
                  </View>
                  <Icon name="chevronRight" size={16} themeColor="textSecondary" />
                </View>
                <View style={styles.grantCompactBottom}>
                  <View style={styles.grantCompactValues}>
                    <ThemedText type="smallBold" style={styles.numeric}>
                      {headlineValue}
                    </ThemedText>
                    <ThemedText type="small" themeColor="textSecondary" style={styles.numeric}>
                      {secondaryValue}
                      {g.status === 'active' && g.nextVestDate ? ` · Next ${formatDate(g.nextVestDate)}` : ''}
                    </ThemedText>
                  </View>
                  <View style={styles.progressRow}>
                    <View style={[styles.progressTrack, { backgroundColor: viz.track }]}>
                      <View style={[styles.progressFill, { width: `${vestedPct * 100}%`, backgroundColor: viz.series1 }]} />
                    </View>
                    <ThemedText type="small" themeColor="textSecondary" style={styles.numeric}>
                      {formatShares(g.vestedShares)} / {formatShares(g.totalShares)} sh vested
                    </ThemedText>
                  </View>
                </View>
              </>
            ) : (
              <>
                <View style={[styles.badge, { backgroundColor: theme.backgroundSelected }]}>
                  <ThemedText type="smallBold" themeColor="tint">
                    {(g.ticker ?? g.employer).slice(0, 4)}
                  </ThemedText>
                </View>
                <View style={styles.grantBody}>
                  <ThemedText type="smallBold" numberOfLines={1}>
                    {g.employer} · {g.name}
                  </ThemedText>
                  <Tooltip text={statusText}>
                    <ThemedText type="small" themeColor="textSecondary" numberOfLines={2}>
                      {statusText}
                    </ThemedText>
                  </Tooltip>
                  <View style={styles.progressRow}>
                    <View style={[styles.progressTrack, { backgroundColor: viz.track }]}>
                      <View style={[styles.progressFill, { width: `${vestedPct * 100}%`, backgroundColor: viz.series1 }]} />
                    </View>
                    <ThemedText type="small" themeColor="textSecondary" style={styles.numeric}>
                      {formatShares(g.vestedShares)} / {formatShares(g.totalShares)} sh vested
                    </ThemedText>
                  </View>
                </View>
                <View style={styles.grantRight}>
                  <ThemedText type="smallBold" style={styles.numeric}>
                    {headlineValue}
                  </ThemedText>
                  <ThemedText type="small" themeColor="textSecondary" style={styles.numeric}>
                    {secondaryValue}
                  </ThemedText>
                  {g.status === 'active' && g.nextVestDate && (
                    <ThemedText type="small" themeColor="textSecondary" style={styles.numeric}>
                      Next {formatDate(g.nextVestDate)}
                    </ThemedText>
                  )}
                </View>
                <Icon name="chevronRight" size={16} themeColor="textSecondary" />
              </>
            )}
          </Pressable>
        );
      })}
    </Card>
  );
}

const styles = StyleSheet.create({
  emptyActions: { flexDirection: 'row', gap: Spacing.two },
  confirmRow: { gap: Spacing.two },
  confirmMeta: { gap: 2 },
  matchPill: {
    alignSelf: 'flex-start',
    paddingVertical: Spacing.half,
    paddingHorizontal: Spacing.two,
    borderRadius: Spacing.one + Spacing.half,
    marginTop: Spacing.half,
  },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  confirmInputs: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', gap: Spacing.two },
  employerField: { gap: Spacing.one, width: 168 },
  miniField: { gap: Spacing.one, width: 112 },
  miniInput: { paddingVertical: Spacing.one + Spacing.half, paddingHorizontal: Spacing.two },
  confirmButtons: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, marginLeft: 'auto' },
  chartActions: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two, maxWidth: '100%', flexShrink: 1 },
  legend: { flexDirection: 'row', flexWrap: 'wrap', columnGap: Spacing.three, rowGap: Spacing.one },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: Spacing.one },
  swatch: { width: 10, height: 10, borderRadius: 2 },
  numeric: { fontVariant: ['tabular-nums'] },
  grantRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    paddingVertical: Spacing.three,
    paddingHorizontal: Spacing.two,
    borderRadius: Spacing.two,
  },
  grantRowCompact: {
    gap: Spacing.two,
    paddingVertical: Spacing.three,
    paddingHorizontal: Spacing.one,
    borderRadius: Spacing.two,
  },
  grantCompactTop: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two + Spacing.half },
  grantCompactBottom: { gap: Spacing.one + Spacing.half, paddingLeft: 46 + Spacing.two + Spacing.half },
  grantCompactValues: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', gap: Spacing.two },
  badge: {
    minWidth: 46,
    height: 36,
    paddingHorizontal: Spacing.one + Spacing.half,
    borderRadius: Spacing.two,
    alignItems: 'center',
    justifyContent: 'center',
  },
  grantBody: { flex: 1, minWidth: 0, gap: Spacing.one },
  progressRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, marginTop: 2 },
  progressTrack: { flex: 1, maxWidth: 160, height: 6, borderRadius: 3, overflow: 'hidden' },
  progressFill: { height: '100%', borderRadius: 3 },
  grantRight: { alignItems: 'flex-end', gap: 2 },
  pressed: { opacity: 0.7 },
});
