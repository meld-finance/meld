import {
  Child,
  FilingStatus,
  householdGrossIncome,
  householdSelfEmploymentIncome,
  householdW2Income,
  partnerEarnedIncome,
  US_STATES,
  yourEarnedIncome,
  type Partner,
  type UserProfile,
} from '@meld/shared';
import { useState, type ReactNode } from 'react';
import { StyleSheet, TextInput, View, type TextInputProps } from 'react-native';

import { Button } from '@/components/button';
import { Card } from '@/components/card';
import { Chip } from '@/components/chip';
import { Dropdown } from '@/components/dropdown';
import { WithTip, type Tip } from '@/components/info-tip';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { formatWholeCurrency } from '@/lib/format';
import { useEquity, useProfile, useSaveProfile } from '@/lib/queries';

const FILING_LABELS: Record<FilingStatus, string> = {
  single: 'Single',
  married_joint: 'Married, filing jointly',
  married_separate: 'Married, filing separately',
  head_of_household: 'Head of household',
  qualifying_widow: 'Qualifying surviving spouse',
};

const STATE_OPTIONS = [{ value: '', label: 'Not set' }, ...US_STATES.map((s) => ({ value: s.code, label: `${s.name} (${s.code})` }))];

/** About you, taxes, benefits and goals: the inputs Ask Meld and future planning tools use. */
export function ProfileTab() {
  const profile = useProfile();
  return (
    <>
      <ThemedText type="small" themeColor="textSecondary">
        Used by Ask Meld for tax, retirement and insurance questions. Every field is optional; leave out anything you’d
        rather not share.
      </ThemedText>
      {profile.isPending ? (
        <ThemedText themeColor="textSecondary">Loading…</ThemedText>
      ) : profile.isError ? (
        <ThemedText themeColor="negative">{profile.error.message}</ThemedText>
      ) : (
        <ProfileForm initial={profile.data} />
      )}
    </>
  );
}

const str = (v: number | string | null) => (v === null ? '' : String(v));
const int = (s: string) => (s.trim() ? Number(s.replace(/[$,\s]/g, '')) : null);

/** One child, as typed: age rather than birth year, which is what's stored. */
type ChildDraft = { id: string; name: string; age: string };

const newChildId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

const thisYear = new Date().getFullYear();

function ProfileForm({ initial }: { initial: UserProfile }) {
  const save = useSaveProfile();
  const equity = useEquity();
  const hasActiveGrants = equity.data?.grants.some((g) => g.status === 'active') ?? false;
  const [displayName, setDisplayName] = useState(str(initial.displayName));
  const [birthYear, setBirthYear] = useState(str(initial.birthYear));
  const [filingStatus, setFilingStatus] = useState(initial.filingStatus);
  const [state, setState] = useState(initial.state?.toUpperCase() ?? '');
  const [dependents, setDependents] = useState(str(initial.dependents));
  const [income, setIncome] = useState(str(initial.annualGrossIncome));
  const [selfEmploymentIncome, setSelfEmploymentIncome] = useState(str(initial.annualSelfEmploymentIncome));
  const [hasPartner, setHasPartner] = useState(initial.partner !== null);
  const [partnerName, setPartnerName] = useState(str(initial.partner?.name ?? null));
  const [partnerBirthYear, setPartnerBirthYear] = useState(str(initial.partner?.birthYear ?? null));
  const [partnerIncome, setPartnerIncome] = useState(str(initial.partner?.annualGrossIncome ?? null));
  const [partnerSelfEmploymentIncome, setPartnerSelfEmploymentIncome] = useState(
    str(initial.partner?.annualSelfEmploymentIncome ?? null),
  );
  const [occupation, setOccupation] = useState(str(initial.occupation));
  const [benefits, setBenefits] = useState(str(initial.employerBenefits));
  const [goals, setGoals] = useState(str(initial.goals));
  const [children, setChildren] = useState<ChildDraft[]>(() =>
    initial.children.map((c) => ({ id: c.id, name: str(c.name), age: String(Math.max(0, thisYear - c.birthYear)) })),
  );
  const [saved, setSaved] = useState(false);

  const text = (s: string) => s.trim() || null;
  const numbers = {
    birthYear: int(birthYear),
    dependents: int(dependents),
    annualGrossIncome: int(income),
    annualSelfEmploymentIncome: int(selfEmploymentIncome),
    partnerBirthYear: int(partnerBirthYear),
    partnerIncome: int(partnerIncome),
    partnerSelfEmploymentIncome: int(partnerSelfEmploymentIncome),
  };
  const validYear = (y: number | null) => y === null || (Number.isInteger(y) && y > 1900 && y <= thisYear);
  const validMoney = (m: number | null) => m === null || (Number.isFinite(m) && m >= 0);
  const invalid = {
    birthYear: !validYear(numbers.birthYear),
    dependents: numbers.dependents !== null && !(Number.isInteger(numbers.dependents) && numbers.dependents >= 0),
    annualGrossIncome: !validMoney(numbers.annualGrossIncome),
    annualSelfEmploymentIncome: !validMoney(numbers.annualSelfEmploymentIncome),
    partnerBirthYear: hasPartner && !validYear(numbers.partnerBirthYear),
    partnerIncome: hasPartner && !validMoney(numbers.partnerIncome),
    partnerSelfEmploymentIncome: hasPartner && !validMoney(numbers.partnerSelfEmploymentIncome),
  };
  const draftChildren = children.map((c) => ({ id: c.id, name: text(c.name), birthYear: thisYear - (int(c.age) ?? NaN) }));
  const invalidChildren = draftChildren.map((c) => !Child.safeParse(c).success || c.birthYear > thisYear);
  const valid = !Object.values(invalid).some(Boolean) && !invalidChildren.some(Boolean);

  const draftPartner: Partner | null = hasPartner
    ? {
        name: text(partnerName),
        birthYear: invalid.partnerBirthYear ? null : numbers.partnerBirthYear,
        annualGrossIncome: invalid.partnerIncome ? null : numbers.partnerIncome,
        annualSelfEmploymentIncome: invalid.partnerSelfEmploymentIncome ? null : numbers.partnerSelfEmploymentIncome,
      }
    : null;
  const draftIncomeProfile = {
    annualGrossIncome: invalid.annualGrossIncome ? null : numbers.annualGrossIncome,
    annualSelfEmploymentIncome: invalid.annualSelfEmploymentIncome ? null : numbers.annualSelfEmploymentIncome,
    partner: draftPartner,
  };
  const householdIncome = householdGrossIncome(draftIncomeProfile);
  const w2Total = householdW2Income(draftIncomeProfile);
  const seTotal = householdSelfEmploymentIncome(draftIncomeProfile);
  const yourTotal = yourEarnedIncome(draftIncomeProfile);
  const partnerTotal = partnerEarnedIncome(draftPartner);
  const isMarried = filingStatus === 'married_joint' || filingStatus === 'married_separate';

  function setChild(id: string, change: Partial<ChildDraft>) {
    setChildren((all) => all.map((c) => (c.id === id ? { ...c, ...change } : c)));
  }

  function submit() {
    if (!valid) return;
    setSaved(false);
    save.mutate(
      {
        displayName: text(displayName),
        birthYear: numbers.birthYear,
        filingStatus,
        state: text(state)?.toUpperCase() ?? null,
        dependents: numbers.dependents,
        children: draftChildren,
        annualGrossIncome: numbers.annualGrossIncome,
        annualSelfEmploymentIncome: numbers.annualSelfEmploymentIncome,
        partner: draftPartner,
        occupation: text(occupation),
        employerBenefits: text(benefits),
        goals: text(goals),
      },
      { onSuccess: () => setSaved(true) },
    );
  }

  return (
    <>
      <Card title="About you">
        <Row>
          <Field label="Name">
            <Input value={displayName} onChangeText={setDisplayName} placeholder="Optional" />
          </Field>
          <Field label="Birth year" invalid={invalid.birthYear}>
            <Input value={birthYear} onChangeText={setBirthYear} placeholder="e.g. 1988" keyboardType="number-pad" inputMode="numeric" maxLength={4} />
          </Field>
        </Row>
        <Field label="Occupation">
          <Input value={occupation} onChangeText={setOccupation} placeholder="Used for disability insurance questions" />
        </Field>
      </Card>

      <Card
        title="Partner"
        subtitle="Optional. Lets Retirement model staggered retirement, bridge income and separate Social Security.">
        {hasPartner ? (
          <>
            <Row>
              <Field label="Name">
                <Input value={partnerName} onChangeText={setPartnerName} placeholder="Optional" maxLength={60} />
              </Field>
              <Field label="Birth year" invalid={invalid.partnerBirthYear}>
                <Input
                  value={partnerBirthYear}
                  onChangeText={setPartnerBirthYear}
                  placeholder="e.g. 1989"
                  keyboardType="number-pad"
                  inputMode="numeric"
                  maxLength={4}
                />
              </Field>
            </Row>
            <View style={styles.buttons}>
              <Button
                label="Remove partner"
                variant="secondary"
                size="small"
                onPress={() => {
                  setHasPartner(false);
                  setPartnerName('');
                  setPartnerBirthYear('');
                  setPartnerIncome('');
                  setPartnerSelfEmploymentIncome('');
                }}
              />
            </View>
          </>
        ) : (
          <>
            {isMarried && (
              <ThemedText type="small" themeColor="textSecondary">
                Filing married? Add your partner to set separate retirement ages and Social Security.
              </ThemedText>
            )}
            <View style={styles.buttons}>
              <Button label="Add partner" variant="secondary" size="small" onPress={() => setHasPartner(true)} />
            </View>
          </>
        )}
      </Card>

      <Card
        title="Income"
        subtitle="Typical annual pre-tax earned income. Used as the baseline for Taxes (overridable per year), Retirement (Social Security & bridge pay), and Ask Meld. Tracked RSUs are added automatically from Equity.">
        {hasPartner ? (
          <>
            <ThemedText type="smallBold">You</ThemedText>
            <EarnedIncomeFields
              w2={income}
              onChangeW2={setIncome}
              invalidW2={invalid.annualGrossIncome}
              se={selfEmploymentIncome}
              onChangeSe={setSelfEmploymentIncome}
              invalidSe={invalid.annualSelfEmploymentIncome}
            />
            <ThemedText type="smallBold">{text(partnerName) ?? 'Partner'}</ThemedText>
            <EarnedIncomeFields
              w2={partnerIncome}
              onChangeW2={setPartnerIncome}
              invalidW2={invalid.partnerIncome}
              se={partnerSelfEmploymentIncome}
              onChangeSe={setPartnerSelfEmploymentIncome}
              invalidSe={invalid.partnerSelfEmploymentIncome}
            />
          </>
        ) : (
          <EarnedIncomeFields
            w2={income}
            onChangeW2={setIncome}
            invalidW2={invalid.annualGrossIncome}
            se={selfEmploymentIncome}
            onChangeSe={setSelfEmploymentIncome}
            invalidSe={invalid.annualSelfEmploymentIncome}
          />
        )}
        <ThemedText type="small" themeColor="textSecondary">
          W-2 cash pay is gross salary & bonus before 401(k) and taxes — leave blank to auto-estimate from paychecks in Tax
          {hasActiveGrants ? ' (exclude RSUs — tracked grants are added automatically)' : ''}. Self-employment profit is net
          1099 / business profit after expenses, added on top of W-2.
        </ThemedText>
        {householdIncome !== null && (
          <ThemedText type="small" themeColor="textSecondary">
            Household earned income: {formatWholeCurrency(householdIncome)}/yr
            {hasPartner && yourTotal !== null && partnerTotal !== null
              ? ` (${formatWholeCurrency(yourTotal)} + ${formatWholeCurrency(partnerTotal)})`
              : ''}
            {w2Total !== null && seTotal !== null && seTotal > 0
              ? ` · ${formatWholeCurrency(w2Total)} W-2 + ${formatWholeCurrency(seTotal)} self-employment`
              : ''}
          </ThemedText>
        )}
      </Card>

      <Card title="Children" subtitle="Their ages let Plan time spending on kids, like when they leave home or start college.">
        {children.map((c, i) => (
          <View key={c.id} style={styles.child}>
            <View style={styles.grow}>
              <Row>
                <Field label="Name">
                  <Input value={c.name} onChangeText={(name) => setChild(c.id, { name })} placeholder={`Child ${i + 1}`} maxLength={60} />
                </Field>
                <Field label="Age" invalid={invalidChildren[i]}>
                  <Input value={c.age} onChangeText={(age) => setChild(c.id, { age })} keyboardType="number-pad" inputMode="numeric" maxLength={3} />
                </Field>
              </Row>
            </View>
            <Button
              label="Remove"
              variant="secondary"
              size="small"
              onPress={() => setChildren((all) => all.filter((x) => x.id !== c.id))}
              accessibilityLabel={`Remove ${c.name || `child ${i + 1}`}`}
            />
          </View>
        ))}
        <View style={styles.buttons}>
          <Button
            label="Add a child"
            variant="secondary"
            size="small"
            onPress={() => setChildren((all) => [...all, { id: newChildId(), name: '', age: '' }])}
          />
        </View>
      </Card>

      <Card
        title="Taxes"
        subtitle="US federal and state taxes only. State is optional and used for state tax estimates, RSU withholding, retirement bridge pay, and estate checks.">
        <Field label="Filing status">
          <View style={styles.chips}>
            {FilingStatus.options.map((f) => (
              <Chip key={f} label={FILING_LABELS[f]} selected={filingStatus === f} onPress={() => setFilingStatus(filingStatus === f ? null : f)} />
            ))}
          </View>
        </Field>
        <Row>
          <Field label="US state">
            <Dropdown
              options={STATE_OPTIONS}
              value={state}
              onChange={setState}
              accessibilityLabel="US state"
              searchable
              searchPlaceholder="Search state…"
            />
          </Field>
          <Field label="Dependents" invalid={invalid.dependents}>
            <Input value={dependents} onChangeText={setDependents} placeholder="0" keyboardType="number-pad" inputMode="numeric" />
          </Field>
        </Row>
      </Card>

      <Card title="Benefits and goals">
        <Field label="Employer benefits">
          <Input
            value={benefits}
            onChangeText={setBenefits}
            placeholder="e.g. 401(k) match 50% up to 6%, HSA-eligible plan, ESPP 15% discount, RSUs vesting quarterly"
            multiline
            style={styles.multiline}
          />
        </Field>
        <Field label="Goals">
          <Input
            value={goals}
            onChangeText={setGoals}
            placeholder="e.g. Retire at 55, buy a home in 3 years, save for two kids’ college"
            multiline
            style={styles.multiline}
          />
        </Field>
      </Card>

      {save.isError && <ThemedText themeColor="negative">{save.error.message}</ThemedText>}
      <View style={styles.buttons}>
        <Button label="Save profile" disabled={!valid} loading={save.isPending} onPress={submit} />
        {saved && (
          <ThemedText type="small" themeColor="textSecondary">
            Saved. New conversations will use it.
          </ThemedText>
        )}
      </View>
    </>
  );
}

function EarnedIncomeFields({
  w2,
  onChangeW2,
  invalidW2,
  se,
  onChangeSe,
  invalidSe,
}: {
  w2: string;
  onChangeW2: (v: string) => void;
  invalidW2: boolean;
  se: string;
  onChangeSe: (v: string) => void;
  invalidSe: boolean;
}) {
  return (
    <Row>
      <Field label="W-2 cash pay / yr" invalid={invalidW2}>
        <Input value={w2} onChangeText={onChangeW2} placeholder="$" keyboardType="decimal-pad" inputMode="decimal" />
      </Field>
      <Field label="Self-employment profit / yr" invalid={invalidSe}>
        <Input value={se} onChangeText={onChangeSe} placeholder="$0" keyboardType="decimal-pad" inputMode="decimal" />
      </Field>
    </Row>
  );
}

export function Field({
  label,
  invalid,
  tip,
  children,
}: {
  label: string;
  invalid?: boolean;
  /** A plain-words explanation behind an ⓘ next to the label. */
  tip?: Tip;
  children: ReactNode;
}) {
  return (
    <View style={styles.field}>
      <WithTip tip={tip}>
        <ThemedText type="small" themeColor={invalid ? 'negative' : 'textSecondary'} style={styles.label}>
          {label}
          {invalid ? ' · check this' : ''}
        </ThemedText>
      </WithTip>
      {children}
    </View>
  );
}

export function Row({ children }: { children: ReactNode }) {
  return <View style={styles.row}>{children}</View>;
}

export function Input({ style, ...props }: TextInputProps) {
  const theme = useTheme();
  return (
    <TextInput
      placeholderTextColor={theme.textSecondary}
      style={[styles.input, { color: theme.text, backgroundColor: theme.background }, style]}
      {...props}
    />
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.three },
  field: { gap: Spacing.one, flex: 1, minWidth: 160 },
  label: { flexShrink: 1 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  input: { borderRadius: Spacing.two, paddingHorizontal: Spacing.three, paddingVertical: Spacing.two },
  multiline: { minHeight: 72, textAlignVertical: 'top' },
  buttons: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three },
  child: { flexDirection: 'row', alignItems: 'flex-end', gap: Spacing.three },
  grow: { flex: 1 },
});
