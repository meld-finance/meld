import type { ChatMessageView } from '@meld/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Platform,
  ScrollView,
  StyleSheet,
  View,
  type ScrollViewInstance,
  type TextStyle,
} from 'react-native';

import { Button } from '@/components/button';
import { privacyNote } from '@/components/chat/model-picker';
import { PromptComposer } from '@/components/chat/prompt-composer';
import { Icon } from '@/components/icon';
import { Markdown } from '@/components/markdown';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useAccents } from '@/hooks/use-accents';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { useTheme } from '@/hooks/use-theme';
import { useChatModel } from '@/lib/chat-model';
import { streamChatMessage } from '@/lib/chat-stream';
import { keys, useChatSession } from '@/lib/queries';

type Pending = { question: string; text: string; lookups: string[]; error: string | null; streaming: boolean };

export type ConversationState = { title: string; streaming: boolean };

type Props = {
  id: string;
  /** Sent once, as soon as the session has loaded. */
  initialQuestion?: string;
  onInitialSent?: () => void;
  header: (state: ConversationState) => ReactNode;
};

/** A chat session's messages and composer; shared by the full-page chat, Ask Meld desktop pane, and side panel. */
export function Conversation({ id, initialQuestion, onInitialSent, header }: Props) {
  const theme = useTheme();
  const qc = useQueryClient();
  const session = useChatSession(id);
  const chatModel = useChatModel();
  const [input, setInput] = useState('');
  const [pending, setPending] = useState<Pending | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<ScrollViewInstance>(null);
  const sentInitial = useRef(false);
  const streamingRef = useRef(false);
  const modelId = chatModel.current?.id ?? null;

  const send = useCallback(
    async (text: string) => {
      const question = text.trim();
      if (!question || streamingRef.current) return;
      streamingRef.current = true;
      setInput('');
      setPending({ question, text: '', lookups: [], error: null, streaming: true });
      const abort = new AbortController();
      abortRef.current = abort;
      try {
        await streamChatMessage(
          id,
          question,
          modelId,
          (event) => {
            switch (event.type) {
              case 'text':
                setPending((p) => p && { ...p, text: p.text + event.text });
                break;
              case 'lookup':
                setPending((p) => p && { ...p, lookups: [...p.lookups, event.label] });
                break;
              case 'error':
                streamingRef.current = false;
                setPending((p) => p && { ...p, error: event.error, streaming: false });
                break;
              case 'done':
                streamingRef.current = false;
                void qc.invalidateQueries({ queryKey: keys.chatSessions });
                // Swap the streamed draft for the saved messages once they've loaded.
                void qc.invalidateQueries({ queryKey: keys.chatSession(id) }).then(() => setPending(null));
                break;
            }
          },
          abort.signal,
        );
      } catch (err) {
        const stopped = abort.signal.aborted;
        streamingRef.current = false;
        setPending((p) => p && { ...p, streaming: false, error: stopped ? 'Stopped.' : (err as Error).message });
      } finally {
        streamingRef.current = false;
      }
    },
    [id, modelId, qc],
  );

  useEffect(() => {
    if (!initialQuestion || sentInitial.current || !session.data) return;
    sentInitial.current = true;
    onInitialSent?.();
    void send(initialQuestion);
  }, [initialQuestion, onInitialSent, send, session.data]);

  function retry() {
    if (!pending) return;
    const question = pending.question;
    setPending(null);
    void send(question);
  }

  const messages = session.data?.messages ?? [];
  const streaming = pending?.streaming ?? false;
  const title = session.data?.title ?? pending?.question ?? initialQuestion ?? 'New conversation';

  return (
    <View style={styles.fill}>
      {header({ title, streaming })}

      <ScrollView
        ref={scrollRef}
        style={styles.fill}
        contentContainerStyle={styles.messages}
        onContentSizeChange={() => scrollRef.current?.scrollToEnd({ animated: true })}>
        {session.isPending && <ActivityIndicator style={styles.loader} />}
        {session.isError && <ThemedText themeColor="negative">{session.error.message}</ThemedText>}
        {messages.map((m) => (
          <Message key={m.id} message={m} />
        ))}
        {pending && (
          <>
            <UserBubble text={pending.question} />
            <View style={styles.assistant}>
              <AssistantBadge />
              <Lookups labels={pending.lookups} />
              {pending.text ? (
                <Markdown text={pending.text} />
              ) : (
                pending.streaming && (
                  <View
                    style={[
                      styles.thinkingPill,
                      {
                        backgroundColor: theme.background,
                        borderColor: theme.border,
                      },
                    ]}>
                    <ActivityIndicator size="small" color={theme.tint} />
                    <ThemedText type="small" themeColor="textSecondary">
                      {pending.lookups.length ? 'Looking at your data…' : 'Thinking…'}
                    </ThemedText>
                  </View>
                )
              )}
              {pending.error && (
                <View style={styles.errorRow}>
                  <ThemedText type="small" themeColor="negative">
                    {pending.error}
                  </ThemedText>
                  <Button label="Try again" variant="secondary" size="small" onPress={retry} />
                </View>
              )}
            </View>
          </>
        )}
      </ScrollView>

      <View style={[styles.footerArea, { backgroundColor: theme.backgroundElement, borderTopColor: theme.border }]}>
        <View style={chatColumn}>
          <PromptComposer
            variant="reply"
            value={input}
            onChangeText={setInput}
            onSubmit={() => void send(input)}
            placeholder="Ask a follow-up…"
            streaming={streaming}
            onStop={() => abortRef.current?.abort()}
            openModelPickerUp
          />
          <ThemedText type="small" themeColor="textSecondary" style={styles.note}>
            {privacyNote(chatModel.current)} Not professional financial, tax or legal advice.
          </ThemedText>
        </View>
      </View>
    </View>
  );
}

function Message({ message: m }: { message: ChatMessageView }) {
  if (m.role === 'user') return <UserBubble text={m.text} />;
  return (
    <View style={styles.assistant}>
      <AssistantBadge />
      <Lookups labels={m.lookups} />
      <Markdown text={m.text} />
    </View>
  );
}

function AssistantBadge() {
  const accents = useAccents();
  return (
    <View style={styles.assistantHeader}>
      <View style={[styles.assistantIcon, { backgroundColor: accents.blue.bg }]}>
        <Icon name="sparkles" size={12} color={accents.blue.fg} />
      </View>
      <ThemedText type="smallBold" themeColor="textSecondary" style={styles.assistantLabel}>
        Meld
      </ThemedText>
    </View>
  );
}

const DARK_USER_SMOOTHING: TextStyle | undefined =
  Platform.OS === 'web'
    ? ({
        letterSpacing: 0.1,
        WebkitFontSmoothing: 'antialiased',
        MozOsxFontSmoothing: 'grayscale',
      } as TextStyle)
    : { letterSpacing: 0.1 };

function UserBubble({ text }: { text: string }) {
  const accents = useAccents();
  const dark = useColorScheme() === 'dark';
  const borderColor = dark ? 'rgba(127, 168, 255, 0.22)' : 'rgba(37, 99, 235, 0.14)';
  return (
    <View style={[styles.user, { backgroundColor: accents.blue.bg, borderColor }]}>
      <ThemedText themeColor="text" style={[styles.userText, dark && DARK_USER_SMOOTHING]}>
        {text}
      </ThemedText>
    </View>
  );
}

function Lookups({ labels }: { labels: string[] }) {
  const theme = useTheme();
  if (!labels.length) return null;
  const unique = [...new Set(labels)];
  return (
    <View style={[styles.lookupPill, { backgroundColor: theme.background, borderColor: theme.border }]}>
      <Icon name="search" size={12} themeColor="textSecondary" />
      <ThemedText type="small" themeColor="textSecondary" style={styles.lookupText}>
        {unique.join(' · ')}
      </ThemedText>
    </View>
  );
}

/** Centers chat content at a readable measure; headers use it to line up with the messages. */
export const chatColumn = { width: '100%', maxWidth: 740, alignSelf: 'center' } as const;

const styles = StyleSheet.create({
  fill: { flex: 1 },
  loader: { marginVertical: Spacing.three },
  messages: { ...chatColumn, padding: Spacing.four, gap: 28, flexGrow: 1 },
  user: {
    alignSelf: 'flex-end',
    maxWidth: '82%',
    borderWidth: 1,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 18,
    borderBottomRightRadius: 6,
  },
  userText: { fontSize: 15, lineHeight: 23, fontWeight: '400' },
  assistant: { gap: 10 },
  assistantHeader: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  assistantIcon: { width: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  assistantLabel: { fontSize: 12, lineHeight: 16 },
  lookupPill: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
    maxWidth: '100%',
  },
  lookupText: { fontSize: 12, lineHeight: 16, flexShrink: 1 },
  thinkingPill: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: Spacing.three,
    paddingVertical: 6,
  },
  errorRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three, flexWrap: 'wrap' },
  footerArea: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: Spacing.four,
    paddingTop: Spacing.three,
    paddingBottom: Spacing.two + Spacing.one,
  },
  note: { fontSize: 12, lineHeight: 17, marginTop: Spacing.two },
});
