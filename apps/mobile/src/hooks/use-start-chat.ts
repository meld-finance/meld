import type { ChatAttachment } from '@meld/shared';
import { router } from 'expo-router';

import { setPendingInitialTurn } from '@/lib/chat-handoff';
import { useChatModel } from '@/lib/chat-model';
import { useChatPanel } from '@/lib/chat-panel';
import { usePageQuestions } from '@/lib/page-questions';
import { useChatModels, useCreateChatSession } from '@/lib/queries';

/**
 * Opens a new chat session and sends `question` (and any attachments) as its first message:
 * in the chat panel beside the current page where there is one (web), otherwise on the chat screen.
 * With no AI model set up yet, it opens Ask Meld instead, which explains the choice.
 */
export function useStartChat() {
  const create = useCreateChatSession();
  const panel = useChatPanel();
  const { current } = useChatModel();
  const { page } = usePageQuestions();
  const models = useChatModels();
  function start(
    question: string,
    onStarted?: () => void,
    consumeAttachments?: () => ChatAttachment[],
    hasAttachments = false,
  ) {
    const q = question.trim();
    if ((!q && !hasAttachments) || create.isPending) return;
    if (models.data && models.data.models.length === 0) {
      if (panel) panel.openHome();
      else router.push('/ask');
      return;
    }
    create.mutate(
      { page, ...(current?.id ? { model: current.id } : {}) },
      {
        onSuccess: (session) => {
          const attachments = consumeAttachments?.() ?? [];
          onStarted?.();
          if (panel) {
            panel.open(session.id, q, attachments);
          } else if (attachments.length) {
            setPendingInitialTurn(session.id, { text: q, attachments });
            router.push({ pathname: '/chat/[id]', params: { id: session.id } });
          } else {
            router.push({ pathname: '/chat/[id]', params: { id: session.id, q } });
          }
        },
      },
    );
  }
  return { start, isPending: create.isPending, error: create.error };
}
