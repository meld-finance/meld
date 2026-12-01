import * as DocumentPicker from 'expo-document-picker';

import { getAuthToken } from './api';
import { API_URL } from './config';
import type { PickedChatFile } from './chat-attachments-shared';

export { discardChatAttachment, formatFileSize, uploadChatAttachment, type PickedChatFile } from './chat-attachments-shared';

export async function pickChatFiles(): Promise<PickedChatFile[]> {
  const result = await DocumentPicker.getDocumentAsync({
    type: ['image/*', 'application/pdf', 'text/plain', 'text/csv', 'text/markdown', 'application/json'],
    multiple: true,
    copyToCacheDirectory: true,
  });
  if (result.canceled) return [];
  return result.assets.map((asset) => {
    const mimeType = asset.mimeType || 'application/octet-stream';
    const form = new FormData();
    form.append('file', { uri: asset.uri, name: asset.name, type: mimeType } as unknown as Blob);
    return {
      form,
      filename: asset.name,
      mimeType,
      sizeBytes: asset.size ?? 0,
      previewUrl: mimeType.startsWith('image/') ? asset.uri : undefined,
    };
  });
}

export async function prepareWebFiles(_files: File[], _pasted = false): Promise<PickedChatFile[]> {
  return [];
}

export function extractClipboardFiles(_event: unknown): File[] {
  return [];
}

export function registerAttachmentPreview(_id: string, _previewUrl: string): void {}

export async function loadAttachmentImageUrl(id: string): Promise<string> {
  return `${API_URL}/documents/${id}`;
}

export function getNativeImageHeaders(): Record<string, string> | undefined {
  const token = getAuthToken();
  return token ? { Authorization: `Bearer ${token}` } : undefined;
}
