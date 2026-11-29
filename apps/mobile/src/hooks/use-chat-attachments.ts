import { MAX_CHAT_ATTACHMENTS, type ChatAttachment } from '@meld/shared';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Platform } from 'react-native';

import {
  discardChatAttachment,
  pickChatFiles,
  prepareWebFiles,
  registerAttachmentPreview,
  uploadChatAttachment,
  type PickedChatFile,
} from '@/lib/chat-attachments';

export type ComposerAttachment = {
  localId: string;
  id: string | null;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  previewUrl?: string;
  status: 'uploading' | 'ready';
};

export type ChatAttachmentsController = {
  items: ComposerAttachment[];
  error: string | null;
  isUploading: boolean;
  canAddMore: boolean;
  hasReady: boolean;
  pickFiles: () => Promise<void>;
  addWebFiles: (files: File[], pasted?: boolean) => Promise<void>;
  removeAttachment: (localId: string) => void;
  consumeReady: () => ChatAttachment[];
  clearAndDiscard: () => void;
  clearError: () => void;
};

let nextLocalId = 1;
const makeLocalId = () => `att-local-${nextLocalId++}`;

function maybeRevokeLocalPreview(previewUrl: string | undefined) {
  if (Platform.OS === 'web' && previewUrl && previewUrl.startsWith('blob:')) {
    URL.revokeObjectURL(previewUrl);
  }
}

/** Manages draft attachments on a chat composer: picking/dropping/pasting, uploading, removing, and cleanup. */
export function useChatAttachments(): ChatAttachmentsController {
  const [items, setItems] = useState<ComposerAttachment[]>([]);
  const [error, setError] = useState<string | null>(null);
  const itemsRef = useRef<ComposerAttachment[]>([]);
  const removedRef = useRef(new Set<string>());
  const registeredPreviewsRef = useRef(new Set<string>());
  const unmountedRef = useRef(false);

  const syncItems = useCallback((updater: (prev: ComposerAttachment[]) => ComposerAttachment[]) => {
    setItems((prev) => {
      const next = updater(prev);
      itemsRef.current = next;
      return next;
    });
  }, []);

  useEffect(() => {
    unmountedRef.current = false;
    const removed = removedRef.current;
    const registeredPreviews = registeredPreviewsRef.current;
    return () => {
      unmountedRef.current = true;
      for (const item of itemsRef.current) {
        removed.add(item.localId);
        if (item.id) {
          void discardChatAttachment(item.id).catch(() => {});
        } else if (item.previewUrl && !registeredPreviews.has(item.previewUrl)) {
          maybeRevokeLocalPreview(item.previewUrl);
        }
      }
      itemsRef.current = [];
    };
  }, []);

  const enqueuePicked = useCallback(
    (picked: PickedChatFile[]) => {
      if (!picked.length) return;
      const available = MAX_CHAT_ATTACHMENTS - itemsRef.current.length;
      if (available <= 0) {
        for (const p of picked) maybeRevokeLocalPreview(p.previewUrl);
        setError(`You can attach up to ${MAX_CHAT_ATTACHMENTS} files per message.`);
        return;
      }

      const accepted = picked.slice(0, available);
      for (const dropped of picked.slice(available)) {
        maybeRevokeLocalPreview(dropped.previewUrl);
      }
      setError(
        picked.length > available ? `You can attach up to ${MAX_CHAT_ATTACHMENTS} files per message.` : null,
      );

      const staged = accepted.map((file) => ({
        file,
        draft: {
          localId: makeLocalId(),
          id: null,
          filename: file.filename,
          mimeType: file.mimeType,
          sizeBytes: file.sizeBytes,
          previewUrl: file.previewUrl,
          status: 'uploading' as const,
        } satisfies ComposerAttachment,
      }));

      syncItems((prev) => [...prev, ...staged.map((s) => s.draft)]);

      for (const { file, draft } of staged) {
        void uploadChatAttachment(file.form).then(
          (uploaded) => {
            if (unmountedRef.current || removedRef.current.has(draft.localId)) {
              void discardChatAttachment(uploaded.id).catch(() => {});
              if (draft.previewUrl && !registeredPreviewsRef.current.has(draft.previewUrl)) {
                maybeRevokeLocalPreview(draft.previewUrl);
              }
              return;
            }
            if (draft.previewUrl) {
              registerAttachmentPreview(uploaded.id, draft.previewUrl);
              registeredPreviewsRef.current.add(draft.previewUrl);
            }
            syncItems((prev) =>
              prev.map((item) =>
                item.localId === draft.localId
                  ? {
                      ...item,
                      id: uploaded.id,
                      filename: uploaded.filename,
                      mimeType: uploaded.mimeType,
                      sizeBytes: uploaded.sizeBytes,
                      status: 'ready',
                    }
                  : item,
              ),
            );
          },
          (err: unknown) => {
            if (draft.previewUrl && !registeredPreviewsRef.current.has(draft.previewUrl)) {
              maybeRevokeLocalPreview(draft.previewUrl);
            }
            if (unmountedRef.current || removedRef.current.has(draft.localId)) return;
            syncItems((prev) => prev.filter((item) => item.localId !== draft.localId));
            setError(err instanceof Error ? err.message : 'Could not upload attachment.');
          },
        );
      }
    },
    [syncItems],
  );

  const pickFiles = useCallback(async () => {
    try {
      const picked = await pickChatFiles();
      enqueuePicked(picked);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not open file picker.');
    }
  }, [enqueuePicked]);

  const addWebFiles = useCallback(
    async (files: File[], pasted = false) => {
      if (!files.length) return;
      try {
        const picked = await prepareWebFiles(files, pasted);
        enqueuePicked(picked);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not prepare attachment.');
      }
    },
    [enqueuePicked],
  );

  const removeAttachment = useCallback(
    (localId: string) => {
      removedRef.current.add(localId);
      const target = itemsRef.current.find((item) => item.localId === localId);
      syncItems((prev) => prev.filter((item) => item.localId !== localId));
      if (target?.id) {
        void discardChatAttachment(target.id).catch(() => {});
      } else if (target?.previewUrl && !registeredPreviewsRef.current.has(target.previewUrl)) {
        maybeRevokeLocalPreview(target.previewUrl);
      }
      setError(null);
    },
    [syncItems],
  );

  const consumeReady = useCallback((): ChatAttachment[] => {
    const ready = itemsRef.current
      .filter((item): item is ComposerAttachment & { id: string } => item.status === 'ready' && item.id !== null)
      .map(({ id, filename, mimeType, sizeBytes }) => ({ id, filename, mimeType, sizeBytes }));
    syncItems((prev) => prev.filter((item) => item.status !== 'ready'));
    setError(null);
    return ready;
  }, [syncItems]);

  const clearAndDiscard = useCallback(() => {
    for (const item of itemsRef.current) {
      removedRef.current.add(item.localId);
      if (item.id) {
        void discardChatAttachment(item.id).catch(() => {});
      } else if (item.previewUrl && !registeredPreviewsRef.current.has(item.previewUrl)) {
        maybeRevokeLocalPreview(item.previewUrl);
      }
    }
    syncItems(() => []);
    setError(null);
  }, [syncItems]);

  const clearError = useCallback(() => setError(null), []);

  const isUploading = items.some((i) => i.status === 'uploading');
  const hasReady = items.some((i) => i.status === 'ready' && i.id !== null);
  const canAddMore = items.length < MAX_CHAT_ATTACHMENTS;

  return useMemo(
    () => ({
      items,
      error,
      isUploading,
      canAddMore,
      hasReady,
      pickFiles,
      addWebFiles,
      removeAttachment,
      consumeReady,
      clearAndDiscard,
      clearError,
    }),
    [
      addWebFiles,
      canAddMore,
      clearAndDiscard,
      clearError,
      consumeReady,
      error,
      hasReady,
      isUploading,
      items,
      pickFiles,
      removeAttachment,
    ],
  );
}
