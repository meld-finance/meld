import {
  accountDisplayName,
  AUTOPAY_AMOUNT_LABELS,
  CADENCE_LABELS,
  ESTATE_CATEGORY_LABELS,
  ESTATE_DOCUMENT_LABELS,
  ESTATE_METHOD_LABELS,
  ESTATE_ROLE_LABELS,
  fromAccountRef,
  KEY_CONTACT_LABELS,
  type AutopayStatus,
  type Beneficiary,
  type Contact,
  type EstateCategory,
  type EstateDocumentKind,
  type EstateSummary,
  type EstateTarget,
  type RecurringSeries,
} from '@meld/shared';
import PDFDocument from 'pdfkit';
import { pushMap } from '../lib/format';

export type PacketData = {
  preparedFor: string | null;
  summary: EstateSummary;
  /** Full account numbers by account or asset id. */
  accountNumbers: Map<string, string>;
  /** Active subscriptions and bills. */
  bills: RecurringSeries[];
  autopay: AutopayStatus[];
};

const MARGIN = 46;
const INK = '#0F172A';
const BODY = '#1E293B';
const MUTED = '#64748B';
const ACCENT = '#1E3A5F';
const ACCENT_SOFT = '#EEF2F6';
const HEADER_BG = '#F8FAFC';
const ROW_ALT = '#F9FAFB';
const CALLOUT_BG = '#F8FAFC';
const RULE = '#CBD5E1';
const RULE_LIGHT = '#E2E8F0';
const CHECKBOX = '#64748B';
const WARN_INK = '#9A3412';

const CHECK_COL_W = 20;
const CELL_PAD_R = 6;
const ROW_PAD_Y = 6.5;

const SHORT_DOC_LABELS: Record<EstateDocumentKind, string> = {
  revocable_trust: 'Trust',
  irrevocable_trust: 'Irrev. trust',
  will: 'Will',
  financial_poa: 'Financial POA',
  healthcare_directive: 'Healthcare dir.',
  guardianship: 'Guardianship',
  other: 'Other',
};

const dollars = (n: number | null) => (n === null ? '—' : `$${Math.round(n).toLocaleString('en-US')}`);
const cents = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const longDate = (iso: string) =>
  new Date(`${iso.slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const contactLine = (c: Contact) => [c.relationship, c.phone, c.email].filter(Boolean).join(' · ');
const beneficiaryLine = (b: Beneficiary) =>
  `${b.primary ? 'Primary' : 'Contingent'}: ${b.name}${b.relationship ? ` (${b.relationship})` : ''}, ${b.percentage}%`;

const FIRST_STEPS = [
  'Order 10 or more certified copies of the death certificate from the funeral home. Most institutions want their own.',
  'Contact the executor or successor trustee and the estate attorney, listed under “Who to call”.',
  'Find the signed originals of the will and trust (where they are kept is listed under Estate documents).',
  'Notify Social Security (1-800-772-1213). The funeral home often does this; benefits paid for the month of death are returned.',
  'Call each life insurer and employer HR to claim benefits. They will ask for the policy number and a death certificate.',
  'Call each bank and brokerage’s estate services team. Accounts with a beneficiary or TOD/POD pass directly to them.',
  'Keep paying the bills below that protect property (mortgage, insurance, utilities) and cancel subscriptions.',
  'Do not close joint accounts or cancel cards until autopay and income deposits have moved.',
];

/** Picks the best available account or policy identifier for the packet table. */
export function formatAccountNumber(
  target: Pick<EstateTarget, 'id' | 'mask' | 'accountNumberLast4'>,
  accountNumbers: ReadonlyMap<string, string>,
): string {
  const full = accountNumbers.get(target.id)?.trim();
  if (full) return full;
  if (target.mask) return `••${target.mask}`;
  if (target.accountNumberLast4) return `••${target.accountNumberLast4}`;
  return '—';
}

/** Groups targets at the same institution together within a category, then orders by name. */
export function sortTargetsForPacket(targets: readonly EstateTarget[]): EstateTarget[] {
  return [...targets].sort((a, b) => (a.institution ?? '').localeCompare(b.institution ?? '') || a.name.localeCompare(b.name));
}

/** Strips the masked policy number segment from `detail` since Policy # has its own column. */
export function cleanPolicySubdetail(target: Pick<EstateTarget, 'detail' | 'mask'>): string {
  if (!target.detail) return '';
  return target.detail
    .split(' · ')
    .map((s) => s.trim())
    .filter((s) => s && (target.mask ? s !== `••${target.mask}` : !s.startsWith('••')))
    .join(' · ');
}

type FontName = 'Helvetica' | 'Helvetica-Bold' | 'Helvetica-Oblique' | 'Courier';

type CellLine = {
  text: string;
  font: FontName;
  size: number;
  color: string;
  gapBefore?: number;
};

type TableColumn = {
  label: string;
  width: number;
  align?: 'left' | 'right';
};

type TableRow = {
  cells: CellLine[][];
  note?: string | null;
};

type CategoryBanner = {
  title: string;
  countLabel: string;
  subtotal?: string | null;
};

function categoryCountLabel(category: EstateCategory, count: number): string {
  if (category === 'life') return plural(count, 'policy', 'policies');
  if (category === 'property') return plural(count, 'property', 'properties');
  if (category === 'vehicle') return plural(count, 'vehicle', 'vehicles');
  if (category === 'other') return plural(count, 'item', 'items');
  return plural(count, 'account', 'accounts');
}

function categorySubtotal(items: readonly EstateTarget[]): string | null {
  const known = items.filter((t) => t.value !== null);
  if (known.length === 0) return null;
  return dollars(known.reduce((sum, t) => sum + t.value!, 0));
}

function howItPassesLines(t: EstateTarget): CellLine[] {
  const lines: CellLine[] = [];
  if (t.status === 'n/a' && t.method === 'none') {
    lines.push({ text: 'N/A', font: 'Helvetica', size: 8.2, color: MUTED });
  } else if (t.method === 'none') {
    lines.push({ text: 'Not set up', font: 'Helvetica-Oblique', size: 8.3, color: WARN_INK });
  } else {
    const methodLabel = t.method === 'trust' ? 'Trust' : ESTATE_METHOD_LABELS[t.method];
    lines.push({ text: methodLabel, font: 'Helvetica-Bold', size: 8.3, color: INK });
  }
  if (t.method === 'trust' && t.trustName) {
    lines.push({ text: t.trustName, font: 'Helvetica', size: 7.8, color: BODY, gapBefore: 1.5 });
  }
  for (let i = 0; i < t.beneficiaries.length; i++) {
    lines.push({
      text: beneficiaryLine(t.beneficiaries[i]!),
      font: 'Helvetica',
      size: 7.6,
      color: BODY,
      gapBefore: i === 0 ? 2 : 1.5,
    });
  }
  return lines;
}

function accountNumberCell(t: EstateTarget, accountNumbers: ReadonlyMap<string, string>): CellLine[] {
  const num = formatAccountNumber(t, accountNumbers);
  return num === '—'
    ? [{ text: '—', font: 'Helvetica', size: 8.5, color: MUTED }]
    : [{ text: num, font: 'Courier', size: 8, color: BODY }];
}

function buildCategoryTable(
  category: EstateCategory,
  items: readonly EstateTarget[],
  accountNumbers: ReadonlyMap<string, string>,
): { columns: TableColumn[]; rows: TableRow[] } {
  const sorted = sortTargetsForPacket(items);

  if (category === 'life') {
    const columns: TableColumn[] = [
      { label: '', width: CHECK_COL_W },
      { label: 'CARRIER', width: 80 },
      { label: 'POLICY', width: 136 },
      { label: 'POLICY #', width: 82 },
      { label: 'HOW IT PASSES', width: 132 },
      { label: 'DEATH BENEFIT', width: 70, align: 'right' },
    ];
    const rows = sorted.map((t): TableRow => {
      const sub = cleanPolicySubdetail(t);
      const policyCells: CellLine[] = [{ text: t.subtype ?? t.name, font: 'Helvetica', size: 8.8, color: INK }];
      if (sub) policyCells.push({ text: sub, font: 'Helvetica', size: 7.6, color: MUTED, gapBefore: 1.5 });
      return {
        note: t.notes?.trim() || null,
        cells: [
          [{ text: t.institution ?? '—', font: t.institution ? 'Helvetica-Bold' : 'Helvetica', size: 9, color: t.institution ? INK : MUTED }],
          policyCells,
          accountNumberCell(t, accountNumbers),
          howItPassesLines(t),
          [{ text: dollars(t.value), font: 'Helvetica-Bold', size: 9, color: t.value === null ? MUTED : INK }],
        ],
      };
    });
    return { columns, rows };
  }

  const isAssetOnly = category === 'property' || category === 'vehicle' || (category === 'other' && !sorted.some((t) => t.institution));
  if (isAssetOnly) {
    const columns: TableColumn[] = [
      { label: '', width: CHECK_COL_W },
      { label: 'PROPERTY / ASSET', width: 216 },
      { label: 'ID / NUMBER', width: 82 },
      { label: 'HOW IT PASSES', width: 132 },
      { label: 'VALUE', width: 70, align: 'right' },
    ];
    const rows = sorted.map((t): TableRow => {
      const nameCells: CellLine[] = [{ text: t.name, font: 'Helvetica-Bold', size: 9, color: INK }];
      if (t.detail) nameCells.push({ text: t.detail, font: 'Helvetica', size: 7.8, color: MUTED, gapBefore: 1.5 });
      return {
        note: t.notes?.trim() || null,
        cells: [
          nameCells,
          accountNumberCell(t, accountNumbers),
          howItPassesLines(t),
          [{ text: dollars(t.value), font: 'Helvetica-Bold', size: 9, color: t.value === null ? MUTED : INK }],
        ],
      };
    });
    return { columns, rows };
  }

  const columns: TableColumn[] = [
    { label: '', width: CHECK_COL_W },
    { label: 'INSTITUTION', width: 80 },
    { label: category === 'other' ? 'ACCOUNT / ASSET' : 'ACCOUNT', width: 136 },
    { label: 'ACCOUNT #', width: 82 },
    { label: 'HOW IT PASSES', width: 132 },
    { label: category === 'other' ? 'VALUE' : 'BALANCE', width: 70, align: 'right' },
  ];
  const rows = sorted.map((t): TableRow => {
    const accountCells: CellLine[] = [{ text: t.name, font: 'Helvetica', size: 8.8, color: INK }];
    const sub =
      t.subtype && t.subtype.toLowerCase() !== t.name.toLowerCase()
        ? t.subtype
        : t.kind === 'asset' && t.detail
          ? t.detail
          : null;
    if (sub) accountCells.push({ text: sub, font: 'Helvetica', size: 7.6, color: MUTED, gapBefore: 1.5 });
    return {
      note: t.notes?.trim() || null,
      cells: [
        [{ text: t.institution ?? '—', font: t.institution ? 'Helvetica-Bold' : 'Helvetica', size: 9, color: t.institution ? INK : MUTED }],
        accountCells,
        accountNumberCell(t, accountNumbers),
        howItPassesLines(t),
        [{ text: dollars(t.value), font: 'Helvetica-Bold', size: 9, color: t.value === null ? MUTED : INK }],
      ],
    };
  });
  return { columns, rows };
}

/** Splits a single oversized paragraph by words so no paragraph exceeds `maxHeight`. */
function splitLongParagraph(
  doc: PDFKit.PDFDocument,
  text: string,
  width: number,
  lineGap: number,
  maxHeight: number,
): string[] {
  if (doc.heightOfString(text, { width, lineGap }) <= maxHeight) return [text];
  const words = text.split(/\s+/);
  const chunks: string[] = [];
  let current = '';
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (current && doc.heightOfString(candidate, { width, lineGap }) > maxHeight) {
      chunks.push(current);
      current = word;
    } else {
      current = candidate;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

/** Renders the family packet. With a password, the PDF is encrypted (AES-256) and can't be opened without it. */
export function renderPacket(data: PacketData, password: string | null): Promise<Buffer> {
  const doc = new PDFDocument({
    size: 'LETTER',
    margin: MARGIN,
    bufferPages: true,
    info: { Title: 'Family packet', Creator: 'Meld', ...(data.preparedFor ? { Author: data.preparedFor } : {}) },
    ...(password
      ? { userPassword: password, ownerPassword: password, pdfVersion: '1.7ext3' as const, permissions: { printing: 'highResolution' as const } }
      : {}),
  });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const { summary } = data;
  const W = doc.page.width - MARGIN * 2;
  const CONTENT_BOTTOM = doc.page.height - MARGIN - 16;
  const PAGE_HEIGHT = CONTENT_BOTTOM - MARGIN;
  let y = MARGIN;

  const addPage = () => {
    doc.addPage();
    y = MARGIN;
  };
  const ensureSpace = (needed: number) => {
    if (y + needed > CONTENT_BOTTOM && y > MARGIN) addPage();
  };
  const measureText = (text: string, font: FontName, size: number, width: number, lineGap = 0) => {
    doc.font(font).fontSize(size);
    return doc.heightOfString(text, { width, lineGap });
  };
  const drawCheckbox = (x: number, boxY: number) => {
    doc.save().roundedRect(x, boxY, 8.5, 8.5, 1.5).strokeColor(CHECKBOX).lineWidth(0.85).stroke().restore();
  };
  const measureCell = (lines: CellLine[], usableW: number) => {
    let h = 0;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      if (i > 0) h += line.gapBefore ?? 1.5;
      h += measureText(line.text, line.font, line.size, usableW);
    }
    return h;
  };
  const drawCell = (lines: CellLine[], x: number, topY: number, usableW: number, align: 'left' | 'right') => {
    let cy = topY;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      if (i > 0) cy += line.gapBefore ?? 1.5;
      doc.font(line.font).fontSize(line.size).fillColor(line.color);
      doc.text(line.text, x, cy, { width: usableW, align });
      cy += doc.heightOfString(line.text, { width: usableW });
    }
  };

  const drawSectionHeading = (title: string, subtitle?: string) => {
    const titleH = measureText(title, 'Helvetica-Bold', 15.5, W);
    const subH = subtitle ? measureText(subtitle, 'Helvetica', 8.5, W, 1.5) + 4 : 0;
    const headerH = titleH + 8 + subH;
    ensureSpace(headerH + 46);
    y += y > MARGIN ? 12 : 0;
    ensureSpace(headerH + 46);
    doc.font('Helvetica-Bold').fontSize(15.5).fillColor(INK).text(title, MARGIN, y, { width: W });
    y += titleH + 3;
    doc.moveTo(MARGIN, y).lineTo(MARGIN + W, y).strokeColor(ACCENT).lineWidth(1.5).stroke();
    y += 7;
    if (subtitle) {
      doc.font('Helvetica').fontSize(8.5).fillColor(MUTED).text(subtitle, MARGIN, y, { width: W, lineGap: 1.5 });
      y += subH;
    }
  };

  const drawCategoryBanner = (title: string, countLabel: string, subtotal: string | null | undefined, continued = false) => {
    const bannerH = continued ? 18 : 24;
    doc.rect(MARGIN, y, W, bannerH).fill(ACCENT_SOFT);
    doc.rect(MARGIN, y, 3.5, bannerH).fill(ACCENT);
    doc.moveTo(MARGIN, y + bannerH).lineTo(MARGIN + W, y + bannerH).strokeColor(RULE).lineWidth(0.5).stroke();
    if (continued) {
      doc.font('Helvetica-Bold').fontSize(8.8).fillColor(MUTED).text(`${title} (continued)`, MARGIN + 10, y + 5, { width: W - 16, lineBreak: false });
    } else {
      doc.font('Helvetica-Bold').fontSize(11).fillColor(INK);
      const titleW = doc.widthOfString(title);
      doc.text(title, MARGIN + 10, y + 6.5, { width: W - 110, lineBreak: false });
      if (countLabel) {
        doc.font('Helvetica').fontSize(8.5).fillColor(MUTED).text(`  ·  ${countLabel}`, MARGIN + 10 + titleW, y + 8, { width: 180, lineBreak: false });
      }
      if (subtotal) {
        doc.font('Helvetica-Bold').fontSize(10.5).fillColor(INK).text(subtotal, MARGIN + W - 140, y + 7, { width: 134, align: 'right', lineBreak: false });
      }
    }
    y += bannerH;
  };

  const drawTableHeader = (columns: TableColumn[]) => {
    const headerH = 18;
    doc.rect(MARGIN, y, W, headerH).fill(HEADER_BG);
    doc.moveTo(MARGIN, y + headerH).lineTo(MARGIN + W, y + headerH).strokeColor(RULE).lineWidth(0.5).stroke();
    let cx = MARGIN;
    doc.font('Helvetica-Bold').fontSize(7.2).fillColor(MUTED);
    for (const col of columns) {
      if (col.label) {
        doc.text(col.label, cx, y + 5.5, { width: col.width - CELL_PAD_R, align: col.align ?? 'left', lineBreak: false });
      }
      cx += col.width;
    }
    y += headerH;
  };

  const drawTable = (opts: {
    columns: TableColumn[];
    rows: TableRow[];
    showCheckboxes: boolean;
    banner?: CategoryBanner;
    continuationTitle?: string;
  }) => {
    const { columns, rows, showCheckboxes, banner, continuationTitle } = opts;
    if (rows.length === 0) return;

    const contentCols = showCheckboxes ? columns.slice(1) : columns;
    const startOffset = showCheckboxes ? columns[0]!.width : 0;
    const noteX = MARGIN + startOffset;
    const noteW = W - startOffset - CELL_PAD_R;

    const rowHeights = rows.map((row) => {
      let maxCellH = 0;
      for (let c = 0; c < contentCols.length; c++) {
        const usableW = contentCols[c]!.width - CELL_PAD_R;
        maxCellH = Math.max(maxCellH, measureCell(row.cells[c]!, usableW));
      }
      const noteH = row.note ? 3 + measureText(`Note: ${row.note}`, 'Helvetica-Oblique', 7.6, noteW) : 0;
      return Math.max(showCheckboxes ? 14 : 12, maxCellH + noteH) + ROW_PAD_Y * 2;
    });

    const bannerH = banner ? 24 : 0;
    const headerH = 18;
    ensureSpace(bannerH + headerH + rowHeights[0]!);
    if (banner) drawCategoryBanner(banner.title, banner.countLabel, banner.subtotal, false);
    drawTableHeader(columns);

    const contTitle = banner?.title ?? continuationTitle ?? null;
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]!;
      const rowH = rowHeights[i]!;
      if (y + rowH > CONTENT_BOTTOM && y > MARGIN) {
        addPage();
        if (contTitle) drawCategoryBanner(contTitle, '', null, true);
        drawTableHeader(columns);
      }
      if (i % 2 === 1) doc.rect(MARGIN, y, W, rowH).fill(ROW_ALT);
      if (showCheckboxes) drawCheckbox(MARGIN + 5, y + ROW_PAD_Y + 0.5);

      let cx = MARGIN + startOffset;
      let maxCellH = 0;
      for (let c = 0; c < contentCols.length; c++) {
        const col = contentCols[c]!;
        const usableW = col.width - CELL_PAD_R;
        const lines = row.cells[c]!;
        maxCellH = Math.max(maxCellH, measureCell(lines, usableW));
        drawCell(lines, cx, y + ROW_PAD_Y, usableW, col.align ?? 'left');
        cx += col.width;
      }
      if (row.note) {
        doc
          .font('Helvetica-Oblique')
          .fontSize(7.6)
          .fillColor(MUTED)
          .text(`Note: ${row.note}`, noteX, y + ROW_PAD_Y + maxCellH + 3, { width: noteW });
      }
      doc.moveTo(MARGIN, y + rowH).lineTo(MARGIN + W, y + rowH).strokeColor(RULE_LIGHT).lineWidth(0.5).stroke();
      y += rowH;
    }
  };

  const drawCallout = (
    title: string,
    items: Array<{ prefix?: string; text: string }>,
    opts: { fontSize?: number; lineGap?: number } = {},
  ) => {
    const fontSize = opts.fontSize ?? 9;
    const lineGap = opts.lineGap ?? 1.8;
    const innerX = MARGIN + 14;
    const innerW = W - 24;
    const titleH = measureText(title, 'Helvetica-Bold', 9.5, innerW);

    const drawBoxSlice = (sliceItems: Array<{ prefix?: string; text: string }>, showTitle: boolean) => {
      const itemHeights = sliceItems.map((it) => {
        if (!it.text) return 5;
        const full = it.prefix ? `${it.prefix}${it.text}` : it.text;
        return measureText(full, it.prefix ? 'Helvetica-Bold' : 'Helvetica', fontSize, innerW, lineGap);
      });
      const contentH = itemHeights.reduce((s, h) => s + h, 0) + Math.max(0, sliceItems.length - 1) * 4;
      const boxH = 10 + (showTitle ? titleH + 6 : 0) + contentH + 10;

      doc.rect(MARGIN, y, W, boxH).fill(CALLOUT_BG).strokeColor(RULE_LIGHT).lineWidth(0.5).stroke();
      doc.rect(MARGIN, y, 3, boxH).fill(ACCENT);
      let cy = y + 10;
      if (showTitle) {
        doc.font('Helvetica-Bold').fontSize(9.5).fillColor(INK).text(title, innerX, cy, { width: innerW });
        cy += titleH + 6;
      }
      for (let i = 0; i < sliceItems.length; i++) {
        const it = sliceItems[i]!;
        if (it.text) {
          if (it.prefix) {
            doc.font('Helvetica-Bold').fontSize(fontSize).fillColor(INK).text(it.prefix, innerX, cy, { continued: true, width: innerW, lineGap });
            doc.font('Helvetica').fillColor(BODY).text(it.text, { width: innerW, lineGap });
          } else {
            doc.font('Helvetica').fontSize(fontSize).fillColor(BODY).text(it.text, innerX, cy, { width: innerW, lineGap });
          }
        }
        cy += itemHeights[i]! + 4;
      }
      y += boxH + 10;
    };

    // Expand any very long item so every slice fits cleanly on a single page.
    const expanded: Array<{ prefix?: string; text: string }> = [];
    for (const it of items) {
      if (it.prefix || !it.text) {
        expanded.push(it);
      } else {
        for (const chunk of splitLongParagraph(doc, it.text, innerW, lineGap, PAGE_HEIGHT - 60)) {
          expanded.push({ text: chunk });
        }
      }
    }

    let idx = 0;
    let firstSlice = true;
    while (idx < expanded.length) {
      const headerCost = firstSlice ? titleH + 6 : 0;
      let available = CONTENT_BOTTOM - y - 20 - headerCost;
      if (available < 40 && y > MARGIN) {
        addPage();
        available = CONTENT_BOTTOM - y - 20 - headerCost;
      }
      const slice: typeof expanded = [];
      let used = 0;
      while (idx < expanded.length) {
        const it = expanded[idx]!;
        const full = it.prefix ? `${it.prefix}${it.text}` : it.text;
        const h = it.text ? measureText(full, it.prefix ? 'Helvetica-Bold' : 'Helvetica', fontSize, innerW, lineGap) : 5;
        const gap = slice.length > 0 ? 4 : 0;
        if (slice.length > 0 && used + gap + h > available) break;
        slice.push(it);
        used += gap + h;
        idx++;
      }
      drawBoxSlice(slice, firstSlice);
      firstSlice = false;
    }
  };

  // --- 1. Cover header & at-a-glance summary
  doc.rect(MARGIN, y, W, 3.5).fill(ACCENT);
  y += 12;
  const coverTitleH = measureText('Family packet', 'Helvetica-Bold', 24, W);
  doc.font('Helvetica-Bold').fontSize(24).fillColor(INK).text('Family packet', MARGIN, y, { width: W });
  y += coverTitleH + 2;

  const subtitle = `${data.preparedFor ? `Prepared by ${data.preparedFor}` : 'Prepared'} on ${longDate(summary.asOf)}.`;
  const subtitleH = measureText(subtitle, 'Helvetica', 10.5, W);
  doc.font('Helvetica').fontSize(10.5).fillColor(MUTED).text(subtitle, MARGIN, y, { width: W });
  y += subtitleH + 10;

  const introText =
    'This packet lists the accounts, insurance, property and legal documents you will need to settle my affairs, ' +
    'who to call, and how each account passes. It holds no passwords. Balances are approximate as of the date above. ' +
    'Start with “First steps”, then work through each section with the executor or successor trustee.';
  const introH = measureText(introText, 'Helvetica', 9.5, W, 2);
  doc.font('Helvetica').fontSize(9.5).fillColor(BODY).text(introText, MARGIN, y, { width: W, lineGap: 2 });
  y += introH + 14;

  // Four-tile summary strip
  const assetTargets = summary.targets.filter((t) => t.category !== 'debt' && t.category !== 'life');
  const lifeTargets = summary.targets.filter((t) => t.category === 'life');
  const debtTargets = summary.targets.filter((t) => t.category === 'debt');
  const docShortList = summary.documents.map((d) => SHORT_DOC_LABELS[d.kind]);
  const docSubline =
    docShortList.length === 0
      ? 'None recorded'
      : docShortList.length <= 3
        ? docShortList.join(', ')
        : `${docShortList.slice(0, 3).join(', ')} +${docShortList.length - 3} more`;

  const tileData = [
    {
      label: 'ACCOUNTS & PROPERTY',
      metric: categorySubtotal(assetTargets) ?? '—',
      sub: assetTargets.length ? plural(assetTargets.length, 'item', 'items') : 'None listed',
    },
    {
      label: 'LIFE INSURANCE',
      metric: categorySubtotal(lifeTargets) ?? '—',
      sub: lifeTargets.length ? plural(lifeTargets.length, 'policy', 'policies') : 'None listed',
    },
    {
      label: 'DEBTS',
      metric: categorySubtotal(debtTargets) ?? '—',
      sub: debtTargets.length ? plural(debtTargets.length, 'account', 'accounts') : 'None listed',
    },
    {
      label: 'ESTATE DOCUMENTS',
      metric: summary.documents.length ? `${summary.documents.length} on file` : 'None recorded',
      sub: docSubline,
    },
  ];
  const tileGap = 8;
  const tileW = (W - tileGap * 3) / 4;
  const tileSubMaxH = Math.max(...tileData.map((t) => measureText(t.sub, 'Helvetica', 7.8, tileW - 16)));
  const tileH = Math.max(52, 38 + tileSubMaxH + 8);
  ensureSpace(tileH + 10);
  for (let i = 0; i < tileData.length; i++) {
    const tile = tileData[i]!;
    const tx = MARGIN + i * (tileW + tileGap);
    doc.rect(tx, y, tileW, tileH).fill(ACCENT_SOFT).strokeColor(RULE_LIGHT).lineWidth(0.5).stroke();
    doc.font('Helvetica-Bold').fontSize(7).fillColor(MUTED).text(tile.label, tx + 8, y + 8, { width: tileW - 16, lineBreak: false });
    doc.font('Helvetica-Bold').fontSize(13).fillColor(INK).text(tile.metric, tx + 8, y + 20, { width: tileW - 16, lineBreak: false });
    doc.font('Helvetica').fontSize(7.8).fillColor(MUTED).text(tile.sub, tx + 8, y + 38, { width: tileW - 16 });
  }
  y += tileH + 14;

  const originals = summary.documents.filter((d) => d.originalLocation);
  if (originals.length) {
    drawCallout(
      'Where the signed originals are',
      originals.map((d) => ({ prefix: `•  ${d.name}: `, text: d.originalLocation! })),
      { fontSize: 9, lineGap: 1.5 },
    );
  }

  // --- 2. A note from me
  const { settings } = summary;
  if (settings.instructions?.trim()) {
    drawSectionHeading('A note from me');
    const rawParas = settings.instructions.trim().split(/\r?\n/);
    const paras: string[] = [];
    for (const raw of rawParas) {
      const trimmed = raw.trim();
      if (!trimmed) {
        paras.push('');
      } else {
        paras.push(...splitLongParagraph(doc, trimmed, W - 14, 2, PAGE_HEIGHT - 20));
      }
    }
    let barStartY = y;
    const drawQuoteBar = (endY: number) => {
      if (endY > barStartY + 2) {
        doc.rect(MARGIN + 1, barStartY, 2.5, endY - barStartY).fill(RULE);
      }
    };
    for (const p of paras) {
      if (!p) {
        if (y > barStartY) y += 6;
        continue;
      }
      const pH = measureText(p, 'Helvetica', 9.5, W - 14, 2);
      if (y + pH > CONTENT_BOTTOM && y > MARGIN) {
        drawQuoteBar(y - 4);
        addPage();
        barStartY = y;
      }
      doc.font('Helvetica').fontSize(9.5).fillColor(BODY).text(p, MARGIN + 10, y, { width: W - 14, lineGap: 2 });
      y += pH + 5;
    }
    drawQuoteBar(y - 5);
    y += 6;
  }

  // --- 3. Who to call
  drawSectionHeading('Who to call');
  if (settings.contacts.length === 0) {
    const emptyH = measureText('No contacts entered.', 'Helvetica', 9.5, W);
    ensureSpace(emptyH + 6);
    doc.font('Helvetica').fontSize(9.5).fillColor(MUTED).text('No contacts entered.', MARGIN, y, { width: W });
    y += emptyH + 8;
  } else {
    drawTable({
      columns: [
        { label: 'ROLE', width: 145 },
        { label: 'NAME', width: 145 },
        { label: 'CONTACT DETAILS', width: 230 },
      ],
      rows: settings.contacts.map((c) => {
        const details = contactLine(c);
        return {
          cells: [
            [{ text: KEY_CONTACT_LABELS[c.role], font: 'Helvetica-Bold', size: 8.8, color: INK }],
            [{ text: c.name, font: 'Helvetica', size: 9, color: INK }],
            [{ text: details || '—', font: 'Helvetica', size: 8.8, color: details ? BODY : MUTED }],
          ],
        };
      }),
      showCheckboxes: false,
      continuationTitle: 'Who to call',
    });
    y += 10;
  }

  if (settings.credentialsNote?.trim()) {
    const noteLines = settings.credentialsNote
      .trim()
      .split(/\r?\n/)
      .map((l) => ({ text: l.trim() }));
    drawCallout('Logins and passwords', noteLines, { fontSize: 9, lineGap: 1.8 });
  }

  // --- 4. First steps
  drawSectionHeading('First steps', 'Check off each step as you go.');
  for (let i = 0; i < FIRST_STEPS.length; i++) {
    const step = FIRST_STEPS[i]!;
    const textH = measureText(step, 'Helvetica', 9.2, W - 38, 1.8);
    const rowH = Math.max(14, textH) + 8;
    ensureSpace(rowH);
    drawCheckbox(MARGIN + 2, y + 4.5);
    doc.font('Helvetica-Bold').fontSize(9.2).fillColor(ACCENT).text(`${i + 1}.`, MARGIN + 15, y + 4, { width: 18, lineBreak: false });
    doc.font('Helvetica').fontSize(9.2).fillColor(BODY).text(step, MARGIN + 34, y + 4, { width: W - 38, lineGap: 1.8 });
    if (i < FIRST_STEPS.length - 1) {
      doc.moveTo(MARGIN, y + rowH).lineTo(MARGIN + W, y + rowH).strokeColor(RULE_LIGHT).lineWidth(0.5).stroke();
    }
    y += rowH;
  }
  y += 10;

  // --- 5. Estate documents
  drawSectionHeading('Estate documents');
  if (summary.documents.length === 0) {
    const emptyH = measureText('None recorded.', 'Helvetica', 9.5, W);
    ensureSpace(emptyH + 6);
    doc.font('Helvetica').fontSize(9.5).fillColor(MUTED).text('None recorded.', MARGIN, y, { width: W });
    y += emptyH + 8;
  } else {
    for (const d of summary.documents) {
      const cardInnerW = W - 20;
      const meta = [ESTATE_DOCUMENT_LABELS[d.kind], d.signedDate && `signed ${longDate(d.signedDate)}`, d.state && `${d.state} law`]
        .filter(Boolean)
        .join(' · ');
      doc.font('Helvetica-Bold').fontSize(10);
      const nameW = doc.widthOfString(d.name);
      doc.font('Helvetica').fontSize(8.2);
      const metaW = meta ? doc.widthOfString(meta) : 0;
      const sameLineHeader = !meta || nameW + metaW + 16 <= cardInnerW;
      const headerNameH = sameLineHeader ? 12 : measureText(d.name, 'Helvetica-Bold', 10, cardInnerW);
      const headerMetaH = sameLineHeader || !meta ? 0 : measureText(meta, 'Helvetica', 8.2, cardInnerW) + 2;
      const headerH = sameLineHeader ? 24 : 12 + headerNameH + headerMetaH;

      const kvRows: Array<{ label: string; value: string; italic?: boolean }> = [];
      if (d.originalLocation) kvRows.push({ label: 'Original kept', value: d.originalLocation });
      for (const p of d.people) {
        kvRows.push({ label: ESTATE_ROLE_LABELS[p.role], value: [p.name, contactLine(p)].filter(Boolean).join(' · ') });
      }
      if (d.attorney) {
        kvRows.push({ label: 'Attorney', value: [d.attorney.name, contactLine(d.attorney)].filter(Boolean).join(' · ') });
      }
      if (d.kind === 'revocable_trust' || d.kind === 'irrevocable_trust') {
        const funded = summary.targets.filter((t) => t.trustId === d.id).map((t) => t.name);
        if (funded.length) kvRows.push({ label: 'Held in or payable to', value: funded.join(', ') });
      }
      if (d.notes?.trim()) kvRows.push({ label: 'Notes', value: d.notes.trim(), italic: true });

      const labelW = 122;
      const valueW = cardInnerW - labelW - 6;
      const kvHeights = kvRows.map((r) =>
        Math.max(
          measureText(r.label, 'Helvetica-Bold', 8.2, labelW),
          measureText(r.value, r.italic ? 'Helvetica-Oblique' : 'Helvetica', 8.8, valueW),
        ),
      );
      const bodyH = kvRows.length ? 14 + kvHeights.reduce((s, h) => s + h, 0) + Math.max(0, kvRows.length - 1) * 4 : 0;
      const cardH = headerH + bodyH;

      if (cardH <= PAGE_HEIGHT) ensureSpace(cardH + 4);
      else ensureSpace(headerH + 40);

      let cardStartY = y;
      doc.rect(MARGIN, y, W, headerH).fill(ACCENT_SOFT);
      if (sameLineHeader) {
        doc.font('Helvetica-Bold').fontSize(10).fillColor(INK).text(d.name, MARGIN + 10, y + 6.5, { width: cardInnerW - metaW - 10, lineBreak: false });
        if (meta) {
          doc.font('Helvetica').fontSize(8.2).fillColor(MUTED).text(meta, MARGIN + 10, y + 7.5, { width: cardInnerW, align: 'right', lineBreak: false });
        }
      } else {
        doc.font('Helvetica-Bold').fontSize(10).fillColor(INK).text(d.name, MARGIN + 10, y + 6, { width: cardInnerW });
        doc.font('Helvetica').fontSize(8.2).fillColor(MUTED).text(meta, MARGIN + 10, y + 6 + headerNameH + 2, { width: cardInnerW });
      }
      if (kvRows.length) {
        doc.moveTo(MARGIN, y + headerH).lineTo(MARGIN + W, y + headerH).strokeColor(RULE_LIGHT).lineWidth(0.5).stroke();
      }
      y += headerH;

      if (kvRows.length) {
        y += 7;
        for (let r = 0; r < kvRows.length; r++) {
          const item = kvRows[r]!;
          const rowH = kvHeights[r]!;
          if (y + rowH + 7 > CONTENT_BOTTOM && y > MARGIN) {
            doc.rect(MARGIN, cardStartY, W, y - cardStartY).strokeColor(RULE_LIGHT).lineWidth(0.75).stroke();
            addPage();
            cardStartY = y;
            doc.rect(MARGIN, y, W, 18).fill(ACCENT_SOFT);
            doc.moveTo(MARGIN, y + 18).lineTo(MARGIN + W, y + 18).strokeColor(RULE_LIGHT).lineWidth(0.5).stroke();
            doc.font('Helvetica-Bold').fontSize(8.8).fillColor(MUTED).text(`${d.name} (continued)`, MARGIN + 10, y + 5, { width: cardInnerW });
            y += 24;
          }
          doc.font('Helvetica-Bold').fontSize(8.2).fillColor(MUTED).text(item.label, MARGIN + 10, y, { width: labelW });
          doc
            .font(item.italic ? 'Helvetica-Oblique' : 'Helvetica')
            .fontSize(8.8)
            .fillColor(item.italic ? MUTED : BODY)
            .text(item.value, MARGIN + 10 + labelW + 6, y, { width: valueW });
          y += rowH + (r < kvRows.length - 1 ? 4 : 0);
        }
        y += 7;
      }

      doc.rect(MARGIN, cardStartY, W, y - cardStartY).strokeColor(RULE_LIGHT).lineWidth(0.75).stroke();
      y += 8;
    }
  }

  // --- 6. Accounts, insurance and property
  const groups = new Map<EstateCategory, EstateTarget[]>();
  for (const t of summary.targets) pushMap(groups, t.category, t);
  const assetCategories = [...groups.keys()].filter((c) => c !== 'debt');

  if (y > MARGIN + 120) addPage();
  drawSectionHeading(
    'Accounts, insurance and property',
    'How each one passes: a named beneficiary or TOD/POD goes straight to that person; a trust follows the trust; anything else goes through the will and probate. Check each box as you contact the institution or settle the account.',
  );

  if (assetCategories.length === 0) {
    const emptyH = measureText('No accounts, policies or property recorded.', 'Helvetica', 9.5, W);
    ensureSpace(emptyH + 6);
    doc.font('Helvetica').fontSize(9.5).fillColor(MUTED).text('No accounts, policies or property recorded.', MARGIN, y, { width: W });
    y += emptyH + 8;
  } else {
    for (let idx = 0; idx < assetCategories.length; idx++) {
      const category = assetCategories[idx]!;
      const items = groups.get(category)!;
      if (idx > 0) y += 18;
      const { columns, rows } = buildCategoryTable(category, items, data.accountNumbers);
      drawTable({
        banner: {
          title: ESTATE_CATEGORY_LABELS[category],
          countLabel: categoryCountLabel(category, items.length),
          subtotal: categorySubtotal(items),
        },
        columns,
        rows,
        showCheckboxes: true,
      });
    }
  }

  // --- 7. Debts
  const debts = groups.get('debt') ?? [];
  if (debts.length) {
    y += 8;
    drawSectionHeading(
      'Debts',
      'Debts are paid from the estate before anything is distributed. Heirs usually aren’t personally liable unless they co-signed. Check each box as you notify the lender or close the account.',
    );
    const sortedDebts = sortTargetsForPacket(debts);
    drawTable({
      banner: {
        title: 'Debts',
        countLabel: plural(debts.length, 'account', 'accounts'),
        subtotal: categorySubtotal(debts),
      },
      columns: [
        { label: '', width: CHECK_COL_W },
        { label: 'LENDER', width: 100 },
        { label: 'ACCOUNT / LOAN', width: 200 },
        { label: 'ACCOUNT #', width: 115 },
        { label: 'AMOUNT OWED', width: 85, align: 'right' },
      ],
      rows: sortedDebts.map((t): TableRow => {
        const loanCells: CellLine[] = [{ text: t.name, font: 'Helvetica', size: 8.8, color: INK }];
        if (t.subtype && t.subtype.toLowerCase() !== t.name.toLowerCase()) {
          loanCells.push({ text: t.subtype, font: 'Helvetica', size: 7.6, color: MUTED, gapBefore: 1.5 });
        }
        return {
          note: t.notes?.trim() || null,
          cells: [
            [{ text: t.institution ?? '—', font: t.institution ? 'Helvetica-Bold' : 'Helvetica', size: 9, color: t.institution ? INK : MUTED }],
            loanCells,
            accountNumberCell(t, data.accountNumbers),
            [{ text: dollars(t.value), font: 'Helvetica-Bold', size: 9, color: t.value === null ? MUTED : INK }],
          ],
        };
      }),
      showCheckboxes: true,
    });
  }

  // --- 8. Bills and subscriptions
  if (data.autopay.length || data.bills.length) {
    y += 8;
    drawSectionHeading('Bills and subscriptions', 'Check each box as you keep, transfer, or cancel these payments.');
    let firstBillBlock = true;

    if (data.autopay.length) {
      drawTable({
        banner: {
          title: 'Paid automatically',
          countLabel: plural(data.autopay.length, 'item', 'items'),
        },
        columns: [
          { label: '', width: CHECK_COL_W },
          { label: 'PAYEE', width: 175 },
          { label: 'PAYMENT RULE', width: 165 },
          { label: 'PAID FROM', width: 160 },
        ],
        rows: data.autopay.map((a) => ({
          cells: [
            [{ text: a.payeeName, font: 'Helvetica-Bold', size: 9, color: INK }],
            [{ text: AUTOPAY_AMOUNT_LABELS[a.amountRule], font: 'Helvetica', size: 8.5, color: BODY }],
            [{ text: a.fundingName, font: 'Helvetica', size: 8.5, color: BODY }],
          ],
        })),
        showCheckboxes: true,
      });
      firstBillBlock = false;
    }

    const byKind = [
      ['Bills to keep paying', 'bill', data.bills.filter((s) => s.kind === 'bill')],
      ['Subscriptions to cancel or transfer', 'subscription', data.bills.filter((s) => s.kind === 'subscription')],
    ] as const;

    for (const [title, noun, series] of byKind) {
      if (!series.length) continue;
      if (!firstBillBlock) y += 16;
      firstBillBlock = false;
      drawTable({
        banner: {
          title,
          countLabel: plural(series.length, noun, `${noun}s`),
        },
        columns: [
          { label: '', width: CHECK_COL_W },
          { label: noun === 'bill' ? 'BILL' : 'SUBSCRIPTION', width: 180 },
          { label: 'CHARGED TO', width: 150 },
          { label: 'FREQUENCY', width: 85 },
          { label: 'EST. AMOUNT', width: 85, align: 'right' },
        ],
        rows: series.map((s) => ({
          cells: [
            [{ text: s.name, font: 'Helvetica-Bold', size: 9, color: INK }],
            [{ text: accountDisplayName(fromAccountRef(s)), font: 'Helvetica', size: 8.5, color: BODY }],
            [{ text: CADENCE_LABELS[s.cadence], font: 'Helvetica', size: 8.5, color: MUTED }],
            [{ text: cents(s.amount), font: 'Helvetica-Bold', size: 9, color: INK }],
          ],
        })),
        showCheckboxes: true,
      });
    }
  }

  // --- 9. Footer on every page
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    doc.page.margins.bottom = 0;
    const lineY = doc.page.height - MARGIN + 10;
    const textY = doc.page.height - MARGIN + 16;
    doc.moveTo(MARGIN, lineY).lineTo(MARGIN + W, lineY).strokeColor(RULE_LIGHT).lineWidth(0.5).stroke();
    doc.font('Helvetica').fontSize(7.8).fillColor(MUTED);
    doc.text(`Family packet · ${longDate(summary.asOf)}`, MARGIN, textY, { width: W / 2, align: 'left', lineBreak: false });
    doc.text('Confidential', MARGIN, textY, { width: W, align: 'center', lineBreak: false });
    doc.text(`Page ${i + 1} of ${range.count}`, MARGIN, textY, { width: W, align: 'right', lineBreak: false });
  }
  doc.end();
  return done;
}
