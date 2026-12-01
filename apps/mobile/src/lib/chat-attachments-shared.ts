import type { ChatAttachment } from '@meld/shared';

import { api } from './api';

export type PickedChatFile = {
  form: FormData;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  previewUrl?: string;
};

export async function uploadChatAttachment(form: FormData): Promise<ChatAttachment> {
  return api<ChatAttachment>('/chat/attachments', { method: 'POST', body: form });
}

export async function discardChatAttachment(id: string): Promise<void> {
  await api(`/documents/${id}`, { method: 'DELETE' });
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
