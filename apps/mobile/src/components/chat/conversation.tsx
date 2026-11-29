import type { ChatAttachment, ChatMessageView } from '@meld/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState, type ComponentRef, type ReactNode } from 'react';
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
import { MessageAttachments } from '@/components/chat/attachment-views';
import { privacyNote } from '@/components/chat/model-picker';
import { PromptComposer } from '@/components/chat/prompt-composer';
import { Icon } from '@/components/icon';
import { Markdown } from '@/components/markdown';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useAccents } from '@/hooks/use-accents';
import { useChatAttachments } from '@/hooks/use-chat-attachments';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { useTheme } from '@/hooks/use-theme';
import { useWebFileDrop } from '@/hooks/use-web-file-drop';
import { useChatModel } from '@/lib/chat-model';
import { streamChatMessage } from '@/lib/chat-stream';
import { keys, useChatSession } from '@/lib/queries';

type Pending = {
  question: string;
  attachments: ChatAttachment[];
  text: string;
  lookups: string[];
  error: string | null;
  streaming: boolean;
};

export type ConversationState = { title: string; streaming: boolean };

type Props = {
  id: string;
  /** Sent once, as soon as the session has loaded. */
  initialQuestion?: string;
  initialAttachments?: ChatAttachment[];
  onInitialSent?: () => void;
  header: (state: ConversationState) => ReactNode;
};

function attachmentTitleFallback(attachments?: ChatAttachment[]): string | undefined {
  const first = attachments?.[0]?.filename;
  if (!first) return undefined;
  return attachments!.length > 1 ? `${first} (+${attachments!.length - 1} more)` : first;
}

/** A chat session's messages and composer; shared by the full-page chat, Ask Meld desktop pane, and side panel. */
export function Conversation({ id, initialQuestion, initialAttachments, onInitialSent, header }: Props) {
  const theme = useTheme();
  const accents = useAccents();
  const qc = useQueryClient();
  const session = useChatSession(id);
  const chatModel = useChatModel();
  const attachments = useChatAttachments();
  const [input, setInput] = useState('');
  const [pending, setPending] = useState<Pending | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<ScrollViewInstance>(null);
  const paneRef = useRef<ComponentRef<typeof View>>(null);
  const sentInitial = useRef(false);
  const streamingRef = useRef(false);
  const modelId = chatModel.current?.id ?? null;

  const isDragging = useWebFileDrop(
    paneRef,
    !(pending?.streaming ?? false) && attachments.canAddMore,
    (files) => void attachments.addWebFiles(files, false),
  );

  const send = useCallback(
    async (text: string, explicitAttachments?: ChatAttachment[]) => {
      const question = text.trim();
      const attached = explicitAttachments ?? attachments.consumeReady();
      if ((!question && !attached.length) || streamingRef.current) return;
      streamingRef.current = true;
      if (!explicitAttachments) setInput('');
      setPending({ question, attachments: attached, text: '', lookups: [], error: null, streaming: true });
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
          attached.map((a) => a.id),
        );
      } catch (err) {
        const stopped = abort.signal.aborted;
        streamingRef.current = false;
        setPending((p) => p && { ...p, streaming: false, error: stopped ? 'Stopped.' : (err as Error).message });
      } finally {
        streamingRef.current = false;
      }
    },
    [attachments, id, modelId, qc],
  );

  useEffect(() => {
    if ((!initialQuestion && !initialAttachments?.length) || sentInitial.current || !session.data) return;
    sentInitial.current = true;
    onInitialSent?.();
    void send(initialQuestion ?? '', initialAttachments ?? []);
  }, [initialAttachments, initialQuestion, onInitialSent, send, session.data]);

  function retry() {
    if (!pending) return;
    const { question, attachments: retryAttachments } = pending;
    setPending(null);
    void send(question, retryAttachments);
  }

  const messages = session.data?.messages ?? [];
  const streaming = pending?.streaming ?? false;
  const title =
    session.data?.title ??
    (pending ? pending.question || attachmentTitleFallback(pending.attachments) : undefined) ??
    (initialQuestion || attachmentTitleFallback(initialAttachments)) ??
    'New conversation';

  return (
    <View ref={paneRef} style={styles.fill}>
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
            <UserBubble text={pending.question} attachments={pending.attachments} />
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
            attachments={attachments}
            dropManagedExternally
          />
          <ThemedText type="small" themeColor="textSecondary" style={styles.note}>
            {privacyNote(chatModel.current)} Not professional financial, tax or legal advice.
          </ThemedText>
        </View>
      </View>

      {isDragging && (
        <View
          pointerEvents="none"
          style={[styles.paneDropOverlay, { backgroundColor: accents.blue.bg, borderColor: theme.tint }]}>
          <View style={[styles.paneDropPill, { backgroundColor: theme.backgroundElement, borderColor: theme.tint }]}>
            <Icon name="paperclip" size={20} color={accents.blue.fg} />
            <ThemedText type="smallBold" style={{ color: accents.blue.fg }}>
              Drop files or screenshots to attach
            </ThemedText>
          </View>
        </View>
      )}
    </View>
  );
}

function Message({ message: m }: { message: ChatMessageView }) {
  if (m.role === 'user') return <UserBubble text={m.text} attachments={m.attachments} />;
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

function UserBubble({ text, attachments = [] }: { text: string; attachments?: ChatAttachment[] }) {
  const accents = useAccents();
  const dark = useColorScheme() === 'dark';
  const borderColor = dark ? 'rgba(127, 168, 255, 0.22)' : 'rgba(37, 99, 235, 0.14)';

  const bubble = text ? (
    <View style={[styles.user, !!attachments.length && styles.userInGroup, { backgroundColor: accents.blue.bg, borderColor }]}>
      <ThemedText themeColor="text" style={[styles.userText, dark && DARK_USER_SMOOTHING]}>
        {text}
      </ThemedText>
    </View>
  ) : null;

  if (!attachments.length) return bubble;

  return (
    <View style={styles.userGroup}>
      <MessageAttachments attachments={attachments} align="end" />
      {bubble}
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
  fill: { flex: 1, position: 'relative' },
  loader: { marginVertical: Spacing.three },
  messages: { ...chatColumn, padding: Spacing.four, gap: 28, flexGrow: 1 },
  userGroup: {
    alignSelf: 'flex-end',
    alignItems: 'flex-end',
    maxWidth: '82%',
    gap: 8,
  },
  user: {
    alignSelf: 'flex-end',
    maxWidth: '82%',
    borderWidth: 1,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 18,
    borderBottomRightRadius: 6,
  },
  userInGroup: { maxWidth: '100%' },
  userText: { fontSize: 15, lineHeight: 23, fontWeight: '400' },
  paneDropOverlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    borderWidth: 2,
    borderStyle: 'dashed',
    borderRadius: 16,
    margin: Spacing.two,
    alignItems: 'center',
    justifyContent: 'center',
    opacity: 0.94,
    zIndex: 20,
  },
  paneDropPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: Spacing.four,
    paddingVertical: Spacing.two + Spacing.half,
  },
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
