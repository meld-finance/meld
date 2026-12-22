import {
  accountDisplayName,
  accountTitle,
  estimatePaymentBreakdown,
  estimatePayoff,
  formatAccountSubtype,
  formatInvestmentSubtype,
  fromAccountRef,
  isLiabilityType,
  MANUAL_LOAN_TYPE_LABELS,
  needsAccountSubtypeReview,
  ownedBalance,
  principalAndInterestPayment,
  type Account,
  type InvestmentSubtypeOverride,
  type LiabilityDetails,
  type LinkedManualAssetSummary,
} from '@meld/shared';
import { Link, router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, Switch, TextInput, View } from 'react-native';

import { getInvestmentSubtypeHint, SubtypePicker } from '@/components/accounts/subtype-picker';
import { Button } from '@/components/button';
import { Card } from '@/components/card';
import { parseAmount } from '@/components/form-fields';
import { HoldingsList } from '@/components/holdings-list';
import { Icon } from '@/components/icon';
import { ManualLiabilityForm } from '@/components/manual-liability-form';
import { Screen } from '@/components/screen';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useAccents } from '@/hooks/use-accents';
import { useTheme } from '@/hooks/use-theme';
import { formatCurrency, formatDate, formatWholeCurrency, today } from '@/lib/format';
import {
  useAccountDetail,
  useLoanPaymentCandidates,
  useTransactions,
  useUpdateAccount,
  useUpdateManualLiabilityBalance,
  useUpdateTransaction,
} from '@/lib/queries';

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
  const [editingLoan, setEditingLoan] = useState(false);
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

  const { liability, holdings, linkedAsset } = detail.data;
  const owed = isLiabilityType(account.type);
  const isManualLoan = account.source === 'manual' && owed && Boolean(liability);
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
        <View style={styles.row}>
          <ThemedText type="small" themeColor="textSecondary" style={styles.grow}>
            {[
              account.institutionName,
              displayedSubtype,
              account.source === 'manual' && 'Manual',
              account.mask && `••${account.mask}`,
            ]
              .filter(Boolean)
              .join(' · ')}
          </ThemedText>
          {isManualLoan && !editingLoan && (
            <Button label="Edit loan" variant="secondary" size="small" onPress={() => setEditingLoan(true)} />
          )}
        </View>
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

      {isManualLoan && editingLoan && (
        <Card title="Edit loan details">
          <ManualLiabilityForm
            account={account}
            liability={liability}
            onDone={() => setEditingLoan(false)}
            onDeleted={() => router.replace('/accounts')}
          />
        </Card>
      )}

      {isManualLoan && !editingLoan && liability && (
        <BalanceUpdateCard
          key={`${account.currentBalance ?? ''}:${liability.balanceAsOf ?? ''}`}
          account={account}
          liability={liability}
        />
      )}

      {linkedAsset && <LinkedAssetCard asset={linkedAsset} />}

      {needsSubtypeReview && subtypeCard}

      {liability && <LiabilityCard liability={liability} balance={account.currentBalance} isManual={isManualLoan} />}

      {isManualLoan && liability && <LinkedPaymentsCard account={account} liability={liability} />}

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

      {!account.hidden && owed && (
        <Card
          title="Family packet"
          subtitle="Listed under Debts in your estate packet. Save the full loan account number or servicer contact notes for your family.">
          <Link href={{ pathname: '/estate/account/[id]', params: { id: account.id } }}>
            <ThemedText type="linkPrimary">Add loan number & notes for packet →</ThemedText>
          </Link>
        </Card>
      )}

      <Card>
        <View style={styles.actions}>
          {!isManualLoan && (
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
          )}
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

/** Quick manual override or confirmation of a manual loan's principal balance. */
function BalanceUpdateCard({ account, liability }: { account: Account; liability: LiabilityDetails }) {
  const theme = useTheme();
  const updateBalance = useUpdateManualLiabilityBalance();
  const [text, setText] = useState(account.currentBalance !== null ? String(account.currentBalance) : '');
  const [savedNotice, setSavedNotice] = useState(false);

  const parsed = parseAmount(text);
  const valid = parsed !== null && parsed !== undefined;
  const changed = valid && parsed !== account.currentBalance;
  const alreadyToday = liability.balanceAsOf === today();

  const submit = () => {
    if (!valid) return;
    setSavedNotice(false);
    updateBalance.mutate(
      { id: account.id, currentBalance: parsed, balanceAsOf: today() },
      { onSuccess: () => setSavedNotice(true) },
    );
  };

  return (
    <Card title="Principal balance">
      <ThemedText type="small" themeColor="textSecondary">
        {liability.balanceAsOf ? `Last confirmed ${formatDate(liability.balanceAsOf)}` : 'Not confirmed yet'}
        {liability.autoAmortize && liability.lastAmortizedDate && liability.lastAmortizedDate !== liability.balanceAsOf
          ? ` · Auto-amortized through ${formatDate(liability.lastAmortizedDate)}`
          : liability.autoAmortize
            ? ' · Auto-amortizing monthly'
            : ''}
      </ThemedText>
      <View style={styles.actions}>
        <TextInput
          style={[styles.balanceInput, { color: theme.text, backgroundColor: theme.background }]}
          value={text}
          onChangeText={(v) => {
            setSavedNotice(false);
            setText(v);
          }}
          keyboardType="decimal-pad"
          inputMode="decimal"
          placeholder="Principal balance"
          placeholderTextColor={theme.textSecondary}
          onSubmitEditing={submit}
          accessibilityLabel="Current principal balance"
        />
        <Button
          label={changed ? 'Update balance' : alreadyToday ? 'Confirmed today' : 'Confirm today'}
          size="small"
          variant={changed ? 'primary' : 'secondary'}
          disabled={!valid || (!changed && alreadyToday)}
          loading={updateBalance.isPending}
          onPress={submit}
        />
      </View>
      {savedNotice && (
        <ThemedText type="small" themeColor="positive">
          Balance updated as of {formatDate(today())}.
        </ThemedText>
      )}
      {updateBalance.isError && <ThemedText themeColor="negative">{updateBalance.error.message}</ThemedText>}
    </Card>
  );
}

/** Shows equity and LTV for a linked manual home or asset. */
function LinkedAssetCard({ asset }: { asset: LinkedManualAssetSummary }) {
  const theme = useTheme();
  const accents = useAccents();
  const equityShare = asset.ownedValue > 0 ? Math.max(0, Math.min(100, (asset.equity / asset.ownedValue) * 100)) : 0;
  const subtitle =
    asset.address && asset.address.toLowerCase().includes(asset.name.toLowerCase())
      ? asset.address
      : [asset.name, asset.address].filter(Boolean).join(' · ');

  return (
    <Card
      title={`Linked ${asset.kind === 'home' ? 'home' : asset.kind === 'vehicle' ? 'vehicle' : 'asset'}`}
      subtitle={subtitle}>
      <View style={styles.row}>
        <ThemedText type="small" themeColor="textSecondary">
          {asset.ownershipPercent != null && asset.ownershipPercent < 100
            ? `Your ${asset.ownershipPercent}% share of value`
            : 'Estimated value'}
        </ThemedText>
        <ThemedText type="small">{formatWholeCurrency(asset.ownedValue)}</ThemedText>
      </View>
      <View style={styles.row}>
        <ThemedText type="small" themeColor="textSecondary">
          Linked loan balance
        </ThemedText>
        <ThemedText type="small">−{formatWholeCurrency(asset.totalLinkedDebt)}</ThemedText>
      </View>
      <View style={[styles.row, styles.equityDivider, { borderTopColor: theme.border }]}>
        <ThemedText type="smallBold">Equity</ThemedText>
        <ThemedText type="smallBold" themeColor={asset.equity >= 0 ? 'positive' : 'negative'}>
          {formatWholeCurrency(asset.equity)}
          {asset.equityPct !== null ? ` (${asset.equityPct}%)` : ''}
        </ThemedText>
      </View>
      {asset.ownedValue > 0 && (
        <View style={[styles.equityBar, { backgroundColor: theme.backgroundSelected }]}>
          <View style={[styles.equityBarFill, { width: `${equityShare}%`, backgroundColor: accents.teal.fg }]} />
        </View>
      )}
      {asset.ltvPct !== null && (
        <ThemedText type="small" themeColor="textSecondary">
          Loan-to-value (LTV): {asset.ltvPct}%
        </ThemedText>
      )}
    </Card>
  );
}

/** Shows checking-account payments marked for this manual loan and lets users match new ones. */
function LinkedPaymentsCard({ account, liability }: { account: Account; liability: LiabilityDetails }) {
  const theme = useTheme();
  const accents = useAccents();
  const [matchingOpen, setMatchingOpen] = useState(false);
  const [applyToBalance, setApplyToBalance] = useState(true);
  const [pendingTxnId, setPendingTxnId] = useState<string | null>(null);

  const linkedQuery = useTransactions({ linkedLoanAccountId: account.id });
  const candidatesQuery = useLoanPaymentCandidates(account.id, matchingOpen);
  const updateTxn = useUpdateTransaction();

  const linked = linkedQuery.data?.pages.flatMap((p) => p.transactions) ?? [];
  const totalPaid = linked.reduce((s, t) => s + t.amount, 0);

  function link(txnId: string) {
    setPendingTxnId(txnId);
    updateTxn.mutate(
      { id: txnId, linkedLoanAccountId: account.id, applyToLoanBalance: applyToBalance },
      { onSettled: () => setPendingTxnId(null) },
    );
  }

  function unlink(txnId: string) {
    setPendingTxnId(txnId);
    updateTxn.mutate(
      { id: txnId, linkedLoanAccountId: null },
      { onSettled: () => setPendingTxnId(null) },
    );
  }

  return (
    <Card
      title="Linked bank payments"
      subtitle={
        linked.length > 0
          ? `${linked.length} payment${linked.length === 1 ? '' : 's'} linked · ${formatCurrency(totalPaid)} total`
          : 'Mark payments from a linked checking account as payments on this loan.'
      }
      action={
        <Button
          label={matchingOpen ? 'Done' : 'Link payment'}
          variant="secondary"
          size="small"
          onPress={() => setMatchingOpen((o) => !o)}
        />
      }>
      {matchingOpen && (
        <View style={[styles.matcherBox, { borderColor: theme.border, backgroundColor: theme.background }]}>
          <View style={styles.row}>
            <ThemedText type="small" style={styles.grow}>
              Reduce balance by estimated principal when linking
            </ThemedText>
            <Switch
              value={applyToBalance}
              onValueChange={setApplyToBalance}
              accessibilityLabel="Reduce balance by estimated principal when linking"
            />
          </View>
          {candidatesQuery.isPending ? (
            <ThemedText type="small" themeColor="textSecondary">
              Looking for recent bank payments…
            </ThemedText>
          ) : candidatesQuery.isError ? (
            <ThemedText type="small" themeColor="negative">
              {candidatesQuery.error.message}
            </ThemedText>
          ) : (candidatesQuery.data?.length ?? 0) === 0 ? (
            <ThemedText type="small" themeColor="textSecondary">
              No unlinked outgoing bank transactions in the last 6 months. You can also mark any bank transaction from
              Spending → Transactions.
            </ThemedText>
          ) : (
            candidatesQuery.data!.slice(0, 10).map((c) => {
              const est =
                account.currentBalance !== null && account.currentBalance > 0
                  ? estimatePaymentBreakdown(c.amount, account.currentBalance, liability.interestRatePct, liability.monthlyEscrow)
                  : null;
              return (
                <View key={c.id} style={[styles.paymentRow, { borderTopColor: theme.border }]}>
                  <View style={styles.grow}>
                    <View style={styles.paymentTitleRow}>
                      <ThemedText type="smallBold" numberOfLines={1} style={styles.shrink}>
                        {c.merchantName ?? c.name}
                      </ThemedText>
                      {c.suggested && (
                        <View style={[styles.suggestedPill, { backgroundColor: accents.teal.bg }]}>
                          <ThemedText type="small" style={[styles.suggestedText, { color: accents.teal.fg }]}>
                            Suggested
                          </ThemedText>
                        </View>
                      )}
                    </View>
                    <ThemedText type="small" themeColor="textSecondary">
                      {formatDate(c.date)} · {accountDisplayName(fromAccountRef(c))}
                      {applyToBalance && est && est.principalPaid > 0
                        ? ` · ~${formatCurrency(est.principalPaid)} principal`
                        : ''}
                    </ThemedText>
                  </View>
                  <ThemedText type="smallBold" style={styles.tabular}>
                    {formatCurrency(c.amount, c.currency)}
                  </ThemedText>
                  <Button
                    label="Link"
                    size="small"
                    variant="secondary"
                    loading={updateTxn.isPending && pendingTxnId === c.id}
                    onPress={() => link(c.id)}
                  />
                </View>
              );
            })
          )}
        </View>
      )}

      {linked.map((t) => (
        <View key={t.id} style={[styles.paymentRow, { borderTopColor: theme.border }]}>
          <View style={styles.grow}>
            <ThemedText type="smallBold" numberOfLines={1}>
              {t.merchantName ?? t.name}
            </ThemedText>
            <ThemedText type="small" themeColor="textSecondary">
              {formatDate(t.date)} · {accountDisplayName(fromAccountRef(t))}
            </ThemedText>
          </View>
          <ThemedText type="smallBold" style={styles.tabular}>
            {formatCurrency(t.amount, t.currency)}
          </ThemedText>
          <Button
            label="Unlink"
            variant="secondary"
            size="small"
            loading={updateTxn.isPending && pendingTxnId === t.id}
            onPress={() => unlink(t.id)}
          />
        </View>
      ))}

      {updateTxn.isError && <ThemedText type="small" themeColor="negative">{updateTxn.error.message}</ThemedText>}
    </Card>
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

function LiabilityCard({
  liability: l,
  balance,
  isManual,
}: {
  liability: LiabilityDetails;
  balance: number | null;
  isManual: boolean;
}) {
  const pi = principalAndInterestPayment(l);
  const payoff = estimatePayoff(balance, l.interestRatePct, pi);
  const hasSeparateEscrow = l.monthlyEscrow !== null && l.monthlyEscrow > 0;
  const title = l.loanType ? MANUAL_LOAN_TYPE_LABELS[l.loanType] : KIND_LABELS[l.kind];
  const rateLabel =
    l.interestRatePct !== null
      ? `${l.interestRatePct}% APR${l.interestRateType ? ` (${l.interestRateType === 'fixed' ? 'Fixed' : 'Variable'})` : ''}`
      : null;

  const rows: [string, string | null][] = [
    ['Interest rate', rateLabel],
    ...(hasSeparateEscrow
      ? ([
          ['Monthly P&I', pi !== null ? formatCurrency(pi) : null],
          ['Monthly escrow', formatCurrency(l.monthlyEscrow)],
          ['Total monthly payment', l.minimumPayment !== null ? formatCurrency(l.minimumPayment) : null],
        ] as [string, string | null][])
      : ([
          [l.kind === 'credit' ? 'Minimum payment' : 'Monthly payment', l.minimumPayment !== null ? formatCurrency(l.minimumPayment) : null],
        ] as [string, string | null][])),
    ['Next payment due', l.nextPaymentDueDate ? formatDate(l.nextPaymentDueDate) : null],
    ['Original amount', l.originationPrincipal !== null ? formatCurrency(l.originationPrincipal) : null],
    ['Opened', l.originationDate ? formatDate(l.originationDate) : null],
    ['Term', l.termMonths ? `${formatDuration(l.termMonths)} (${l.termMonths} mo)` : null],
    ['Scheduled payoff', l.maturityDate ? formatDate(l.maturityDate) : null],
    ['Escrow balance', l.escrowBalance !== null ? formatCurrency(l.escrowBalance) : null],
    ...(isManual
      ? ([
          ['Auto-amortize', l.autoAmortize ? 'Monthly' : 'Off'],
          [
            'Balance reminder',
            l.balanceUpdateReminderDays
              ? l.balanceUpdateReminderDays === 30
                ? 'Monthly'
                : l.balanceUpdateReminderDays === 90
                  ? 'Quarterly'
                  : `Every ${l.balanceUpdateReminderDays} days`
              : 'Off',
          ],
        ] as [string, string | null][])
      : []),
  ];

  return (
    <Card title={title}>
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
      {l.notes && (
        <ThemedText type="small" themeColor="textSecondary" style={styles.notes}>
          {l.notes}
        </ThemedText>
      )}
      {balance && balance > 0 && pi && pi > 0 ? (
        <View style={styles.estimate}>
          <ThemedText type="smallBold">Payoff estimate</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            {payoff
              ? `Paying ${formatCurrency(pi)} a month${hasSeparateEscrow ? ' (P&I)' : ''} pays this off in about ${formatDuration(payoff.months)} (${payoffDate(payoff.months)}), with roughly ${formatCurrency(payoff.totalInterest)} in interest.`
              : `${formatCurrency(pi)} a month doesn’t cover the interest, so the balance won’t go down at this payment.`}
            {l.kind === 'mortgage' && !isManual && !hasSeparateEscrow
              ? ' The payment likely includes escrow, so the real payoff is a bit later.'
              : ''}
          </ThemedText>
        </View>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: Spacing.three },
  estimate: { gap: Spacing.one, marginTop: Spacing.two },
  notes: { marginTop: Spacing.one },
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
  balanceInput: {
    flex: 1,
    minWidth: 140,
    borderRadius: Spacing.two,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
  },
  equityDivider: { paddingTop: Spacing.two, marginTop: Spacing.one, borderTopWidth: StyleSheet.hairlineWidth },
  equityBar: { height: 8, borderRadius: 4, overflow: 'hidden', marginTop: Spacing.one },
  equityBarFill: { height: '100%', borderRadius: 4 },
  matcherBox: { borderWidth: 1, borderRadius: Spacing.two, padding: Spacing.three, gap: Spacing.two },
  paymentRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingTop: Spacing.two,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  paymentTitleRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  suggestedPill: { borderRadius: 999, paddingHorizontal: Spacing.two, paddingVertical: 1 },
  suggestedText: { fontSize: 11, lineHeight: 15, fontWeight: '600' },
  tabular: { fontVariant: ['tabular-nums'], textAlign: 'right' },
  shrink: { flexShrink: 1 },
  grow: { flex: 1, minWidth: 0 },
});
