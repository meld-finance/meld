import type { ChatModelOption } from '@meld/shared';

import { Dropdown } from '@/components/dropdown';
import { useChatModel } from '@/lib/chat-model';

/** Picks the model Ask Meld answers with; hidden when there's only one. */
export function ModelPicker({ openUp }: { openUp?: boolean }) {
  const { models, current, choose } = useChatModel();
  if (models.length < 2 || !current) return null;
  return (
    <Dropdown
      accessibilityLabel="Model"
      openUp={openUp}
      options={models.map((m) => ({ value: m.id, label: m.note ? `${m.label} · ${m.note}` : m.label }))}
      value={current.id}
      onChange={choose}
    />
  );
}

/** Where questions and attachments go with this model. */
export function privacyNote(model: ChatModelOption | null) {
  if (model?.local) return 'Answered by a model on this computer; your data and attached files stay here.';
  if (model?.provider === 'chatgpt')
    return 'Questions, attached files, and the data needed to answer them are sent to OpenAI, on your ChatGPT plan.';
  if (model?.provider === 'openrouter')
    return 'Questions, attached files, and the data needed to answer them are sent to OpenRouter and the model’s provider, which mustn’t store or train on them.';
  if (model?.provider === 'ollama')
    return 'Questions, attached files, and the data needed to answer them are sent to your Ollama server.';
  return 'Questions, attached files, and the data needed to answer them are sent to Anthropic.';
}
