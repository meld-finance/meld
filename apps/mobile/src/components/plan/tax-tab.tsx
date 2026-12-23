import {
  accountDisplayName,
  EMPTY_TAX_SETTINGS,
  formatRealizedAccountsSummary,
  getDetectedWagesInputState,
  stateName,
  summarizeRealizedSalesByAccount,
  type TaxPlan,
  type TaxSettings,
  type TaxSuggestion,
  type WithholdingMode,
} from '@meld/shared';
import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, TextInput, useWindowDimensions, View, type TextInputProps } from 'react-native';

import { Button } from '@/components/button';
import { Card } from '@/components/card';
import { Segmented } from '@/components/cashflow/segmented';
import { Chip } from '@/components/chip';
import { Field, Row } from '@/components/form-fields';
import { Icon } from '@/components/icon';
import { WithTip, type Tip } from '@/components/info-tip';
import { InsightCallout, StatTile, TabHeading, TileRow } from '@/components/investments/common';
import { TaxBracketExplorer } from '@/components/plan/tax-brackets';
import { RealizedGainsImportModal } from '@/components/plan/realized-gains-import-modal';
import { BROKER_LABELS, RealizedSalesCard } from '@/components/plan/realized-sales-card';
import { checklistMeta, HarvestHoldingsList, partitionHarvestCandidates, showsChecklist, TaxChecklist } from '@/components/plan/tax-checklist';
import { buildTaxInputTips } from '@/components/plan/tax-tips';
import { useScreenScroll } from '@/components/screen';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useAccents } from '@/hooks/use-accents';
import { useTheme } from '@/hooks/use-theme';
import { useVizColors } from '@/hooks/use-viz-colors';
import { formatDate, formatWholeCurrency, plural } from '@/lib/format';
import { useDeleteRealizedGainsImport, useSaveTaxSettings, useSetChecklistDone, useTaxPlan } from '@/lib/queries';

const thisYear = new Date().getFullYear();
const YEARS = [
  { value: String(thisYear - 1), label: String(thisYear - 1) },
  { value: String(thisYear), label: String(thisYear) },
];

type TaxSubView = 'overview' | 'actions' | 'inputs';

const percent = (n: number | null) => (n === null ? '—' : `${(Math.round(n * 1000) / 10).toLocaleString('en-US')}%`);
const signed = (n: number) => `${n < 0 ? '−' : ''}${formatWholeCurrency(Math.abs(n))}`;

/** An estimate of the year's income tax, and moves that would lower it. */
export function TaxTab({ onShowProfile, onShowIncome }: { onShowProfile: () => void; onShowIncome: () => void }) {
  const [year, setYear] = useState(String(thisYear));
  const plan = useTaxPlan(Number(year));
  return (
    <>
      <TabHeading
        title="Taxes"
        subtitle="A simple ballpark estimate of US federal and state income tax from your profile, synced accounts and your tax inputs. Built for straightforward W-2 and investment situations — not tax advice."
        actions={<Segmented size="small" options={YEARS} value={year} onChange={setYear} />}
      />
      {plan.isPending ? (
        <ThemedText themeColor="textSecondary">Loading…</ThemedText>
      ) : plan.isError ? (
        <ThemedText themeColor="negative">Couldn’t load your tax estimate: {plan.error.message}</ThemedText>
      ) : (
        <TaxPlanView key={plan.data.year} plan={plan.data} onShowProfile={onShowProfile} onShowIncome={onShowIncome} />
      )}
    </>
  );
}

function TaxPlanView({
  plan,
  onShowProfile,
  onShowIncome,
}: {
  plan: TaxPlan;
  onShowProfile: () => void;
  onShowIncome: () => void;
}) {
  const theme = useTheme();
  const accents = useAccents();
  const accent = accents.orange;
  const { width: windowWidth } = useWindowDimensions();
  const narrowNav = windowWidth < 430;
  const screenScroll = useScreenScroll();
  const navBarY = useRef<number | null>(null);
  const [scrollTrigger, setScrollTrigger] = useState(0);
  const { federal, state } = plan;
  const save = useSaveTaxSettings(plan.year);
  const [view, setView] = useState<TaxSubView>('overview');
  const [inputsOpen, setInputsOpen] = useState(() => JSON.stringify(plan.settings) === JSON.stringify(EMPTY_TAX_SETTINGS));
  const [inputsSaved, setInputsSaved] = useState(false);
  const [importOpen, setImportOpen] = useState(false);

  const openSubView = (next: TaxSubView, scrollToNav = false) => {
    setView(next);
    if (scrollToNav) setScrollTrigger((n) => n + 1);
  };

  useEffect(() => {
    if (scrollTrigger === 0) return;
    const y = Math.max(0, (navBarY.current ?? 0) - Spacing.three);
    const id = requestAnimationFrame(() => screenScroll.scrollTo(y, false));
    return () => cancelAnimationFrame(id);
  }, [scrollTrigger, screenScroll]);

  const contractorProjected = Math.round(plan.detected.projectedContractorDeposits);
  const showUseContractor = plan.missing.includes('income') && contractorProjected > 0;
  const unclear = plan.unclearAccounts;
  const missingSubtitle =
    plan.missing.length === 1 && plan.missing[0] === 'filingStatus'
      ? 'The estimate needs your filing status from your profile.'
      : plan.missing.includes('filingStatus')
        ? 'The estimate needs your filing status from your profile and earned income from Cash Flow → Income (W-2 pay is auto-estimated when paychecks are detected).'
        : 'Add your W-2 cash pay or self-employment profit under Cash Flow → Income (or enter them in Tax inputs below).';

  const checklistSuggestionIds = new Set(plan.checklist.map((c) => c.suggestionId).filter((id): id is string => Boolean(id)));
  const doneChecklistSuggestionIds = new Set(
    plan.checklist.filter((c) => c.done).map((c) => c.suggestionId).filter((id): id is string => Boolean(id)),
  );
  const extraSuggestions = plan.suggestions.filter((s) => !checklistSuggestionIds.has(s.id));
  const extraWarnings = extraSuggestions.filter((s) => s.kind === 'warning');
  const extraNotes = extraSuggestions.filter((s) => s.kind !== 'warning');
  const openChecklistCount = plan.checklist.filter((c) => !c.done).length;
  const openActionCount = plan.checklist.length > 0 ? openChecklistCount : extraWarnings.length;
  const hasUrgentAction = plan.suggestions.some((s) => s.kind === 'warning' && !doneChecklistSuggestionIds.has(s.id));
  const hasHarvestChecklistItem = plan.checklist.some((c) => c.id === 'harvest-losses');
  const canHarvestThisYear = plan.asOf <= `${plan.year}-12-31`;
  const hasOverrides = JSON.stringify(plan.settings) !== JSON.stringify(EMPTY_TAX_SETTINGS);
  const meta = checklistMeta(plan);
  const countdownText =
    meta.toYearEnd >= 0
      ? meta.toYearEnd === 0
        ? 'Year ends today'
        : `${meta.toYearEnd} day${meta.toYearEnd === 1 ? '' : 's'} left`
      : meta.nextDeadlineDays !== null
        ? `${meta.nextDeadlineDays} days to next deadline`
        : '';

  const hasEstimate = Boolean(federal && plan.totalTax !== null);
  const estimatedSalesList = plan.realizedSales.filter((s) => s.source === 'estimated');
  const estimatedByAccount = summarizeRealizedSalesByAccount(estimatedSalesList);
  const estimatedAccountsLabel = formatRealizedAccountsSummary(estimatedByAccount);

  const marginalCaption = federal
    ? [
        `Fed ${percent(federal.bracketRate)} ord`,
        `${percent(federal.capitalGainsBracketRate)} LTCG`,
        state && state.method !== 'none' ? `${state.state} ${percent(state.bracketRate)}` : null,
        federal.niitRoom === 0 ? '+3.8% NIIT' : null,
      ]
        .filter(Boolean)
        .join(' · ')
    : undefined;

  return (
    <>
      {unclear.length > 0 && (
        <Card style={{ borderColor: accent.fg }}>
          <View style={styles.unclearBanner}>
            <View style={[styles.unclearIcon, { backgroundColor: accent.bg }]}>
              <Icon name="info" size={18} color={accent.fg} />
            </View>
            <View style={styles.unclearBody}>
              <ThemedText type="smallBold">
                {unclear.length === 1
                  ? `Confirm account type for ${accountDisplayName(unclear[0]!)}`
                  : `Confirm account types for ${unclear.length} investment accounts`}
              </ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                Plaid didn’t report a specific plan type for {unclear.map((a) => accountDisplayName(a)).join(', ')}. Confirming whether{' '}
                {unclear.length === 1 ? 'it’s' : 'they’re'} a 401(k), 403(b), 457(b), IRA, Roth, or brokerage updates
                taxable dividend/gain detection and contribution limit tracking.
              </ThemedText>
              <View style={styles.buttons}>
                <Button
                  label="Set account type"
                  variant="secondary"
                  size="small"
                  onPress={() =>
                    router.push(
                      unclear.length === 1
                        ? { pathname: '/account/[id]', params: { id: unclear[0]!.id } }
                        : '/accounts',
                    )
                  }
                />
              </View>
            </View>
          </View>
        </Card>
      )}

      {plan.missing.length > 0 && (
        <>
          {showsChecklist(plan) ? (
            <TaxChecklist plan={plan} onShowProfile={onShowProfile} onShowIncome={onShowIncome} />
          ) : (
            <Card title="A couple of details first" subtitle={missingSubtitle}>
              {showUseContractor && (
                <ThemedText type="small" themeColor="textSecondary">
                  Detected {formatWholeCurrency(plan.detected.contractorDeposits)} in contractor deposits
                  {plan.elapsed < 1 ? ` (~${formatWholeCurrency(contractorProjected)}/yr pace)` : ''} before business expenses.
                </ThemedText>
              )}
              {save.isError && <ThemedText themeColor="negative">{save.error.message}</ThemedText>}
              <View style={styles.buttons}>
                {plan.missing.includes('filingStatus') && <Button label="Open profile" size="small" onPress={onShowProfile} />}
                {plan.missing.includes('income') && (
                  <Button
                    label="Set earned income"
                    size="small"
                    variant={plan.missing.includes('filingStatus') ? 'secondary' : 'primary'}
                    onPress={onShowIncome}
                  />
                )}
                {showUseContractor && (
                  <Button
                    label={`Use detected (${formatWholeCurrency(contractorProjected)})`}
                    variant="secondary"
                    size="small"
                    loading={save.isPending}
                    onPress={() =>
                      save.mutate({
                        ...plan.settings,
                        selfEmploymentIncome: contractorProjected,
                        yourSelfEmploymentIncome: null,
                        partnerSelfEmploymentIncome: null,
                      })
                    }
                  />
                )}
              </View>
            </Card>
          )}
          {canHarvestThisYear && (plan.harvest.length > 0 || plan.harvestedSales.length > 0) && <HarvestCard plan={plan} />}
          {(plan.realizedSales.length > 0 || plan.realizedImports.length > 0) && (
            <RealizedSalesCard plan={plan} onUploadCsv={() => setImportOpen(true)} />
          )}
          <TaxInputs
            key={`${plan.incomeSources.includePartner}:${plan.incomeSources.hasPartner}:${JSON.stringify(plan.settings)}`}
            plan={plan}
            open={inputsOpen}
            onToggle={() => setInputsOpen((o) => !o)}
            onUploadCsv={() => setImportOpen(true)}
            saved={inputsSaved}
            onSaved={setInputsSaved}
          />
          <LimitationsAndNotesCard notes={plan.notes} />
        </>
      )}

      {hasEstimate && federal && plan.totalTax !== null && (
        <>
          <TileRow>
            <StatTile
              label={`Estimated ${plan.year} tax`}
              value={plan.totalTax}
              caption={`Federal ${formatWholeCurrency(federal.total)}${state ? ` · ${state.state} ${formatWholeCurrency(state.total)}` : ''}`}
            />
            <StatTile label="Effective rate" value={percent(plan.effectiveRate)} caption="Total tax over gross income" />
            <StatTile
              label="Marginal rate"
              value={percent(plan.marginalRate)}
              caption={marginalCaption}
              tip={{
                title: 'Why rates differ by income type',
                body: 'Ordinary income (wages, interest, short-term gains) is taxed in your ordinary federal bracket.\n\nLong-term gains and qualified dividends use lower 0% / 15% / 20% federal rates. Most states tax all gains at your ordinary state rate.',
              }}
            />
            <StatTile
              label={plan.balanceDue === null ? 'At filing' : plan.balanceDue > 0 ? 'Projected to owe' : 'Projected refund'}
              value={plan.balanceDue === null ? '—' : formatWholeCurrency(Math.abs(plan.balanceDue))}
              tone={
                plan.balanceDue === null
                  ? undefined
                  : plan.balanceDue > 1_000
                    ? 'warning'
                    : plan.balanceDue < 0
                      ? 'positive'
                      : undefined
              }
              caption={
                plan.balanceDue === null
                  ? 'Tap to enter withholding'
                  : plan.settings.withholdingMode === 'full_year' || plan.elapsed >= 1
                    ? 'After entered withholding & estimates'
                    : 'After withholding at this pace'
              }
              onPress={plan.balanceDue === null ? () => openSubView('inputs', true) : undefined}
            />
          </TileRow>

          {!state && (
            <View style={[styles.stateBanner, { backgroundColor: theme.backgroundElement, borderColor: theme.border }]}>
              <ThemedText type="small" themeColor="textSecondary" style={styles.stateBannerText}>
                Add your US state in Profile to include state income tax across all 50 states and DC.
              </ThemedText>
              <Button label="Set state in profile" size="small" variant="secondary" onPress={onShowProfile} />
            </View>
          )}

          <View
            style={styles.navBar}
            onLayout={(e) => {
              navBarY.current = e.nativeEvent.layout.y;
            }}>
            <Segmented<TaxSubView>
              scrollable
              size={narrowNav ? 'small' : 'default'}
              options={[
                { value: 'overview', label: 'Overview' },
                {
                  value: 'actions',
                  label: openActionCount > 0 ? `${narrowNav ? 'Actions' : 'Action plan'} (${openActionCount})` : narrowNav ? 'Actions' : 'Action plan',
                  showDot: hasUrgentAction,
                  activeColor: hasUrgentAction ? accents.orange.fg : undefined,
                },
                { value: 'inputs', label: 'Tax inputs', showDot: hasOverrides },
              ]}
              value={view}
              onChange={(next) => openSubView(next, false)}
            />
            {view === 'overview' && meta.totalCount > 0 && (
              <Pressable
                accessibilityRole="button"
                onPress={() => openSubView('actions', false)}
                style={({ hovered, pressed }) => [
                  styles.statusPill,
                  {
                    backgroundColor: theme.backgroundElement,
                    borderColor: hovered ? theme.tint : theme.border,
                    opacity: pressed ? 0.75 : 1,
                  },
                ]}>
                <ThemedText type="small" themeColor="textSecondary">
                  {countdownText ? `${countdownText} · ` : ''}
                  {meta.doneCount}/{meta.totalCount} done →
                </ThemedText>
              </Pressable>
            )}
          </View>

          {view === 'overview' && (
            <>
              {plan.settings.realizedGainsOverride === null && plan.detected.estimatedSales > 0 && (
                <Card style={{ borderColor: accent.fg }}>
                  <View style={styles.unclearBanner}>
                    <View style={[styles.unclearIcon, { backgroundColor: accent.bg }]}>
                      <Icon name="info" size={18} color={accent.fg} />
                    </View>
                    <View style={styles.unclearBody}>
                      <ThemedText type="smallBold">
                        {plan.detected.basisMismatch
                          ? `Cost basis mismatch on ${plural(plan.detected.estimatedSales, 'estimated sale')}`
                          : plan.detected.verifiedSales > 0
                            ? `${plural(plan.detected.estimatedSales, 'sale')} still estimated with average cost`
                            : 'Realized gains are estimated with average cost'}
                      </ThemedText>
                      <ThemedText type="small" themeColor="textSecondary">
                        {estimatedAccountsLabel
                          ? `${plan.detected.verifiedSales > 0 ? 'Still estimated in' : 'Estimated in'} ${estimatedAccountsLabel}. `
                          : ''}
                        {plan.detected.basisMismatch
                          ? 'Plaid’s current holding cost basis doesn’t match average cost, so specific lots were likely sold. '
                          : ''}
                        Plaid doesn’t report which tax lots were sold
                        {plan.detected.verifiedSales > 0
                          ? ` (${plan.detected.verifiedSales} of ${plan.detected.sales} sales verified by CSV)`
                          : ''}
                        , which can swing your tax estimate dramatically. Upload a YTD realized-gains CSV{' '}
                        {estimatedByAccount.length === 1
                          ? 'for that account'
                          : estimatedByAccount.length > 1
                            ? 'for those accounts'
                            : 'from your broker'}{' '}
                        or enter broker totals.
                      </ThemedText>
                      <View style={styles.buttons}>
                        <Button label="Upload broker CSV" variant="secondary" size="small" onPress={() => setImportOpen(true)} />
                        <Button label="Enter broker totals" variant="secondary" size="small" onPress={() => openSubView('inputs', true)} />
                      </View>
                    </View>
                  </View>
                </Card>
              )}

              <TaxBracketExplorer plan={plan} onShowProfile={onShowProfile} />

              <View style={styles.columns}>
                <IncomeCard
                  plan={plan}
                  onShowIncome={onShowIncome}
                  onEditInputs={() => openSubView('inputs', true)}
                  style={styles.half}
                />
                <TaxCard plan={plan} style={styles.half} />
              </View>

              <RealizedSalesCard plan={plan} onUploadCsv={() => setImportOpen(true)} />

              {(plan.checklist.length > 0 || extraSuggestions.length > 0 || (canHarvestThisYear && (plan.harvest.length > 0 || plan.harvestedSales.length > 0))) && (
                <ActionPlanPreview
                  plan={plan}
                  extraWarnings={extraWarnings}
                  extraNotesCount={extraNotes.length}
                  onOpenActions={() => openSubView('actions', true)}
                />
              )}

              <LimitationsAndNotesCard notes={plan.notes} />
            </>
          )}

          {view === 'actions' && (
            <>
              {extraWarnings.length > 0 && (
                <Suggestions
                  suggestions={extraWarnings}
                  title="Needs attention"
                  subtitle="Items to review before filing — estimates only, not tax advice."
                />
              )}
              <TaxChecklist plan={plan} onShowProfile={onShowProfile} onShowIncome={onShowIncome} />
              {extraNotes.length > 0 && (
                <Suggestions
                  suggestions={extraNotes}
                  title={showsChecklist(plan) ? 'Good to know' : 'Common planning checks'}
                  subtitle={
                    showsChecklist(plan)
                      ? 'Context and reminders without a checklist deadline — estimates only, not tax advice.'
                      : 'Simple rules applied to your numbers for common W-2 and investment moves—estimates only, not tax advice. Confirm with tax software or a CPA before acting.'
                  }
                />
              )}
              {canHarvestThisYear && !hasHarvestChecklistItem && (plan.harvest.length > 0 || plan.harvestedSales.length > 0) && <HarvestCard plan={plan} />}
              {!showsChecklist(plan) && extraSuggestions.length === 0 && (!canHarvestThisYear || (plan.harvest.length === 0 && plan.harvestedSales.length === 0)) && (
                <Card
                  title="Nothing left for this tax year"
                  subtitle={`All ${plan.year} planning deadlines have passed and no extra checks apply.`}>
                  {null}
                </Card>
              )}
            </>
          )}

          {view === 'inputs' && (
            <TaxInputs
              key={`${plan.incomeSources.includePartner}:${plan.incomeSources.hasPartner}:${JSON.stringify(plan.settings)}`}
              plan={plan}
              open={true}
              standalone
              onUploadCsv={() => setImportOpen(true)}
              saved={inputsSaved}
              onSaved={setInputsSaved}
            />
          )}
        </>
      )}

      <RealizedGainsImportModal
        visible={importOpen}
        year={plan.year}
        estimatedSales={estimatedSalesList}
        onClose={() => setImportOpen(false)}
      />
    </>
  );
}

function ActionPlanPreview({
  plan,
  extraWarnings,
  extraNotesCount,
  onOpenActions,
}: {
  plan: TaxPlan;
  extraWarnings: TaxSuggestion[];
  extraNotesCount: number;
  onOpenActions: () => void;
}) {
  const theme = useTheme();
  const accents = useAccents();
  const toggle = useSetChecklistDone(plan.year);
  const meta = checklistMeta(plan);
  const openItems = plan.checklist.filter((c) => !c.done);

  const maxRows = 4;
  const shownWarnings = extraWarnings.slice(0, maxRows);
  const shownChecklist = openItems.slice(0, Math.max(0, maxRows - shownWarnings.length));
  const remainingCount = Math.max(0, openItems.length - shownChecklist.length) + Math.max(0, extraWarnings.length - shownWarnings.length);
  const canHarvestThisYear = plan.asOf <= `${plan.year}-12-31`;
  const hasHarvestChecklistItem = plan.checklist.some((c) => c.id === 'harvest-losses');
  const { readyTotal, washTotal, totalCount: harvestCount } = partitionHarvestCandidates(plan.harvest);
  const harvestedTotal = plan.harvestSummary.harvestedLossesYtd;
  const harvestNote =
    !canHarvestThisYear || (harvestCount === 0 && harvestedTotal === 0)
      ? null
      : hasHarvestChecklistItem
        ? washTotal > 0
          ? `${formatWholeCurrency(washTotal)} more in 30-day wash-sale window`
          : null
        : harvestCount > 0
          ? `${formatWholeCurrency(readyTotal || washTotal)} unrealized losses to review`
          : `${formatWholeCurrency(harvestedTotal)} losses harvested YTD`;

  const subtitleParts: string[] = [];
  if (meta.toYearEnd >= 0) subtitleParts.push(`${meta.toYearEnd} day${meta.toYearEnd === 1 ? '' : 's'} left in ${plan.year}`);
  else if (meta.nextDeadlineDays !== null) subtitleParts.push(`${meta.nextDeadlineDays} days to next deadline`);
  if (meta.totalCount > 0) subtitleParts.push(`${meta.doneCount} of ${meta.totalCount} done`);
  else if (extraWarnings.length + extraNotesCount > 0) {
    const n = extraWarnings.length + extraNotesCount;
    subtitleParts.push(`${n} planning check${n === 1 ? '' : 's'}`);
  }

  return (
    <Card
      title="Action plan"
      subtitle={subtitleParts.join(' · ') || 'Upcoming tax deadlines and moves'}
      action={<Button label="Open action plan" variant="secondary" size="small" onPress={onOpenActions} />}>
      <View>
        {shownWarnings.map((w) => (
          <Pressable
            key={`warn-${w.id}`}
            accessibilityRole="button"
            onPress={onOpenActions}
            style={({ hovered, pressed }) => [
              styles.previewRow,
              { borderTopColor: theme.border },
              hovered && { opacity: 0.85 },
              pressed && { opacity: 0.7 },
            ]}>
            <View style={[styles.previewBadge, { backgroundColor: accents.orange.bg }]}>
              <Icon name="info" size={14} color={accents.orange.fg} />
            </View>
            <View style={styles.previewText}>
              <ThemedText type="smallBold" numberOfLines={1}>
                {w.title}
              </ThemedText>
              <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
                Needs attention · see details in Action plan
              </ThemedText>
            </View>
            <Icon name="chevronRight" size={16} themeColor="textSecondary" />
          </Pressable>
        ))}

        {shownChecklist.map((item) => (
          <View key={item.id} style={[styles.previewRow, { borderTopColor: theme.border }]}>
            <Pressable
              accessibilityRole="checkbox"
              accessibilityState={{ checked: item.done }}
              accessibilityLabel={item.title}
              hitSlop={8}
              onPress={() => toggle.mutate({ id: item.id, done: !item.done })}
              style={[
                styles.previewCheck,
                {
                  borderColor: item.done ? accents.green.fg : theme.textSecondary,
                  backgroundColor: item.done ? accents.green.fg : 'transparent',
                },
              ]}>
              {item.done && <Icon name="check" size={13} color={theme.background} strokeWidth={2.5} />}
            </Pressable>
            <View style={styles.previewText}>
              <ThemedText type="smallBold" numberOfLines={1}>
                {item.title}
              </ThemedText>
              <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
                {item.dueLabel} · {formatDate(item.due)}
              </ThemedText>
            </View>
            {item.impact !== null && item.impact > 0 && (
              <View style={[styles.savePill, { backgroundColor: accents.green.bg }]}>
                <ThemedText type="smallBold" style={{ color: accents.green.fg }}>
                  Saves ~{formatWholeCurrency(item.impact)}
                </ThemedText>
              </View>
            )}
          </View>
        ))}

        {shownWarnings.length === 0 && shownChecklist.length === 0 && (
          <ThemedText type="small" themeColor="textSecondary">
            {meta.totalCount > 0 && meta.doneCount === meta.totalCount
              ? `All ${meta.totalCount} checklist items ticked off.`
              : canHarvestThisYear && harvestCount > 0
                ? 'Review planning checks and harvestable holdings in the Action plan tab.'
                : 'Review planning notes in the Action plan tab.'}
          </ThemedText>
        )}
      </View>

      {(remainingCount > 0 || harvestNote !== null) && (
        <ThemedText type="small" themeColor="textSecondary">
          {[remainingCount > 0 ? `+${remainingCount} more item${remainingCount === 1 ? '' : 's'}` : null, harvestNote].filter(Boolean).join(' · ')}
        </ThemedText>
      )}
    </Card>
  );
}

const ICONS = { warning: 'info', save: 'sparkles', info: 'info' } as const;
const ACCENTS = { warning: 'orange', save: 'green', info: 'blue' } as const;

function Suggestions({ suggestions, title, subtitle }: { suggestions: TaxSuggestion[]; title: string; subtitle: string }) {
  if (!suggestions.length) return null;
  return (
    <View style={styles.suggestions}>
      <ThemedText type="cardTitle">{title}</ThemedText>
      <ThemedText type="small" themeColor="textSecondary">
        {subtitle}
      </ThemedText>
      {suggestions.map((s) => (
        <InsightCallout
          key={s.id}
          icon={ICONS[s.kind]}
          accent={ACCENTS[s.kind]}
          title={s.impact !== null && s.impact > 0 ? `${s.title} · saves about ${formatWholeCurrency(s.impact)}` : s.title}
          body={s.detail}
          question={s.question}
          action="Ask"
        />
      ))}
    </View>
  );
}

function IncomeCard({
  plan,
  onShowIncome,
  onEditInputs,
  style,
}: {
  plan: TaxPlan;
  onShowIncome: () => void;
  onEditInputs: () => void;
  style?: object;
}) {
  const theme = useTheme();
  const viz = useVizColors();
  const save = useSaveTaxSettings(plan.year);
  const income = plan.income!;
  const d = plan.detected;
  const projected = plan.elapsed < 1;
  const contractorProjected = Math.round(d.projectedContractorDeposits);
  const enteredGross =
    plan.incomeSources.wages === 'override' || plan.incomeSources.wages === 'profile'
      ? plan.incomeSources.resolvedWagesGross
      : 0;
  const showContractorStrip = d.contractorDeposits > 0 && income.selfEmployment === 0;
  const showPaycheckMismatchStrip =
    d.paychecks > 0 &&
    plan.incomeSources.wages !== 'estimated' &&
    enteredGross < d.projectedPaychecks &&
    d.estimatedGrossWages > 0;

  const deductionParts = [
    income.pretax401k > 0 ? `${formatWholeCurrency(income.pretax401k)} pre-tax 401(k)` : null,
    income.pretaxBenefits > 0 ? `${formatWholeCurrency(income.pretaxBenefits)} pre-tax benefits` : null,
  ].filter(Boolean);
  const pretaxNote = deductionParts.length > 0 ? `, less ${deductionParts.join(' & ')}` : '';
  const partnerLabel = plan.incomeSources.partnerName ?? 'Partner';
  const hasYouWagesOverride = plan.incomeSources.includePartner && plan.settings.yourWagesOverride !== null;
  const hasPartnerWagesOverride = plan.incomeSources.includePartner && plan.settings.partnerWagesOverride !== null;
  const wagesOverridePrefix =
    hasYouWagesOverride && !hasPartnerWagesOverride && plan.incomeSources.partnerProfileWages !== null
      ? `${plan.year} override + ${partnerLabel} baseline`
      : !hasYouWagesOverride && hasPartnerWagesOverride && plan.incomeSources.yourProfileWages !== null
        ? `Your baseline + ${partnerLabel} ${plan.year} override`
        : `${plan.year} override`;
  const wagesNote =
    plan.incomeSources.wages === 'estimated'
      ? `Auto-estimated (~${formatWholeCurrency(d.estimatedGrossWages)} gross from ${formatWholeCurrency(d.paychecks)} net paychecks${pretaxNote})`
      : plan.incomeSources.wages === 'override'
        ? `${wagesOverridePrefix} (${formatWholeCurrency(plan.incomeSources.resolvedWagesGross)} gross${pretaxNote})`
        : plan.incomeSources.wages === 'profile'
          ? `From Income baseline (${formatWholeCurrency(plan.incomeSources.profileWages ?? 0)} gross${pretaxNote})`
          : undefined;
  const showWagesRow = income.wages !== 0 || d.paychecks > 0 || plan.incomeSources.wages !== 'none';
  const equityRsuTotal = d.rsuVestedYtd + d.rsuScheduledRemaining;
  const additionalRsu = plan.settings.additionalRsuIncome ?? 0;
  const rsuNote =
    equityRsuTotal > 0 && additionalRsu > 0
      ? `${formatWholeCurrency(equityRsuTotal)} from Equity + ${formatWholeCurrency(additionalRsu)} other vested RSUs`
      : additionalRsu > 0
        ? `From ${plan.year} tax inputs (not tracked in Equity)`
        : `${formatWholeCurrency(d.rsuVestedYtd)} vested so far, ${formatWholeCurrency(d.rsuScheduledRemaining)} scheduled · from Equity`;
  const hasYouSeOverride = plan.incomeSources.includePartner && plan.settings.yourSelfEmploymentIncome !== null;
  const hasPartnerSeOverride = plan.incomeSources.includePartner && plan.settings.partnerSelfEmploymentIncome !== null;
  const seOverrideNote =
    hasYouSeOverride && !hasPartnerSeOverride && plan.incomeSources.partnerProfileSelfEmployment !== null
      ? `${plan.year} override + ${partnerLabel} baseline`
      : !hasYouSeOverride && hasPartnerSeOverride && plan.incomeSources.yourProfileSelfEmployment !== null
        ? `Your baseline + ${partnerLabel} ${plan.year} override`
        : `${plan.year} override`;
  const lossLimit = plan.filingStatus === 'married_separate' ? 1_500 : 3_000;
  const stCarryIn = plan.settings.capitalLossCarryforward?.shortTerm ?? 0;
  const ltCarryIn = plan.settings.capitalLossCarryforward?.longTerm ?? 0;
  const totalCarryIn = stCarryIn + ltCarryIn;
  const totalNetLoss = income.capitalLossDeduction + income.capitalLossCarryforward;
  const hasCarryOut = income.capitalLossCarryforward > 0;
  const stLtNote = (stAmt: number, ltAmt: number) =>
    [
      stAmt > 0 ? `${formatWholeCurrency(stAmt)} short-term` : null,
      ltAmt > 0 ? `${formatWholeCurrency(ltAmt)} long-term` : null,
    ]
      .filter(Boolean)
      .join(', ');
  const netLossParts = stLtNote(Math.max(0, -income.shortTermGains), Math.max(0, -income.longTermGains));
  const carryOutParts = stLtNote(income.shortTermLossCarryforwardOut, income.longTermLossCarryforwardOut);
  const round2 = (n: number) => Math.round(n * 100) / 100;
  const override = plan.settings.realizedGainsOverride;
  const rawSt = plan.calcInputs?.shortTermGains ?? d.realizedShortTerm;
  const rawLt = plan.calcInputs?.longTermGains ?? d.realizedLongTerm + d.capitalGainDistributions;
  const rawLtSales = override ? override.longTerm : d.realizedLongTerm;
  const projectedLtDist = Math.max(0, round2(rawLt - rawLtSales));
  const stAfterCarry = rawSt - stCarryIn;
  const ltAfterCarry = rawLt - ltCarryIn;
  const stOffsettingLt = stAfterCarry < 0 && ltAfterCarry > 0 ? Math.min(-stAfterCarry, ltAfterCarry) : 0;
  const ltOffsettingSt = ltAfterCarry < 0 && stAfterCarry > 0 ? Math.min(-ltAfterCarry, stAfterCarry) : 0;

  const gainsSourceTag = override
    ? 'broker override'
    : d.sales === 0
      ? null
      : d.verifiedSales > 0 && d.estimatedSales === 0
        ? 'CSV'
        : d.verifiedSales > 0
          ? `${d.verifiedSales} CSV, ${d.estimatedSales} est.`
          : 'est. avg. cost';
  const cleanSourceNote = override
    ? 'From your broker'
    : d.sales === 0
      ? '$0 realized'
      : d.verifiedSales > 0 && d.estimatedSales === 0
        ? 'Verified from CSV'
        : d.verifiedSales > 0
          ? `${d.verifiedSales} CSV, ${d.estimatedSales} est.`
          : 'Estimated (avg. cost, unverified)';
  const otherTermOffsetText = (otherTerm: 'ST' | 'LT', amount: number, otherRaw: number, otherCarry: number) => {
    if (otherCarry >= 1 && otherRaw >= 0) return `less ${formatWholeCurrency(amount)} ${otherTerm} carryforward`;
    if (otherCarry >= 1 && otherRaw < 0) return `less ${formatWholeCurrency(amount)} ${otherTerm} losses & carryforward`;
    return `less ${formatWholeCurrency(amount)} ${otherTerm} losses`;
  };

  const ltGainRowLabel = stOffsettingLt >= 1 || ltCarryIn >= 1 ? 'Net long-term gains' : 'Long-term gains';
  const ltGainRowNote =
    stOffsettingLt >= 1 || ltCarryIn >= 1 || projectedLtDist >= 1
      ? [
          override || d.sales > 0
            ? `${signed(rawLtSales)} ${override ? 'broker override' : `realized (${gainsSourceTag})`}`
            : null,
          projectedLtDist >= 1
            ? `${override || d.sales > 0 ? '+' : ''}${formatWholeCurrency(projectedLtDist)} fund distributions`
            : null,
          ltCarryIn >= 1 ? `less ${formatWholeCurrency(ltCarryIn)} LT carryforward` : null,
          stOffsettingLt >= 1 ? otherTermOffsetText('ST', stOffsettingLt, rawSt, stCarryIn) : null,
        ]
          .filter(Boolean)
          .join(' · ')
      : cleanSourceNote;

  const stGainRowLabel = ltOffsettingSt >= 1 || stCarryIn >= 1 ? 'Net short-term gains' : 'Short-term gains';
  const stGainRowNote =
    ltOffsettingSt >= 1 || stCarryIn >= 1
      ? [
          override || d.sales > 0 ? `${signed(rawSt)} ${override ? 'broker override' : `realized (${gainsSourceTag})`}` : null,
          stCarryIn >= 1 ? `less ${formatWholeCurrency(stCarryIn)} ST carryforward` : null,
          ltOffsettingSt >= 1 ? otherTermOffsetText('LT', ltOffsettingSt, rawLt, ltCarryIn) : null,
        ]
          .filter(Boolean)
          .join(' · ')
      : cleanSourceNote;

  const stLossRowLabel = stOffsettingLt >= 1 ? 'Net short-term losses' : 'Short-term losses';
  const stLossRowNote =
    stOffsettingLt >= 1 || stCarryIn >= 1
      ? [
          override || d.sales > 0 ? `${signed(rawSt)} ${override ? 'broker override' : `realized (${gainsSourceTag})`}` : null,
          stCarryIn >= 1 ? `incl. ${formatWholeCurrency(stCarryIn)} ST carryforward` : null,
          stOffsettingLt >= 1 ? `offset ${formatWholeCurrency(stOffsettingLt)} LT gains` : null,
        ]
          .filter(Boolean)
          .join(' · ')
      : cleanSourceNote;

  const ltLossRowLabel = ltOffsettingSt >= 1 ? 'Net long-term losses' : 'Long-term losses';
  const ltLossRowNote =
    ltOffsettingSt >= 1 || ltCarryIn >= 1
      ? [
          override || d.sales > 0
            ? `${signed(rawLtSales)} ${override ? 'broker override' : `realized (${gainsSourceTag})`}`
            : null,
          projectedLtDist >= 1
            ? `${override || d.sales > 0 ? '+' : ''}${formatWholeCurrency(projectedLtDist)} fund distributions`
            : null,
          ltCarryIn >= 1 ? `incl. ${formatWholeCurrency(ltCarryIn)} LT carryforward` : null,
          ltOffsettingSt >= 1 ? `offset ${formatWholeCurrency(ltOffsettingSt)} ST gains` : null,
        ]
          .filter(Boolean)
          .join(' · ')
      : cleanSourceNote;

  const showZeroNetted =
    !hasCarryOut &&
    income.shortTermGains === 0 &&
    income.longTermGains === 0 &&
    (totalCarryIn > 0 || (rawSt !== 0 && rawLt !== 0 && Math.sign(rawSt) !== Math.sign(rawLt)));

  type IncomeRow = [string, number, string?, boolean?];
  const ordinaryRows: IncomeRow[] = [
    ['Wages', income.wages, wagesNote, showWagesRow],
    ['RSU vesting', income.rsuVesting, rsuNote],
    [
      'Self-employment',
      income.selfEmployment,
      plan.incomeSources.selfEmployment === 'override' ? seOverrideNote : 'From Income baseline',
    ],
    ['Interest', income.interest, `${formatWholeCurrency(d.interest)} so far`],
    ['Ordinary dividends', income.ordinaryDividends, `${formatWholeCurrency(d.ordinaryDividends)} so far`],
    ...(hasCarryOut
      ? [
          [
            'Capital loss deduction',
            -income.capitalLossDeduction,
            `${formatWholeCurrency(totalNetLoss)} net loss${netLossParts ? ` (${netLossParts})` : ''} · capped at ${formatWholeCurrency(lossLimit)}/yr${totalCarryIn > 0 ? ` · incl. ${formatWholeCurrency(totalCarryIn)} prior carryforward` : ''}`,
            true,
          ] as IncomeRow,
        ]
      : [
          [
            income.shortTermGains < 0 ? stLossRowLabel : stGainRowLabel,
            income.shortTermGains,
            income.shortTermGains < 0 ? stLossRowNote : stGainRowNote,
          ] as IncomeRow,
          ...(income.longTermGains < 0
            ? [[ltLossRowLabel, income.longTermGains, ltLossRowNote] as IncomeRow]
            : []),
          ...(showZeroNetted
            ? [
                [
                  'Net capital gains',
                  0,
                  totalCarryIn > 0 ? 'Gains fully offset by losses and prior-year carryforward' : 'Gains fully offset by realized capital losses',
                  true,
                ] as IncomeRow,
              ]
            : []),
        ]),
    ['Other income', income.other],
    ['HSA (deducted)', -income.hsa],
  ];

  const preferentialRows: IncomeRow[] = [
    ['Qualified dividends', income.qualifiedDividends, `${formatWholeCurrency(d.qualifiedDividends)} so far, taxable accounts`],
    ...(income.longTermGains > 0
      ? [[ltGainRowLabel, income.longTermGains, ltGainRowNote] as IncomeRow]
      : []),
  ];

  const visibleOrdinary = ordinaryRows.filter(([, amount, , force]) => force || amount !== 0);
  const visiblePreferential = preferentialRows.filter(([, amount, , force]) => force || amount !== 0);
  const hasBothGroups = visibleOrdinary.length > 0 && visiblePreferential.length > 0;
  const ordSum = visibleOrdinary.reduce((s, [, a]) => s + a, 0);
  const prefSum = visiblePreferential.reduce((s, [, a]) => s + a, 0);
  const showOrdinarySubtotal = hasBothGroups && Math.abs(ordSum + prefSum - plan.federal!.agi) <= 2;

  const comparisonParts = [
    !showPaycheckMismatchStrip && d.paychecks > 0 ? `${formatWholeCurrency(d.paychecks)} of paychecks` : null,
    !showContractorStrip && d.contractorDeposits > 0 ? `${formatWholeCurrency(d.contractorDeposits)} of contractor deposits` : null,
  ].filter(Boolean);

  return (
    <Card
      title={`Income for ${plan.year}`}
      subtitle={projected ? `Projected for the full year from what’s in through ${formatDate(plan.asOf)}` : undefined}
      action={<Button label="Edit inputs" variant="secondary" size="small" onPress={onEditInputs} />}
      style={style}>
      <View>
        {hasBothGroups && (
          <View style={styles.groupHeading}>
            <View style={[styles.groupDot, { backgroundColor: viz.series1 }]} />
            <ThemedText type="smallBold" themeColor="textSecondary">
              Ordinary income
            </ThemedText>
          </View>
        )}
        {visibleOrdinary.map(([label, amount, note]) => (
          <Line key={label} label={label} value={signed(amount)} note={note} />
        ))}
        {showOrdinarySubtotal && <Line label="Ordinary subtotal" value={signed(ordSum)} strong />}

        {visiblePreferential.length > 0 && (
          <>
            <View style={[styles.groupHeading, hasBothGroups && styles.groupHeadingSpaced]}>
              <View style={[styles.groupDot, { backgroundColor: viz.categorical[2] }]} />
              <ThemedText type="smallBold" themeColor="textSecondary">
                Long-term gains & qualified dividends
              </ThemedText>
            </View>
            {visiblePreferential.map(([label, amount, note]) => (
              <Line key={label} label={label} value={signed(amount)} note={note} />
            ))}
            {hasBothGroups && <Line label="Long-term & qual. div. subtotal" value={signed(prefSum)} strong />}
          </>
        )}

        <Line label="Federal AGI" value={formatWholeCurrency(plan.federal!.agi)} strong />
      </View>
      {hasCarryOut && (
        <View style={[styles.depositStrip, { backgroundColor: theme.background, borderColor: theme.border }]}>
          <WithTip
            tip={{
              title: 'Capital loss carryforward',
              body: `Unused net capital losses above the ${formatWholeCurrency(lossLimit)} annual ordinary-income limit roll over indefinitely.\n\nShort-term and long-term carryforwards keep their separate labels on Schedule D. Each year’s ${formatWholeCurrency(lossLimit)} ordinary deduction uses short-term losses before long-term losses.`,
            }}>
            <ThemedText type="smallBold">
              Capital loss carryforward to {plan.year + 1}: {formatWholeCurrency(income.capitalLossCarryforward)}
            </ThemedText>
          </WithTip>
          <ThemedText type="small" themeColor="textSecondary">
            {carryOutParts ? `${carryOutParts} carries` : 'Carries'} forward to offset future capital gains or up to{' '}
            {formatWholeCurrency(lossLimit)}/yr of ordinary income.
            {plan.state && plan.state.capitalLossAddedBack > 0
              ? ` Federal only — ${stateName(plan.state.state) ?? plan.state.state} does not allow capital loss carryforwards.`
              : ''}
          </ThemedText>
        </View>
      )}
      {showContractorStrip && (
        <View style={[styles.depositStrip, { backgroundColor: theme.background, borderColor: theme.border }]}>
          <ThemedText type="small" themeColor="textSecondary">
            Detected {formatWholeCurrency(d.contractorDeposits)} in contractor deposits
            {projected ? ` (~${formatWholeCurrency(contractorProjected)}/yr pace)` : ''} before business expenses.
          </ThemedText>
          <View style={styles.buttons}>
            <Button
              label={`Use detected (${formatWholeCurrency(contractorProjected)})`}
              variant="secondary"
              size="small"
              loading={save.isPending}
              onPress={() =>
                save.mutate({
                  ...plan.settings,
                  selfEmploymentIncome: contractorProjected,
                  yourSelfEmploymentIncome: null,
                  partnerSelfEmploymentIncome: null,
                })
              }
            />
          </View>
        </View>
      )}
      {showPaycheckMismatchStrip && (
        <View style={[styles.depositStrip, { backgroundColor: theme.background, borderColor: theme.border }]}>
          <ThemedText type="small" themeColor="textSecondary">
            Detected {formatWholeCurrency(d.paychecks)} in net paychecks
            {projected ? ` (~${formatWholeCurrency(Math.round(d.projectedPaychecks))}/yr pace)` : ''}, which exceeds your{' '}
            {formatWholeCurrency(enteredGross)} W-2 gross.
          </ThemedText>
          <View style={styles.buttons}>
            <Button
              label={`Use ~${formatWholeCurrency(d.estimatedGrossWages)} gross estimate`}
              variant="secondary"
              size="small"
              loading={save.isPending}
              onPress={() =>
                save.mutate({
                  ...plan.settings,
                  wagesOverride: plan.incomeSources.profileWages === null ? null : Math.round(d.estimatedGrossWages),
                  yourWagesOverride: null,
                  partnerWagesOverride: null,
                })
              }
            />
            <Button label="Edit gross income" variant="secondary" size="small" onPress={onShowIncome} />
          </View>
        </View>
      )}
      {save.isError && <ThemedText type="small" themeColor="negative">{save.error.message}</ThemedText>}
      {comparisonParts.length > 0 && (
        <ThemedText type="small" themeColor="textSecondary">
          For comparison, bank deposits so far this year: {comparisonParts.join(' and ')} (net deposits after withholding).
        </ThemedText>
      )}
    </Card>
  );
}

function TaxCard({ plan, style }: { plan: TaxPlan; style?: object }) {
  const f = plan.federal!;
  const s = plan.state;
  const showZeroLtcgRow = f.preferentialIncome > 0 && f.capitalGainsTax === 0;
  const parts: [string, number, string?, boolean?][] = [
    ['Ordinary income tax', f.ordinaryTax],
    [
      'Capital gains and qualified dividends',
      f.capitalGainsTax,
      showZeroLtcgRow ? 'Taxed at 0% federal' : undefined,
      showZeroLtcgRow,
    ],
    ['Net investment income tax', f.netInvestmentIncomeTax],
    ['Additional Medicare tax', f.additionalMedicareTax],
    ['Self-employment tax', f.selfEmploymentTax],
    ['Child tax credit', -f.childTaxCredit],
  ];
  const taxableNote =
    f.preferentialIncome > 0
      ? `${formatWholeCurrency(f.ordinaryIncome)} ordinary · ${formatWholeCurrency(f.preferentialIncome)} long-term/qual. div`
      : undefined;
  const stateNote = s
    ? s.method === 'none'
      ? 'No state income tax on wages'
      : s.method === 'flat'
        ? `Your ${percent(s.bracketRate)} custom state/local rate on federal AGI`
        : [
            `On ${formatWholeCurrency(s.taxableIncome)} taxable`,
            s.hsaAddedBack > 0 ? `+ ${formatWholeCurrency(s.hsaAddedBack)} HSA add-back` : null,
            s.capitalLossAddedBack > 0 ? `+ ${formatWholeCurrency(s.capitalLossAddedBack)} capital-loss add-back` : null,
            s.tablesYear ? `${s.tablesYear} brackets` : null,
          ]
            .filter(Boolean)
            .join(' · ')
    : undefined;

  return (
    <Card title="How it adds up" subtitle={plan.federalTablesYear ? `Using ${plan.federalTablesYear} federal tables` : undefined} style={style}>
      <View>
        <Line label={f.itemized ? 'Itemized deductions' : 'Standard deduction'} value={signed(-f.deduction)} />
        <Line label="Taxable income" value={formatWholeCurrency(f.taxableIncome)} note={taxableNote} strong />
        {parts
          .filter(([, amount, , force]) => force || amount !== 0)
          .map(([label, amount, note]) => (
            <Line key={label} label={label} value={signed(amount)} note={note} />
          ))}
        <Line label="Federal tax" value={formatWholeCurrency(f.total)} strong />
        {s && (
          <Line
            label={`${s.state} tax`}
            value={formatWholeCurrency(s.total)}
            note={stateNote}
            strong
          />
        )}
        <Line label="Total" value={formatWholeCurrency(plan.totalTax)} strong />
      </View>
    </Card>
  );
}

function Line({ label, value, note, strong }: { label: string; value: string; note?: string; strong?: boolean }) {
  const theme = useTheme();
  return (
    <View style={[styles.line, { borderTopColor: theme.border }]}>
      <View style={styles.lineLabel}>
        <ThemedText type={strong ? 'smallBold' : 'small'}>{label}</ThemedText>
        {note && (
          <ThemedText type="small" themeColor="textSecondary">
            {note}
          </ThemedText>
        )}
      </View>
      <ThemedText type={strong ? 'smallBold' : 'small'} style={styles.num}>
        {value}
      </ThemedText>
    </View>
  );
}

function HarvestCard({ plan }: { plan: TaxPlan }) {
  const { readyTotal, washTotal, totalCount } = partitionHarvestCandidates(plan.harvest);
  if (totalCount === 0 && plan.harvestedSales.length === 0) return null;
  const total = readyTotal + washTotal;
  const title = totalCount > 0 ? 'Holdings with losses' : 'Tax-loss harvesting';
  const subtitle =
    totalCount > 0
      ? `${formatWholeCurrency(total)} of unrealized losses in taxable accounts. Purchases or RSU vests within 30 days, in any account, would make a sale a wash sale.`
      : `${formatWholeCurrency(plan.harvestSummary.harvestedLossesYtd)} of realized losses harvested in ${plan.year}.`;
  return (
    <Card title={title} subtitle={subtitle}>
      <HarvestHoldingsList
        candidates={plan.harvest}
        harvestedSales={plan.harvestedSales}
        summary={plan.harvestSummary}
        realizedRough={plan.detected.realizedRough}
        year={plan.year}
      />
    </Card>
  );
}

// --- Inputs ------------------------------------------------------------------------

type MoneyField =
  | 'yourWages'
  | 'partnerWages'
  | 'yourSelfEmployment'
  | 'partnerSelfEmployment'
  | 'additionalRsuIncome'
  | 'otherIncome'
  | 'pretax401k'
  | 'pretaxBenefits'
  | 'hsaContributions'
  | 'federalWithheld'
  | 'stateWithheld'
  | 'federalEstimatedPayments'
  | 'stateEstimatedPayments'
  | 'propertyTax'
  | 'otherItemized'
  | 'stateFlatRate';

const ALL_MONEY_FIELDS: MoneyField[] = [
  'yourWages',
  'partnerWages',
  'yourSelfEmployment',
  'partnerSelfEmployment',
  'additionalRsuIncome',
  'otherIncome',
  'pretax401k',
  'pretaxBenefits',
  'hsaContributions',
  'federalWithheld',
  'stateWithheld',
  'federalEstimatedPayments',
  'stateEstimatedPayments',
  'propertyTax',
  'otherItemized',
  'stateFlatRate',
];

const WITHHOLDING_OPTIONS: { value: WithholdingMode; label: string }[] = [
  { value: 'ytd_pace', label: 'YTD pace' },
  { value: 'full_year', label: 'Full-year / final' },
];

const str = (v: number | null) => (v === null ? '' : String(v));
const num = (s: string) => (s.trim() ? Number(s.replace(/[$,%\s]/g, '').replace('−', '-')) : null);

function TaxInput({ invalid, style, onFocus, onBlur, ...props }: TextInputProps & { invalid?: boolean }) {
  const theme = useTheme();
  const [focused, setFocused] = useState(false);
  return (
    <TextInput
      placeholderTextColor={theme.textSecondary}
      onFocus={(e) => {
        setFocused(true);
        onFocus?.(e);
      }}
      onBlur={(e) => {
        setFocused(false);
        onBlur?.(e);
      }}
      style={[
        styles.taxInput,
        {
          color: theme.text,
          backgroundColor: theme.background,
          borderColor: invalid ? theme.negative : focused ? theme.tint : theme.border,
        },
        style,
      ]}
      {...props}
    />
  );
}

function initialTextFor(initial: TaxSettings, includePartner: boolean): Record<MoneyField, string> {
  return {
    yourWages: str(includePartner ? initial.yourWagesOverride : (initial.yourWagesOverride ?? initial.wagesOverride)),
    partnerWages: str(initial.partnerWagesOverride),
    yourSelfEmployment: str(
      includePartner ? initial.yourSelfEmploymentIncome : (initial.yourSelfEmploymentIncome ?? initial.selfEmploymentIncome),
    ),
    partnerSelfEmployment: str(initial.partnerSelfEmploymentIncome),
    additionalRsuIncome: str(initial.additionalRsuIncome),
    otherIncome: str(initial.otherIncome),
    pretax401k: str(initial.pretax401k),
    pretaxBenefits: str(initial.pretaxBenefits),
    hsaContributions: str(initial.hsaContributions),
    federalWithheld: str(initial.federalWithheld),
    stateWithheld: str(initial.stateWithheld),
    federalEstimatedPayments: str(initial.federalEstimatedPayments),
    stateEstimatedPayments: str(initial.stateEstimatedPayments),
    propertyTax: str(initial.propertyTax),
    otherItemized: str(initial.otherItemized),
    stateFlatRate: str(initial.stateFlatRate),
  };
}

function personIncomeStatus({
  draftWages,
  profileWages,
  draftSe,
  profileSe,
  invalid,
}: {
  draftWages: number | null;
  profileWages: number | null;
  draftSe: number | null;
  profileSe: number | null;
  invalid: boolean;
}): { label: string; overridden: boolean } | null {
  if (invalid) return null;
  const wagesOverridden = draftWages !== null;
  const seOverridden = draftSe !== null;
  const effectiveWages = wagesOverridden ? draftWages : profileWages;
  const effectiveSe = seOverridden ? draftSe : profileSe;
  const parts: string[] = [];
  if (effectiveWages !== null) {
    parts.push(`${formatWholeCurrency(effectiveWages)} W-2${wagesOverridden ? ' override' : ' baseline'}`);
  }
  if (effectiveSe !== null && (seOverridden || effectiveSe > 0)) {
    parts.push(`${formatWholeCurrency(effectiveSe)} SE${seOverridden ? ' override' : ' baseline'}`);
  }
  if (!parts.length) return { label: 'No baseline set', overridden: false };
  return { label: parts.join(' · '), overridden: wagesOverridden || seOverridden };
}

function TaxInputs({
  plan,
  open,
  onToggle,
  standalone,
  onUploadCsv,
  saved,
  onSaved,
}: {
  plan: TaxPlan;
  open: boolean;
  onToggle?: () => void;
  standalone?: boolean;
  onUploadCsv: () => void;
  saved: boolean;
  onSaved: (v: boolean) => void;
}) {
  const theme = useTheme();
  const initial = plan.settings;
  const src = plan.incomeSources;
  const includePartner = src.includePartner;
  const hasPartner = src.hasPartner;
  const partnerLabel = src.partnerName ?? 'Partner';
  const tips = buildTaxInputTips(plan.year, includePartner ? partnerLabel : null);
  const save = useSaveTaxSettings(plan.year);
  const deleteImport = useDeleteRealizedGainsImport();

  const [text, setText] = useState<Record<MoneyField, string>>(() => initialTextFor(initial, includePartner));
  const [clearLegacyWages, setClearLegacyWages] = useState(false);
  const [clearLegacySe, setClearLegacySe] = useState(false);
  const [hsaCoverage, setHsaCoverage] = useState(initial.hsaCoverage);
  const [covered, setCovered] = useState(initial.coveredByWorkplacePlan);
  const [withholdingMode, setWithholdingMode] = useState<WithholdingMode>(initial.withholdingMode);
  const [shortTerm, setShortTerm] = useState(str(initial.realizedGainsOverride?.shortTerm ?? null));
  const [longTerm, setLongTerm] = useState(str(initial.realizedGainsOverride?.longTerm ?? null));
  const [carrySt, setCarrySt] = useState(str(initial.capitalLossCarryforward?.shortTerm ?? null));
  const [carryLt, setCarryLt] = useState(str(initial.capitalLossCarryforward?.longTerm ?? null));
  const [savingAction, setSavingAction] = useState<'submit' | 'detectedWages' | 'clearGains' | null>(null);

  const values = Object.fromEntries(ALL_MONEY_FIELDS.map((k) => [k, num(text[k])])) as Record<MoneyField, number | null>;
  const invalid = Object.fromEntries(
    ALL_MONEY_FIELDS.map((k) => {
      const v = values[k];
      return [k, v !== null && !(Number.isFinite(v) && v >= 0 && (k !== 'stateFlatRate' || v <= 20))];
    }),
  ) as Record<MoneyField, boolean>;
  const gains = { shortTerm: num(shortTerm), longTerm: num(longTerm) };
  const invalidGains = [gains.shortTerm, gains.longTerm].some((g) => g !== null && !Number.isFinite(g));
  const carry = { shortTerm: num(carrySt), longTerm: num(carryLt) };
  const invalidCarry = [carry.shortTerm, carry.longTerm].some((c) => c !== null && !(Number.isFinite(c) && c >= 0));
  const valid = !Object.values(invalid).some(Boolean) && !invalidGains && !invalidCarry;

  // Hints show what Meld will use when a field is left blank.
  const d = plan.detected;
  const estimatedByAccount = summarizeRealizedSalesByAccount(plan.realizedSales.filter((s) => s.source === 'estimated'));
  const estimatedAccountsLabel =
    estimatedByAccount.length === 1 ? estimatedByAccount[0]!.label : formatRealizedAccountsSummary(estimatedByAccount);
  const contractorProjected = Math.round(d.projectedContractorDeposits);
  const equityRsuTotal = d.rsuVestedYtd + d.rsuScheduledRemaining;

  const showLegacyWagesNotice =
    includePartner &&
    !clearLegacyWages &&
    initial.wagesOverride !== null &&
    values.yourWages === null &&
    values.partnerWages === null;
  const showLegacySeNotice =
    includePartner &&
    !clearLegacySe &&
    initial.selfEmploymentIncome !== null &&
    values.yourSelfEmployment === null &&
    values.partnerSelfEmployment === null;

  const wagesDetected = getDetectedWagesInputState({
    estimatedGrossWages: d.estimatedGrossWages,
    paychecks: d.paychecks,
    projectedPaychecks: d.projectedPaychecks,
    profileWages: src.profileWages,
    savedWagesOverride: includePartner ? initial.wagesOverride : (initial.yourWagesOverride ?? initial.wagesOverride),
    draftWagesOverride: includePartner ? null : values.yourWages,
    draftInvalid: !includePartner && invalid.yourWages,
  });
  const paycheckPace =
    plan.elapsed < 1 ? `~${formatWholeCurrency(Math.round(d.projectedPaychecks))}/yr` : formatWholeCurrency(d.paychecks);

  const partnerDraftCombinedWages =
    includePartner && !invalid.yourWages && !invalid.partnerWages && (values.yourWages !== null || values.partnerWages !== null)
      ? (values.yourWages ?? src.yourProfileWages ?? 0) + (values.partnerWages ?? src.partnerProfileWages ?? 0)
      : null;
  const partnerDraftBelowPaychecks =
    partnerDraftCombinedWages !== null && d.paychecks > 0 && partnerDraftCombinedWages < d.projectedPaychecks;

  const youStatus = includePartner
    ? personIncomeStatus({
        draftWages: values.yourWages,
        profileWages: src.yourProfileWages,
        draftSe: values.yourSelfEmployment,
        profileSe: src.yourProfileSelfEmployment,
        invalid: invalid.yourWages || invalid.yourSelfEmployment,
      })
    : null;
  const partnerStatus = includePartner
    ? personIncomeStatus({
        draftWages: values.partnerWages,
        profileWages: src.partnerProfileWages,
        draftSe: values.partnerSelfEmployment,
        profileSe: src.partnerProfileSelfEmployment,
        invalid: invalid.partnerWages || invalid.partnerSelfEmployment,
      })
    : null;

  const placeholders: Partial<Record<MoneyField, string>> = {
    yourWages: includePartner
      ? src.yourProfileWages !== null
        ? `${formatWholeCurrency(src.yourProfileWages)} (baseline)`
        : '$'
      : src.profileWages !== null
        ? `${formatWholeCurrency(src.profileWages)} (from Income baseline)`
        : d.estimatedGrossWages > 0
          ? `~${formatWholeCurrency(d.estimatedGrossWages)} (auto-estimated)`
          : '$',
    partnerWages: src.partnerProfileWages !== null ? `${formatWholeCurrency(src.partnerProfileWages)} (baseline)` : '$',
    yourSelfEmployment: includePartner
      ? src.yourProfileSelfEmployment !== null
        ? `${formatWholeCurrency(src.yourProfileSelfEmployment)} (baseline)`
        : '$0'
      : src.profileSelfEmployment !== null
        ? `${formatWholeCurrency(src.profileSelfEmployment)} (from Income baseline)`
        : '$0',
    partnerSelfEmployment:
      src.partnerProfileSelfEmployment !== null ? `${formatWholeCurrency(src.partnerProfileSelfEmployment)} (baseline)` : '$0',
    additionalRsuIncome: equityRsuTotal > 0 ? `$0 (Equity tracks ${formatWholeCurrency(equityRsuTotal)})` : '$0',
    otherIncome: 'IRA withdrawals, conversions, rent',
    pretax401k: plan.income ? `${formatWholeCurrency(plan.income.pretax401k)} (projected)` : undefined,
    pretaxBenefits: 'Medical, dental, vision, FSA',
    hsaContributions: d.hsaContributions ? `${formatWholeCurrency(d.hsaContributions)} (so far)` : undefined,
    stateFlatRate:
      plan.state?.method === 'tables'
        ? 'Auto (built-in tables)'
        : plan.state?.method === 'none'
          ? '0% (no state income tax)'
          : '%',
  };

  function setField(key: MoneyField, value: string) {
    onSaved(false);
    setText((all) => ({ ...all, [key]: value }));
  }

  function buildSettings(nextValues: Record<MoneyField, number | null> = values): TaxSettings {
    let wagesOverride: number | null;
    let yourWagesOverride: number | null;
    let partnerWagesOverride: number | null;
    let selfEmploymentIncome: number | null;
    let yourSelfEmploymentIncome: number | null;
    let partnerSelfEmploymentIncome: number | null;

    if (includePartner) {
      yourWagesOverride = nextValues.yourWages;
      partnerWagesOverride = nextValues.partnerWages;
      const keepLegacyWages =
        !clearLegacyWages && yourWagesOverride === null && partnerWagesOverride === null && initial.wagesOverride !== null;
      wagesOverride = keepLegacyWages ? initial.wagesOverride : null;

      yourSelfEmploymentIncome = nextValues.yourSelfEmployment;
      partnerSelfEmploymentIncome = nextValues.partnerSelfEmployment;
      const keepLegacySe =
        !clearLegacySe &&
        yourSelfEmploymentIncome === null &&
        partnerSelfEmploymentIncome === null &&
        initial.selfEmploymentIncome !== null;
      selfEmploymentIncome = keepLegacySe ? initial.selfEmploymentIncome : null;
    } else if (hasPartner) {
      wagesOverride = null;
      yourWagesOverride = nextValues.yourWages;
      partnerWagesOverride = initial.partnerWagesOverride;
      selfEmploymentIncome = null;
      yourSelfEmploymentIncome = nextValues.yourSelfEmployment;
      partnerSelfEmploymentIncome = initial.partnerSelfEmploymentIncome;
    } else {
      wagesOverride = nextValues.yourWages;
      yourWagesOverride = null;
      partnerWagesOverride = null;
      selfEmploymentIncome = nextValues.yourSelfEmployment;
      yourSelfEmploymentIncome = null;
      partnerSelfEmploymentIncome = null;
    }

    return {
      wagesOverride,
      yourWagesOverride,
      partnerWagesOverride,
      selfEmploymentIncome,
      yourSelfEmploymentIncome,
      partnerSelfEmploymentIncome,
      additionalRsuIncome: nextValues.additionalRsuIncome,
      otherIncome: nextValues.otherIncome,
      pretax401k: nextValues.pretax401k,
      pretaxBenefits: nextValues.pretaxBenefits,
      hsaContributions: nextValues.hsaContributions,
      hsaCoverage,
      coveredByWorkplacePlan: covered,
      federalWithheld: nextValues.federalWithheld,
      stateWithheld: nextValues.stateWithheld,
      withholdingMode,
      federalEstimatedPayments: nextValues.federalEstimatedPayments,
      stateEstimatedPayments: nextValues.stateEstimatedPayments,
      propertyTax: nextValues.propertyTax,
      otherItemized: nextValues.otherItemized,
      stateFlatRate: nextValues.stateFlatRate,
      realizedGainsOverride:
        gains.shortTerm === null && gains.longTerm === null ? null : { shortTerm: gains.shortTerm ?? 0, longTerm: gains.longTerm ?? 0 },
      capitalLossCarryforward:
        (carry.shortTerm ?? 0) === 0 && (carry.longTerm ?? 0) === 0
          ? null
          : { shortTerm: carry.shortTerm ?? 0, longTerm: carry.longTerm ?? 0 },
    };
  }

  const isDirty = !valid || JSON.stringify(buildSettings()) !== JSON.stringify(initial);

  function resetDraft() {
    onSaved(false);
    setText(initialTextFor(initial, includePartner));
    setClearLegacyWages(false);
    setClearLegacySe(false);
    setHsaCoverage(initial.hsaCoverage);
    setCovered(initial.coveredByWorkplacePlan);
    setWithholdingMode(initial.withholdingMode);
    setShortTerm(str(initial.realizedGainsOverride?.shortTerm ?? null));
    setLongTerm(str(initial.realizedGainsOverride?.longTerm ?? null));
    setCarrySt(str(initial.capitalLossCarryforward?.shortTerm ?? null));
    setCarryLt(str(initial.capitalLossCarryforward?.longTerm ?? null));
  }

  function applyDetectedWages() {
    if (wagesDetected.estimatedGross <= 0 || includePartner) return;
    const nextWages = wagesDetected.overrideValue;
    const nextText = nextWages === null ? '' : String(nextWages);
    onSaved(false);
    setText((all) => ({ ...all, yourWages: nextText }));
    const otherMoneyInvalid = ALL_MONEY_FIELDS.some((k) => k !== 'yourWages' && invalid[k]);
    if (!otherMoneyInvalid && !invalidGains && !invalidCarry) {
      setSavingAction('detectedWages');
      save.mutate(buildSettings({ ...values, yourWages: nextWages }), {
        onSuccess: () => onSaved(true),
        onSettled: () => setSavingAction(null),
      });
    }
  }

  function submit() {
    if (!valid) return;
    onSaved(false);
    setSavingAction('submit');
    save.mutate(buildSettings(), {
      onSuccess: () => onSaved(true),
      onSettled: () => setSavingAction(null),
    });
  }

  const renderMoneyField = (
    key: MoneyField,
    label: string,
    opts?: { tip?: Tip; contractorFill?: boolean; detectedWages?: boolean; wide?: boolean },
  ) => (
    <View key={key} style={opts?.wide ? styles.wideFieldWrap : styles.fieldWrap}>
      <Field label={label} invalid={invalid[key]} flex tip={opts?.tip}>
        <TaxInput
          value={text[key]}
          onChangeText={(v) => setField(key, v)}
          placeholder={placeholders[key] ?? (key === 'stateFlatRate' ? '%' : '$')}
          invalid={invalid[key]}
          keyboardType="decimal-pad"
          inputMode="decimal"
        />
        {opts?.detectedWages && wagesDetected.estimatedGross > 0 && (
          <View style={styles.fieldMeta}>
            {wagesDetected.belowDetectedPaychecks && (
              <ThemedText type="small" themeColor="warning">
                {values.yourWages === 0
                  ? `$0 sets W-2 wages to $0 — below detected net paychecks (${paycheckPace}).`
                  : `Below detected net paychecks (${paycheckPace}).`}
              </ThemedText>
            )}
            {wagesDetected.usingDetected ? (
              <ThemedText type="small" themeColor="textSecondary">
                {wagesDetected.usingMode === 'auto'
                  ? `Using auto-estimated gross (~${formatWholeCurrency(wagesDetected.estimatedGross)}) from paychecks.`
                  : wagesDetected.usingMode === 'pinned' && src.profileWages !== null
                    ? `Using detected gross (~${formatWholeCurrency(wagesDetected.estimatedGross)}). Leave blank for Income baseline (${formatWholeCurrency(src.profileWages)}).`
                    : wagesDetected.usingMode === 'pinned'
                      ? `Using detected gross (~${formatWholeCurrency(wagesDetected.estimatedGross)}). Leave blank to auto-update from paychecks.`
                      : `Matches detected gross (~${formatWholeCurrency(wagesDetected.estimatedGross)}) from paychecks.`}
              </ThemedText>
            ) : (
              <View style={styles.fieldActions}>
                <Button
                  label={`Use detected gross (~${formatWholeCurrency(wagesDetected.estimatedGross)})`}
                  variant="secondary"
                  size="small"
                  loading={save.isPending && savingAction === 'detectedWages'}
                  onPress={applyDetectedWages}
                  style={styles.fieldButton}
                />
              </View>
            )}
          </View>
        )}
        {opts?.contractorFill && d.contractorDeposits > 0 && (
          <Pressable accessibilityRole="button" onPress={() => setField(key, String(contractorProjected))}>
            <ThemedText type="small" themeColor="tint">
              Fill detected ({formatWholeCurrency(contractorProjected)})
            </ThemedText>
          </Pressable>
        )}
      </Field>
    </View>
  );

  const withholdingIsFullYear = withholdingMode === 'full_year' || plan.elapsed >= 1;
  const expanded = standalone || open;

  return (
    <Card
      title={`Tax inputs for ${plan.year}`}
      subtitle="Per-year overrides and paystub details Meld can’t see in synced accounts. Leave any field blank to use your Income baseline or auto-detected figures."
      action={!standalone && onToggle ? <Button label={open ? 'Hide' : 'Edit'} variant="secondary" size="small" onPress={onToggle} /> : undefined}>
      {expanded && (
        <View style={styles.inputsForm}>
          <View style={styles.inputSection}>
            <View style={styles.sectionTitleBlock}>
              <ThemedText type="smallBold">Earned & other income</ThemedText>
              {includePartner && (
                <ThemedText type="small" themeColor="textSecondary">
                  Override either partner for {plan.year} without changing the other’s Cash Flow → Income baseline.
                </ThemedText>
              )}
            </View>
            {includePartner ? (
              <View style={styles.partnerGroups}>
                {(showLegacyWagesNotice || showLegacySeNotice) && (
                  <View style={[styles.depositStrip, { backgroundColor: theme.background, borderColor: theme.border }]}>
                    <ThemedText type="small" themeColor="textSecondary">
                      Using a combined{' '}
                      {[
                        showLegacyWagesNotice ? `${formatWholeCurrency(initial.wagesOverride!)} W-2` : null,
                        showLegacySeNotice ? `${formatWholeCurrency(initial.selfEmploymentIncome!)} self-employment` : null,
                      ]
                        .filter(Boolean)
                        .join(' and ')}{' '}
                      override. Enter individual amounts below to split it, or clear it to fall back to your Income baselines.
                    </ThemedText>
                    <View style={styles.buttons}>
                      <Button
                        label="Clear combined override"
                        variant="secondary"
                        size="small"
                        onPress={() => {
                          onSaved(false);
                          if (showLegacyWagesNotice) setClearLegacyWages(true);
                          if (showLegacySeNotice) setClearLegacySe(true);
                        }}
                      />
                    </View>
                  </View>
                )}

                <View style={styles.personGroup}>
                  <View style={styles.personHeader}>
                    <ThemedText type="smallBold">You</ThemedText>
                    {youStatus && (
                      <ThemedText
                        type="small"
                        themeColor={youStatus.overridden ? 'tint' : 'textSecondary'}
                        style={styles.personStatus}>
                        {youStatus.label}
                      </ThemedText>
                    )}
                  </View>
                  <Row>
                    {renderMoneyField('yourWages', 'W-2 cash pay (gross)', { tip: tips.yourWages })}
                    {renderMoneyField('yourSelfEmployment', 'Self-employment profit', {
                      tip: tips.yourSelfEmployment,
                      contractorFill: true,
                    })}
                  </Row>
                </View>

                <View style={[styles.personGroup, styles.personGroupSpaced, { borderTopColor: theme.border }]}>
                  <View style={styles.personHeader}>
                    <ThemedText type="smallBold">{partnerLabel}</ThemedText>
                    {partnerStatus && (
                      <ThemedText
                        type="small"
                        themeColor={partnerStatus.overridden ? 'tint' : 'textSecondary'}
                        style={styles.personStatus}>
                        {partnerStatus.label}
                      </ThemedText>
                    )}
                  </View>
                  <Row>
                    {renderMoneyField('partnerWages', 'W-2 cash pay (gross)', { tip: tips.partnerWages })}
                    {renderMoneyField('partnerSelfEmployment', 'Self-employment profit', { tip: tips.partnerSelfEmployment })}
                  </Row>
                </View>

                {partnerDraftBelowPaychecks && (
                  <ThemedText type="small" themeColor="warning">
                    Combined W-2 gross ({formatWholeCurrency(partnerDraftCombinedWages!)}) is below detected net paychecks ({paycheckPace}).
                  </ThemedText>
                )}

                <View style={[styles.personGroup, styles.personGroupSpaced, { borderTopColor: theme.border }]}>
                  <ThemedText type="smallBold">Equity & other household income</ThemedText>
                  <Row>
                    {renderMoneyField('additionalRsuIncome', 'Other vested RSUs (not in Equity)', { tip: tips.additionalRsu })}
                    {renderMoneyField('otherIncome', 'Other taxable income', { tip: tips.otherIncome })}
                  </Row>
                </View>
              </View>
            ) : (
              <>
                <Row>
                  {renderMoneyField('yourWages', hasPartner ? 'Your W-2 cash pay (gross)' : 'W-2 cash pay (gross)', {
                    tip: tips.yourWages,
                    detectedWages: true,
                  })}
                  {renderMoneyField('yourSelfEmployment', hasPartner ? 'Your self-employment profit' : 'Self-employment profit', {
                    tip: tips.yourSelfEmployment,
                    contractorFill: true,
                  })}
                </Row>
                <Row>
                  {renderMoneyField('additionalRsuIncome', 'Other vested RSUs (not in Equity)', { tip: tips.additionalRsu })}
                  {renderMoneyField('otherIncome', 'Other taxable income', { tip: tips.otherIncome })}
                </Row>
              </>
            )}
          </View>

          <View style={[styles.inputSection, styles.inputSectionBordered, { borderTopColor: theme.border }]}>
            <View style={styles.sectionTitleBlock}>
              <ThemedText type="smallBold">Pre-tax savings & benefits</ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                Full-year pre-tax payroll deferrals and coverage settings across your household.
              </ThemedText>
            </View>
            <Row>
              {renderMoneyField('pretax401k', 'Pre-tax 401(k), full year', { tip: tips.pretax401k, wide: true })}
              {renderMoneyField('pretaxBenefits', 'Pre-tax benefits (medical, FSA)', { tip: tips.pretaxBenefits, wide: true })}
              {renderMoneyField('hsaContributions', 'HSA contributions, full year', { tip: tips.hsaContributions, wide: true })}
            </Row>
            <Row>
              <View style={styles.fieldWrap}>
                <Field label="HSA coverage" flex>
                  <View style={styles.chips}>
                    <Chip
                      label="Self-only"
                      selected={hsaCoverage === 'self'}
                      onPress={() => {
                        onSaved(false);
                        setHsaCoverage(hsaCoverage === 'self' ? null : 'self');
                      }}
                    />
                    <Chip
                      label="Family"
                      selected={hsaCoverage === 'family'}
                      onPress={() => {
                        onSaved(false);
                        setHsaCoverage(hsaCoverage === 'family' ? null : 'family');
                      }}
                    />
                  </View>
                </Field>
              </View>
              <View style={styles.fieldWrap}>
                <Field label="Workplace retirement plan" flex>
                  <View style={styles.chips}>
                    <Chip
                      label="Covered"
                      selected={covered === true}
                      onPress={() => {
                        onSaved(false);
                        setCovered(covered === true ? null : true);
                      }}
                    />
                    <Chip
                      label="Not covered"
                      selected={covered === false}
                      onPress={() => {
                        onSaved(false);
                        setCovered(covered === false ? null : false);
                      }}
                    />
                  </View>
                </Field>
              </View>
            </Row>
          </View>

          <View style={[styles.inputSection, styles.inputSectionBordered, { borderTopColor: theme.border }]}>
            <View style={styles.sectionTitleBlock}>
              <ThemedText type="smallBold">Taxes paid</ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                Income tax withheld from paystubs or W-2s (excluding FICA and state disability) plus quarterly estimated payments.
              </ThemedText>
            </View>
            {plan.elapsed < 1 && (
              <View style={styles.withholdingBasisRow}>
                <Field label="Withholding basis" tip={tips.withholdingMode}>
                  <View style={styles.segmentedWrap}>
                    <Segmented<WithholdingMode>
                      size="small"
                      options={WITHHOLDING_OPTIONS}
                      value={withholdingMode}
                      onChange={(next) => {
                        onSaved(false);
                        setWithholdingMode(next);
                      }}
                    />
                  </View>
                  <ThemedText type="small" themeColor="textSecondary">
                    {withholdingMode === 'full_year'
                      ? `Uses your entered withholding as the final ${plan.year} total without annualizing.`
                      : `Projects entered withholding to year-end from the share of ${plan.year} elapsed.`}
                  </ThemedText>
                </Field>
              </View>
            )}
            <Row>
              {renderMoneyField('federalWithheld', withholdingIsFullYear ? 'Federal withheld (full year)' : 'Federal withheld so far', {
                tip: tips.federalWithheld,
              })}
              {renderMoneyField('stateWithheld', withholdingIsFullYear ? 'State withheld (full year)' : 'State withheld so far', {
                tip: tips.stateWithheld,
              })}
            </Row>
            <Row>
              {renderMoneyField('federalEstimatedPayments', 'Federal estimated payments', { tip: tips.estimatedPayments })}
              {renderMoneyField('stateEstimatedPayments', 'State estimated payments', { tip: tips.estimatedPayments })}
            </Row>
          </View>

          <View style={[styles.inputSection, styles.inputSectionBordered, { borderTopColor: theme.border }]}>
            <View style={styles.sectionTitleBlock}>
              <ThemedText type="smallBold">Deductions & state rate</ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                Meld automatically picks whichever is larger: your itemized total or the standard deduction.
              </ThemedText>
            </View>
            <Row>
              {renderMoneyField('propertyTax', 'Property tax', { tip: tips.propertyTax, wide: true })}
              {renderMoneyField('otherItemized', 'Mortgage interest, charity, other', { tip: tips.otherItemized, wide: true })}
              {renderMoneyField('stateFlatRate', 'Custom state & local rate (%)', { tip: tips.stateFlatRate, wide: true })}
            </Row>
          </View>

          <View style={[styles.inputSection, styles.inputSectionBordered, { borderTopColor: theme.border }]}>
            <View style={styles.sectionTitleBlock}>
              <WithTip
                tip={{
                  title: 'Realized gains & losses',
                  body: 'Upload a YTD Realized Gain/Loss CSV from your broker (Fidelity, Schwab, Vanguard, E*TRADE) to verify individual sales while estimating any remaining ones—or enter your YTD net short-term (≤1 yr) and long-term (>1 yr) totals below to override everything.\n\nMeld’s fallback uses average cost because Plaid doesn’t provide individual tax lots.',
                }}>
                <ThemedText type="smallBold">Realized gains from your broker</ThemedText>
              </WithTip>
              <ThemedText type="small" themeColor="textSecondary">
                {d.verifiedSales > 0
                  ? `Using ${plural(d.verifiedSales, 'CSV-verified sale')}${
                      d.estimatedSales > 0
                        ? ` and ${plural(d.estimatedSales, 'average-cost sale')}${estimatedAccountsLabel ? ` in ${estimatedAccountsLabel}` : ''}`
                        : ''
                    } (${signed(d.realizedShortTerm)} ST, ${signed(d.realizedLongTerm)} LT). Entering manual totals below overrides everything.`
                  : `Replaces Meld’s average-cost estimate${estimatedAccountsLabel ? ` in ${estimatedAccountsLabel}` : ''} of ${signed(d.realizedShortTerm)} short-term and ${signed(d.realizedLongTerm)} long-term. Upload a CSV to verify per-sale lots, or enter totals below (losses are negative).`}
              </ThemedText>
            </View>
            <View style={styles.buttons}>
              <Button label="Upload broker CSV" variant="secondary" size="small" onPress={onUploadCsv} />
              {plan.settings.realizedGainsOverride !== null && plan.realizedImports.length > 0 && (
                <Button
                  label="Clear manual override"
                  variant="secondary"
                  size="small"
                  loading={save.isPending && savingAction === 'clearGains'}
                  onPress={() => {
                    onSaved(false);
                    setShortTerm('');
                    setLongTerm('');
                    setSavingAction('clearGains');
                    save.mutate(
                      { ...plan.settings, realizedGainsOverride: null },
                      { onSuccess: () => onSaved(true), onSettled: () => setSavingAction(null) },
                    );
                  }}
                />
              )}
            </View>
            {plan.realizedImports.length > 0 && (
              <View style={[styles.csvList, { backgroundColor: theme.background, borderColor: theme.border }]}>
                {plan.realizedImports.map((imp) => (
                  <View key={imp.id} style={styles.csvRow}>
                    <ThemedText type="small" themeColor="textSecondary" style={styles.csvLabel} numberOfLines={1}>
                      <ThemedText type="smallBold">{BROKER_LABELS[imp.broker]}</ThemedText> · {imp.filename} ({plural(imp.lotCount, 'lot')})
                    </ThemedText>
                    <Button
                      label="Remove"
                      variant="danger"
                      size="small"
                      loading={deleteImport.isPending}
                      onPress={() => deleteImport.mutate(imp.id)}
                    />
                  </View>
                ))}
              </View>
            )}
            <Row>
              <View style={styles.fieldWrap}>
                <Field label="Short-term" invalid={gains.shortTerm !== null && !Number.isFinite(gains.shortTerm)} flex>
                  <TaxInput
                    value={shortTerm}
                    onChangeText={(v) => {
                      onSaved(false);
                      setShortTerm(v);
                    }}
                    invalid={gains.shortTerm !== null && !Number.isFinite(gains.shortTerm)}
                    placeholder="$"
                    keyboardType="numbers-and-punctuation"
                    inputMode="decimal"
                  />
                </Field>
              </View>
              <View style={styles.fieldWrap}>
                <Field label="Long-term" invalid={gains.longTerm !== null && !Number.isFinite(gains.longTerm)} flex>
                  <TaxInput
                    value={longTerm}
                    onChangeText={(v) => {
                      onSaved(false);
                      setLongTerm(v);
                    }}
                    invalid={gains.longTerm !== null && !Number.isFinite(gains.longTerm)}
                    placeholder="$"
                    keyboardType="numbers-and-punctuation"
                    inputMode="decimal"
                  />
                </Field>
              </View>
            </Row>
          </View>

          <View style={[styles.inputSection, styles.inputSectionBordered, { borderTopColor: theme.border }]}>
            <View style={styles.sectionTitleBlock}>
              <WithTip
                tip={{
                  title: 'Prior-year loss carryforward',
                  body: `From your ${plan.year - 1} Schedule D Capital Loss Carryover Worksheet, enter unused short-term and long-term losses as positive numbers.\n\nIn ${plan.year}, short-term carryforwards net against short-term gains first and long-term carryforwards net against long-term gains first—and only cross-net if one side ends positive and the other negative.`,
                }}>
                <ThemedText type="smallBold">Prior-year capital loss carryforward</ThemedText>
              </WithTip>
              <ThemedText type="small" themeColor="textSecondary">
                Unused capital losses from your {plan.year - 1} Schedule D, entered as positive dollar amounts. Applied before current-year netting.
              </ThemedText>
            </View>
            <Row>
              <View style={styles.fieldWrap}>
                <Field
                  label="Short-term carryforward"
                  invalid={carry.shortTerm !== null && !(Number.isFinite(carry.shortTerm) && carry.shortTerm >= 0)}
                  flex>
                  <TaxInput
                    value={carrySt}
                    onChangeText={(v) => {
                      onSaved(false);
                      setCarrySt(v);
                    }}
                    invalid={carry.shortTerm !== null && !(Number.isFinite(carry.shortTerm) && carry.shortTerm >= 0)}
                    placeholder="$0"
                    keyboardType="decimal-pad"
                    inputMode="decimal"
                  />
                </Field>
              </View>
              <View style={styles.fieldWrap}>
                <Field
                  label="Long-term carryforward"
                  invalid={carry.longTerm !== null && !(Number.isFinite(carry.longTerm) && carry.longTerm >= 0)}
                  flex>
                  <TaxInput
                    value={carryLt}
                    onChangeText={(v) => {
                      onSaved(false);
                      setCarryLt(v);
                    }}
                    invalid={carry.longTerm !== null && !(Number.isFinite(carry.longTerm) && carry.longTerm >= 0)}
                    placeholder="$0"
                    keyboardType="decimal-pad"
                    inputMode="decimal"
                  />
                </Field>
              </View>
            </Row>
          </View>

          {save.isError && <ThemedText themeColor="negative">{save.error.message}</ThemedText>}
          <View style={[styles.inputsFooter, { borderTopColor: theme.border }]}>
            <Button
              label="Save and update estimate"
              disabled={!valid}
              loading={save.isPending && savingAction === 'submit'}
              onPress={submit}
            />
            {isDirty && <Button label="Reset" variant="secondary" onPress={resetDraft} />}
            {isDirty && valid && (
              <ThemedText type="small" themeColor="textSecondary">
                Unsaved changes
              </ThemedText>
            )}
            {saved && !isDirty && (
              <ThemedText type="small" themeColor="positive">
                Saved
              </ThemedText>
            )}
          </View>
        </View>
      )}
    </Card>
  );
}

const LIMITATIONS = [
  ['Pass-through & business filings', 'K-1s (partnerships, S-corps, trusts), Schedule C business expenses, QBI (§199A), and rental depreciation or passive loss rules.'],
  ['Complex investments & equity', 'REIT §199A or return-of-capital splits, AMT, ISOs / ESPP dispositions, and unverified specific broker tax lots (upload a broker realized-gains CSV to verify sales; otherwise Meld estimates average cost).'],
  ['Local & specialized state rules', 'City and county income taxes (NYC, Maryland counties, PA/OH/IN locals — use the custom rate override in Tax inputs), multi-state returns, state-specific credits/deductions, and Washington’s capital gains tax.'],
  ['Non-US tax systems', 'Meld models US federal and state income taxes only.'],
] as const;

function LimitationsAndNotesCard({ notes }: { notes: string[] }) {
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const summary = [
    `${LIMITATIONS.length} limitations`,
    notes.length > 0 ? `${notes.length} calculation note${notes.length === 1 ? '' : 's'}` : null,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <Card
      title="Assumptions & what’s not covered"
      subtitle={open ? 'Treat Meld’s numbers as rough context and use tax software or a CPA for complex filings.' : summary}
      action={<Button label={open ? 'Hide' : 'Show'} variant="secondary" size="small" onPress={() => setOpen((o) => !o)} />}>
      {open && (
        <View style={styles.limitations}>
          {LIMITATIONS.map(([title, body]) => (
            <ThemedText key={title} type="small" themeColor="textSecondary">
              • <ThemedText type="smallBold">{title}:</ThemedText> {body}
            </ThemedText>
          ))}
          {notes.length > 0 && (
            <View style={[styles.notesSection, { borderTopColor: theme.border }]}>
              <ThemedText type="smallBold">How these numbers were estimated</ThemedText>
              {notes.map((n) => (
                <ThemedText key={n} type="small" themeColor="textSecondary">
                  • {n}
                </ThemedText>
              ))}
            </View>
          )}
        </View>
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  columns: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', gap: Spacing.three },
  half: { flexGrow: 1, flexShrink: 1, flexBasis: 420, maxWidth: '100%', minWidth: 0 },
  suggestions: { gap: Spacing.two },
  navBar: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  statusPill: {
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.one + 2,
    borderRadius: Spacing.five,
    borderWidth: 1,
  },
  stateBanner: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
    borderRadius: Spacing.three,
    borderWidth: 1,
  },
  stateBannerText: { flex: 1, minWidth: 200 },
  previewRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    paddingVertical: Spacing.two,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  previewBadge: {
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  previewCheck: {
    width: 20,
    height: 20,
    borderRadius: 5,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  previewText: { flex: 1, minWidth: 0, gap: 1 },
  savePill: {
    paddingHorizontal: Spacing.two,
    paddingVertical: 2,
    borderRadius: Spacing.four,
  },
  groupHeading: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingBottom: Spacing.one,
  },
  groupHeadingSpaced: {
    paddingTop: Spacing.three,
  },
  groupDot: { width: 8, height: 8, borderRadius: 4 },
  line: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.two,
    paddingVertical: Spacing.two,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  lineLabel: { flex: 1, minWidth: 0, gap: Spacing.half },
  num: { minWidth: 84, textAlign: 'right', fontVariant: ['tabular-nums'] },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  fieldMeta: { gap: Spacing.one, marginTop: Spacing.half },
  fieldActions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Spacing.two },
  fieldButton: { alignSelf: 'flex-start', maxWidth: '100%' },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Spacing.three },
  unclearBanner: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.two + Spacing.half },
  unclearIcon: { width: 32, height: 32, borderRadius: Spacing.two, alignItems: 'center', justifyContent: 'center', marginTop: 1 },
  unclearBody: { flex: 1, minWidth: 0, gap: Spacing.two },
  depositStrip: { gap: Spacing.two, padding: Spacing.three, borderRadius: Spacing.three, borderWidth: 1 },
  inputsForm: { gap: Spacing.four },
  inputSection: { gap: Spacing.two + Spacing.half },
  inputSectionBordered: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: Spacing.four },
  sectionTitleBlock: { gap: Spacing.half },
  partnerGroups: { gap: Spacing.three },
  personGroup: { gap: Spacing.two },
  personGroupSpaced: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: Spacing.three },
  personHeader: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', gap: Spacing.two },
  personStatus: { fontVariant: ['tabular-nums'] },
  fieldWrap: { flex: 1, minWidth: 200 },
  wideFieldWrap: { flex: 1, minWidth: 210 },
  taxInput: {
    borderWidth: 1,
    borderRadius: Spacing.two,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
    minHeight: 38,
    fontVariant: ['tabular-nums'],
  },
  withholdingBasisRow: { gap: Spacing.one },
  segmentedWrap: { alignSelf: 'flex-start' },
  inputsFooter: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: Spacing.three,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: Spacing.three,
  },
  csvList: { gap: Spacing.two, padding: Spacing.two + 2, borderRadius: Spacing.two, borderWidth: 1 },
  csvRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: Spacing.two },
  csvLabel: { flex: 1, minWidth: 0 },
  limitations: { gap: Spacing.one },
  notesSection: { gap: Spacing.one, marginTop: Spacing.two, paddingTop: Spacing.two, borderTopWidth: StyleSheet.hairlineWidth },
});
