import { router, useLocalSearchParams } from 'expo-router';
import { useMemo } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { chatColumn, Conversation } from '@/components/chat/conversation';
import { Icon } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { clearPendingInitialTurn, peekPendingInitialTurn } from '@/lib/chat-handoff';
import { confirm } from '@/lib/confirm';
import { useDeleteChatSession } from '@/lib/queries';

const goBack = () => (router.canGoBack() ? router.back() : router.replace('/ask'));

export default function ChatScreen() {
  const theme = useTheme();
  const { id, q } = useLocalSearchParams<{ id: string; q?: string }>();
  const remove = useDeleteChatSession();
  const handoff = useMemo(() => peekPendingInitialTurn(id), [id]);

  async function del() {
    if (!(await confirm('Delete this conversation?', 'This can’t be undone.', 'Delete'))) return;
    remove.mutate(id, { onSuccess: goBack });
  }

  return (
    <ThemedView style={styles.fill}>
      <SafeAreaView style={styles.fill} edges={['top', 'left', 'right', 'bottom']}>
        <KeyboardAvoidingView style={styles.fill} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <Conversation
            id={id}
            // A question typed elsewhere arrives via handoff or ?q= and is sent once.
            initialQuestion={handoff?.text ?? q}
            initialAttachments={handoff?.attachments}
            onInitialSent={() => {
              clearPendingInitialTurn(id);
              router.setParams({ q: undefined });
            }}
            header={({ title, streaming }) => (
              <View
                style={[
                  styles.headerBar,
                  { backgroundColor: theme.backgroundElement, borderBottomColor: theme.border },
                ]}>
                <View style={styles.header}>
                  <Pressable
                    accessibilityRole="button"
                    onPress={goBack}
                    style={({ pressed }) => [styles.backBtn, pressed && styles.pressed]}>
                    <Icon name="chevronLeft" size={18} themeColor="tint" />
                    <ThemedText type="smallBold" themeColor="tint">
                      Ask Meld
                    </ThemedText>
                  </Pressable>
                  <ThemedText type="smallBold" numberOfLines={1} style={styles.title}>
                    {title}
                  </ThemedText>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Delete conversation"
                    disabled={streaming || remove.isPending}
                    onPress={() => void del()}
                    style={({ hovered, pressed }) => [
                      styles.deleteBtn,
                      hovered && { backgroundColor: theme.backgroundSelected },
                      (streaming || remove.isPending) && styles.disabled,
                      pressed && styles.pressed,
                    ]}>
                    {({ hovered }) => (
                      <Icon name="trash" size={16} color={hovered ? theme.negative : theme.textSecondary} />
                    )}
                  </Pressable>
                </View>
              </View>
            )}
          />
        </KeyboardAvoidingView>
      </SafeAreaView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  headerBar: { borderBottomWidth: 1 },
  header: {
    ...chatColumn,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    paddingHorizontal: Spacing.four,
    paddingVertical: Spacing.two + Spacing.half,
  },
  backBtn: { flexDirection: 'row', alignItems: 'center', gap: 2, flexShrink: 0 },
  title: { flex: 1, minWidth: 0 },
  deleteBtn: { width: 32, height: 32, borderRadius: 8, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  disabled: { opacity: 0.4 },
  pressed: { opacity: 0.7 },
});
