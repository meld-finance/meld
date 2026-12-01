import type { UploadedDocument } from '@meld/shared';
import { useRef, useState, type ReactNode } from 'react';
import { Pressable, View } from 'react-native';

import { Button } from '@/components/button';
import { Card } from '@/components/card';
import { formStyles } from '@/components/form-fields';
import { ThemedText } from '@/components/themed-text';
import { openDocument } from '@/lib/documents';
import { pickPdf } from '@/lib/pick-pdf';
import { discardDocument, useUploadDocument } from '@/lib/queries';

export type AttachedDoc = { id: string; filename: string };

export const toAttachedDoc = (d: UploadedDocument): AttachedDoc => ({ id: d.documentId, filename: d.filename });

/** State and cleanup for an encrypted PDF uploaded during form editing (discarded on cancel or replace). */
export function useDocumentAttachment(savedDoc: AttachedDoc | null) {
  const attach = useUploadDocument();
  // The document chosen on this screen: undefined keeps the saved one, null removes it.
  const [docChoice, setDocChoice] = useState<AttachedDoc | null | undefined>(undefined);
  // Uploads made on this screen; any not kept when saving are discarded.
  const uploads = useRef<string[]>([]);
  const [docError, setDocError] = useState<string | null>(null);

  const document = docChoice === undefined ? savedDoc : docChoice;

  function discardUploads(keep?: string | null) {
    const drop = uploads.current.filter((u) => u !== keep);
    uploads.current = uploads.current.filter((u) => u === keep);
    return Promise.all(drop.map(discardDocument));
  }

  function choose(doc: AttachedDoc | null) {
    // A replaced upload from this screen won't be needed.
    if (document && uploads.current.includes(document.id)) {
      void discardDocument(document.id);
      uploads.current = uploads.current.filter((u) => u !== document.id);
    }
    if (doc) uploads.current.push(doc.id);
    setDocChoice(doc);
  }

  async function attachPdf() {
    const picked = await pickPdf();
    if (!picked) return;
    attach.mutate(picked.form, { onSuccess: (d) => choose(toAttachedDoc(d)) });
  }

  function viewDocument(doc: AttachedDoc) {
    setDocError(null);
    openDocument(doc.id, doc.filename).catch((err: Error) => setDocError(err.message));
  }

  const pendingAttach = Boolean(document && docChoice !== undefined && savedDoc?.id !== document.id);
  const error = attach.error?.message ?? docError;

  return {
    uploading: attach.isPending,
    attachPdf,
    choose,
    discardUploads,
    document,
    pendingAttach,
    error,
    viewDocument,
  };
}

/** Shared card for attaching, replacing, viewing, or removing a locally encrypted PDF document. */
export function DocumentAttachmentCard({
  title,
  subtitle,
  emptyText = 'No document attached.',
  savedDoc,
  attachment,
  disabled = false,
  showPendingHint = true,
  children,
}: {
  title: string;
  subtitle: string;
  emptyText?: string;
  savedDoc: AttachedDoc | null;
  attachment: ReturnType<typeof useDocumentAttachment>;
  disabled?: boolean;
  showPendingHint?: boolean;
  children?: ReactNode;
}) {
  return (
    <Card
      title={title}
      subtitle={subtitle}
      action={
        <View style={formStyles.buttons}>
          {attachment.document && (
            <Button label="Remove" variant="secondary" size="small" disabled={disabled} onPress={() => attachment.choose(null)} />
          )}
          <Button
            label={attachment.document ? 'Replace PDF' : 'Attach PDF'}
            variant="secondary"
            size="small"
            disabled={disabled}
            loading={attachment.uploading}
            onPress={() => void attachment.attachPdf()}
          />
        </View>
      }>
      {attachment.document ? (
        <Pressable onPress={() => attachment.viewDocument(attachment.document!)}>
          <ThemedText type="linkPrimary">View {attachment.document.filename} ↗</ThemedText>
        </Pressable>
      ) : (
        <ThemedText type="small" themeColor="textSecondary">
          {savedDoc ? `${savedDoc.filename} will be removed when you save.` : emptyText}
        </ThemedText>
      )}
      {showPendingHint && attachment.pendingAttach && (
        <ThemedText type="small" themeColor="textSecondary">
          Attached when you save.
        </ThemedText>
      )}
      {children}
      {attachment.error && (
        <ThemedText type="small" themeColor="negative">
          {attachment.error}
        </ThemedText>
      )}
    </Card>
  );
}
