import {
  accountTitle,
  estimatePayoff,
  formatAccountSubtype,
  formatInvestmentSubtype,
  isLiabilityType,
  needsAccountSubtypeReview,
  ownedBalance,
  type Account,
  type InvestmentSubtypeOverride,
  type LiabilityDetails,
} from '@meld/shared';
import { Link, router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';

import { getInvestmentSubtypeHint, SubtypePicker } from '@/components/accounts/subtype-picker';
import { Button } from '@/components/button';
import { Card } from '@/components/card';
import { HoldingsList } from '@/components/holdings-list';
import { Icon } from '@/components/icon';
import { Screen } from '@/components/screen';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useAccents } from '@/hooks/use-accents';
import { useTheme } from '@/hooks/use-theme';
import { formatCurrency, formatDate } from '@/lib/format';
import { useAccountDetail, useUpdateAccount } from '@/lib/queries';

const KIND_LABELS: Record<LiabilityDetails['kind'], string> = {
  credit: 'Credit card',
  mortgage: 'Mortgage',
  student: 'Student loan',
  loan: 'Loan',
  line_of_credit: 'Line of credit',
};

function formatDuration(months: number) {
  const years = Math.floor(months / 12);
  const rest = months % 12;
  return [years && `${years} yr`, rest && `${rest} mo`].filter(Boolean).join(' ') || '0 mo';
}

function payoffDate(months: number) {
  const d = new Date();
  d.setMonth(d.getMonth() + months);
  return d.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
}

export default function AccountDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const detail = useAccountDetail(id);
  const update = useUpdateAccount();
  const account = detail.data?.account;

  const back = (
    <Pressable onPress={() => (router.canGoBack() ? router.back() : router.replace('/accounts'))}>
      <ThemedText type="linkPrimary">‹ Accounts</ThemedText>
    </Pressable>
  );

  if (detail.isPending) {
    return (
      <Screen title="Account" actions={back}>
        <ThemedText themeColor="textSecondary">Loading…</ThemedText>
      </Screen>
    );
  }
  if (detail.isError || !account) {
    return (
      <Screen title="Account" actions={back}>
        <ThemedText themeColor="negative">Couldn’t load this account: {detail.error?.message}</ThemedText>
      </Screen>
    );
  }

  const { liability, holdings } = detail.data;
  const owed = isLiabilityType(account.type);
  const needsSubtypeReview = needsAccountSubtypeReview(account);
  const displayedSubtype =
    account.type === 'investment' ? formatInvestmentSubtype(account.subtype) : formatAccountSubtype(account.subtype);
  const subtypeCard =
    account.type === 'investment' && !account.hidden ? (
      <SubtypeCard key={`${account.subtypeOverride ?? ''}:${account.plaidSubtype ?? ''}`} account={account} />
    ) : null;

  return (
    <Screen title={accountTitle(account)} actions={back}>
      <Card>
        <ThemedText type="small" themeColor="textSecondary">
          {[account.institutionName, displayedSubtype, account.mask && `••${account.mask}`].filter(Boolean).join(' · ')}
        </ThemedText>
        <ThemedText type="title">{formatCurrency(account.currentBalance, account.currency)}</ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          {owed ? 'Balance owed' : 'Current balance'}
          {account.availableBalance !== null && !owed
            ? ` · ${formatCurrency(account.availableBalance, account.currency)} available`
            : ''}
          {account.creditLimit !== null ? ` · ${formatCurrency(account.creditLimit, account.currency)} limit` : ''}
        </ThemedText>
        {account.ownershipPercent !== null && (
          <ThemedText type="small" themeColor="textSecondary">
            Your {account.ownershipPercent}% share: {formatCurrency(ownedBalance(account), account.currency)}
          </ThemedText>
        )}
        {account.hidden && (
          <ThemedText type="small" themeColor="warning">
            Hidden: not counted in net worth, cash flow or budgets.
          </ThemedText>
        )}
      </Card>

      {needsSubtypeReview && subtypeCard}

      {liability && <LiabilityCard liability={liability} balance={account.currentBalance} />}

      {account.type === 'investment' && (
        <Card title="Holdings">
          <HoldingsList holdings={holdings} />
        </Card>
      )}

      {!needsSubtypeReview && subtypeCard}

      {!account.hidden && <OwnershipCard key={account.ownershipPercent ?? 100} account={account} />}

      {!account.hidden && !owed && (
        <Card title="On death" subtitle="Record who inherits this account (beneficiary, POD/TOD, joint owner or trust). Meld can’t detect this from your bank.">
          <Link href={{ pathname: '/estate/account/[id]', params: { id: account.id } }}>
            <ThemedText type="linkPrimary">Set up beneficiaries →</ThemedText>
          </Link>
        </Card>
      )}

      <Card>
        <View style={styles.actions}>
          <Button
            label={account.type === 'investment' ? 'View trades & activity →' : 'View transactions →'}
            size="small"
            onPress={() =>
              router.push(
                account.type === 'investment'
                  ? { pathname: '/accounts', params: { tab: 'investments', view: 'activity', accountId: account.id } }
                  : { pathname: '/spending', params: { tab: 'transactions', accountId: account.id } },
              )
            }
          />
          <Button
            label={account.hidden ? 'Show in totals' : 'Hide from totals'}
            variant="secondary"
            size="small"
            loading={update.isPending}
            onPress={() => update.mutate({ id: account.id, hidden: !account.hidden })}
          />
        </View>
        {update.isError && <ThemedText themeColor="negative">{update.error.message}</ThemedText>}
      </Card>
    </Screen>
  );
}

/** Overrides Plaid's reported investment subtype (401k, 403b, 457b, Roth, brokerage, etc.) without syncing overwrites. */
function SubtypeCard({ account }: { account: Account }) {
  const accent = useAccents().orange;
  const update = useUpdateAccount();
  const needsReview = needsAccountSubtypeReview(account);
  const [selected, setSelected] = useState(account.subtypeOverride ?? '');
  const next = (selected || null) as InvestmentSubtypeOverride | null;
  const changed = next !== account.subtypeOverride;
  const canSave = changed && !(needsReview && selected === '');
  const bankLabel = formatInvestmentSubtype(account.plaidSubtype) ?? 'Not reported';
  const defaultOptionLabel = needsReview ? 'Choose plan type…' : `Bank default (${bankLabel})`;
  const hint = getInvestmentSubtypeHint(selected || (!needsReview ? account.plaidSubtype : null));

  return (
    <Card title="Account type">
      {needsReview ? (
        <View style={[styles.reviewBox, { backgroundColor: accent.bg }]}>
          <Icon name="info" size={18} color={accent.fg} />
          <ThemedText type="small" style={[styles.grow, { color: accent.fg }]}>
            {account.plaidSubtype?.toLowerCase() === 'retirement'
              ? 'Plaid imported this as a generic “retirement” account. Pick the exact plan type (401(k), 403(b), 457(b), IRA, or Roth) so retirement taxes, RMDs, and tax limits are accurate.'
              : `Plaid didn’t report a specific plan type (${account.plaidSubtype ? `reported as “${account.plaidSubtype}”` : 'none reported'}). Detailed retirement treats it like a taxable brokerage until confirmed.`}
          </ThemedText>
        </View>
      ) : (
        <ThemedText type="small" themeColor="textSecondary">
          Controls tax buckets in Retirement, taxable dividend & gain tracking in Tax, and Estate checks. Saved choices stay
          put across Plaid syncs.
        </ThemedText>
      )}

      <View style={styles.subtypeControls}>
        <View style={styles.pickerWrap}>
          <SubtypePicker
            value={selected}
            onChange={setSelected}
            defaultOptionLabel={defaultOptionLabel}
            accessibilityLabel="Account type"
          />
        </View>
        <Button
          label="Save"
          size="small"
          disabled={!canSave}
          loading={update.isPending}
          onPress={() => canSave && update.mutate({ id: account.id, subtypeOverride: next })}
        />
      </View>

      {hint && (
        <ThemedText type="small" themeColor="textSecondary">
          {hint}
        </ThemedText>
      )}

      {account.subtypeOverride !== null && (
        <View style={styles.subtypeMeta}>
          <ThemedText type="small" themeColor="textSecondary" style={styles.grow}>
            Reported by bank: {bankLabel}
          </ThemedText>
          <Button
            label="Reset to bank default"
            variant="secondary"
            size="small"
            loading={update.isPending}
            onPress={() => {
              setSelected('');
              update.mutate({ id: account.id, subtypeOverride: null });
            }}
          />
        </View>
      )}

      {update.isError && <ThemedText themeColor="negative">{update.error.message}</ThemedText>}
    </Card>
  );
}

/** Your share of a jointly held account; scales its balance and transactions in every total. */
function OwnershipCard({ account }: { account: Account }) {
  const theme = useTheme();
  const update = useUpdateAccount();
  const [share, setShare] = useState(String(account.ownershipPercent ?? 100));
  const percent = Number(share.replace(/[%\s]/g, ''));
  const valid = share.trim() !== '' && Number.isFinite(percent) && percent > 0 && percent <= 100;
  const next = percent === 100 ? null : percent;
  const changed = valid && next !== account.ownershipPercent;

  const save = () => changed && update.mutate({ id: account.id, ownershipPercent: next });

  return (
    <Card title="Ownership">
      <ThemedText type="small" themeColor="textSecondary">
        For a joint account, enter your share. Net worth, cash flow, spending and budgets count only that part of the
        balance and transactions.
      </ThemedText>
      <View style={styles.actions}>
        <TextInput
          style={[styles.input, { color: theme.text, backgroundColor: theme.background }]}
          value={share}
          onChangeText={setShare}
          keyboardType="decimal-pad"
          inputMode="decimal"
          onSubmitEditing={save}
          accessibilityLabel="Your ownership percent"
        />
        <ThemedText type="small" themeColor="textSecondary" style={styles.grow}>
          %
        </ThemedText>
        <Button label="Save" size="small" disabled={!changed} loading={update.isPending} onPress={save} />
      </View>
      {!valid && (
        <ThemedText type="small" themeColor="negative">
          Ownership must be between 0 and 100%.
        </ThemedText>
      )}
      {update.isError && <ThemedText themeColor="negative">{update.error.message}</ThemedText>}
    </Card>
  );
}

function LiabilityCard({ liability: l, balance }: { liability: LiabilityDetails; balance: number | null }) {
  const payoff = estimatePayoff(balance, l.interestRatePct, l.minimumPayment);
  const rows: [string, string | null][] = [
    ['Interest rate', l.interestRatePct !== null ? `${l.interestRatePct}% APR` : null],
    [l.kind === 'credit' ? 'Minimum payment' : 'Monthly payment', l.minimumPayment !== null ? formatCurrency(l.minimumPayment) : null],
    ['Next payment due', l.nextPaymentDueDate ? formatDate(l.nextPaymentDueDate) : null],
    ['Original amount', l.originationPrincipal !== null ? formatCurrency(l.originationPrincipal) : null],
    ['Opened', l.originationDate ? formatDate(l.originationDate) : null],
    ['Scheduled payoff', l.maturityDate ? formatDate(l.maturityDate) : null],
    ['Escrow balance', l.escrowBalance !== null ? formatCurrency(l.escrowBalance) : null],
  ];

  return (
    <Card title={KIND_LABELS[l.kind]}>
      {rows
        .filter(([, v]) => v !== null)
        .map(([label, value]) => (
          <View key={label} style={styles.row}>
            <ThemedText type="small" themeColor="textSecondary">
              {label}
            </ThemedText>
            <ThemedText type="small">{value}</ThemedText>
          </View>
        ))}
      {balance && balance > 0 && l.minimumPayment ? (
        <View style={styles.estimate}>
          <ThemedText type="smallBold">Payoff estimate</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            {payoff
              ? `Paying ${formatCurrency(l.minimumPayment)} a month pays this off in about ${formatDuration(payoff.months)} (${payoffDate(payoff.months)}), with roughly ${formatCurrency(payoff.totalInterest)} in interest.`
              : `${formatCurrency(l.minimumPayment)} a month doesn’t cover the interest, so the balance won’t go down at this payment.`}
            {l.kind === 'mortgage' ? ' The payment likely includes escrow, so the real payoff is a bit later.' : ''}
          </ThemedText>
        </View>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', justifyContent: 'space-between', gap: Spacing.three },
  estimate: { gap: Spacing.one, marginTop: Spacing.two },
  actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: Spacing.three },
  subtypeControls: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Spacing.two },
  pickerWrap: { flex: 1, minWidth: 200 },
  subtypeMeta: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: Spacing.two },
  reviewBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.two + Spacing.half,
    padding: Spacing.three,
    borderRadius: Spacing.two,
  },
  input: { width: 80, borderRadius: Spacing.two, paddingHorizontal: Spacing.three, paddingVertical: Spacing.two },
  grow: { flex: 1 },
});
