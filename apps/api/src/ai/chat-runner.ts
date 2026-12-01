import { attachmentMeta, resolveTurnAttachments, type ResolvedAttachment } from '../lib/chat-attachments';
import { MAX_TOOL_ROUNDS, runTool, toToolJsonSchema, type ChatTool } from './chat-tools';
import type { ChatTurnInput, ChatTurnResult, StoredChatMessage } from './provider';

/** Builds an OpenAI-style `type: 'function'` tool schema definition for OpenRouter and Ollama. */
export function toOpenAiToolDefinition(t: ChatTool) {
  return {
    type: 'function' as const,
    function: { name: t.name, description: t.description, parameters: toToolJsonSchema(t.input) },
  };
}

/** Parses tool call arguments from providers that send JSON strings or pre-parsed objects. */
export function parseToolArguments(args: unknown): unknown {
  if (typeof args !== 'string') return args;
  if (!args) return {};
  try {
    return JSON.parse(args);
  } catch {
    return args;
  }
}

export function hasMessageAttachments(m: StoredChatMessage): boolean {
  return (m.content.display?.attachments?.length ?? 0) > 0 || (m.attachments?.length ?? 0) > 0;
}

/** Replays a stored turn into a provider's native message list, hydrating any attached user files. */
export function replayStoredMessage<T>(
  m: StoredChatMessage,
  provider: string,
  handlers: {
    onAttachments: (text: string, resolved: ResolvedAttachment[]) => T[];
    onNative: (native: unknown) => T[];
    onOther: (role: StoredChatMessage['role'], display: StoredChatMessage['content']['display']) => T[];
  },
): T[] {
  if (m.role === 'user' && m.content.display !== null && hasMessageAttachments(m)) {
    return handlers.onAttachments(m.content.display.text, resolveTurnAttachments(m.content.display.attachments, m.attachments));
  }
  if (m.content.provider === provider) return handlers.onNative(m.content.native);
  return handlers.onOther(m.role, m.content.display);
}

/** Formats the persisted user message entry added at the start of every chat turn. */
export function initialStoredUserMessage(
  provider: string,
  native: unknown,
  userText: string,
  attachments?: ChatTurnInput['attachments'],
): StoredChatMessage {
  const meta = attachmentMeta(attachments);
  return {
    role: 'user',
    content: {
      provider,
      native,
      display: { text: userText, lookups: [], ...(meta.length ? { attachments: meta } : {}) },
    },
  };
}

export type ToolRunResult = { content: string; isError?: boolean };

export type ChatLoopStepResult = {
  assistantNative: unknown;
  text: string;
  lookups: string[];
  outcome?: Exclude<ChatTurnResult['outcome'], 'step_limit'>;
  calls: Array<{ name: string; input: unknown }>;
  recordToolResults: (results: ToolRunResult[]) => unknown;
};

/** Executes the multi-round streaming tool loop shared across all chat providers. */
export async function runChatToolLoop(opts: {
  provider: string;
  tools: ChatTool[];
  initialUserMessage: StoredChatMessage;
  onEvent: ChatTurnInput['onEvent'];
  runStep: (ctx: {
    step: number;
    toolsByName: Map<string, ChatTool>;
    hasStreamedText: () => boolean;
    emitText: (text: string) => void;
    markStreamedText: () => void;
  }) => Promise<ChatLoopStepResult>;
}): Promise<ChatTurnResult> {
  const toolsByName = new Map(opts.tools.map((t) => [t.name, t]));
  const stored: StoredChatMessage[] = [opts.initialUserMessage];
  let streamedText = false;

  for (let step = 0; step < MAX_TOOL_ROUNDS; step++) {
    let stepTextEmitted = false;
    const res = await opts.runStep({
      step,
      toolsByName,
      hasStreamedText: () => streamedText,
      emitText: (piece: string) => {
        if (streamedText && !stepTextEmitted) opts.onEvent({ type: 'text', text: '\n\n' });
        stepTextEmitted = true;
        streamedText = true;
        opts.onEvent({ type: 'text', text: piece });
      },
      markStreamedText: () => {
        streamedText = true;
      },
    });
    stored.push({
      role: 'assistant',
      content: { provider: opts.provider, native: res.assistantNative, display: { text: res.text, lookups: res.lookups } },
    });
    if (res.outcome) return { messages: stored, outcome: res.outcome };
    if (!res.calls.length) continue;

    const results = await Promise.all(res.calls.map((c) => runTool(toolsByName.get(c.name), c.input)));
    const native = res.recordToolResults(results);
    stored.push({ role: 'user', content: { provider: opts.provider, native, display: null } });
  }
  return { messages: stored, outcome: 'step_limit' };
}
