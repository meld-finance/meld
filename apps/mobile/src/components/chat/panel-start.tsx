import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { AIChoice, useNoChatModels } from '@/components/chat/ai-choice';
import { chatColumn } from '@/components/chat/conversation';
import { privacyNote } from '@/components/chat/model-picker';
import { PromptComposer } from '@/components/chat/prompt-composer';
import { Icon } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useAccents } from '@/hooks/use-accents';
import { useChatAttachments } from '@/hooks/use-chat-attachments';
import { useStartChat } from '@/hooks/use-start-chat';
import { useTheme } from '@/hooks/use-theme';
import { useChatModel } from '@/lib/chat-model';
import { useChatPanel } from '@/lib/chat-panel';
import { usePageQuestions } from '@/lib/page-questions';

/** The chat panel before a conversation starts: questions about the page beside it. */
export function PanelStart() {
  const theme = useTheme();
  const accent = useAccents().blue;
  const chat = useStartChat();
  const panel = useChatPanel();
  const { current } = useChatModel();
  const { page, questions, helpQuestion } = usePageQuestions();
  const [question, setQuestion] = useState('');
  const attachments = useChatAttachments();
  const ask = (text: string, withAttachments = false) =>
    chat.start(
      text,
      () => setQuestion(''),
      withAttachments ? () => attachments.consumeReady() : undefined,
      withAttachments && attachments.hasReady,
    );
  const noModels = useNoChatModels();

  if (noModels) {
    return (
      <ScrollView style={styles.fill} contentContainerStyle={styles.content}>
        <AIChoice compact />
      </ScrollView>
    );
  }

  return (
    <ScrollView style={styles.fill} contentContainerStyle={styles.content}>
      <ThemedText type="cardTitle">Ask about {page}</ThemedText>

      <View style={styles.questions}>
        {questions.map((q) => (
          <Pressable
            key={q}
            onPress={() => ask(q)}
            disabled={chat.isPending}
            style={({ hovered, pressed }) => [
              styles.question,
              { backgroundColor: theme.backgroundElement, borderColor: hovered ? accent.fg : theme.border },
              pressed && styles.pressed,
            ]}>
            <Icon name="arrowUpRight" size={16} themeColor="textSecondary" />
            <ThemedText type="small" style={styles.shrink}>
              {q}
            </ThemedText>
          </Pressable>
        ))}
      </View>

      <View style={styles.helpSection}>
        <ThemedText type="small" themeColor="textSecondary">
          How Meld works
        </ThemedText>
        <Pressable
          onPress={() => ask(helpQuestion)}
          disabled={chat.isPending}
          style={({ hovered, pressed }) => [
            styles.question,
            { backgroundColor: theme.backgroundElement, borderColor: hovered ? accent.fg : theme.border },
            pressed && styles.pressed,
          ]}>
          <Icon name="info" size={16} color={accent.fg} />
          <ThemedText type="small" style={styles.shrink}>
            {helpQuestion}
          </ThemedText>
        </Pressable>
      </View>

      <View style={styles.composerWrap}>
        <PromptComposer
          variant="reply"
          value={question}
          onChangeText={setQuestion}
          onSubmit={() => ask(question, true)}
          placeholder="Ask about your money or Meld…"
          loading={chat.isPending}
          error={chat.error?.message}
          attachments={attachments}
        />
      </View>

      <Pressable
        onPress={() => {
          panel?.close();
          router.push('/ask');
        }}
        style={({ pressed }) => [styles.link, pressed && styles.pressed]}>
        <ThemedText type="small" themeColor="tint">
          Past conversations
        </ThemedText>
        <Icon name="arrowRight" size={14} themeColor="tint" />
      </Pressable>

      <ThemedText type="small" themeColor="textSecondary">
        {privacyNote(current)} Not professional financial, tax or legal advice.
      </ThemedText>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { ...chatColumn, padding: Spacing.four, gap: Spacing.three },
  questions: { gap: Spacing.two },
  helpSection: { gap: Spacing.two, marginTop: Spacing.one },
  question: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    padding: Spacing.three,
    borderRadius: Spacing.three,
    borderWidth: 1,
  },
  composerWrap: { marginTop: Spacing.one },
  link: { flexDirection: 'row', alignItems: 'center', gap: Spacing.one, alignSelf: 'flex-start' },
  shrink: { flexShrink: 1 },
  pressed: { opacity: 0.7 },
});
