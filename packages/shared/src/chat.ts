import { z } from 'zod';

export const MAX_CHAT_ATTACHMENTS = 5;
export const MAX_CHAT_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_CHAT_PDF_BYTES = 20 * 1024 * 1024;
export const MAX_CHAT_TEXT_BYTES = 512 * 1024;
export const MAX_CHAT_MESSAGE_ATTACHMENTS_BYTES = 20 * 1024 * 1024;

export const CHAT_IMAGE_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;
export const CHAT_TEXT_MIME_TYPES = ['text/plain', 'text/csv', 'text/markdown', 'application/json'] as const;
export const CHAT_ATTACHMENT_MIME_TYPES = [
  ...CHAT_IMAGE_MIME_TYPES,
  'application/pdf',
  ...CHAT_TEXT_MIME_TYPES,
] as const;

export type ChatAttachmentMimeType = (typeof CHAT_ATTACHMENT_MIME_TYPES)[number];

export function isChatImageMimeType(mime: string): mime is (typeof CHAT_IMAGE_MIME_TYPES)[number] {
  return (CHAT_IMAGE_MIME_TYPES as readonly string[]).includes(mime);
}

export function isChatTextMimeType(mime: string): mime is (typeof CHAT_TEXT_MIME_TYPES)[number] {
  return (CHAT_TEXT_MIME_TYPES as readonly string[]).includes(mime);
}

export function isChatAttachmentMimeType(mime: string): mime is ChatAttachmentMimeType {
  return (CHAT_ATTACHMENT_MIME_TYPES as readonly string[]).includes(mime);
}

export type ChatAttachment = {
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
};

export type ChatSessionSummary = { id: string; title: string | null; createdAt: string; updatedAt: string };

/** A message as shown in the app. Tool round-trips are folded into the assistant message they belong to. */
export type ChatMessageView = {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  /** Files or screenshots attached to this message. */
  attachments: ChatAttachment[];
  /** What the assistant looked up, e.g. "Checked spending by category". */
  lookups: string[];
  createdAt: string;
};

export type ChatSessionDetail = ChatSessionSummary & { messages: ChatMessageView[] };

/** A model the Ask chat can answer with. */
export type ChatModelOption = {
  /** `<provider>:<model>`, e.g. `anthropic:claude-haiku-5-5` or `ollama:qwen3.5:latest`. */
  id: string;
  provider: string;
  label: string;
  /** Short hint shown next to the label, e.g. "Lowest cost". */
  note: string | null;
  /** True when the model runs on this machine, so nothing is sent to an outside service. */
  local: boolean;
};

export type ChatModelList = { models: ChatModelOption[]; defaultId: string | null };

export const ChatCreateSessionRequest = z
  .object({
    /** Current screen context when started from the UI (e.g. "your retirement plan"). */
    page: z.string().trim().max(100).optional(),
    /** Selected ChatModelOption id, so session creation validates only that provider. */
    model: z.string().max(200).optional(),
  })
  .optional();
export type ChatCreateSessionRequest = z.infer<typeof ChatCreateSessionRequest>;

export const ChatSendRequest = z
  .object({
    text: z.string().trim().max(8000).default(''),
    /** A ChatModelOption id; the default model when omitted. */
    model: z.string().max(200).optional(),
    attachmentIds: z.array(z.string().uuid()).max(MAX_CHAT_ATTACHMENTS).default([]),
  })
  .refine((v) => v.text.length > 0 || v.attachmentIds.length > 0, {
    message: 'Enter a message or attach a file.',
  });
export type ChatSendRequest = z.infer<typeof ChatSendRequest>;

/** Server-sent events while an answer streams. */
export type ChatStreamEvent =
  | { type: 'text'; text: string }
  | { type: 'lookup'; label: string }
  | { type: 'done'; message: ChatMessageView; title: string | null }
  | { type: 'error'; error: string };
