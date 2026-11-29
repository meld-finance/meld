import type { ChatAttachment } from '@meld/shared';

export type PendingInitialTurn = {
  text: string;
  attachments: ChatAttachment[];
};

const pendingTurns = new Map<string, PendingInitialTurn>();

/** Hands off initial question and attachments across navigation without serializing them into URL params. */
export function setPendingInitialTurn(sessionId: string, turn: PendingInitialTurn): void {
  pendingTurns.set(sessionId, turn);
}

export function peekPendingInitialTurn(sessionId: string): PendingInitialTurn | null {
  return pendingTurns.get(sessionId) ?? null;
}

export function clearPendingInitialTurn(sessionId: string): void {
  pendingTurns.delete(sessionId);
}
