import type { ChatAttachment } from '@meld/shared';

import { api, apiBlob } from './api';

export type PickedChatFile = {
  form: FormData;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  previewUrl?: string;
};

const CHAT_FILE_ACCEPT = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'application/pdf',
  'text/plain',
  'text/csv',
  'text/tab-separated-values',
  'text/markdown',
  'application/json',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.pdf',
  '.csv',
  '.tsv',
  '.txt',
  '.md',
  '.markdown',
  '.json',
].join(',');

const RESIZE_THRESHOLD_BYTES = 3.5 * 1024 * 1024;
const MAX_IMAGE_DIM = 2048;
const MAX_PREVIEW_CACHE = 50;

const previewCache = new Map<string, string>();
const inflightLoads = new Map<string, Promise<string>>();

function rememberPreview(id: string, url: string) {
  const existing = previewCache.get(id);
  if (existing && existing !== url) {
    // Refresh insertion order.
    previewCache.delete(id);
  }
  previewCache.set(id, url);
  while (previewCache.size > MAX_PREVIEW_CACHE) {
    const oldest = previewCache.keys().next().value;
    if (!oldest) break;
    const oldUrl = previewCache.get(oldest);
    previewCache.delete(oldest);
    if (oldUrl) URL.revokeObjectURL(oldUrl);
  }
}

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

function normalizePastedFilename(file: File): string {
  if (file.name && !/^image\.(png|jpe?g|webp|gif)$/i.test(file.name)) return file.name;
  const ext = file.type.split('/')[1]?.replace('jpeg', 'jpg') || 'png';
  const now = new Date();
  const stamp = [now.getHours(), now.getMinutes(), now.getSeconds()].map((n) => String(n).padStart(2, '0')).join('');
  return `screenshot-${stamp}.${ext}`;
}

function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), type, quality));
}

async function loadImageSize(file: File): Promise<{ width: number; height: number; draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void; close: () => void }> {
  if (typeof createImageBitmap === 'function') {
    const bmp = await createImageBitmap(file);
    return {
      width: bmp.width,
      height: bmp.height,
      draw: (ctx, w, h) => ctx.drawImage(bmp, 0, 0, w, h),
      close: () => bmp.close(),
    };
  }
  const url = URL.createObjectURL(file);
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Failed to decode image'));
    el.src = url;
  });
  return {
    width: img.naturalWidth,
    height: img.naturalHeight,
    draw: (ctx, w, h) => ctx.drawImage(img, 0, 0, w, h),
    close: () => URL.revokeObjectURL(url),
  };
}

/** Downscales oversized PNG/JPEG/WebP screenshots on web so base64 stays under Anthropic's 5 MB limit. */
async function prepareWebFileForUpload(file: File, pasted: boolean): Promise<{ file: File; filename: string }> {
  const filename = pasted ? normalizePastedFilename(file) : file.name || 'attachment';
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size <= RESIZE_THRESHOLD_BYTES) {
    return { file, filename };
  }
  try {
    const loaded = await loadImageSize(file);
    try {
      const scale = Math.min(1, MAX_IMAGE_DIM / Math.max(loaded.width, loaded.height));
      const targetW = Math.max(1, Math.round(loaded.width * scale));
      const targetH = Math.max(1, Math.round(loaded.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext('2d');
      if (!ctx) return { file, filename };
      loaded.draw(ctx, targetW, targetH);

      let outType = file.type;
      let blob = await canvasToBlob(canvas, outType, outType === 'image/png' ? undefined : 0.88);
      if (outType === 'image/png' && blob && blob.size > RESIZE_THRESHOLD_BYTES) {
        outType = 'image/jpeg';
        blob = await canvasToBlob(canvas, outType, 0.88);
      }
      if (!blob || blob.size >= file.size) return { file, filename };
      const outName = outType === 'image/jpeg' ? filename.replace(/\.png$/i, '.jpg') : filename;
      return { file: new File([blob], outName, { type: outType }), filename: outName };
    } finally {
      loaded.close();
    }
  } catch {
    return { file, filename };
  }
}

export async function prepareWebFiles(files: File[], pasted = false): Promise<PickedChatFile[]> {
  return Promise.all(
    files.map(async (raw) => {
      const { file, filename } = await prepareWebFileForUpload(raw, pasted);
      const form = new FormData();
      form.append('file', file, filename);
      const mimeType = file.type || 'application/octet-stream';
      const previewUrl = mimeType.startsWith('image/') ? URL.createObjectURL(file) : undefined;
      return {
        form,
        filename,
        mimeType,
        sizeBytes: file.size,
        previewUrl,
      };
    }),
  );
}

export function extractClipboardFiles(event: ClipboardEvent): File[] {
  const dt = event.clipboardData;
  if (!dt) return [];
  const files: File[] = [];
  if (dt.files?.length) {
    for (let i = 0; i < dt.files.length; i++) {
      const f = dt.files[i];
      if (f) files.push(f);
    }
  } else if (dt.items?.length) {
    for (let i = 0; i < dt.items.length; i++) {
      const item = dt.items[i];
      if (item?.kind === 'file') {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
  }
  if (!files.length) return [];
  // Avoid hijacking spreadsheet cell pastes that include both plain text and a snapshot image.
  const plain = dt.getData('text/plain').trim();
  if (plain && !files.some((f) => f.name === plain)) return [];
  return files;
}

export function pickChatFiles(): Promise<PickedChatFile[]> {
  if (typeof document === 'undefined') return Promise.resolve([]);
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.accept = CHAT_FILE_ACCEPT;
    input.style.display = 'none';
    document.body.appendChild(input);

    let settled = false;
    const finish = (files: File[]) => {
      if (settled) return;
      settled = true;
      window.removeEventListener('focus', onFocus);
      input.remove();
      void prepareWebFiles(files, false).then(resolve, () => resolve([]));
    };

    const onFocus = () => {
      setTimeout(() => {
        if (!settled) finish(Array.from(input.files ?? []));
      }, 350);
    };

    input.addEventListener('change', () => finish(Array.from(input.files ?? [])));
    input.addEventListener('cancel', () => finish([]));
    window.addEventListener('focus', onFocus, { once: true });
    input.click();
  });
}

export function registerAttachmentPreview(id: string, previewUrl: string): void {
  if (!previewUrl) return;
  rememberPreview(id, previewUrl);
}

export function loadAttachmentImageUrl(id: string): Promise<string> {
  const cached = previewCache.get(id);
  if (cached) return Promise.resolve(cached);
  const existing = inflightLoads.get(id);
  if (existing) return existing;
  const promise = apiBlob(`/documents/${id}`)
    .then((blob) => {
      const url = URL.createObjectURL(blob);
      rememberPreview(id, url);
      return url;
    })
    .finally(() => {
      inflightLoads.delete(id);
    });
  inflightLoads.set(id, promise);
  return promise;
}

export function getNativeImageHeaders(): Record<string, string> | undefined {
  return undefined;
}
