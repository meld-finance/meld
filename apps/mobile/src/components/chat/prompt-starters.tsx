import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { Segmented } from '@/components/cashflow/segmented';
import { Icon, type IconName } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { Spacing, type Accent } from '@/constants/theme';
import { useAccents } from '@/hooks/use-accents';
import { useTheme } from '@/hooks/use-theme';

type PromptTopic = 'money' | 'planning' | 'meld';

type StarterPrompt = {
  label: string;
  icon: IconName;
  accent: Accent;
  question: string;
};

const TOPIC_OPTIONS: { value: PromptTopic; label: string }[] = [
  { value: 'money', label: 'Your money' },
  { value: 'planning', label: 'Planning' },
  { value: 'meld', label: 'How Meld works' },
];

const STARTERS: Record<PromptTopic, StarterPrompt[]> = {
  money: [
    { label: 'Big picture', icon: 'compass', accent: 'blue', question: 'How am I doing overall?' },
    { label: 'Spending', icon: 'barChart', accent: 'orange', question: 'Where is my money going this month?' },
    {
      label: 'Debt & investing',
      icon: 'chart',
      accent: 'green',
      question: 'Should I pay down debt faster or invest more?',
    },
    { label: 'Taxes', icon: 'receipt', accent: 'purple', question: 'What tax-saving moves should I consider this year?' },
  ],
  planning: [
    {
      label: 'Emergency fund',
      icon: 'wallet',
      accent: 'teal',
      question: 'How big should my emergency fund be, and do I have enough?',
    },
    {
      label: 'Portfolio',
      icon: 'pie',
      accent: 'blue',
      question: 'Any tax-loss harvesting opportunities in my portfolio?',
    },
    { label: 'Protection', icon: 'shield', accent: 'green', question: 'Am I underinsured for life or disability?' },
    { label: 'Retirement', icon: 'flag', accent: 'purple', question: 'Am I on track for retirement?' },
  ],
  meld: [
    { label: 'Features', icon: 'sparkles', accent: 'blue', question: 'What features does Meld have?' },
    {
      label: 'Autopay & alerts',
      icon: 'bell',
      accent: 'orange',
      question: 'How do I set up autopay tracking and alerts?',
    },
    { label: 'Category rules', icon: 'tag', accent: 'teal', question: 'How do category rules work?' },
    { label: 'Privacy & AI', icon: 'lock', accent: 'green', question: 'What data does Meld send to AI providers?' },
  ],
};

type Props = {
  columns: 1 | 2;
  onSelect: (question: string) => void;
  disabled?: boolean;
  align?: 'center' | 'start';
};

/** Topic-grouped starter prompts shown in a clean 2x2 grid on wide screens or stacked on mobile. */
export function PromptStarters({ columns, onSelect, disabled = false, align = 'center' }: Props) {
  const [topic, setTopic] = useState<PromptTopic>('money');
  const prompts = STARTERS[topic];

  const rows: StarterPrompt[][] = [];
  for (let i = 0; i < prompts.length; i += columns) {
    rows.push(prompts.slice(i, i + columns));
  }

  return (
    <View style={styles.root}>
      <View style={align === 'center' ? styles.tabsCenter : styles.tabsStart}>
        <Segmented size="small" scrollable options={TOPIC_OPTIONS} value={topic} onChange={setTopic} />
      </View>
      <View style={styles.grid}>
        {rows.map((row, idx) => (
          <View key={idx} style={styles.row}>
            {row.map((item) => (
              <StarterCard key={item.question} item={item} onPress={() => onSelect(item.question)} disabled={disabled} />
            ))}
          </View>
        ))}
      </View>
    </View>
  );
}

function StarterCard({ item, onPress, disabled }: { item: StarterPrompt; onPress: () => void; disabled: boolean }) {
  const theme = useTheme();
  const accent = useAccents()[item.accent];

  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={({ hovered, pressed }) => [
        styles.card,
        {
          backgroundColor: theme.backgroundElement,
          borderColor: hovered ? accent.fg : theme.border,
        },
        pressed && styles.pressed,
      ]}>
      {({ hovered }) => (
        <>
          <View style={styles.cardTop}>
            <View style={[styles.badge, { backgroundColor: accent.bg }]}>
              <Icon name={item.icon} size={15} color={accent.fg} />
            </View>
            <ThemedText type="small" themeColor="textSecondary" numberOfLines={1} style={styles.label}>
              {item.label}
            </ThemedText>
            <Icon name="arrowUpRight" size={14} color={hovered ? accent.fg : theme.textSecondary} />
          </View>
          <ThemedText type="small" style={[styles.question, { color: theme.text }]}>
            {item.question}
          </ThemedText>
        </>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { gap: Spacing.three },
  tabsCenter: { alignItems: 'center' },
  tabsStart: { alignItems: 'flex-start' },
  grid: { gap: Spacing.two + Spacing.half },
  row: { flexDirection: 'row', gap: Spacing.two + Spacing.half },
  card: {
    flex: 1,
    minWidth: 0,
    borderWidth: 1,
    borderRadius: 14,
    padding: Spacing.three,
    gap: Spacing.two,
  },
  cardTop: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  badge: { width: 28, height: 28, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  label: { flex: 1, minWidth: 0, fontSize: 12, lineHeight: 16, fontWeight: '600' },
  question: { lineHeight: 20 },
  pressed: { opacity: 0.75 },
});
