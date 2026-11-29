import { Fragment } from 'react';
import { Linking, Platform, ScrollView, StyleSheet, Text, View, type TextStyle } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Fonts, Spacing } from '@/constants/theme';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { useTheme } from '@/hooks/use-theme';

/**
 * Renders the Markdown subset the AI is asked to use (paragraphs, ### headings,
 * bullet and numbered lists, tables, **bold**, *italic* and `code`) plus what release
 * notes use: [links](https://…) and > quotes.
 * Anything else shows as plain text, so partial text mid-stream renders sensibly.
 */
type Block =
  | { kind: 'heading'; text: string }
  | { kind: 'paragraph'; text: string }
  | { kind: 'quote'; text: string }
  | { kind: 'list'; ordered: boolean; items: string[] }
  | { kind: 'table'; header: string[]; rows: string[][] };

const BULLET = /^\s*[-*•]\s+(.*)$/;
const NUMBERED = /^\s*\d+[.)]\s+(.*)$/;
const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_DIVIDER = /^\s*\|?\s*:?-{2,}/;
const QUOTE = /^\s*>\s?(.*)$/;
/** Only web links open; anything else (javascript:, file:) shows as its text. */
const LINK = /^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/;

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((c) => c.trim());

export function parseMarkdown(source: string): Block[] {
  const lines = source.replace(/\r/g, '').split('\n');
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length) blocks.push({ kind: 'paragraph', text: paragraph.join(' ') });
    paragraph = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.trim()) {
      flush();
      continue;
    }
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    if (heading) {
      flush();
      blocks.push({ kind: 'heading', text: heading[1]! });
      continue;
    }
    if (TABLE_ROW.test(line) && TABLE_DIVIDER.test(lines[i + 1] ?? '')) {
      flush();
      const header = cells(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && TABLE_ROW.test(lines[i]!)) rows.push(cells(lines[i++]!));
      i--;
      blocks.push({ kind: 'table', header, rows });
      continue;
    }
    const quote = QUOTE.exec(line);
    if (quote) {
      flush();
      const last = blocks.at(-1);
      if (last?.kind === 'quote' && QUOTE.test(lines[i - 1] ?? '')) last.text += ` ${quote[1]!.trim()}`;
      else blocks.push({ kind: 'quote', text: quote[1]!.trim() });
      continue;
    }
    const bullet = BULLET.exec(line);
    const numbered = bullet ? null : NUMBERED.exec(line);
    if (bullet || numbered) {
      flush();
      const ordered = !!numbered;
      const item = (bullet ?? numbered)![1]!;
      const last = blocks.at(-1);
      if (last?.kind === 'list' && last.ordered === ordered) last.items.push(item);
      else blocks.push({ kind: 'list', ordered, items: [item] });
      continue;
    }
    // A wrapped line continues the previous list item.
    const last = blocks.at(-1);
    if (!paragraph.length && last?.kind === 'list' && /^\s{2,}/.test(line)) {
      last.items[last.items.length - 1] += ` ${line.trim()}`;
      continue;
    }
    paragraph.push(line.trim());
  }
  flush();
  return blocks;
}

const DARK_WEB_SMOOTHING: TextStyle | undefined =
  Platform.OS === 'web'
    ? ({
        letterSpacing: 0.1,
        WebkitFontSmoothing: 'antialiased',
        MozOsxFontSmoothing: 'grayscale',
      } as TextStyle)
    : { letterSpacing: 0.1 };

function Inline({ text }: { text: string }) {
  const theme = useTheme();
  const parts = text.split(/(\[[^\]]+\]\([^)\s]+\)|\*\*[^*]+\*\*|`[^`]+`|\*[^*\s][^*]*\*|_[^_\s][^_]*_)/g).filter(Boolean);
  return (
    <>
      {parts.map((part, i) => {
        if (part.startsWith('[')) {
          const link = LINK.exec(part);
          if (link) {
            return (
              <Text key={i} accessibilityRole="link" style={{ color: theme.tint }} onPress={() => void Linking.openURL(link[2]!)}>
                {link[1]}
              </Text>
            );
          }
          return <Fragment key={i}>{part.replace(/^\[([^\]]+)\]\([^)]*\)$/, '$1')}</Fragment>;
        }
        if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
          return (
            <Text key={i} style={[styles.bold, { color: theme.text }]}>
              {part.slice(2, -2)}
            </Text>
          );
        }
        if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
          return (
            <Text key={i} style={[styles.code, { color: theme.text, backgroundColor: theme.backgroundSelected }]}>
              {part.slice(1, -1)}
            </Text>
          );
        }
        if ((part.startsWith('*') && part.endsWith('*')) || (part.startsWith('_') && part.endsWith('_'))) {
          if (part.length > 2) return <Text key={i} style={styles.italic}>{part.slice(1, -1)}</Text>;
        }
        return <Fragment key={i}>{part}</Fragment>;
      })}
    </>
  );
}

function Table({ header, rows, dark }: { header: string[]; rows: string[][]; dark: boolean }) {
  const theme = useTheme();
  const columns = header.length;
  const renderRow = (row: string[], i: number, head = false) => (
    <View key={i} style={[styles.tableRow, { borderColor: theme.border }]}>
      {Array.from({ length: columns }, (_, c) => (
        <View key={c} style={styles.cell}>
          <ThemedText
            type="small"
            themeColor={head ? 'text' : 'textProse'}
            style={[head ? styles.tableHeaderText : styles.tableBodyText, dark && DARK_WEB_SMOOTHING]}>
            <Inline text={row[c] ?? ''} />
          </ThemedText>
        </View>
      ))}
    </View>
  );
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.tableScroll}>
      <View style={styles.table}>
        {renderRow(header, -1, true)}
        {rows.map((r, i) => renderRow(r, i))}
      </View>
    </ScrollView>
  );
}

/** `document`: long-form text like release notes, with headings that stand above bold lines. Chat answers use the default. */
export function Markdown({ text, variant = 'chat' }: { text: string; variant?: 'chat' | 'document' }) {
  const theme = useTheme();
  const dark = useColorScheme() === 'dark';
  const doc = variant === 'document';
  const proseStyle = [styles.prose, dark && DARK_WEB_SMOOTHING];

  return (
    <View style={[styles.root, doc && styles.docRoot]}>
      {parseMarkdown(text).map((block, i) => {
        switch (block.kind) {
          case 'heading':
            return (
              <ThemedText
                key={i}
                type={doc ? 'cardTitle' : 'smallBold'}
                themeColor="text"
                style={[doc ? styles.docHeading : styles.chatHeading, dark && DARK_WEB_SMOOTHING]}>
                <Inline text={block.text} />
              </ThemedText>
            );
          case 'paragraph':
            return (
              <ThemedText key={i} themeColor="textProse" style={proseStyle}>
                <Inline text={block.text} />
              </ThemedText>
            );
          case 'quote':
            return (
              <View key={i} style={[styles.quote, { borderColor: theme.border }]}>
                <ThemedText themeColor="textSecondary" style={proseStyle}>
                  <Inline text={block.text} />
                </ThemedText>
              </View>
            );
          case 'list':
            return (
              <View key={i} style={styles.list}>
                {block.items.map((item, j) => (
                  <View key={j} style={styles.listItem}>
                    <ThemedText themeColor="textSecondary" style={[styles.prose, styles.marker]}>
                      {block.ordered ? `${j + 1}.` : '•'}
                    </ThemedText>
                    <ThemedText themeColor="textProse" style={[proseStyle, styles.shrink]}>
                      <Inline text={item} />
                    </ThemedText>
                  </View>
                ))}
              </View>
            );
          case 'table':
            return <Table key={i} header={block.header} rows={block.rows} dark={dark} />;
        }
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { gap: 12 },
  prose: { fontSize: 15, lineHeight: 25, fontWeight: '400' },
  chatHeading: { fontSize: 15.5, lineHeight: 23, fontWeight: '600', marginTop: Spacing.two },
  docRoot: { gap: 14 },
  docHeading: { marginTop: Spacing.two },
  bold: { fontWeight: '600' },
  italic: { fontStyle: 'italic' },
  code: { fontFamily: Fonts?.mono, fontSize: 13.5, borderRadius: 4, paddingHorizontal: 5, paddingVertical: 1 },
  list: { gap: 8, paddingLeft: 4 },
  quote: { borderLeftWidth: 3, paddingLeft: Spacing.three, paddingVertical: 2 },
  listItem: { flexDirection: 'row', gap: Spacing.two },
  marker: { minWidth: 16 },
  shrink: { flexShrink: 1 },
  tableScroll: { flexGrow: 0 },
  table: { minWidth: '100%' },
  tableRow: { flexDirection: 'row', borderBottomWidth: StyleSheet.hairlineWidth },
  cell: { minWidth: 96, flex: 1, paddingVertical: 7, paddingRight: Spacing.three },
  tableHeaderText: { fontWeight: '600', lineHeight: 21 },
  tableBodyText: { fontWeight: '400', lineHeight: 21, fontVariant: ['tabular-nums'] },
});
