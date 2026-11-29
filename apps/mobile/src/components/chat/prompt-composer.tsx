import { useState } from 'react';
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
import { ModelPicker } from '@/components/chat/model-picker';
import { Icon } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { useTheme } from '@/hooks/use-theme';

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
};

/** Unified rounded chat composer with inline model selector and send/stop action. */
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
}: Props) {
  const theme = useTheme();
  const dark = useColorScheme() === 'dark';
  const [focused, setFocused] = useState(false);

  const hero = variant === 'hero';
  const editable = !disabled && !streaming && !loading;
  const canSend = !!value.trim() && editable;

  function onKeyPress(e: TextInputKeyPressEvent) {
    // Web: Enter submits, Shift+Enter inserts a newline.
    const native = e.nativeEvent as TextInputKeyPressEvent['nativeEvent'] & { shiftKey?: boolean };
    if (Platform.OS === 'web' && native.key === 'Enter' && !native.shiftKey) {
      e.preventDefault();
      if (canSend) onSubmit();
    }
  }

  return (
    <View style={styles.wrap}>
      <View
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
            borderColor: focused ? theme.tint : theme.border,
          },
        ]}>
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
          <View style={styles.modelWrap}>
            <ModelPicker openUp={openModelPickerUp} />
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
      </View>
      {!!error && (
        <ThemedText type="small" themeColor="negative">
          {error}
        </ThemedText>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: Spacing.two, zIndex: 1 },
  box: { borderWidth: 1, gap: Spacing.two },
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
  modelWrap: { flexShrink: 1, minWidth: 0, zIndex: 1 },
  send: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
});
