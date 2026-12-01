import { EMPTY_ESTATE_SETTINGS, formatAccountSubtype, type AutopayStatus, type EstateDocument, type EstateSummary, type EstateTarget, type RecurringSeries } from '@meld/shared';
import { describe, expect, it } from 'vitest';
import { cleanPolicySubdetail, formatAccountNumber, renderPacket, sortTargetsForPacket, type PacketData } from './estate-packet';

let seq = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`;

const makeTarget = (overrides: Partial<EstateTarget> & Pick<EstateTarget, 'name' | 'category'>): EstateTarget => ({
  kind: 'account',
  id: uuid(),
  detail: '',
  institution: null,
  subtype: null,
  mask: null,
  value: 10_000,
  method: 'none',
  beneficiaries: [],
  trustId: null,
  trustName: null,
  reviewedAt: null,
  notes: null,
  accountNumberLast4: null,
  numberFromBank: false,
  todo: null,
  designated: false,
  status: 'review',
  href: '/estate/account/x',
  ...overrides,
});

const makeDoc = (overrides: Partial<EstateDocument> & Pick<EstateDocument, 'kind' | 'name'>): EstateDocument => ({
  id: uuid(),
  signedDate: '2024-03-01',
  state: 'WA',
  reviewedAt: '2026-01-15',
  originalLocation: null,
  people: [],
  attorney: null,
  documentId: null,
  documentFilename: null,
  notes: null,
  createdAt: '2024-03-01T00:00:00Z',
  updatedAt: '2024-03-01T00:00:00Z',
  ...overrides,
});

const makeSummary = (overrides: Partial<EstateSummary> = {}): EstateSummary => ({
  asOf: '2026-11-29',
  targets: [],
  documents: [],
  settings: EMPTY_ESTATE_SETTINGS,
  issues: [],
  readiness: { done: 0, total: 2, targets: { done: 0, total: 0 }, documents: { done: 0, total: 0 }, contacts: false },
  packet: { lastExportedAt: null, stale: true },
  ...overrides,
});

const makeBill = (overrides: Partial<RecurringSeries> & Pick<RecurringSeries, 'name' | 'kind'>): RecurringSeries => ({
  key: uuid(),
  detectedKind: overrides.kind,
  cadence: 'monthly',
  amount: 120,
  amountVaries: false,
  monthlyAmount: 120,
  accountId: uuid(),
  accountName: 'Everyday Checking',
  accountOfficialName: null,
  institutionName: null,
  accountMask: null,
  category: null,
  firstDate: '2025-01-01',
  lastDate: '2026-11-01',
  nextDate: '2026-12-01',
  occurrences: 12,
  status: 'active',
  priceChange: null,
  search: overrides.name,
  recent: [],
  ...overrides,
});

const makeAutopay = (overrides: Partial<AutopayStatus> = {}): AutopayStatus => ({
  id: uuid(),
  payeeAccountId: uuid(),
  payeeName: 'Rewards Visa',
  payeeType: 'credit',
  fundingAccountId: uuid(),
  fundingName: 'Everyday Checking',
  amountRule: 'statement_balance',
  fixedAmount: null,
  dueDate: '2026-12-10',
  amount: 950,
  amountSource: 'statement',
  paidSinceStatement: 0,
  statementBalance: 950,
  statementDate: '2026-11-15',
  fundingBalance: 6500,
  before: [],
  projectedAfter: 5550,
  health: 'covered',
  summary: 'Covered',
  ...overrides,
});

describe('estate-packet helpers', () => {
  it('formats raw account subtypes cleanly', () => {
    expect(formatAccountSubtype(null)).toBeNull();
    expect(formatAccountSubtype('   ')).toBeNull();
    expect(formatAccountSubtype('ira')).toBe('Traditional IRA');
    expect(formatAccountSubtype('roth')).toBe('Roth IRA');
    expect(formatAccountSubtype('401k')).toBe('401(k)');
    expect(formatAccountSubtype('checking')).toBe('Checking');
    expect(formatAccountSubtype('credit card')).toBe('Credit card');
    expect(formatAccountSubtype('money market')).toBe('Money market');
    expect(formatAccountSubtype('cd')).toBe('CD');
    expect(formatAccountSubtype('custom type')).toBe('Custom type');
    expect(formatAccountSubtype('Cash Management')).toBe('Cash Management');
  });

  it('picks account numbers in priority order: full -> mask -> last4 -> placeholder', () => {
    const t = makeTarget({ id: 'a1', name: 'IRA', category: 'retirement', mask: '8337', accountNumberLast4: '9999' });
    expect(formatAccountNumber(t, new Map([['a1', 'Z12-345678']]))).toBe('Z12-345678');
    expect(formatAccountNumber(t, new Map([['a1', '   ']]))).toBe('••8337');
    expect(formatAccountNumber(t, new Map())).toBe('••8337');

    const last4Only = makeTarget({ id: 'a2', name: 'Checking', category: 'bank', mask: null, accountNumberLast4: '4821' });
    expect(formatAccountNumber(last4Only, new Map())).toBe('••4821');

    const none = makeTarget({ id: 'a3', name: 'House', category: 'property', mask: null, accountNumberLast4: null });
    expect(formatAccountNumber(none, new Map())).toBe('—');
  });

  it('sorts targets by institution then name, keeping null institutions first', () => {
    const sorted = sortTargetsForPacket([
      makeTarget({ name: 'Roth IRA', category: 'retirement', institution: 'Vanguard' }),
      makeTarget({ name: '401(k)', category: 'retirement', institution: 'Fidelity' }),
      makeTarget({ name: 'Cash Box', category: 'other', institution: null }),
      makeTarget({ name: 'IRA - BDA', category: 'retirement', institution: 'Fidelity' }),
    ]);
    expect(sorted.map((t) => [t.institution, t.name])).toEqual([
      [null, 'Cash Box'],
      ['Fidelity', '401(k)'],
      ['Fidelity', 'IRA - BDA'],
      ['Vanguard', 'Roth IRA'],
    ]);
  });

  it('removes masked policy numbers from policy subdetail', () => {
    expect(cleanPolicySubdetail({ detail: 'Through work · Alex Rivera · ••4410', mask: '4410' })).toBe('Through work · Alex Rivera');
    expect(cleanPolicySubdetail({ detail: 'Alex Rivera · ••4410', mask: null })).toBe('Alex Rivera');
    expect(cleanPolicySubdetail({ detail: '••4410', mask: '4410' })).toBe('');
    expect(cleanPolicySubdetail({ detail: '', mask: null })).toBe('');
  });
});

describe('renderPacket', () => {
  it('renders a rich multi-section PDF with tables, callouts, and cards', async () => {
    const trust = makeDoc({
      kind: 'revocable_trust',
      name: 'Au-Rivera Family Trust',
      originalLocation: 'Fireproof safe in study',
      people: [
        { name: 'Alex Rivera', role: 'trustee', relationship: 'Self', phone: '206-555-0101', email: 'alex@example.com' },
        { name: 'Sam Rivera', role: 'successor_trustee', relationship: 'Sibling', phone: '206-555-0144', email: null },
      ],
      attorney: { name: 'Lee Law PLLC', relationship: 'Estate counsel', phone: '206-555-0199', email: 'lee@leelaw.example' },
      notes: 'Amended in 2025 to add updated guardianship clause.',
    });
    const will = makeDoc({
      kind: 'will',
      name: 'Pour-over will',
      originalLocation: 'With Lee Law PLLC',
      people: [{ name: 'Sam Rivera', role: 'executor', relationship: 'Sibling', phone: '206-555-0144', email: null }],
    });

    const bdaId = uuid();
    const checkingId = uuid();
    const data: PacketData = {
      preparedFor: 'Jennifer Au',
      accountNumbers: new Map([
        [bdaId, 'Z48-112233'],
        [checkingId, '000198765432'],
      ]),
      summary: makeSummary({
        documents: [trust, will],
        settings: {
          contacts: [
            { role: 'executor', name: 'Sam Rivera', relationship: 'Sibling', phone: '206-555-0144', email: 'sam@example.com' },
            { role: 'attorney', name: 'Lee Law PLLC', relationship: null, phone: '206-555-0199', email: null },
          ],
          credentialsNote: '1Password family vault.\nEmergency kit printout is sealed in the fireproof safe.',
          instructions: 'Call Sam and Lee first.\n\nKeep the mortgage paid from the joint checking account while things settle.',
          reviewIntervalYears: 3,
        },
        targets: [
          makeTarget({
            id: bdaId,
            name: 'IRA - BDA',
            institution: 'Fidelity',
            subtype: 'Traditional IRA',
            mask: '8337',
            category: 'retirement',
            value: 236_851,
            method: 'beneficiary',
            beneficiaries: [
              { name: 'Jordan Au', relationship: 'Spouse', percentage: 100, primary: true },
              { name: 'Maya Au', relationship: 'Daughter', percentage: 100, primary: false },
            ],
            notes: 'Inherited IRA with annual RMD schedule.',
            status: 'ok',
          }),
          makeTarget({
            name: 'Jennifer Au - Roth IRA Brokerage Account - ****6144',
            institution: 'Vanguard',
            subtype: 'Roth IRA',
            mask: '6144',
            category: 'retirement',
            value: 124_037,
            method: 'none',
            status: 'missing',
          }),
          makeTarget({
            name: 'Individual Brokerage',
            institution: 'Fidelity',
            subtype: 'Brokerage',
            mask: '3310',
            category: 'taxable',
            value: 185_200,
            method: 'trust',
            trustId: trust.id,
            trustName: trust.name,
            status: 'ok',
          }),
          makeTarget({
            id: checkingId,
            name: 'Everyday Checking',
            institution: 'Summit Bank',
            subtype: 'Checking',
            mask: '4821',
            category: 'bank',
            value: 14_500,
            method: 'joint_survivorship',
            status: 'ok',
          }),
          makeTarget({
            kind: 'asset',
            name: 'Primary Residence',
            detail: '742 Evergreen Terrace · 100% yours',
            category: 'property',
            value: 925_000,
            method: 'trust',
            trustId: trust.id,
            trustName: trust.name,
            status: 'ok',
          }),
          makeTarget({
            kind: 'asset',
            name: '2022 Subaru Outback',
            detail: 'VIN ending 8821',
            category: 'vehicle',
            value: 24_000,
            method: 'none',
            status: 'n/a',
          }),
          makeTarget({
            kind: 'policy',
            name: 'Pacific Life term life',
            detail: 'Through work · Jennifer Au · ••4410',
            institution: 'Pacific Life',
            subtype: 'Term life',
            mask: '4410',
            category: 'life',
            value: 1_000_000,
            method: 'beneficiary',
            beneficiaries: [{ name: 'Jordan Au', relationship: 'Spouse', percentage: 100, primary: true }],
            accountNumberLast4: '4410',
            status: 'ok',
          }),
          makeTarget({
            name: 'Home Mortgage',
            institution: 'Keystone Mortgage',
            subtype: 'Mortgage',
            mask: '5520',
            category: 'debt',
            value: 412_381,
            method: 'none',
            status: 'n/a',
          }),
        ],
      }),
      autopay: [makeAutopay()],
      bills: [
        makeBill({ name: 'Puget Sound Energy', kind: 'bill', amount: 165.5, cadence: 'monthly' }),
        makeBill({ name: 'Netflix', kind: 'subscription', amount: 22.99, cadence: 'monthly' }),
      ],
    };

    const buf = await renderPacket(data, null);
    expect(buf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect(buf.includes('/Encrypt')).toBe(false);
    const pages = (buf.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length;
    expect(pages).toBeGreaterThanOrEqual(2);
  });

  it('handles empty or minimal data without throwing', async () => {
    const buf = await renderPacket(
      {
        preparedFor: null,
        summary: makeSummary({
          targets: [
            makeTarget({
              name: 'Mystery Account',
              institution: null,
              subtype: null,
              mask: null,
              category: 'other',
              value: null,
              method: 'none',
              status: 'review',
            }),
          ],
        }),
        accountNumbers: new Map(),
        bills: [],
        autopay: [],
      },
      null,
    );
    expect(buf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
  });

  it('paginates cleanly across multiple pages when a category has many rows', async () => {
    const manyTargets = Array.from({ length: 28 }, (_, i) =>
      makeTarget({
        name: `Account ${String(i + 1).padStart(2, '0')} Long Retirement Fund Name`,
        institution: i % 2 === 0 ? 'Fidelity' : 'Charles Schwab',
        subtype: 'Traditional IRA',
        mask: String(1000 + i),
        category: 'retirement',
        value: 50_000 + i * 1_000,
        method: 'beneficiary',
        beneficiaries: [{ name: 'Jordan Au', relationship: 'Spouse', percentage: 100, primary: true }],
        notes: i % 5 === 0 ? 'Keep beneficiary records in sync with employer benefits portal.' : null,
        status: 'ok',
      }),
    );

    const buf = await renderPacket(
      {
        preparedFor: 'Alex Rivera',
        summary: makeSummary({
          targets: manyTargets,
          settings: {
            ...EMPTY_ESTATE_SETTINGS,
            instructions: Array.from({ length: 12 }, (_, idx) => `Paragraph ${idx + 1}: Check all accounts and call the estate attorney first.`).join('\n\n'),
          },
        }),
        accountNumbers: new Map(),
        bills: [],
        autopay: [],
      },
      null,
    );
    const pages = (buf.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length;
    expect(pages).toBeGreaterThanOrEqual(3);
  });

  it('encrypts the PDF when a password is supplied', async () => {
    const buf = await renderPacket(
      {
        preparedFor: 'Alex Rivera',
        summary: makeSummary(),
        accountNumbers: new Map(),
        bills: [],
        autopay: [],
      },
      'correct horse',
    );
    expect(buf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect(buf.includes('/Encrypt')).toBe(true);
  });
});
