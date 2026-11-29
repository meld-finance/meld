import { isChatImageMimeType, type ChatAttachment } from '@meld/shared';
import { Image } from 'expo-image';
import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  View,
  type ImageStyle,
  type StyleProp,
} from 'react-native';

import { Icon } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useAccents } from '@/hooks/use-accents';
import type { ComposerAttachment } from '@/hooks/use-chat-attachments';
import { useTheme } from '@/hooks/use-theme';
import { formatFileSize, getNativeImageHeaders, loadAttachmentImageUrl } from '@/lib/chat-attachments';
import { openDocument } from '@/lib/documents';

function AttachmentImage({
  attachmentId,
  previewUrl,
  style,
  contentFit = 'cover',
}: {
  attachmentId: string | null;
  previewUrl?: string;
  style: StyleProp<ImageStyle>;
  contentFit?: 'cover' | 'contain';
}) {
  const theme = useTheme();
  const [remote, setRemote] = useState<{ id: string; uri: string | null; failed: boolean } | null>(null);

  useEffect(() => {
    if (previewUrl || !attachmentId) return;
    let cancelled = false;
    void loadAttachmentImageUrl(attachmentId).then(
      (url) => {
        if (!cancelled) setRemote({ id: attachmentId, uri: url, failed: false });
      },
      () => {
        if (!cancelled) setRemote({ id: attachmentId, uri: null, failed: true });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [attachmentId, previewUrl]);

  const currentRemote = remote?.id === attachmentId ? remote : null;
  const uri = previewUrl ?? currentRemote?.uri ?? null;
  const failed = !previewUrl && (currentRemote?.failed ?? false);
  if (!uri || failed) {
    return (
      <View style={[style, styles.imagePlaceholder, { backgroundColor: theme.backgroundSelected }]}>
        {failed ? (
          <Icon name="info" size={18} themeColor="textSecondary" />
        ) : (
          <ActivityIndicator size="small" color={theme.tint} />
        )}
      </View>
    );
  }
  const headers = !previewUrl && Platform.OS !== 'web' ? getNativeImageHeaders() : undefined;
  return <Image source={{ uri, ...(headers ? { headers } : {}) }} style={style} contentFit={contentFit} />;
}

/** Displays draft files and screenshots inside the chat composer before sending. */
export function ComposerAttachmentStrip({
  items,
  onRemove,
  disabled = false,
}: {
  items: ComposerAttachment[];
  onRemove: (localId: string) => void;
  disabled?: boolean;
}) {
  const theme = useTheme();
  const accents = useAccents();
  if (!items.length) return null;

  return (
    <View style={styles.composerStrip}>
      {items.map((item) => {
        const isImage = isChatImageMimeType(item.mimeType) || item.mimeType.startsWith('image/');
        if (isImage) {
          return (
            <View
              key={item.localId}
              style={[styles.draftThumbWrap, { borderColor: theme.border, backgroundColor: theme.background }]}>
              <AttachmentImage attachmentId={item.id} previewUrl={item.previewUrl} style={styles.draftThumb} />
              {item.status === 'uploading' && (
                <View style={styles.uploadingOverlay}>
                  <ActivityIndicator size="small" color="#ffffff" />
                </View>
              )}
              {!disabled && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Remove ${item.filename}`}
                  onPress={() => onRemove(item.localId)}
                  style={({ hovered, pressed }) => [
                    styles.removeThumbBtn,
                    (hovered || pressed) && styles.removeThumbBtnHover,
                  ]}>
                  <Icon name="close" size={11} color="#ffffff" strokeWidth={2.5} />
                </Pressable>
              )}
            </View>
          );
        }

        return (
          <View
            key={item.localId}
            style={[styles.draftFilePill, { borderColor: theme.border, backgroundColor: theme.background }]}>
            <View style={[styles.fileIconBadge, { backgroundColor: accents.blue.bg }]}>
              {item.status === 'uploading' ? (
                <ActivityIndicator size="small" color={accents.blue.fg} />
              ) : (
                <Icon name="fileText" size={14} color={accents.blue.fg} />
              )}
            </View>
            <View style={styles.fileMeta}>
              <ThemedText type="smallBold" numberOfLines={1} style={styles.fileName}>
                {item.filename}
              </ThemedText>
              <ThemedText type="small" themeColor="textSecondary" style={styles.fileSize}>
                {item.status === 'uploading' ? 'Uploading…' : formatFileSize(item.sizeBytes)}
              </ThemedText>
            </View>
            {!disabled && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Remove ${item.filename}`}
                onPress={() => onRemove(item.localId)}
                style={({ hovered, pressed }) => [
                  styles.removeFileBtn,
                  hovered && { backgroundColor: theme.backgroundSelected },
                  pressed && styles.pressed,
                ]}>
                <Icon name="close" size={14} themeColor="textSecondary" strokeWidth={2.2} />
              </Pressable>
            )}
          </View>
        );
      })}
    </View>
  );
}

/** Displays images (with in-app modal lightbox) and files attached to a sent user message. */
export function MessageAttachments({
  attachments,
  align = 'end',
}: {
  attachments: ChatAttachment[];
  align?: 'end' | 'start';
}) {
  const theme = useTheme();
  const accents = useAccents();
  const [lightbox, setLightbox] = useState<ChatAttachment | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);

  useEffect(() => {
    if (Platform.OS !== 'web' || !lightbox) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setLightbox(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightbox]);

  if (!attachments.length) return null;

  const images = attachments.filter((a) => isChatImageMimeType(a.mimeType));
  const files = attachments.filter((a) => !isChatImageMimeType(a.mimeType));

  async function handleOpenFile(att: ChatAttachment) {
    setOpenError(null);
    try {
      await openDocument(att.id, att.filename);
    } catch (err) {
      setOpenError(err instanceof Error ? err.message : 'Couldn’t open file.');
    }
  }

  return (
    <View style={[styles.msgAttachments, align === 'end' ? styles.alignEnd : styles.alignStart]}>
      {images.length > 0 && (
        <View style={[styles.msgRow, align === 'end' ? styles.rowEnd : styles.rowStart]}>
          {images.map((img) => (
            <Pressable
              key={img.id}
              accessibilityRole="button"
              accessibilityLabel={`Preview ${img.filename}`}
              onPress={() => setLightbox(img)}
              style={({ hovered, pressed }) => [
                styles.msgImageCard,
                { borderColor: hovered ? theme.tint : theme.border, backgroundColor: theme.backgroundElement },
                pressed && styles.pressed,
              ]}>
              <AttachmentImage attachmentId={img.id} style={styles.msgImage} contentFit="cover" />
            </Pressable>
          ))}
        </View>
      )}

      {files.length > 0 && (
        <View style={[styles.msgRow, align === 'end' ? styles.rowEnd : styles.rowStart]}>
          {files.map((file) => (
            <Pressable
              key={file.id}
              accessibilityRole="button"
              accessibilityLabel={`Open ${file.filename}`}
              onPress={() => void handleOpenFile(file)}
              style={({ hovered, pressed }) => [
                styles.msgFileChip,
                {
                  borderColor: hovered ? theme.tint : theme.border,
                  backgroundColor: hovered ? theme.backgroundSelected : theme.backgroundElement,
                },
                pressed && styles.pressed,
              ]}>
              <View style={[styles.fileIconBadge, { backgroundColor: accents.blue.bg }]}>
                <Icon name="fileText" size={14} color={accents.blue.fg} />
              </View>
              <View style={styles.fileMeta}>
                <ThemedText type="smallBold" numberOfLines={1} style={styles.fileName}>
                  {file.filename}
                </ThemedText>
                <ThemedText type="small" themeColor="textSecondary" style={styles.fileSize}>
                  {formatFileSize(file.sizeBytes)}
                </ThemedText>
              </View>
            </Pressable>
          ))}
        </View>
      )}

      {!!openError && (
        <ThemedText type="small" themeColor="negative">
          {openError}
        </ThemedText>
      )}

      <Modal visible={!!lightbox} transparent animationType="fade" onRequestClose={() => setLightbox(null)}>
        <View style={styles.lightboxBackdrop}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Close image preview"
            style={StyleSheet.absoluteFill}
            onPress={() => setLightbox(null)}
          />
          {lightbox && (
            <View style={styles.lightboxCard}>
              <View style={styles.lightboxHeader}>
                <View style={styles.lightboxTitleWrap}>
                  <ThemedText type="smallBold" style={styles.lightboxTitle} numberOfLines={1}>
                    {lightbox.filename}
                  </ThemedText>
                  <ThemedText type="small" style={styles.lightboxSub}>
                    {formatFileSize(lightbox.sizeBytes)}
                  </ThemedText>
                </View>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Close preview"
                  onPress={() => setLightbox(null)}
                  style={({ hovered, pressed }) => [
                    styles.lightboxClose,
                    hovered && styles.lightboxCloseHover,
                    pressed && styles.pressed,
                  ]}>
                  <Icon name="close" size={18} color="#ffffff" strokeWidth={2.2} />
                </Pressable>
              </View>
              <View style={styles.lightboxBody}>
                <AttachmentImage attachmentId={lightbox.id} style={styles.lightboxImg} contentFit="contain" />
              </View>
            </View>
          )}
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  composerStrip: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
    paddingBottom: Spacing.one,
  },
  draftThumbWrap: {
    width: 64,
    height: 64,
    borderRadius: 12,
    borderWidth: 1,
    overflow: 'hidden',
    position: 'relative',
  },
  draftThumb: { width: '100%', height: '100%' },
  imagePlaceholder: { alignItems: 'center', justifyContent: 'center' },
  uploadingOverlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: 'rgba(15, 23, 42, 0.45)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  removeThumbBtn: {
    position: 'absolute',
    top: 4,
    right: 4,
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: 'rgba(15, 23, 42, 0.72)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  removeThumbBtnHover: { backgroundColor: 'rgba(15, 23, 42, 0.92)' },
  draftFilePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: 1,
    borderRadius: 12,
    paddingLeft: 8,
    paddingRight: 6,
    paddingVertical: 6,
    maxWidth: 260,
  },
  fileIconBadge: {
    width: 28,
    height: 28,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  fileMeta: { flexShrink: 1, minWidth: 0 },
  fileName: { fontSize: 13, lineHeight: 17 },
  fileSize: { fontSize: 11, lineHeight: 14 },
  removeFileBtn: {
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  msgAttachments: { gap: 8, maxWidth: '100%' },
  alignEnd: { alignItems: 'flex-end' },
  alignStart: { alignItems: 'flex-start' },
  msgRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, maxWidth: '100%' },
  rowEnd: { justifyContent: 'flex-end' },
  rowStart: { justifyContent: 'flex-start' },
  msgImageCard: {
    width: 152,
    height: 112,
    borderRadius: 12,
    borderWidth: 1,
    overflow: 'hidden',
  },
  msgImage: { width: '100%', height: '100%' },
  msgFileChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 10,
    paddingVertical: 7,
    maxWidth: 300,
  },
  lightboxBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(9, 13, 22, 0.86)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: Spacing.four,
  },
  lightboxCard: {
    width: '100%',
    maxWidth: 960,
    height: '82%',
    gap: Spacing.three,
  },
  lightboxHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.three,
  },
  lightboxTitleWrap: { flex: 1, minWidth: 0, gap: 2 },
  lightboxTitle: { color: '#ffffff' },
  lightboxSub: { color: 'rgba(255, 255, 255, 0.72)' },
  lightboxClose: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: 'rgba(255, 255, 255, 0.14)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  lightboxCloseHover: { backgroundColor: 'rgba(255, 255, 255, 0.25)' },
  lightboxBody: {
    flex: 1,
    minHeight: 0,
    width: '100%',
    alignItems: 'center',
    justifyContent: 'center',
  },
  lightboxImg: { width: '100%', height: '100%', borderRadius: 12 },
  pressed: { opacity: 0.72 },
});
