import { isChatImageMimeType } from '@meld/shared';
import {
  DEFAULT_ATTACHMENT_PROMPT,
  formatTextAttachment,
  omittedAttachmentNote,
  resolveTurnAttachments,
  type ResolvedAttachment,
} from '../lib/chat-attachments';
import { isLoopbackUrl } from '../lib/hosts';
import { HttpError } from '../lib/http';
import {
  initialStoredUserMessage,
  parseToolArguments,
  replayStoredMessage,
  runChatToolLoop,
  toOpenAiToolDefinition,
} from './chat-runner';
import { toolLabel } from './chat-tools';
import type { ChatModelInfo, ChatProvider, ChatTurnInput, ChatTurnResult, StoredChatMessage } from './provider';
import { readLines } from './sse';

const PROVIDER = 'ollama';
/** How long the installed-model list is reused before asking Ollama again. */
const MODEL_LIST_TTL_MS = 60_000;
const MODEL_LIST_TIMEOUT_MS = 3_000;

type ToolCall = { id?: string; function: { name: string; arguments: unknown } };
type Message = {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  images?: string[];
  tool_calls?: ToolCall[];
  tool_name?: string;
  tool_call_id?: string;
};
/** One line of a streamed /api/chat response. Thinking arrives in `message.thinking` and isn't kept. */
type ChatChunk = {
  message?: { content?: string; tool_calls?: ToolCall[] };
  done?: boolean;
  done_reason?: string;
  error?: string;
};

function buildOllamaUserMessage(text: string, resolved: ResolvedAttachment[], canSee: boolean): Message {
  if (!resolved.length) return { role: 'user', content: text };
  const images: string[] = [];
  const notes: string[] = [];
  for (const item of resolved) {
    if (item.kind === 'unavailable') {
      notes.push(omittedAttachmentNote(item.meta, 'unavailable'));
      continue;
    }
    const att = item.attachment;
    if (att.mimeType === 'application/pdf') {
      notes.push(omittedAttachmentNote(att, 'unsupported'));
    } else if (isChatImageMimeType(att.mimeType)) {
      if (canSee) images.push(att.data.toString('base64'));
      else notes.push(omittedAttachmentNote(att, 'unsupported'));
    } else {
      notes.push(formatTextAttachment(att));
    }
  }
  const content = [...notes, text || DEFAULT_ATTACHMENT_PROMPT].filter(Boolean).join('\n\n');
  return { role: 'user', content, ...(images.length ? { images } : {}) };
}

/** Earlier turns from another provider are replayed as plain text; user messages with attachments are hydrated. */
function toMessages(m: StoredChatMessage, canSee: boolean): Message[] {
  return replayStoredMessage(m, PROVIDER, {
    onAttachments: (text, resolved) => [buildOllamaUserMessage(text, resolved, canSee)],
    onNative: (native) => native as Message[],
    onOther: (role, display) => (display?.text ? [{ role, content: display.text }] : []),
  });
}

/** Chat through a local (or self-hosted) Ollama server. Only models that support tool calling can answer. */
export class OllamaProvider implements ChatProvider {
  readonly name = PROVIDER;
  private local: boolean;
  private cached: { at: number; models: ChatModelInfo[] } | null = null;
  private noThinkOption = new Set<string>();
  private visionSupport = new Map<string, boolean>();

  /** `models` empty means every installed model that supports tools. */
  constructor(
    private baseUrl: string,
    private models: string[],
    private contextLength: number,
    private think = false,
  ) {
    this.local = isLoopbackUrl(baseUrl);
  }

  /** Empty when Ollama isn't running, so the picker just leaves it out. */
  async listChatModels(): Promise<ChatModelInfo[]> {
    if (this.cached && Date.now() - this.cached.at < MODEL_LIST_TTL_MS) return this.cached.models;
    try {
      const names = this.models.length ? this.models : await this.toolCapableModels();
      const models = names.map((model) => ({ model, label: model, note: this.local ? 'Local, free' : 'Ollama', local: this.local }));
      this.cached = { at: Date.now(), models };
      return models;
    } catch {
      return [];
    }
  }

  private async toolCapableModels(): Promise<string[]> {
    const signal = AbortSignal.timeout(MODEL_LIST_TIMEOUT_MS);
    const tags = (await (await this.request('/api/tags', undefined, signal)).json()) as { models: { name: string }[] };
    const shown = await Promise.all(
      tags.models.map(async ({ name }) => {
        const res = await this.request('/api/show', { model: name }, signal).catch(() => null);
        const info = (await res?.json()) as { capabilities?: string[] } | undefined;
        if (Array.isArray(info?.capabilities)) {
          this.visionSupport.set(name, info.capabilities.includes('vision'));
        }
        return info?.capabilities?.includes('tools') ? name : null;
      }),
    );
    return shown.filter((n): n is string => n !== null).sort();
  }

  private async supportsVision(model: string, signal?: AbortSignal): Promise<boolean> {
    if (this.visionSupport.has(model)) return this.visionSupport.get(model)!;
    const timeout = AbortSignal.timeout(MODEL_LIST_TIMEOUT_MS);
    const reqSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    try {
      const res = await this.request('/api/show', { model }, reqSignal);
      const info = (await res.json()) as { capabilities?: string[] };
      if (Array.isArray(info?.capabilities)) {
        const ok = info.capabilities.includes('vision');
        this.visionSupport.set(model, ok);
        return ok;
      }
      return true;
    } catch (err) {
      if (signal?.aborted) throw err;
      return true;
    }
  }

  private async request(path: string, body: unknown, signal?: AbortSignal): Promise<Response> {
    let res: Response;
    try {
      res = await fetch(new URL(path, this.baseUrl), {
        method: body === undefined ? 'GET' : 'POST',
        headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal,
      });
    } catch (err) {
      if (signal?.aborted) throw err;
      throw new HttpError(503, `Can’t reach Ollama at ${this.baseUrl}. Is it running?`);
    }
    if (!res.ok) {
      const error = ((await res.json().catch(() => null)) as { error?: string } | null)?.error;
      throw new HttpError(502, error ? `Ollama: ${error}` : `Ollama request failed (${res.status}).`);
    }
    return res;
  }

  async chat({ model, system, snapshot, history, userText, attachments, tools, onEvent, signal }: ChatTurnInput): Promise<ChatTurnResult> {
    if ((attachments ?? []).some((a) => a.mimeType === 'application/pdf')) {
      throw new HttpError(
        422,
        'Local Ollama models can’t read PDFs directly. Try a screenshot, a CSV/text file, or a cloud model like Claude, ChatGPT, or Gemini.',
      );
    }
    const hasCurrentImages = (attachments ?? []).some((a) => isChatImageMimeType(a.mimeType));
    const hasAnyImages =
      hasCurrentImages ||
      history.some(
        (m) =>
          (m.content.display?.attachments ?? []).some((a) => isChatImageMimeType(a.mimeType)) ||
          (m.attachments ?? []).some((a) => isChatImageMimeType(a.mimeType)),
      );
    const canSee = hasAnyImages ? await this.supportsVision(model, signal) : false;
    if (hasCurrentImages && !canSee) {
      throw new HttpError(422, `${model} doesn’t support images. Pick a vision-capable Ollama model or a cloud model.`);
    }

    const toolDefs = tools.map(toOpenAiToolDefinition);
    const userMessage = buildOllamaUserMessage(userText, resolveTurnAttachments(undefined, attachments), canSee);
    const messages: Message[] = [
      { role: 'system', content: `${system}\n\n${snapshot}` },
      ...history.flatMap((m) => toMessages(m, canSee)),
      userMessage,
    ];

    return runChatToolLoop({
      provider: PROVIDER,
      tools,
      initialUserMessage: initialStoredUserMessage(PROVIDER, [{ role: 'user', content: userText }], userText, attachments),
      onEvent,
      runStep: async ({ toolsByName, emitText }) => {
        const baseBody = { model, messages, tools: toolDefs, stream: true, options: { num_ctx: this.contextLength } };
        const omitThink = !this.think && !this.noThinkOption.has(model);
        let res: Response;
        try {
          res = await this.request('/api/chat', omitThink ? { ...baseBody, think: false } : baseBody, signal);
        } catch (err) {
          if (omitThink && err instanceof HttpError && err.statusCode === 502 && /think/i.test(err.message)) {
            this.noThinkOption.add(model);
            res = await this.request('/api/chat', baseBody, signal);
          } else {
            throw err;
          }
        }
        let text = '';
        const toolCalls: ToolCall[] = [];
        let doneReason: string | undefined;
        for await (const chunk of readLines<ChatChunk>(res.body!)) {
          if (chunk.error) throw new HttpError(502, `Ollama: ${chunk.error}`);
          const piece = chunk.message?.content;
          if (piece) {
            text += piece;
            emitText(piece);
          }
          if (chunk.message?.tool_calls) {
            for (const tc of chunk.message.tool_calls) {
              toolCalls.push(tc);
              onEvent({
                type: 'lookup',
                label: toolLabel(toolsByName.get(tc.function.name), tc.function.name, parseToolArguments(tc.function.arguments)),
              });
            }
          }
          if (chunk.done) doneReason = chunk.done_reason;
        }

        if (doneReason === 'length' && toolCalls.length) throw new HttpError(502, 'The answer was cut off. Try a narrower question.');

        const calls = toolCalls.map((c) => ({ id: c.id, name: c.function.name, input: parseToolArguments(c.function.arguments) }));
        const lookups = calls.map((c) => toolLabel(toolsByName.get(c.name), c.name, c.input));
        const assistant: Message = { role: 'assistant', content: text, ...(toolCalls.length ? { tool_calls: toolCalls } : {}) };
        messages.push(assistant);

        return {
          assistantNative: [assistant],
          text,
          lookups,
          outcome: doneReason === 'length' ? 'truncated' : !calls.length ? 'complete' : undefined,
          calls,
          recordToolResults: (results) => {
            const toolResults: Message[] = calls.map((c, i) => ({
              role: 'tool',
              tool_name: c.name,
              ...(c.id ? { tool_call_id: c.id } : {}),
              content: results[i]!.isError ? `Error: ${results[i]!.content}` : results[i]!.content,
            }));
            messages.push(...toolResults);
            return toolResults;
          },
        };
      },
    });
  }
}
