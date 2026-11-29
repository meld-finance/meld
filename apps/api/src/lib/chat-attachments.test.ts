import { MAX_CHAT_IMAGE_BYTES, MAX_CHAT_PDF_BYTES, MAX_CHAT_TEXT_BYTES } from '@meld/shared';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ATTACHMENT_PROMPT,
  detectChatAttachmentType,
  formatTextAttachment,
  omittedAttachmentNote,
  sanitizeAttachmentFilename,
  validateChatAttachmentSize,
} from './chat-attachments';

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const JPEG_SIG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const WEBP_SIG = Buffer.from('RIFF\x24\x00\x00\x00WEBPVP8 ', 'latin1');
const GIF89_SIG = Buffer.from('GIF89a\x01\x00\x01\x00', 'latin1');
const GIF87_SIG = Buffer.from('GIF87a\x01\x00\x01\x00', 'latin1');
const PDF_SIG = Buffer.from('%PDF-1.7\n%%EOF', 'latin1');

describe('detectChatAttachmentType', () => {
  it('rejects empty buffers', () => {
    expect(() => detectChatAttachmentType(Buffer.alloc(0), 'empty.png', 'image/png')).toThrow('File is empty');
  });

  it('detects binary images and PDFs by magic bytes regardless of client filename or MIME', () => {
    expect(detectChatAttachmentType(PNG_SIG, 'blob', 'application/octet-stream')).toEqual({
      mimeType: 'image/png',
      ext: 'png',
    });
    expect(detectChatAttachmentType(JPEG_SIG, 'photo.unknown', 'text/plain')).toEqual({
      mimeType: 'image/jpeg',
      ext: 'jpg',
    });
    expect(detectChatAttachmentType(WEBP_SIG, 'shot', 'application/octet-stream')).toEqual({
      mimeType: 'image/webp',
      ext: 'webp',
    });
    expect(detectChatAttachmentType(GIF89_SIG)).toEqual({ mimeType: 'image/gif', ext: 'gif' });
    expect(detectChatAttachmentType(GIF87_SIG)).toEqual({ mimeType: 'image/gif', ext: 'gif' });
    expect(detectChatAttachmentType(PDF_SIG, 'statement', 'application/octet-stream')).toEqual({
      mimeType: 'application/pdf',
      ext: 'pdf',
    });
  });

  it('rejects files claiming image/PDF extensions without valid magic bytes', () => {
    expect(() => detectChatAttachmentType(Buffer.from('<html>not png</html>'), 'fake.png', 'image/png')).toThrow(
      'Unsupported file type',
    );
    expect(() => detectChatAttachmentType(Buffer.from('not a pdf'), 'fake.pdf', 'application/pdf')).toThrow(
      'Unsupported file type',
    );
  });

  it('canonicalizes allowed UTF-8 text attachments by extension or client MIME', () => {
    expect(detectChatAttachmentType(Buffer.from('date,amount\n2026-01-01,10'), 'tx.csv', 'application/octet-stream')).toEqual({
      mimeType: 'text/csv',
      ext: 'csv',
    });
    expect(detectChatAttachmentType(Buffer.from('# Heading\nBody'), 'notes.markdown', 'application/octet-stream')).toEqual({
      mimeType: 'text/markdown',
      ext: 'md',
    });
    expect(detectChatAttachmentType(Buffer.from('{"a":1}'), 'data.json', 'text/plain')).toEqual({
      mimeType: 'application/json',
      ext: 'json',
    });
    expect(detectChatAttachmentType(Buffer.from('hello world'), 'README', 'text/plain; charset=utf-8')).toEqual({
      mimeType: 'text/plain',
      ext: 'txt',
    });
    expect(detectChatAttachmentType(Buffer.from('a\tb\n1\t2'), 'rows.tsv', 'text/tab-separated-values')).toEqual({
      mimeType: 'text/plain',
      ext: 'txt',
    });
  });

  it('rejects HTML, SVG, NUL bytes, and invalid UTF-8', () => {
    expect(() => detectChatAttachmentType(Buffer.from('<svg></svg>'), 'icon.svg', 'image/svg+xml')).toThrow(
      'Unsupported file type',
    );
    expect(() => detectChatAttachmentType(Buffer.from('<html></html>'), 'page.html', 'text/plain')).toThrow(
      'Unsupported file type',
    );
    expect(() => detectChatAttachmentType(Buffer.from('hello'), 'notes.txt', 'text/html')).toThrow(
      'Unsupported file type',
    );
    expect(() => detectChatAttachmentType(Buffer.from([0x61, 0x00, 0x62]), 'bad.txt', 'text/plain')).toThrow(
      'Unsupported file type',
    );
    expect(() => detectChatAttachmentType(Buffer.from([0xff, 0xfe, 0xfd]), 'bad.txt', 'text/plain')).toThrow(
      'valid UTF-8',
    );
  });
});

describe('validateChatAttachmentSize', () => {
  it('enforces per-type size limits', () => {
    expect(() => validateChatAttachmentSize('image/png', MAX_CHAT_IMAGE_BYTES)).not.toThrow();
    expect(() => validateChatAttachmentSize('image/png', MAX_CHAT_IMAGE_BYTES + 1)).toThrow('5 MB or smaller');

    expect(() => validateChatAttachmentSize('application/pdf', MAX_CHAT_PDF_BYTES)).not.toThrow();
    expect(() => validateChatAttachmentSize('application/pdf', MAX_CHAT_PDF_BYTES + 1)).toThrow('20 MB or smaller');

    expect(() => validateChatAttachmentSize('text/csv', MAX_CHAT_TEXT_BYTES)).not.toThrow();
    expect(() => validateChatAttachmentSize('text/csv', MAX_CHAT_TEXT_BYTES + 1)).toThrow('512 KB or smaller');
  });
});

describe('sanitizeAttachmentFilename', () => {
  it('strips paths, control chars, caps length, and provides typed fallbacks', () => {
    expect(sanitizeAttachmentFilename('../../etc/passwd\x00.txt', 'txt', 'text/plain')).toBe('passwd.txt');
    expect(sanitizeAttachmentFilename('C:\\Users\\me\\shot.png', 'png', 'image/png')).toBe('shot.png');
    expect(sanitizeAttachmentFilename('   ', 'png', 'image/png')).toBe('screenshot.png');
    expect(sanitizeAttachmentFilename('..', 'pdf', 'application/pdf')).toBe('document.pdf');
    expect(sanitizeAttachmentFilename(undefined, 'csv', 'text/csv')).toBe('attachment.csv');
    expect(sanitizeAttachmentFilename('a'.repeat(250), 'txt', 'text/plain')).toHaveLength(200);
  });
});

describe('formatting helpers', () => {
  it('formats text attachments and omitted notes cleanly', () => {
    expect(DEFAULT_ATTACHMENT_PROMPT.length).toBeGreaterThan(10);
    expect(
      formatTextAttachment({
        filename: 'budget.csv',
        mimeType: 'text/csv',
        data: Buffer.from('cat,amt\nFood,200'),
      }),
    ).toBe('<attached_file name="budget.csv" type="text/csv">\ncat,amt\nFood,200\n</attached_file>');

    expect(omittedAttachmentNote({ filename: 'shot.png', mimeType: 'image/png' }, 'unsupported')).toBe(
      '[Attached image "shot.png" (image/png) — not supported by the current model]',
    );
    expect(omittedAttachmentNote({ filename: 'stmt.pdf', mimeType: 'application/pdf' }, 'unavailable')).toBe(
      '[Attached PDF "stmt.pdf" (application/pdf) — omitted from context due to size or availability]',
    );
  });
});
