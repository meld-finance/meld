import { useEffect, useRef, useState, type ComponentRef } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  TextInput,
  View,
  type TextInputKeyPressEvent,
} from 'react-native';

import { Button } from '@/components/button';
import { ComposerAttachmentStrip } from '@/components/chat/attachment-views';
import { ModelPicker } from '@/components/chat/model-picker';
import { Icon } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useAccents } from '@/hooks/use-accents';
import type { ChatAttachmentsController } from '@/hooks/use-chat-attachments';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { useTheme } from '@/hooks/use-theme';
import { useWebFileDrop } from '@/hooks/use-web-file-drop';
import { extractClipboardFiles } from '@/lib/chat-attachments';

type Props = {
  value: string;
  onChangeText: (text: string) => void;
  onSubmit: () => void;
  placeholder: string;
  variant?: 'hero' | 'reply';
  loading?: boolean;
  streaming?: boolean;
  onStop?: () => void;
  disabled?: boolean;
  error?: string | null;
  openModelPickerUp?: boolean;
  attachments?: ChatAttachmentsController;
  /** True when a parent container (such as Conversation) handles drag-and-drop across the whole pane. */
  dropManagedExternally?: boolean;
};

/** Unified rounded chat composer with inline attachment picker, model selector, and send/stop action. */
export function PromptComposer({
  value,
  onChangeText,
  onSubmit,
  placeholder,
  variant = 'hero',
  loading = false,
  streaming = false,
  onStop,
  disabled = false,
  error,
  openModelPickerUp = false,
  attachments,
  dropManagedExternally = false,
}: Props) {
  const theme = useTheme();
  const accents = useAccents();
  const dark = useColorScheme() === 'dark';
  const [focused, setFocused] = useState(false);
  const boxRef = useRef<ComponentRef<typeof View>>(null);

  const hero = variant === 'hero';
  const editable = !disabled && !streaming && !loading;
  const canSend = (!!value.trim() || !!attachments?.hasReady) && !attachments?.isUploading && editable;
  const canAttach = editable && !!attachments?.canAddMore;

  const isDragging = useWebFileDrop(
    boxRef,
    editable && !!attachments && !dropManagedExternally && attachments.canAddMore,
    (files) => void attachments?.addWebFiles(files, false),
  );

  const hasAttachments = !!attachments;
  const canAttachMore = !!attachments?.canAddMore;
  const addWebFiles = attachments?.addWebFiles;

  useEffect(() => {
    if (Platform.OS !== 'web' || !hasAttachments || !addWebFiles) return;
    const el = boxRef.current as unknown as HTMLElement | null;
    if (!el?.addEventListener) return;
    const onPaste = (event: ClipboardEvent) => {
      if (!editable || !canAttachMore) return;
      const files = extractClipboardFiles(event);
      if (!files.length) return;
      event.preventDefault();
      void addWebFiles(files, true);
    };
    el.addEventListener('paste', onPaste);
    return () => el.removeEventListener('paste', onPaste);
  }, [addWebFiles, canAttachMore, editable, hasAttachments]);

  function onKeyPress(e: TextInputKeyPressEvent) {
    // Web: Enter submits, Shift+Enter inserts a newline.
    const native = e.nativeEvent as TextInputKeyPressEvent['nativeEvent'] & { shiftKey?: boolean };
    if (Platform.OS === 'web' && native.key === 'Enter' && !native.shiftKey) {
      e.preventDefault();
      if (canSend) onSubmit();
    }
  }

  const shownError = attachments?.error || error;

  return (
    <View style={styles.wrap}>
      <View
        ref={boxRef}
        style={[
          styles.box,
          hero ? styles.heroBox : styles.replyBox,
          hero &&
            Platform.OS === 'web' &&
            ({
              boxShadow: dark ? '0 8px 24px rgba(0, 0, 0, 0.35)' : '0 8px 24px rgba(15, 27, 61, 0.06)',
            } as object),
          {
            backgroundColor: hero ? theme.backgroundElement : theme.background,
            borderColor: isDragging || focused ? theme.tint : theme.border,
          },
        ]}>
        {attachments && (
          <ComposerAttachmentStrip
            items={attachments.items}
            onRemove={attachments.removeAttachment}
            disabled={!editable}
          />
        )}
        <TextInput
          style={[
            styles.input,
            hero ? styles.heroInput : styles.replyInput,
            { color: theme.text },
            Platform.OS === 'web' && ({ outlineStyle: 'none' } as object),
          ]}
          placeholder={placeholder}
          placeholderTextColor={theme.textSecondary}
          value={value}
          onChangeText={onChangeText}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onKeyPress={onKeyPress}
          multiline
          editable={editable}
          returnKeyType="send"
        />
        <View style={styles.toolbar}>
          <View style={styles.leftTools}>
            {attachments && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Attach files or screenshots"
                disabled={!canAttach}
                onPress={() => void attachments.pickFiles()}
                style={({ hovered, pressed }) => [
                  styles.attachBtn,
                  {
                    borderColor: theme.border,
                    backgroundColor: hovered ? theme.backgroundSelected : 'transparent',
                    opacity: canAttach ? (pressed ? 0.7 : 1) : 0.4,
                  },
                ]}>
                <Icon name="paperclip" size={16} themeColor="textSecondary" />
              </Pressable>
            )}
            <View style={styles.modelWrap}>
              <ModelPicker openUp={openModelPickerUp} />
            </View>
          </View>
          {streaming ? (
            <Button label="Stop" variant="secondary" size="small" onPress={onStop} />
          ) : (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Send question"
              disabled={!canSend}
              onPress={onSubmit}
              style={({ hovered, pressed }) => [
                styles.send,
                {
                  backgroundColor: canSend ? theme.tint : theme.backgroundSelected,
                  opacity: canSend ? (hovered || pressed ? 0.85 : 1) : 0.7,
                },
              ]}>
              {loading ? (
                <ActivityIndicator size="small" color="#ffffff" />
              ) : (
                <Icon name="arrowUp" size={18} color={canSend ? '#ffffff' : theme.textSecondary} strokeWidth={2.2} />
              )}
            </Pressable>
          )}
        </View>
        {isDragging && (
          <View
            pointerEvents="none"
            style={[styles.dropOverlay, { backgroundColor: accents.blue.bg, borderColor: theme.tint }]}>
            <Icon name="paperclip" size={18} color={accents.blue.fg} />
            <ThemedText type="smallBold" style={{ color: accents.blue.fg }}>
              Drop files or screenshots to attach
            </ThemedText>
          </View>
        )}
      </View>
      {!!shownError && (
        <ThemedText type="small" themeColor="negative">
          {shownError}
        </ThemedText>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: Spacing.two, zIndex: 1 },
  box: { borderWidth: 1, gap: Spacing.two, position: 'relative', overflow: 'hidden' },
  heroBox: {
    borderRadius: 18,
    paddingHorizontal: Spacing.three,
    paddingTop: Spacing.three,
    paddingBottom: Spacing.two + Spacing.half,
  },
  replyBox: {
    borderRadius: 16,
    paddingHorizontal: Spacing.three,
    paddingTop: Spacing.two + Spacing.half,
    paddingBottom: Spacing.two,
  },
  input: { fontSize: 15, lineHeight: 22, textAlignVertical: 'top', paddingVertical: 0 },
  heroInput: { minHeight: 54, maxHeight: 160 },
  replyInput: { minHeight: 38, maxHeight: 140 },
  toolbar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: Spacing.two, zIndex: 1 },
  leftTools: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, flex: 1, minWidth: 0, zIndex: 1 },
  attachBtn: {
    width: 34,
    height: 34,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  modelWrap: { flexShrink: 1, minWidth: 0, zIndex: 1 },
  send: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  dropOverlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderRadius: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.two,
    zIndex: 10,
  },
});
