import { householdGrossIncome, type ChatAttachment, type ChatSessionSummary } from '@meld/shared';
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { AIChoice, useNoChatModels } from '@/components/chat/ai-choice';
import { ChatHistoryCard, ChatHistoryRail } from '@/components/chat/chat-history';
import { Conversation } from '@/components/chat/conversation';
import { privacyNote } from '@/components/chat/model-picker';
import { PromptComposer } from '@/components/chat/prompt-composer';
import { PromptStarters } from '@/components/chat/prompt-starters';
import { Icon } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useAccents } from '@/hooks/use-accents';
import { useChatAttachments } from '@/hooks/use-chat-attachments';
import { useTheme } from '@/hooks/use-theme';
import { setPendingInitialTurn } from '@/lib/chat-handoff';
import { useChatModel } from '@/lib/chat-model';
import { useContentWidth } from '@/lib/chat-panel';
import { confirm } from '@/lib/confirm';
import { prefs } from '@/lib/prefs';
import { useChatSessions, useCreateChatSession, useDeleteChatSession, useProfile } from '@/lib/queries';
import { useSetupStatus } from '@/lib/setup';

const WIDE_BREAKPOINT = 840;
const DEFAULT_RAIL_WIDTH = 340;
const MIN_RAIL_WIDTH = 280;
const MAX_RAIL_WIDTH = 520;
const RAIL_WIDTH_KEY = 'chatHistoryRailWidth';

type ActiveChat = { id: string; question?: string; attachments?: ChatAttachment[] };

/** Full Ask Meld workspace: two-pane history + inline chat on desktop, clean stacked flow on mobile. */
export function AskStart() {
  const theme = useTheme();
  const accents = useAccents();
  const contentWidth = useContentWidth();
  const [measuredWidth, setMeasuredWidth] = useState<number | null>(null);
  const canvasWidth = measuredWidth ?? contentWidth;
  const isWide = canvasWidth >= WIDE_BREAKPOINT;
  const compactMobile = canvasWidth < 480;

  const { session: sessionParam } = useLocalSearchParams<{ session?: string }>();
  const [active, setActive] = useState<ActiveChat | null>(() => (sessionParam ? { id: sessionParam } : null));
  const [railOpen, setRailOpen] = useState(true);
  const [rawRailWidth, setRawRailWidth] = useState(DEFAULT_RAIL_WIDTH);
  const [question, setQuestion] = useState('');

  useEffect(() => {
    void prefs.get(RAIL_WIDTH_KEY).then((v) => {
      const saved = Number(v);
      if (v && Number.isFinite(saved)) setRawRailWidth(saved);
    });
  }, []);

  const clampRailWidth = useCallback(
    (w: number) => {
      const max = Math.max(MIN_RAIL_WIDTH, Math.min(MAX_RAIL_WIDTH, canvasWidth - 480));
      return Math.min(Math.max(w, MIN_RAIL_WIDTH), max);
    },
    [canvasWidth],
  );
  const railWidth = clampRailWidth(rawRailWidth);
  const handleRailResize = useCallback(
    (next: number, save?: boolean) => {
      const clamped = clampRailWidth(next);
      setRawRailWidth(clamped);
      if (save) void prefs.set(RAIL_WIDTH_KEY, String(Math.round(clamped)));
    },
    [clampRailWidth],
  );

  const sessions = useChatSessions();
  const profile = useProfile();
  const create = useCreateChatSession();
  const remove = useDeleteChatSession();
  const attachments = useChatAttachments();
  const { current } = useChatModel();
  const noModels = useNoChatModels();
  const demo = useSetupStatus().data?.demo ?? false;

  const prevParam = useRef(sessionParam);
  useEffect(() => {
    if (sessionParam !== prevParam.current) {
      prevParam.current = sessionParam;
      setActive(sessionParam ? { id: sessionParam } : null);
    }
  }, [sessionParam]);

  // Clear inline chat when switching between real accounts and demo household.
  const prevDemo = useRef(demo);
  useEffect(() => {
    if (prevDemo.current === demo) return;
    prevDemo.current = demo;
    setActive(null);
    setQuestion('');
    attachments.clearAndDiscard();
  }, [attachments, demo]);

  const clearInitialQuestion = useCallback(() => {
    setActive((cur) => (cur?.question || cur?.attachments?.length ? { id: cur.id } : cur));
  }, []);

  const p = profile.data;
  const firstName = p?.displayName?.trim().split(/\s+/)[0];
  const profileEmpty = !!p && !householdGrossIncome(p) && !p.filingStatus && !p.state && !p.birthYear;
  const sessionsList = sessions.data ?? [];
  const hasSessions = sessionsList.length > 0;
  const deletingId = remove.isPending ? remove.variables : null;

  function openSession(id: string) {
    if (isWide) {
      setActive({ id });
    } else {
      router.push({ pathname: '/chat/[id]', params: { id } });
    }
  }

  function ask(raw: string, withAttachments = false) {
    const q = raw.trim();
    const canSubmitAttachments = withAttachments && attachments.hasReady;
    if ((!q && !canSubmitAttachments) || create.isPending) return;
    create.mutate(
      { page: 'your finances', ...(current?.id ? { model: current.id } : {}) },
      {
        onSuccess: (created) => {
          const sentAttachments = withAttachments ? attachments.consumeReady() : [];
          setQuestion('');
          if (isWide) {
            setActive({ id: created.id, question: q, attachments: sentAttachments });
          } else if (sentAttachments.length) {
            setPendingInitialTurn(created.id, { text: q, attachments: sentAttachments });
            router.push({ pathname: '/chat/[id]', params: { id: created.id } });
          } else {
            router.push({ pathname: '/chat/[id]', params: { id: created.id, q } });
          }
        },
      },
    );
  }

  async function deleteSession(session: ChatSessionSummary) {
    if (!(await confirm('Delete this conversation?', 'This can’t be undone.', 'Delete'))) return;
    remove.mutate(session.id, {
      onSuccess: () => {
        setActive((cur) => (cur?.id === session.id ? null : cur));
      },
    });
  }

  const profileTip = profileEmpty && !noModels && (
    <View style={[styles.profileTip, { backgroundColor: theme.backgroundElement, borderColor: theme.border }]}>
      <Icon name="info" size={16} color={accents.blue.fg} />
      <ThemedText type="small" themeColor="textSecondary" style={styles.shrink}>
        For tailored tax and insurance answers, add your details under{' '}
        <ThemedText
          type="smallBold"
          themeColor="tint"
          onPress={() => router.push({ pathname: '/plan', params: { tab: 'profile' } })}>
          Plan → Profile
        </ThemedText>
        .
      </ThemedText>
    </View>
  );

  const privacyFooter = !noModels && (
    <ThemedText type="small" themeColor="textSecondary" style={[styles.privacy, isWide && styles.privacyCentered]}>
      {privacyNote(current)} Account and policy numbers are masked. Answers are educational, not professional financial,
      tax or legal advice.
    </ThemedText>
  );

  return (
    <ThemedView style={styles.fill} onLayout={(e) => setMeasuredWidth(e.nativeEvent.layout.width)}>
      <SafeAreaView style={styles.fill} edges={Platform.OS !== 'web' && demo ? ['left', 'right'] : ['top', 'left', 'right']}>
        {isWide ? (
          <View style={styles.wideFrame}>
            {hasSessions && railOpen && (
              <ChatHistoryRail
                sessions={sessionsList}
                activeId={active?.id}
                onSelect={openSession}
                onDelete={(s) => void deleteSession(s)}
                deletingId={deletingId}
                isError={sessions.isError}
                errorMessage={sessions.error?.message}
                width={railWidth}
                onResize={handleRailResize}
                onNewChat={() => setActive(null)}
                onCollapse={() => setRailOpen(false)}
                isNewChat={!active}
              />
            )}

            <View style={styles.mainPane}>
              {active ? (
                <View
                  style={[
                    styles.conversationCard,
                    { backgroundColor: theme.backgroundElement, borderColor: theme.border },
                  ]}>
                  <Conversation
                    key={active.id}
                    id={active.id}
                    initialQuestion={active.question}
                    initialAttachments={active.attachments}
                    onInitialSent={clearInitialQuestion}
                    header={({ title, streaming }) => (
                      <View style={[styles.paneHeader, { borderBottomColor: theme.border }]}>
                        {hasSessions && !railOpen && (
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel="Show conversation history"
                            onPress={() => setRailOpen(true)}
                            style={({ hovered, pressed }) => [
                              styles.headerIconBtn,
                              hovered && { backgroundColor: theme.backgroundSelected },
                              pressed && styles.pressed,
                            ]}>
                            <Icon name="sidebar" size={16} themeColor="textSecondary" />
                          </Pressable>
                        )}
                        <View style={[styles.smallSparkle, { backgroundColor: accents.blue.bg }]}>
                          <Icon name="sparkles" size={15} color={accents.blue.fg} />
                        </View>
                        <ThemedText type="smallBold" numberOfLines={1} style={styles.paneTitle}>
                          {title}
                        </ThemedText>
                        <Pressable
                          accessibilityRole="button"
                          disabled={streaming}
                          onPress={() => setActive(null)}
                          style={({ hovered, pressed }) => [
                            styles.headerNewBtn,
                            {
                              backgroundColor: hovered ? theme.backgroundSelected : theme.background,
                              borderColor: theme.border,
                            },
                            streaming && styles.disabled,
                            pressed && styles.pressed,
                          ]}>
                          <Icon name="plus" size={14} themeColor="text" strokeWidth={2.1} />
                          <ThemedText type="smallBold">New chat</ThemedText>
                        </Pressable>
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel="Delete conversation"
                          disabled={streaming || remove.isPending}
                          onPress={() =>
                            void deleteSession({
                              id: active.id,
                              title,
                              createdAt: '',
                              updatedAt: '',
                            })
                          }
                          style={({ hovered, pressed }) => [
                            styles.headerIconBtn,
                            hovered && { backgroundColor: theme.backgroundSelected },
                            (streaming || remove.isPending) && styles.disabled,
                            pressed && styles.pressed,
                          ]}>
                          {({ hovered }) => (
                            <Icon name="trash" size={16} color={hovered ? theme.negative : theme.textSecondary} />
                          )}
                        </Pressable>
                      </View>
                    )}
                  />
                </View>
              ) : (
                <View style={styles.fill}>
                  {hasSessions && !railOpen && (
                    <View style={styles.restoreRow}>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="Show conversation history"
                        onPress={() => setRailOpen(true)}
                        style={({ hovered, pressed }) => [
                          styles.restoreBtn,
                          {
                            backgroundColor: hovered ? theme.backgroundSelected : theme.backgroundElement,
                            borderColor: theme.border,
                          },
                          pressed && styles.pressed,
                        ]}>
                        <Icon name="sidebar" size={15} themeColor="textSecondary" />
                        <ThemedText type="smallBold">History ({sessionsList.length})</ThemedText>
                      </Pressable>
                    </View>
                  )}

                  <ScrollView style={styles.fill} contentContainerStyle={styles.wideHeroScroll}>
                    <View style={styles.heroColumn}>
                      {noModels ? (
                        <AIChoice />
                      ) : (
                        <>
                          <View style={styles.heroIntro}>
                            <View style={[styles.heroBadge, { backgroundColor: accents.blue.bg }]}>
                              <Icon name="sparkles" size={22} color={accents.blue.fg} />
                            </View>
                            <ThemedText type="subtitle" style={styles.heroTitle}>
                              {firstName ? `What can I help with, ${firstName}?` : 'What can I help with?'}
                            </ThemedText>
                            <ThemedText themeColor="textSecondary" style={styles.heroSubtitle}>
                              Ask about your accounts, spending, investments, retirement, or how Meld works.
                            </ThemedText>
                          </View>

                          <PromptComposer
                            variant="hero"
                            value={question}
                            onChangeText={setQuestion}
                            onSubmit={() => ask(question, true)}
                            placeholder="Ask about your money or Meld…"
                            loading={create.isPending}
                            error={create.error?.message}
                            attachments={attachments}
                          />

                          <PromptStarters columns={2} onSelect={(s) => ask(s)} disabled={create.isPending} align="center" />

                          {profileTip}
                          {privacyFooter}
                        </>
                      )}
                    </View>
                  </ScrollView>
                </View>
              )}
            </View>
          </View>
        ) : active ? (
          <KeyboardAvoidingView style={styles.fill} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
            <Conversation
              key={active.id}
              id={active.id}
              initialQuestion={active.question}
              initialAttachments={active.attachments}
              onInitialSent={clearInitialQuestion}
              header={({ title, streaming }) => (
                <View
                  style={[
                    styles.mobileChatHeader,
                    { backgroundColor: theme.backgroundElement, borderBottomColor: theme.border },
                  ]}>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => setActive(null)}
                    style={({ pressed }) => [styles.mobileBackBtn, pressed && styles.pressed]}>
                    <Icon name="chevronLeft" size={18} themeColor="tint" />
                    <ThemedText type="smallBold" themeColor="tint">
                      Ask Meld
                    </ThemedText>
                  </Pressable>
                  <ThemedText type="smallBold" numberOfLines={1} style={styles.paneTitle}>
                    {title}
                  </ThemedText>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Delete conversation"
                    disabled={streaming || remove.isPending}
                    onPress={() =>
                      void deleteSession({
                        id: active.id,
                        title,
                        createdAt: '',
                        updatedAt: '',
                      })
                    }
                    style={({ pressed }) => [
                      styles.headerIconBtn,
                      (streaming || remove.isPending) && styles.disabled,
                      pressed && styles.pressed,
                    ]}>
                    <Icon name="trash" size={16} themeColor="textSecondary" />
                  </Pressable>
                </View>
              )}
            />
          </KeyboardAvoidingView>
        ) : (
          <ScrollView
            style={styles.fill}
            contentContainerStyle={[styles.mobileScroll, compactMobile && styles.mobileScrollCompact]}>
            <View style={styles.mobileHeader}>
              <View style={[styles.mobileBadge, { backgroundColor: accents.blue.bg }]}>
                <Icon name="sparkles" size={18} color={accents.blue.fg} />
              </View>
              <View style={styles.mobileTitleGroup}>
                <ThemedText type="subtitle">Ask Meld</ThemedText>
                <ThemedText type="small" themeColor="textSecondary">
                  Ask about your finances or how Meld works.
                </ThemedText>
              </View>
            </View>

            {noModels ? (
              <AIChoice compact />
            ) : (
              <>
                <PromptComposer
                  variant="hero"
                  value={question}
                  onChangeText={setQuestion}
                  onSubmit={() => ask(question, true)}
                  placeholder="Ask about your money or Meld…"
                  loading={create.isPending}
                  error={create.error?.message}
                  attachments={attachments}
                />

                <PromptStarters columns={1} onSelect={(s) => ask(s)} disabled={create.isPending} align="start" />

                {profileTip}
              </>
            )}

            {(hasSessions || sessions.isError) && (
              <ChatHistoryCard
                sessions={sessionsList}
                onSelect={openSession}
                onDelete={(s) => void deleteSession(s)}
                deletingId={deletingId}
                isError={sessions.isError}
                errorMessage={sessions.error?.message}
              />
            )}

            {privacyFooter}
          </ScrollView>
        )}
      </SafeAreaView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  wideFrame: {
    flex: 1,
    width: '100%',
    flexDirection: 'row',
    paddingHorizontal: Spacing.four,
    paddingTop: Spacing.two,
    paddingBottom: Spacing.four,
    gap: Spacing.four,
  },
  mainPane: { flex: 1, minWidth: 0 },
  conversationCard: { flex: 1, borderWidth: 1, borderRadius: 20, overflow: 'hidden' },
  paneHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two + Spacing.half,
    paddingHorizontal: Spacing.four,
    paddingVertical: Spacing.three,
    borderBottomWidth: 1,
  },
  smallSparkle: { width: 28, height: 28, borderRadius: 8, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  paneTitle: { flex: 1, minWidth: 0 },
  headerIconBtn: { width: 32, height: 32, borderRadius: 8, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  headerNewBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: Spacing.two + 2,
    paddingVertical: 6,
    flexShrink: 0,
  },
  restoreRow: { paddingBottom: Spacing.two, alignItems: 'flex-start' },
  restoreBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: Spacing.three,
    paddingVertical: 7,
  },
  wideHeroScroll: { flexGrow: 1, justifyContent: 'center', alignItems: 'center', paddingVertical: Spacing.four },
  heroColumn: { width: '100%', maxWidth: 680, gap: Spacing.four },
  heroIntro: { alignItems: 'center', gap: Spacing.two },
  heroBadge: { width: 44, height: 44, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  heroTitle: { textAlign: 'center' },
  heroSubtitle: { textAlign: 'center', maxWidth: 600 },
  profileTip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two + Spacing.half,
  },
  privacy: { fontSize: 12, lineHeight: 18 },
  privacyCentered: { textAlign: 'center' },
  mobileScroll: { padding: Spacing.four, gap: Spacing.three },
  mobileScrollCompact: { padding: Spacing.three },
  mobileHeader: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three },
  mobileBadge: { width: 36, height: 36, borderRadius: 12, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  mobileTitleGroup: { flex: 1, minWidth: 0, gap: 2 },
  mobileChatHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two + Spacing.half,
    borderBottomWidth: 1,
  },
  mobileBackBtn: { flexDirection: 'row', alignItems: 'center', gap: 2, flexShrink: 0 },
  shrink: { flex: 1, minWidth: 0 },
  disabled: { opacity: 0.4 },
  pressed: { opacity: 0.7 },
});
