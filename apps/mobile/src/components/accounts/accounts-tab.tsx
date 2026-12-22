import {
  accountDisplayName,
  accountTitle,
  computeAssetEquity,
  isLiabilityType,
  needsAccountSubtypeReview,
  netCashValue,
  ownedBalance,
  ownedValue,
  type Account,
  type AccountDetail,
  type BalanceSnapshot,
  type LiabilitySummary,
  type ManualAsset,
  type PlaidItemSummary,
} from '@meld/shared';
import { router } from 'expo-router';
import { useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { ActivityIndicator, Modal, Pressable, RefreshControl, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';

import { AccountBreakdown } from '@/components/accounts/account-breakdown';
import { AccountTiles } from '@/components/accounts/account-tiles';
import { Change, percentChange } from '@/components/accounts/change';
import { SECTIONS, type AccountFilter, type AccountSection } from '@/components/accounts/groups';
import { InstitutionAvatar } from '@/components/accounts/institution-avatar';
import { RecentActivity } from '@/components/accounts/recent-activity';
import { Button } from '@/components/button';
import { Card } from '@/components/card';
import { Chip } from '@/components/chip';
import { AskMeldPanel } from '@/components/home/ask-meld-panel';
import { Icon, type IconName } from '@/components/icon';
import { AssetForm, manualAssetDetail } from '@/components/manual-assets';
import { ManualLiabilityForm } from '@/components/manual-liability-form';
import { PlaidLinkButton, usePlaidLinkLauncher } from '@/components/plaid-link-button';
import { Screen } from '@/components/screen';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Tooltip } from '@/components/tooltip';
import { Spacing } from '@/constants/theme';
import { useAccents } from '@/hooks/use-accents';
import { useTheme } from '@/hooks/use-theme';
import { useContentWidth } from '@/lib/chat-panel';
import { confirm } from '@/lib/confirm';
import { useSetupStatus, useSwitchDemoMode } from '@/lib/setup';
import { formatCurrency, formatDate, formatRelativeTime, formatWholeCurrency } from '@/lib/format';
import { POLICY_TYPE_LABELS } from '@/lib/insurance';
import {
  useAccounts,
  useBalanceComparison,
  useInsurancePolicies,
  useItems,
  useLiabilities,
  useManualAssets,
  useNetWorth,
  useRemoveItem,
  useSyncItem,
} from '@/lib/queries';

/** Window width at which the breakdown, activity and Ask Meld move beside the list. */
const SIDE_PANEL_MIN_WIDTH = 1280;
/** "vs. last month" */
const COMPARE_DAYS = 30;

const SUGGESTIONS = [
  'How much is in my retirement accounts?',
  'Am I on track for my goals?',
  'Should I pay extra on my mortgage?',
  'What are my biggest risks right now?',
];

type Message = { text: string; error?: boolean };
type AccountModalState =
  | { kind: 'loan-choose' }
  | { kind: 'loan-manual' }
  | { kind: 'asset'; asset?: ManualAsset }
  | null;

type Row = {
  key: string;
  name: string;
  detail: string;
  tooltip?: string;
  institution: string | null;
  icon: IconName;
  value: number;
  currency?: string;
  percent: number | null;
  liability?: boolean;
  needsReview?: boolean;
  onPress: () => void;
  hint: string;
  /** A manual asset, edited in place instead of opening a page. */
  asset?: ManualAsset;
};

/** Everything you own and owe, grouped by kind, plus the bank connections behind it. */
export function AccountsTab({ header }: { header: (actions: ReactNode) => ReactNode }) {
  const width = useContentWidth();
  const accounts = useAccounts({ includeHidden: true });
  const items = useItems();
  const netWorth = useNetWorth();
  const comparison = useBalanceComparison(COMPARE_DAYS);
  const policies = useInsurancePolicies();
  const assets = useManualAssets();
  const liabilities = useLiabilities();
  const [message, setMessage] = useState<Message | null>(null);
  const [filter, setFilter] = useState<AccountFilter>('all');
  const [modal, setModal] = useState<AccountModalState>(null);
  const status = useSetupStatus().data;
  const demo = status?.demo ?? false;
  const plaidReady = status?.plaidReady ?? false;
  const switchDemo = useSwitchDemoMode();
  const plaidLauncher = usePlaidLinkLauncher({
    onLinked: () => setMessage({ text: 'Account linked. Transaction history may take a minute to arrive.' }),
    onError: (text) => setMessage({ text, error: true }),
  });

  const queries = [accounts, items, netWorth, comparison, policies, assets, liabilities];
  const refreshing = queries.some((q) => q.isRefetching);
  const onRefresh = () => void Promise.all(queries.map((q) => q.refetch()));
  const sidePanel = width >= SIDE_PANEL_MIN_WIDTH;

  const connectWithPlaid = () => {
    setModal(null);
    if (demo || !plaidReady) router.push('/connect');
    else void plaidLauncher.start();
  };

  const openManualLoan = () => setModal({ kind: 'loan-manual' });
  const openManualAsset = (asset?: ManualAsset) => setModal({ kind: 'asset', asset });

  const headerEl = header(
    <View style={styles.headerActions}>
      {demo && plaidReady && (
        <Button
          label="Back to my accounts"
          variant="secondary"
          loading={switchDemo.isPending}
          onPress={() => switchDemo.mutate({ enabled: false })}
        />
      )}
      <AddAccountMenu
        loading={plaidLauncher.loading}
        demo={demo}
        plaidReady={plaidReady}
        onConnectPlaid={connectWithPlaid}
        onAddManualLoan={openManualLoan}
        onAddManualAsset={openManualAsset}
        onAddInsurance={() => router.push('/insurance/new')}
      />
    </View>,
  );
  const messageEl = message && (
    <ThemedText type="small" themeColor={message.error ? 'negative' : 'textSecondary'}>
      {message.text}
    </ThemedText>
  );

  if (accounts.isPending || items.isPending || netWorth.isPending) {
    return (
      <Screen wide>
        {headerEl}
        <ThemedText themeColor="textSecondary">Loading…</ThemedText>
      </Screen>
    );
  }
  if (accounts.isError || items.isError || netWorth.isError) {
    return (
      <Screen wide>
        {headerEl}
        <ThemedText themeColor="negative">
          Couldn’t load accounts: {(accounts.error ?? items.error ?? netWorth.error)?.message}
        </ThemedText>
      </Screen>
    );
  }

  const list = (
    <AllAccounts
      accounts={accounts.data}
      items={items.data}
      policies={policies.data ?? []}
      assets={assets.data ?? []}
      liabilities={liabilities.data ?? []}
      comparison={comparison.data}
      filter={filter}
      onFilter={setFilter}
      onEditAsset={(asset) => openManualAsset(asset)}
      onOpenLoanChooser={() => setModal({ kind: 'loan-choose' })}
      onOpenManualLoan={openManualLoan}
      onConnectPlaid={connectWithPlaid}
      onMessage={setMessage}
    />
  );
  const tiles = <AccountTiles summary={netWorth.data} comparison={comparison.data} onSelect={setFilter} />;
  const side = [
    <AccountBreakdown key="breakdown" summary={netWorth.data} />,
    <RecentActivity key="activity" accounts={accounts.data} />,
    <AskMeldPanel key="ask" suggestions={SUGGESTIONS} />,
  ];

  return (
    <Screen wide refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}>
      {headerEl}
      {messageEl}
      {sidePanel ? (
        <View style={styles.split}>
          <View style={styles.main}>
            {tiles}
            {list}
          </View>
          <View style={styles.side}>{side}</View>
        </View>
      ) : (
        <>
          {tiles}
          {list}
          {side}
        </>
      )}
      <AccountFormModal
        modal={modal}
        demo={demo}
        plaidReady={plaidReady}
        plaidLoading={plaidLauncher.loading}
        onClose={() => setModal(null)}
        onConnectPlaid={connectWithPlaid}
        onChooseManualLoan={() => setModal({ kind: 'loan-manual' })}
        onSavedLoan={(saved) => {
          setModal(null);
          if (saved) setMessage({ text: `Added ${saved.account.name}.` });
        }}
      />
    </Screen>
  );
}

function AllAccounts({
  accounts,
  items,
  policies,
  assets,
  liabilities,
  comparison,
  filter,
  onFilter,
  onEditAsset,
  onOpenLoanChooser,
  onOpenManualLoan,
  onConnectPlaid,
  onMessage,
}: {
  accounts: Account[];
  items: PlaidItemSummary[];
  policies: NonNullable<ReturnType<typeof useInsurancePolicies>['data']>;
  assets: ManualAsset[];
  liabilities: LiabilitySummary[];
  comparison: BalanceSnapshot | null | undefined;
  filter: AccountFilter;
  onFilter: (f: AccountFilter) => void;
  onEditAsset: (asset?: ManualAsset) => void;
  onOpenLoanChooser: () => void;
  onOpenManualLoan: () => void;
  onConnectPlaid: () => void;
  onMessage: (m: Message) => void;
}) {
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [menuOpen, setMenuOpen] = useState(false);
  const [showConnections, setShowConnections] = useState<boolean | null>(null);
  const before = (id: string) => comparison?.balances?.[id];

  const liabilityByAccount = new Map(liabilities.map((l) => [l.accountId, l]));
  const debtByAsset = new Map<string, number[]>();
  for (const l of liabilities) {
    if (!l.linkedManualAssetId) continue;
    const list = debtByAsset.get(l.linkedManualAssetId) ?? [];
    list.push(ownedBalance({ currentBalance: l.balance, ownershipPercent: l.ownershipPercent }));
    debtByAsset.set(l.linkedManualAssetId, list);
  }

  const accountRow = (a: Account): Row => {
    const shared = a.ownershipPercent !== null;
    // Shared accounts show your share, matching the section total.
    const value = shared ? ownedBalance(a) : (a.currentBalance ?? 0);
    const liab = liabilityByAccount.get(a.id);
    return {
      key: a.id,
      name: accountTitle(a),
      detail: [
        a.institutionName,
        a.source === 'manual' && 'Manual',
        a.source === 'manual' && liab?.interestRatePct != null && `${liab.interestRatePct}%${liab.interestRateType ? ` ${liab.interestRateType}` : ''}`,
        a.mask && `•••• ${a.mask}`,
        shared && `${a.ownershipPercent}% of ${formatCurrency(a.currentBalance, a.currency)}`,
      ]
        .filter(Boolean)
        .join('  ·  '),
      tooltip: accountDisplayName(a),
      institution: a.institutionName,
      icon: a.type === 'mortgage' ? 'home' : 'wallet',
      value,
      currency: a.currency,
      percent: a.hidden ? null : percentChange(ownedBalance(a), before(a.id)),
      liability: isLiabilityType(a.type),
      needsReview: !a.hidden && needsAccountSubtypeReview(a),
      onPress: () => router.push({ pathname: '/account/[id]', params: { id: a.id } }),
      hint: 'Show account details',
    };
  };

  const rowsFor = (section: AccountSection): Row[] => {
    const plaid = accounts.filter((a) => !a.hidden && section.types?.includes(a.type)).map(accountRow);
    if (section.key === 'insurance') {
      return policies.flatMap((p) => {
        const value = netCashValue(p);
        if (value === null) return [];
        return [
          {
            key: p.id,
            name: `${POLICY_TYPE_LABELS[p.type]} (cash value)`,
            detail: [p.carrier, p.valuesAsOf && `as of ${formatDate(p.valuesAsOf)}`].filter(Boolean).join('  ·  '),
            institution: p.carrier,
            icon: 'shield' as const,
            value,
            percent: percentChange(value, before(p.id)),
            onPress: () => router.push({ pathname: '/insurance/[id]', params: { id: p.id } }),
            hint: 'Show policy details',
          },
        ];
      });
    }
    if (section.key === 'property') {
      return [
        ...assets.map((a) => {
          const linkedDebts = debtByAsset.get(a.id);
          const myVal = ownedValue(a);
          const eq = linkedDebts?.length ? computeAssetEquity(myVal, linkedDebts) : null;
          const baseDetail = manualAssetDetail(a);
          const equityNote = eq
            ? `${formatWholeCurrency(eq.equity)} equity${eq.equityPct !== null ? ` (${eq.equityPct}%)` : ''}`
            : null;
          return {
            key: a.id,
            name: a.name,
            detail: [baseDetail, equityNote].filter(Boolean).join(' · '),
            institution: null,
            icon: (a.kind === 'home' ? 'home' : 'wallet') as IconName,
            value: myVal,
            percent: percentChange(myVal, before(a.id)),
            onPress: () => onEditAsset(a),
            hint: 'Edit asset',
            asset: a,
          };
        }),
        ...plaid,
      ];
    }
    return plaid;
  };

  const sections = SECTIONS.map((s) => ({ section: s, rows: rowsFor(s) }));
  const hidden = accounts.filter((a) => a.hidden).map(accountRow);
  // Empty sections stay out of the list, unless picked.
  const visible = sections.filter(
    ({ section, rows }) => (filter === 'all' || filter === section.key) && (rows.length > 0 || filter === section.key),
  );
  const chips = sections.filter(({ section, rows }) => rows.length > 0 || filter === section.key);

  const toggle = (key: string) =>
    setCollapsed((c) => {
      const next = new Set(c);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  const attention = items.filter((i) => i.status !== 'active');
  const connectionsOpen = showConnections ?? attention.length > 0;
  const needsReview = accounts.filter((a) => !a.hidden && needsAccountSubtypeReview(a));

  const menu = [
    {
      label: 'Link bank or loan via Plaid',
      onPress: onConnectPlaid,
    },
    {
      label: 'Add manual loan or mortgage',
      onPress: onOpenManualLoan,
    },
    {
      label: 'Add property or vehicle',
      onPress: () => onEditAsset(),
    },
    { label: 'Add insurance policy', onPress: () => router.push('/insurance/new') },
    { label: connectionsOpen ? 'Hide connections' : 'Manage connections', onPress: () => setShowConnections(!connectionsOpen) },
  ];

  return (
    <Card style={styles.allCard}>
      <View style={styles.listHeader}>
        <ThemedText type="cardTitle">All accounts</ThemedText>
        <View style={styles.chips}>
          <Chip label="All" selected={filter === 'all'} onPress={() => onFilter('all')} />
          {chips.map(({ section }) => (
            <Chip
              key={section.key}
              label={section.chip ?? section.label}
              selected={filter === section.key}
              onPress={() => onFilter(section.key)}
            />
          ))}
          <OverflowMenu open={menuOpen} onOpenChange={setMenuOpen} items={menu} />
        </View>
      </View>

      {needsReview.length > 0 && <SubtypeReviewBanner accounts={needsReview} />}

      {visible.map(({ section, rows }) => (
        <Section
          key={section.key}
          label={section.label}
          icon={section.icon}
          total={rows.reduce((s, r) => s + r.value, 0)}
          liability={section.key === 'credit' || section.key === 'loans'}
          collapsed={collapsed.has(section.key)}
          onToggle={() => toggle(section.key)}
          action={
            section.key === 'loans' ? (
              <Button label="Add" variant="secondary" size="small" onPress={onOpenLoanChooser} />
            ) : section.key === 'property' ? (
              <Button label="Add" variant="secondary" size="small" onPress={() => onEditAsset()} />
            ) : section.key === 'insurance' ? (
              <Button label="Add policy" variant="secondary" size="small" onPress={() => router.push('/insurance/new')} />
            ) : undefined
          }>
          {rows.map((r) => (
            <AccountRow key={r.key} row={r} />
          ))}
          {rows.length === 0 && (
            <ThemedText type="small" themeColor="textSecondary" style={styles.empty}>
              {section.key === 'insurance'
                ? 'Whole and universal life policies build cash value that counts toward net worth. Term and disability policies are under Plan.'
                : section.key === 'property'
                  ? 'Add your home, car and the like. Enter an address or a car’s details to look up its value.'
                  : section.key === 'loans'
                    ? 'Connect a lender through Plaid, or add a mortgage, auto, student, personal loan, or HELOC by hand.'
                    : 'No accounts of this kind yet.'}
            </ThemedText>
          )}
        </Section>
      ))}

      {filter === 'all' && hidden.length > 0 && (
        <Section
          label="Hidden from totals"
          icon="lock"
          collapsed={!collapsed.has('hidden')}
          onToggle={() => toggle('hidden')}>
          {hidden.map((r) => (
            <AccountRow key={r.key} row={r} />
          ))}
        </Section>
      )}

      <ConnectionsBanner
        items={items}
        attention={attention.length}
        open={connectionsOpen}
        onToggle={() => setShowConnections(!connectionsOpen)}
      />
      {connectionsOpen && items.map((item) => <ConnectionRow key={item.id} item={item} onMessage={onMessage} />)}
    </Card>
  );
}

const MENU_EDGE = Spacing.three;
const MENU_GAP = Spacing.one + Spacing.half;
const MENU_WIDTH = 310;

type AddMenuOption = {
  key: string;
  icon: IconName;
  accent: 'blue' | 'orange' | 'teal' | 'purple';
  title: string;
  subtitle: string;
  onPress: () => void;
};

/** Unified "Add account" primary dropdown in the Accounts header for Plaid links, manual loans, assets, and insurance. */
function AddAccountMenu({
  loading,
  demo,
  plaidReady,
  onConnectPlaid,
  onAddManualLoan,
  onAddManualAsset,
  onAddInsurance,
}: {
  loading: boolean;
  demo: boolean;
  plaidReady: boolean;
  onConnectPlaid: () => void;
  onAddManualLoan: () => void;
  onAddManualAsset: () => void;
  onAddInsurance: () => void;
}) {
  const theme = useTheme();
  const accents = useAccents();
  const window = useWindowDimensions();
  const anchor = useRef<ComponentRef<typeof Pressable>>(null);
  const [at, setAt] = useState<{ x: number; y: number; width: number; height: number } | null>(null);
  const open = Boolean(at);

  const close = () => setAt(null);
  const toggle = () => {
    if (at) {
      close();
      return;
    }
    anchor.current?.measureInWindow((x, y, width, height) => setAt({ x, y, width, height }));
  };

  const options: AddMenuOption[] = [
    {
      key: 'plaid',
      icon: 'bank',
      accent: 'blue',
      title: 'Bank, card, brokerage, or loan',
      subtitle:
        demo || !plaidReady
          ? 'Set up Plaid to sync balances & transactions'
          : 'Connect automatically via Plaid',
      onPress: onConnectPlaid,
    },
    {
      key: 'manual-loan',
      icon: 'home',
      accent: 'orange',
      title: 'Mortgage or loan (manual)',
      subtitle: 'Mortgage, auto, student, personal loan, or HELOC',
      onPress: onAddManualLoan,
    },
    {
      key: 'manual-asset',
      icon: 'wallet',
      accent: 'teal',
      title: 'Home, vehicle, or property',
      subtitle: 'Track real estate, cars, or other manual assets',
      onPress: onAddManualAsset,
    },
    {
      key: 'insurance',
      icon: 'shield',
      accent: 'purple',
      title: 'Insurance policy',
      subtitle: 'Life or disability coverage and cash value',
      onPress: onAddInsurance,
    },
  ];

  const menuWidth = Math.min(MENU_WIDTH, window.width - MENU_EDGE * 2);
  const right = at ? Math.max(MENU_EDGE, window.width - (at.x + at.width)) : MENU_EDGE;
  const top = at ? at.y + at.height + MENU_GAP : 0;

  return (
    <>
      <Pressable
        ref={anchor}
        disabled={loading}
        onPress={toggle}
        accessibilityRole="button"
        accessibilityLabel="Add account"
        accessibilityState={{ expanded: open }}
        style={({ hovered, pressed }) => [
          styles.addBtn,
          { backgroundColor: theme.tint },
          hovered && styles.addBtnHover,
          (pressed || loading) && styles.pressed,
        ]}>
        {loading ? (
          <ActivityIndicator size="small" color="#ffffff" />
        ) : (
          <>
            <ThemedText type="default" style={styles.addBtnText}>
              Add account
            </ThemedText>
            <View style={open && styles.flipped}>
              <Icon name="chevronDown" size={16} color="#ffffff" strokeWidth={2.5} />
            </View>
          </>
        )}
      </Pressable>
      <Modal visible={open} transparent animationType="none" onRequestClose={close}>
        <Pressable style={StyleSheet.absoluteFill} onPress={close} accessibilityLabel="Close add account menu">
          {at && (
            <View
              style={[
                styles.addMenu,
                {
                  width: menuWidth,
                  right,
                  top,
                  backgroundColor: theme.backgroundElement,
                  borderColor: theme.border,
                },
              ]}>
              {options.map((opt, idx) => {
                const a = accents[opt.accent];
                return (
                  <Pressable
                    key={opt.key}
                    onPress={() => {
                      close();
                      opt.onPress();
                    }}
                    style={({ hovered, pressed }) => [
                      styles.addMenuItem,
                      idx > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.border },
                      hovered && { backgroundColor: theme.backgroundSelected },
                      pressed && styles.pressed,
                    ]}>
                    <View style={[styles.addMenuBadge, { backgroundColor: a.bg }]}>
                      <Icon name={opt.icon} size={17} color={a.fg} />
                    </View>
                    <View style={styles.grow}>
                      <ThemedText type="smallBold">{opt.title}</ThemedText>
                      <ThemedText type="small" themeColor="textSecondary">
                        {opt.subtitle}
                      </ThemedText>
                    </View>
                  </Pressable>
                );
              })}
            </View>
          )}
        </Pressable>
      </Modal>
    </>
  );
}

/** Centered scrollable modal for adding/editing manual loans, choosing Plaid vs. manual, and adding/editing manual assets. */
function AccountFormModal({
  modal,
  demo,
  plaidReady,
  plaidLoading,
  onClose,
  onConnectPlaid,
  onChooseManualLoan,
  onSavedLoan,
}: {
  modal: AccountModalState;
  demo: boolean;
  plaidReady: boolean;
  plaidLoading: boolean;
  onClose: () => void;
  onConnectPlaid: () => void;
  onChooseManualLoan: () => void;
  onSavedLoan: (saved?: AccountDetail) => void;
}) {
  const theme = useTheme();
  const visible = modal !== null;
  const title =
    modal?.kind === 'loan-choose'
      ? 'Add a loan or mortgage'
      : modal?.kind === 'loan-manual'
        ? 'Add mortgage or loan'
        : modal?.kind === 'asset'
          ? modal.asset
            ? `Edit ${modal.asset.name}`
            : 'Add property or vehicle'
          : '';
  const subtitle =
    modal?.kind === 'loan-choose'
      ? 'Connect automatically if your lender supports Plaid, or track it by hand if not.'
      : modal?.kind === 'loan-manual'
        ? 'Enter your loan’s basics now — hover or tap any ⓘ for plain-English help.'
        : modal?.kind === 'asset'
          ? 'Count your home, vehicle, or other manual asset toward net worth.'
          : '';
  const isChooser = modal?.kind === 'loan-choose';

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.modalBackdrop} onPress={onClose} accessibilityLabel="Close dialog">
        <Pressable style={[styles.modalWrap, isChooser && styles.modalWrapCompact]} onPress={() => {}}>
          <ThemedView
            type="backgroundElement"
            style={[styles.modalSheet, { borderColor: theme.workspaceTrayBorder }]}>
            <View style={[styles.modalHeader, { borderBottomColor: theme.border }]}>
              <View style={styles.modalTitleBlock}>
                <ThemedText type="cardTitle">{title}</ThemedText>
                {!!subtitle && (
                  <View style={styles.subtitleRow}>
                    <ThemedText type="small" themeColor="textSecondary">
                      {subtitle}
                    </ThemedText>
                    {modal?.kind === 'loan-manual' && (
                      <Pressable onPress={onConnectPlaid} accessibilityRole="button">
                        <ThemedText type="smallBold" themeColor="tint">
                          Connect via Plaid instead →
                        </ThemedText>
                      </Pressable>
                    )}
                  </View>
                )}
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Close dialog"
                onPress={onClose}
                hitSlop={8}
                style={({ hovered, pressed }) => [
                  styles.closeBtn,
                  hovered && { backgroundColor: theme.backgroundSelected },
                  pressed && styles.pressed,
                ]}>
                <Icon name="close" size={18} themeColor="textSecondary" />
              </Pressable>
            </View>

            <ScrollView style={styles.modalScroll} contentContainerStyle={styles.modalScrollContent}>
              {modal?.kind === 'loan-choose' && (
                <LoanAddChooser
                  demo={demo}
                  plaidReady={plaidReady}
                  plaidLoading={plaidLoading}
                  onConnectPlaid={onConnectPlaid}
                  onChooseManual={onChooseManualLoan}
                />
              )}
              {modal?.kind === 'loan-manual' && <ManualLiabilityForm onDone={onSavedLoan} />}
              {modal?.kind === 'asset' && <AssetForm asset={modal.asset} onDone={onClose} />}
            </ScrollView>
          </ThemedView>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

/** Lets users pick Plaid or manual tracking when clicking "Add" inside Loans & mortgages. */
function LoanAddChooser({
  demo,
  plaidReady,
  plaidLoading,
  onConnectPlaid,
  onChooseManual,
}: {
  demo: boolean;
  plaidReady: boolean;
  plaidLoading: boolean;
  onConnectPlaid: () => void;
  onChooseManual: () => void;
}) {
  const theme = useTheme();
  const accents = useAccents();
  return (
    <View style={styles.chooserOptions}>
      <Pressable
        disabled={plaidLoading}
        onPress={onConnectPlaid}
        style={({ hovered, pressed }) => [
          styles.chooserCard,
          { backgroundColor: theme.background, borderColor: hovered ? accents.blue.fg : theme.border },
          (pressed || plaidLoading) && styles.pressed,
        ]}>
        <View style={[styles.addMenuBadge, { backgroundColor: accents.blue.bg }]}>
          <Icon name="link" size={17} color={accents.blue.fg} />
        </View>
        <View style={styles.grow}>
          <ThemedText type="smallBold">Connect lender via Plaid</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            {demo || !plaidReady
              ? 'Set up Plaid to sync loan balances, rates, and due dates automatically.'
              : 'Sync balance, interest rate, monthly payment, and due dates automatically.'}
          </ThemedText>
        </View>
        <Icon name="chevronRight" size={16} themeColor="textSecondary" />
      </Pressable>

      <Pressable
        onPress={onChooseManual}
        style={({ hovered, pressed }) => [
          styles.chooserCard,
          { backgroundColor: theme.background, borderColor: hovered ? accents.orange.fg : theme.border },
          pressed && styles.pressed,
        ]}>
        <View style={[styles.addMenuBadge, { backgroundColor: accents.orange.bg }]}>
          <Icon name="home" size={17} color={accents.orange.fg} />
        </View>
        <View style={styles.grow}>
          <ThemedText type="smallBold">Track manually</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            For servicers not on Plaid — enter balance, rate, P&I, escrow, and link to your home.
          </ThemedText>
        </View>
        <Icon name="chevronRight" size={16} themeColor="textSecondary" />
      </Pressable>
    </View>
  );
}

function Section({
  label,
  icon,
  total,
  liability,
  collapsed,
  onToggle,
  action,
  children,
}: {
  label: string;
  icon: IconName;
  total?: number;
  liability?: boolean;
  collapsed: boolean;
  onToggle: () => void;
  action?: ReactNode;
  children: ReactNode;
}) {
  const theme = useTheme();
  return (
    <View style={[styles.section, { borderColor: theme.border }]}>
      <View style={[styles.sectionHeader, { backgroundColor: theme.backgroundSelected }]}>
        <Pressable
          onPress={onToggle}
          accessibilityRole="button"
          accessibilityState={{ expanded: !collapsed }}
          accessibilityLabel={label}
          style={({ pressed }) => [styles.sectionToggle, pressed && styles.pressed]}>
          <Icon name={icon} size={18} themeColor="tint" />
          <ThemedText type="smallBold" style={styles.grow} numberOfLines={1}>
            {label}
          </ThemedText>
          {total !== undefined && (
            // Plaid reports liabilities as positive amounts owed.
            <ThemedText type="smallBold" themeColor={liability ? 'negative' : 'text'} style={styles.tabular}>
              {formatCurrency(total)}
            </ThemedText>
          )}
          <View style={collapsed && styles.flipped}>
            <Icon name="chevronDown" size={16} themeColor="textSecondary" />
          </View>
        </Pressable>
        {action && !collapsed && action}
      </View>
      {!collapsed && children}
    </View>
  );
}

function AccountRow({ row }: { row: Row }) {
  const theme = useTheme();
  const accent = useAccents().orange;
  const contentWidth = useContentWidth();
  const showReviewPill = row.needsReview && contentWidth >= 480;
  return (
    <Pressable
      onPress={row.onPress}
      style={({ hovered, pressed }) => [
        styles.row,
        { borderTopColor: theme.border },
        hovered && { backgroundColor: theme.background },
        pressed && styles.pressed,
      ]}
      accessibilityRole="link"
      accessibilityHint={row.hint}>
      <InstitutionAvatar name={row.institution} icon={row.icon} />
      <View style={styles.grow}>
        <Tooltip text={row.tooltip ?? row.name}>
          <ThemedText numberOfLines={2}>{row.name}</ThemedText>
        </Tooltip>
        {!!row.detail && (
          <Tooltip text={row.detail}>
            <ThemedText type="small" themeColor="textSecondary" numberOfLines={2}>
              {row.detail}
            </ThemedText>
          </Tooltip>
        )}
        {showReviewPill && (
          <View style={[styles.reviewPill, { backgroundColor: accent.bg }]}>
            <ThemedText type="small" numberOfLines={1} style={[styles.reviewPillText, { color: accent.fg }]}>
              Confirm type
            </ThemedText>
          </View>
        )}
      </View>
      <ThemedText style={styles.tabular}>{formatCurrency(row.value, row.currency)}</ThemedText>
      <Change percent={row.percent} liability={row.liability} style={styles.change} />
      <Icon name="chevronRight" size={16} themeColor="textSecondary" />
    </Pressable>
  );
}

function SubtypeReviewBanner({ accounts }: { accounts: Account[] }) {
  const accent = useAccents().orange;
  const first = accounts[0]!;
  const title =
    accounts.length === 1
      ? `Confirm account type for ${accountDisplayName(first)}`
      : `Confirm account types for ${accounts.length} investment accounts`;
  const body =
    accounts.length === 1
      ? 'Plaid didn’t report a specific plan type. Pick 401(k), 403(b), 457(b), IRA, Roth, or brokerage so retirement and tax estimates are accurate.'
      : `${accounts.map((a) => accountDisplayName(a)).join(', ')} don’t have a specific plan type from Plaid. Confirm them so retirement and tax estimates match.`;
  return (
    <View style={[styles.banner, { backgroundColor: accent.bg }]}>
      <Icon name="info" size={18} color={accent.fg} />
      <View style={styles.bannerText}>
        <ThemedText type="smallBold" style={{ color: accent.fg }}>
          {title}
        </ThemedText>
        <ThemedText type="small" themeColor="textSecondary" style={styles.bannerBody}>
          {body}
        </ThemedText>
      </View>
      <Button
        label={accounts.length === 1 ? 'Set account type' : 'Review first'}
        variant="secondary"
        size="small"
        onPress={() => router.push({ pathname: '/account/[id]', params: { id: first.id } })}
      />
    </View>
  );
}

function OverflowMenu({
  open,
  onOpenChange,
  items,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  items: { label: string; onPress: () => void }[];
}) {
  const theme = useTheme();
  return (
    // Raised so the open menu draws over the list.
    <View style={open && styles.raised}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="More actions"
        accessibilityState={{ expanded: open }}
        onPress={() => onOpenChange(!open)}
        style={({ hovered }) => [styles.more, hovered && { backgroundColor: theme.backgroundSelected }]}>
        <Icon name="more" size={18} themeColor="textSecondary" strokeWidth={2.5} />
      </Pressable>
      {open && (
        <View style={[styles.menu, { backgroundColor: theme.backgroundElement, borderColor: theme.border }]}>
          {items.map((item) => (
            <Pressable
              key={item.label}
              onPress={() => {
                onOpenChange(false);
                item.onPress();
              }}
              style={({ hovered }) => [styles.menuItem, hovered && { backgroundColor: theme.backgroundSelected }]}>
              <ThemedText type="small" numberOfLines={1}>
                {item.label}
              </ThemedText>
            </Pressable>
          ))}
        </View>
      )}
    </View>
  );
}

function ConnectionsBanner({
  items,
  attention,
  open,
  onToggle,
}: {
  items: PlaidItemSummary[];
  attention: number;
  open: boolean;
  onToggle: () => void;
}) {
  const accent = useAccents()[attention ? 'orange' : 'green'];
  const [title, body] =
    items.length === 0
      ? [
          'Link your first account.',
          'Connect banks, cards, brokerages and loans through Plaid. Meld only reads balances and transactions; it can’t move money.',
        ]
      : attention
        ? [
            `${attention} of your ${items.length} connections ${attention === 1 ? 'needs' : 'need'} attention.`,
            'Sign in again or refresh below to keep their balances current.',
          ]
        : [
            'Your accounts are securely connected with Plaid.',
            'Meld refreshes balances every few hours, and can only read your data; it can’t move money.',
          ];
  return (
    <View style={[styles.banner, { backgroundColor: accent.bg }]}>
      <Icon name={attention ? 'info' : 'lock'} size={18} color={accent.fg} />
      <View style={styles.grow}>
        <ThemedText type="small" style={{ color: accent.fg }}>
          {title}
        </ThemedText>
        <ThemedText type="small" themeColor="textSecondary" style={styles.bannerBody}>
          {body}
        </ThemedText>
      </View>
      {items.length > 0 && (
        <Button label={open ? 'Hide connections' : 'Manage connections'} variant="secondary" size="small" onPress={onToggle} />
      )}
    </View>
  );
}

function ConnectionRow({ item, onMessage }: { item: PlaidItemSummary; onMessage: (m: Message) => void }) {
  const theme = useTheme();
  const sync = useSyncItem();
  const remove = useRemoveItem();
  const name = item.institutionName ?? 'Unknown institution';
  const needsLogin = item.status === 'login_required';

  async function refresh() {
    try {
      const r = await sync.mutateAsync(item.id);
      onMessage({
        text: `${name} refreshed: ${r.added} new, ${r.modified} updated, ${r.removed} removed transactions.`,
      });
    } catch (e) {
      onMessage({ text: (e as Error).message, error: true });
    }
  }

  async function removeItem() {
    const ok = await confirm(
      `Remove ${name}?`,
      `This disconnects ${name} and deletes its ${item.accountCount} accounts and their transactions from Meld.`,
      'Remove',
    );
    if (!ok) return;
    try {
      await remove.mutateAsync(item.id);
      onMessage({ text: `${name} removed.` });
    } catch (e) {
      onMessage({ text: (e as Error).message, error: true });
    }
  }

  return (
    <View style={[styles.connection, { borderColor: theme.border }]}>
      <InstitutionAvatar name={name} />
      <View style={styles.grow}>
        <ThemedText type="smallBold">{name}</ThemedText>
        <ThemedText
          type="small"
          style={{ color: needsLogin || item.status === 'error' ? theme.warning : theme.textSecondary }}>
          {needsLogin
            ? 'Sign-in needed to keep syncing'
            : item.status === 'error'
              ? `Sync error: ${item.lastError ?? 'unknown'}`
              : `${item.accountCount} accounts · synced ${formatRelativeTime(item.lastSyncedAt)}`}
        </ThemedText>
      </View>
      <View style={styles.buttons}>
        {needsLogin ? (
          <PlaidLinkButton
            itemId={item.id}
            size="small"
            onLinked={() => onMessage({ text: `${name} reconnected.` })}
            onError={(text) => onMessage({ text, error: true })}
          />
        ) : (
          <Button label="Refresh" variant="secondary" size="small" loading={sync.isPending} onPress={refresh} />
        )}
        <Button label="Remove" variant="danger" size="small" loading={remove.isPending} onPress={removeItem} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  headerActions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Spacing.two },
  addBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.one + Spacing.half,
    paddingHorizontal: Spacing.three + Spacing.half,
    paddingVertical: Spacing.two + Spacing.one,
    borderRadius: Spacing.two,
    minHeight: 44,
  },
  addBtnText: { color: '#ffffff' },
  addBtnHover: { opacity: 0.92 },
  addMenu: {
    position: 'absolute',
    borderWidth: 1,
    borderRadius: Spacing.three,
    overflow: 'hidden',
    shadowColor: '#000',
    shadowOpacity: 0.14,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 6 },
    elevation: 8,
  },
  addMenuItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two + Spacing.one,
  },
  addMenuBadge: {
    width: 34,
    height: 34,
    borderRadius: Spacing.two,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(4, 8, 18, 0.68)',
    justifyContent: 'center',
    padding: Spacing.three,
  },
  modalWrap: {
    width: '100%',
    maxWidth: 760,
    maxHeight: '90%',
    alignSelf: 'center',
  },
  modalWrapCompact: {
    maxWidth: 560,
  },
  modalSheet: {
    borderRadius: Spacing.four,
    borderWidth: 1,
    padding: Spacing.four,
    gap: Spacing.three,
    maxHeight: '100%',
    shadowColor: '#000',
    shadowOpacity: 0.35,
    shadowRadius: 32,
    shadowOffset: { width: 0, height: 12 },
    elevation: 12,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.three,
    paddingBottom: Spacing.three,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  modalTitleBlock: {
    flex: 1,
    gap: Spacing.one,
  },
  subtitleRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: Spacing.two,
  },
  closeBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalScroll: {
    flexGrow: 0,
    flexShrink: 1,
    minHeight: 0,
  },
  modalScrollContent: {
    paddingTop: Spacing.one,
    paddingBottom: Spacing.two,
  },
  chooserOptions: {
    gap: Spacing.two + Spacing.half,
  },
  chooserCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    borderWidth: 1,
    borderRadius: Spacing.two + Spacing.half,
    padding: Spacing.three,
  },
  split: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.four },
  main: { flex: 1, minWidth: 0, gap: Spacing.three },
  side: { width: 380, gap: Spacing.three },
  allCard: { gap: Spacing.three },
  listHeader: {
    zIndex: 1,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.three,
  },
  chips: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Spacing.two },
  section: { borderWidth: 1, borderRadius: Spacing.three, overflow: 'hidden' },
  sectionHeader: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, paddingRight: Spacing.three },
  sectionToggle: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    paddingVertical: Spacing.two + Spacing.one,
    paddingLeft: Spacing.three,
  },
  flipped: { transform: [{ rotate: '180deg' }] },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    paddingVertical: Spacing.two + Spacing.one,
    paddingHorizontal: Spacing.three,
    borderTopWidth: 1,
  },
  grow: { flex: 1, minWidth: 0 },
  reviewPill: {
    alignSelf: 'flex-start',
    maxWidth: '100%',
    overflow: 'hidden',
    marginTop: 3,
    borderRadius: 999,
    paddingHorizontal: Spacing.two,
    paddingVertical: 1,
  },
  reviewPillText: { fontSize: 11, lineHeight: 15, fontWeight: 600 },
  tabular: { fontVariant: ['tabular-nums'], textAlign: 'right' },
  change: { width: 52 },
  empty: { padding: Spacing.three },
  more: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  raised: { zIndex: 10 },
  menu: {
    position: 'absolute',
    top: 36,
    right: 0,
    minWidth: 220,
    borderWidth: 1,
    borderRadius: Spacing.three,
    paddingVertical: Spacing.one,
    shadowColor: '#000',
    shadowOpacity: 0.08,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 4,
  },
  menuItem: { paddingVertical: Spacing.two, paddingHorizontal: Spacing.three },
  banner: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: Spacing.three,
    padding: Spacing.three,
    borderRadius: Spacing.three,
  },
  bannerText: { flex: 1, minWidth: 200 },
  bannerBody: { fontSize: 13 },
  connection: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: Spacing.three,
    padding: Spacing.three,
    borderWidth: 1,
    borderRadius: Spacing.three,
  },
  buttons: { flexDirection: 'row', gap: Spacing.two },
  pressed: { opacity: 0.6 },
});
