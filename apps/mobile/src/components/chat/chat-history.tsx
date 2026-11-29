import type { ChatSessionSummary } from '@meld/shared';
import { useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';

import { Card } from '@/components/card';
import {
  filterSessions,
  formatSessionTime,
  groupSessionsByDate,
  sessionTitle,
} from '@/components/chat/history-utils';
import { Icon } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useAccents } from '@/hooks/use-accents';
import { useTheme } from '@/hooks/use-theme';

const MOBILE_LIMIT = 5;

type SharedProps = {
  sessions: ChatSessionSummary[];
  activeId?: string | null;
  onSelect: (id: string) => void;
  onDelete: (session: ChatSessionSummary) => void;
  deletingId?: string | null;
  isError?: boolean;
  errorMessage?: string;
};

type RailProps = SharedProps & {
  width?: number;
  onResize?: (width: number, save?: boolean) => void;
  onNewChat: () => void;
  onCollapse: () => void;
  isNewChat: boolean;
};

/** Desktop left sidebar rail for browsing, searching, and switching past Ask Meld conversations. */
export function ChatHistoryRail({
  sessions,
  activeId,
  onSelect,
  onDelete,
  deletingId,
  isError,
  errorMessage,
  width = 340,
  onResize,
  onNewChat,
  onCollapse,
  isNewChat,
}: RailProps) {
  const theme = useTheme();
  const accents = useAccents();
  const [query, setQuery] = useState('');

  const filtered = filterSessions(sessions, query);
  const groups = groupSessionsByDate(filtered);

  return (
    <View style={[styles.railWrap, { width }]}>
      <View style={[styles.rail, { backgroundColor: theme.backgroundElement, borderColor: theme.border }]}>
        <View style={[styles.railHeader, { borderBottomColor: theme.border }]}>
          <View style={styles.railTitleRow}>
            <View style={styles.railTitleLeft}>
              <ThemedText type="smallBold" style={styles.railTitle}>
                Conversations
              </ThemedText>
              <CountPill count={sessions.length} />
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Hide conversation history"
              onPress={onCollapse}
              style={({ hovered, pressed }) => [
                styles.iconBtn,
                hovered && { backgroundColor: theme.backgroundSelected },
                pressed && styles.pressed,
              ]}>
              <Icon name="sidebar" size={16} themeColor="textSecondary" />
            </Pressable>
          </View>

          <Pressable
            accessibilityRole="button"
            onPress={onNewChat}
            style={({ hovered, pressed }) => [
              styles.newChatBtn,
              isNewChat
                ? {
                    backgroundColor: hovered ? theme.backgroundSelected : theme.background,
                    borderColor: theme.border,
                    borderWidth: 1,
                  }
                : {
                    backgroundColor: accents.blue.bg,
                    borderColor: hovered ? accents.blue.fg : 'transparent',
                    borderWidth: 1,
                  },
              pressed && styles.pressed,
            ]}>
            <Icon name="plus" size={16} color={isNewChat ? theme.text : accents.blue.fg} strokeWidth={2.1} />
            <ThemedText type="smallBold" style={{ color: isNewChat ? theme.text : accents.blue.fg }}>
              New chat
            </ThemedText>
          </Pressable>

          {sessions.length >= 5 && <HistorySearch value={query} onChangeText={setQuery} />}
        </View>

        <ScrollView style={styles.fill} contentContainerStyle={styles.railList}>
          {isError && sessions.length === 0 ? (
            <ThemedText type="small" themeColor="negative" style={styles.emptyText}>
              {errorMessage ?? 'Couldn’t load conversations.'}
            </ThemedText>
          ) : filtered.length === 0 ? (
            <EmptyFilter onClear={() => setQuery('')} />
          ) : (
            groups.map((group) => (
              <View key={group.label} style={styles.group}>
                <ThemedText type="smallBold" themeColor="textSecondary" style={styles.groupLabel}>
                  {group.label}
                </ThemedText>
                {group.items.map((s) => (
                  <RailRow
                    key={s.id}
                    session={s}
                    active={s.id === activeId}
                    deleting={deletingId === s.id}
                    onSelect={() => onSelect(s.id)}
                    onDelete={() => onDelete(s)}
                  />
                ))}
              </View>
            ))
          )}
        </ScrollView>
      </View>
      {Platform.OS === 'web' && onResize && <RailResizeHandle width={width} onResize={onResize} />}
    </View>
  );
}

/** Drag handle along the rail's right edge so desktop users can widen or narrow conversation history. */
function RailResizeHandle({
  width,
  onResize,
}: {
  width: number;
  onResize: (width: number, save?: boolean) => void;
}) {
  const theme = useTheme();
  const [active, setActive] = useState(false);
  const [hovered, setHovered] = useState(false);

  const startDrag = (startX: number) => {
    const startWidth = width;
    let current = startWidth;
    const prevSelect = document.body.style.userSelect;
    const prevCursor = document.body.style.cursor;
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';
    setActive(true);
    const move = (ev: PointerEvent) => {
      current = startWidth + (ev.clientX - startX);
      onResize(current);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      document.body.style.userSelect = prevSelect;
      document.body.style.cursor = prevCursor;
      setActive(false);
      onResize(current, true);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  return (
    <View
      accessibilityLabel="Resize conversations sidebar"
      onPointerDown={(e) => startDrag(e.nativeEvent.clientX)}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      style={[styles.resizeHandle, { cursor: 'col-resize' } as object]}>
      <View style={[styles.resizeHandleLine, (active || hovered) && { backgroundColor: theme.tint }]} />
    </View>
  );
}

function RailRow({
  session,
  active,
  deleting,
  onSelect,
  onDelete,
}: {
  session: ChatSessionSummary;
  active: boolean;
  deleting: boolean;
  onSelect: () => void;
  onDelete: () => void;
}) {
  const theme = useTheme();
  const accents = useAccents();
  const [hovered, setHovered] = useState(false);
  const title = sessionTitle(session);
  const showDelete = Platform.OS !== 'web' || hovered || active;

  return (
    <View
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      style={[
        styles.railRow,
        active
          ? { backgroundColor: accents.blue.bg }
          : hovered
            ? { backgroundColor: theme.backgroundSelected }
            : undefined,
      ]}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ selected: active }}
        onPress={onSelect}
        {...(Platform.OS === 'web' ? ({ title } as object) : {})}
        style={({ pressed }) => [styles.railRowMain, pressed && styles.pressed]}>
        <ThemedText
          type={active ? 'smallBold' : 'small'}
          numberOfLines={2}
          style={[styles.railRowTitle, { color: active ? accents.blue.fg : theme.text }]}>
          {title}
        </ThemedText>
        <View style={styles.railMetaRow}>
          <ThemedText type="small" themeColor="textSecondary" style={styles.timeText}>
            {formatSessionTime(session.updatedAt)}
          </ThemedText>
        </View>
      </Pressable>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Delete ${title}`}
        disabled={deleting}
        hitSlop={6}
        onPress={onDelete}
        pointerEvents={showDelete ? 'auto' : 'none'}
        style={({ hovered: delHover, pressed }) => [
          styles.deleteBtnAbs,
          { opacity: showDelete ? (pressed ? 0.5 : 1) : 0 },
          delHover && { backgroundColor: theme.backgroundElement },
        ]}>
        {({ hovered: delHover }) => (
          <Icon name="trash" size={14} color={delHover ? theme.negative : theme.textSecondary} />
        )}
      </Pressable>
    </View>
  );
}

/** Mobile/narrow recent conversations card, capped at 5 rows with search and date grouping. */
export function ChatHistoryCard({
  sessions,
  activeId,
  onSelect,
  onDelete,
  deletingId,
  isError,
  errorMessage,
}: SharedProps) {
  const theme = useTheme();
  const accents = useAccents();
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState(false);

  const filtered = filterSessions(sessions, query);
  const searching = !!query.trim();
  const visible = searching || expanded ? filtered : filtered.slice(0, MOBILE_LIMIT);
  const groups = groupSessionsByDate(visible);

  return (
    <Card title="Recent conversations" action={sessions.length > 0 ? <CountPill count={sessions.length} /> : undefined}>
      {sessions.length >= 5 && <HistorySearch value={query} onChangeText={setQuery} />}

      {isError && sessions.length === 0 ? (
        <ThemedText type="small" themeColor="negative">
          {errorMessage ?? 'Couldn’t load conversations.'}
        </ThemedText>
      ) : filtered.length === 0 ? (
        <EmptyFilter onClear={() => setQuery('')} />
      ) : (
        <View style={styles.mobileGroups}>
          {groups.map((group) => (
            <View key={group.label} style={styles.mobileGroup}>
              <ThemedText type="smallBold" themeColor="textSecondary" style={styles.groupLabel}>
                {group.label}
              </ThemedText>
              {group.items.map((s, idx) => {
                const active = s.id === activeId;
                const title = sessionTitle(s);
                return (
                  <View
                    key={s.id}
                    style={[
                      styles.mobileRow,
                      idx > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.border },
                    ]}>
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => onSelect(s.id)}
                      style={({ pressed }) => [styles.mobileRowMain, pressed && styles.pressed]}>
                      <View
                        style={[
                          styles.msgBadge,
                          { backgroundColor: active ? accents.blue.bg : theme.background },
                        ]}>
                        <Icon
                          name="message"
                          size={14}
                          color={active ? accents.blue.fg : undefined}
                          themeColor={active ? undefined : 'textSecondary'}
                        />
                      </View>
                      <View style={styles.mobileRowText}>
                        <ThemedText type={active ? 'smallBold' : 'small'} numberOfLines={2}>
                          {title}
                        </ThemedText>
                        <ThemedText type="small" themeColor="textSecondary" style={styles.timeText}>
                          {formatSessionTime(s.updatedAt)}
                        </ThemedText>
                      </View>
                    </Pressable>

                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Delete ${title}`}
                      disabled={deletingId === s.id}
                      hitSlop={6}
                      onPress={() => onDelete(s)}
                      style={({ pressed }) => [styles.deleteBtn, pressed && styles.pressed]}>
                      <Icon name="trash" size={14} themeColor="textSecondary" />
                    </Pressable>

                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Open ${title}`}
                      hitSlop={4}
                      onPress={() => onSelect(s.id)}
                      style={({ pressed }) => [styles.chevronBtn, pressed && styles.pressed]}>
                      <Icon name="chevronRight" size={15} themeColor="textSecondary" />
                    </Pressable>
                  </View>
                );
              })}
            </View>
          ))}
        </View>
      )}

      {!searching && sessions.length > MOBILE_LIMIT && (
        <Pressable onPress={() => setExpanded((e) => !e)} style={styles.toggle}>
          <ThemedText type="smallBold" themeColor="tint">
            {expanded ? 'Show less' : `Show all ${sessions.length} conversations`}
          </ThemedText>
        </Pressable>
      )}
    </Card>
  );
}

function CountPill({ count }: { count: number }) {
  const theme = useTheme();
  return (
    <View style={[styles.countPill, { backgroundColor: theme.backgroundSelected }]}>
      <ThemedText type="smallBold" themeColor="textSecondary" style={styles.countText}>
        {count}
      </ThemedText>
    </View>
  );
}

function HistorySearch({ value, onChangeText }: { value: string; onChangeText: (text: string) => void }) {
  const theme = useTheme();
  return (
    <View style={[styles.searchBox, { backgroundColor: theme.background, borderColor: theme.border }]}>
      <Icon name="search" size={14} themeColor="textSecondary" />
      <TextInput
        value={value}
        onChangeText={onChangeText}
        placeholder="Search conversations…"
        placeholderTextColor={theme.textSecondary}
        style={[
          styles.searchInput,
          { color: theme.text },
          Platform.OS === 'web' && ({ outlineStyle: 'none' } as object),
        ]}
        accessibilityLabel="Search conversations"
      />
      {!!value && (
        <Pressable accessibilityRole="button" accessibilityLabel="Clear search" onPress={() => onChangeText('')} hitSlop={6}>
          <Icon name="close" size={14} themeColor="textSecondary" />
        </Pressable>
      )}
    </View>
  );
}

function EmptyFilter({ onClear }: { onClear: () => void }) {
  return (
    <View style={styles.emptyFilter}>
      <ThemedText type="small" themeColor="textSecondary">
        No matching conversations
      </ThemedText>
      <Pressable onPress={onClear}>
        <ThemedText type="smallBold" themeColor="tint">
          Clear search
        </ThemedText>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  railWrap: { flexShrink: 0, position: 'relative' },
  rail: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 20,
    overflow: 'hidden',
  },
  resizeHandle: {
    position: 'absolute',
    top: 16,
    bottom: 16,
    right: -5,
    width: 9,
    zIndex: 20,
    alignItems: 'center',
  },
  resizeHandleLine: { width: 2, height: '100%', borderRadius: 1 },
  railHeader: {
    padding: Spacing.three,
    gap: Spacing.two + Spacing.half,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  railTitleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: Spacing.two },
  railTitleLeft: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  railTitle: { fontSize: 15, lineHeight: 20 },
  countPill: { borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 },
  countText: { fontSize: 12, lineHeight: 16 },
  iconBtn: { width: 30, height: 30, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  newChatBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.two,
    borderRadius: 12,
    paddingVertical: Spacing.two + 2,
    paddingHorizontal: Spacing.three,
  },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: Spacing.two + 2,
    paddingVertical: 7,
  },
  searchInput: { flex: 1, minWidth: 0, fontSize: 13, lineHeight: 18, paddingVertical: 0 },
  railList: { padding: Spacing.two + Spacing.half, gap: Spacing.three },
  group: { gap: Spacing.one },
  groupLabel: { fontSize: 11, lineHeight: 14, letterSpacing: 0.5, textTransform: 'uppercase', paddingHorizontal: Spacing.two },
  railRow: {
    position: 'relative',
    borderRadius: 10,
  },
  railRowMain: {
    paddingHorizontal: Spacing.two + 2,
    paddingTop: Spacing.two,
    paddingBottom: 5,
    gap: 3,
  },
  railRowTitle: { fontSize: 13.5, lineHeight: 19 },
  railMetaRow: { minHeight: 22, justifyContent: 'center', paddingRight: 28 },
  timeText: { fontSize: 12, lineHeight: 16 },
  deleteBtnAbs: {
    position: 'absolute',
    right: 6,
    bottom: 4,
    width: 24,
    height: 24,
    borderRadius: 7,
    alignItems: 'center',
    justifyContent: 'center',
  },
  deleteBtn: {
    width: 28,
    height: 28,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  emptyText: { padding: Spacing.two },
  emptyFilter: { alignItems: 'center', gap: Spacing.one, paddingVertical: Spacing.four },
  mobileGroups: { gap: Spacing.three },
  mobileGroup: { gap: Spacing.one },
  mobileRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.one, paddingVertical: Spacing.two },
  mobileRowMain: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: Spacing.two + Spacing.half },
  msgBadge: { width: 28, height: 28, borderRadius: 8, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  mobileRowText: { flex: 1, minWidth: 0, gap: 1 },
  chevronBtn: { paddingVertical: Spacing.one, paddingLeft: 2, flexShrink: 0 },
  toggle: { alignSelf: 'flex-start' },
  pressed: { opacity: 0.7 },
});
