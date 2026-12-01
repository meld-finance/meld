import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { isChatImageMimeType, MAX_CHAT_IMAGE_BYTES } from '@meld/shared';
import { z } from 'zod';
import {
  DEFAULT_ATTACHMENT_PROMPT,
  omittedAttachmentNote,
  resolveTurnAttachments,
  type ResolvedAttachment,
} from '../lib/chat-attachments';
import { HttpError } from '../lib/http';
import { BaseAIProvider } from './base-provider';
import { initialStoredUserMessage, replayStoredMessage, runChatToolLoop } from './chat-runner';
import { toolLabel, toToolJsonSchema, type ChatTool } from './chat-tools';
import type { ChatModelInfo, ChatTurnInput, ChatTurnResult, StoredChatMessage } from './provider';

type MessageParam = Anthropic.Beta.BetaMessageParam;
type ContentBlock = Anthropic.Beta.BetaContentBlock;

const PROVIDER = 'anthropic';
/** Times a paused server-tool turn (web search) is resumed before giving up. */
const MAX_CONTINUATIONS = 4;
// If a safety classifier declines, the API retries on a fallback model in the same call.
const FALLBACK: { betas: Anthropic.Beta.AnthropicBeta[]; fallbacks: 'default' } = {
  betas: ['server-side-fallback-2026-07-01'],
  fallbacks: 'default',
};

/** Turns SDK errors into messages the app can show; never forwards raw error bodies. */
function toHttpError(err: unknown): never {
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
    throw new HttpError(502, 'The Anthropic API key was rejected. Check ANTHROPIC_API_KEY in .env.');
  }
  if (err instanceof Anthropic.RateLimitError) throw new HttpError(503, 'The AI is rate limited. Try again in a minute.');
  if (err instanceof Anthropic.BadRequestError) throw new HttpError(422, `The AI couldn’t process this request: ${err.message}`);
  if (err instanceof Anthropic.APIUserAbortError) throw err;
  if (err instanceof Anthropic.APIError) throw new HttpError(502, 'The AI service had a problem. Try again shortly.');
  if (err instanceof Anthropic.AnthropicError) {
    // E.g. a streamed tool input that wasn't valid JSON.
    throw new HttpError(502, 'The AI returned a response Meld couldn’t read. Try asking again.');
  }
  throw err;
}

function toToolDefinition(t: ChatTool, defer: boolean): Anthropic.Beta.BetaTool {
  return {
    name: t.name,
    description: t.description,
    input_schema: toToolJsonSchema(t.input) as Anthropic.Beta.BetaTool.InputSchema,
    ...(defer && t.deferLoading ? { defer_loading: true } : {}),
    // Stream tool inputs as generated; inputs are validated with Zod before running.
    eager_input_streaming: true,
  };
}

const textOf = (content: ContentBlock[]) =>
  content
    .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
    .map((b) => b.text)
    .join('');

function buildUserBlocks(
  text: string,
  resolved: ResolvedAttachment[],
  isCurrent: boolean,
): Anthropic.Beta.BetaContentBlockParam[] {
  const blocks: Anthropic.Beta.BetaContentBlockParam[] = [];
  for (const item of resolved) {
    if (item.kind === 'unavailable') {
      blocks.push({ type: 'text', text: omittedAttachmentNote(item.meta, 'unavailable') });
      continue;
    }
    const att = item.attachment;
    if (isChatImageMimeType(att.mimeType)) {
      const b64 = att.data.toString('base64');
      if (b64.length > MAX_CHAT_IMAGE_BYTES) {
        if (isCurrent) {
          throw new HttpError(413, 'Images must be 5 MB or smaller after encoding for Claude.');
        }
        blocks.push({ type: 'text', text: omittedAttachmentNote(att, 'unavailable') });
      } else {
        blocks.push({ type: 'image', source: { type: 'base64', media_type: att.mimeType, data: b64 } });
      }
    } else if (att.mimeType === 'application/pdf') {
      blocks.push({
        type: 'document',
        title: att.filename,
        source: { type: 'base64', media_type: 'application/pdf', data: att.data.toString('base64') },
      });
    } else {
      blocks.push({
        type: 'document',
        title: att.filename,
        source: { type: 'text', media_type: 'text/plain', data: att.data.toString('utf8') },
      });
    }
  }
  const effectiveText = text || (resolved.length ? DEFAULT_ATTACHMENT_PROMPT : '');
  if (effectiveText || !blocks.length) blocks.push({ type: 'text', text: effectiveText });
  return blocks;
}

/** Earlier turns from another provider are replayed as plain text; user messages with attachments are hydrated. */
function toParams(m: StoredChatMessage): MessageParam[] {
  return replayStoredMessage(m, PROVIDER, {
    onAttachments: (text, resolved) => [{ role: 'user', content: buildUserBlocks(text, resolved, false) }],
    onNative: (native) => [{ role: m.role, content: native } as MessageParam],
    onOther: (role, display) => (display ? [{ role, content: display.text }] : []),
  });
}

/** Picker labels for known chat models; others show their model ID. */
const CHAT_MODEL_INFO: Record<string, { label: string; note: string }> = {
  'claude-opus-5-5': { label: 'Claude Opus 5.5', note: 'Most capable' },
  'claude-sonnet-5-5': { label: 'Claude Sonnet 5.5', note: 'Balanced' },
  'claude-haiku-5-5': { label: 'Claude Haiku 5.5', note: 'Lowest cost' },
};

export type AnthropicChatEffort = 'low' | 'medium' | 'high';

export class AnthropicProvider extends BaseAIProvider {
  readonly name = PROVIDER;
  private client: Anthropic;
  private chatModels: string[];
  private noDeferredTools = new Set<string>();

  /** `chatModels` are offered in the Ask picker; the first is the default. */
  constructor(
    apiKey: string,
    private model: string,
    private lookupModel: string,
    chatModels: string[],
    private chatEffort?: AnthropicChatEffort,
  ) {
    super();
    this.client = new Anthropic({ apiKey });
    this.chatModels = [...new Set(chatModels)];
  }

  private effortFor(model: string): AnthropicChatEffort {
    if (this.chatEffort) return this.chatEffort;
    return model.includes('opus') ? 'medium' : 'low';
  }

  async listChatModels(): Promise<ChatModelInfo[]> {
    return this.chatModels.map((model) => ({
      model,
      label: CHAT_MODEL_INFO[model]?.label ?? model,
      note: CHAT_MODEL_INFO[model]?.note ?? null,
      local: false,
    }));
  }

  private async parseStructured<T>(opts: {
    model: string;
    messages: MessageParam[];
    schema: z.ZodType<T>;
    effort: 'low' | 'medium';
    task: string;
    fallbackError: string;
  }): Promise<T> {
    const response = await this.client.beta.messages
      .parse({
        model: opts.model,
        max_tokens: 16000,
        ...FALLBACK,
        output_config: { effort: opts.effort, format: betaZodOutputFormat(opts.schema) },
        messages: opts.messages,
      })
      .catch(toHttpError);

    if (response.stop_reason === 'refusal') throw new HttpError(422, `The AI declined to ${opts.task}.`);
    if (response.stop_reason === 'max_tokens' || !response.parsed_output) {
      throw new HttpError(422, opts.fallbackError);
    }
    return response.parsed_output;
  }

  protected runPdfStructured<T>({
    pdf,
    prompt,
    schema,
    fallbackError,
  }: {
    filename: string;
    pdf: Buffer;
    prompt: string;
    schema: z.ZodType<T>;
    schemaName: string;
    fallbackError: string;
  }): Promise<T> {
    return this.parseStructured({
      model: this.model,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: pdf.toString('base64') } },
            { type: 'text', text: prompt },
          ],
        },
      ],
      schema,
      effort: 'medium',
      task: 'read this document',
      fallbackError,
    });
  }

  protected runTextStructured<T>({
    prompt,
    schema,
    task,
    fallbackError,
  }: {
    prompt: string;
    schema: z.ZodType<T>;
    schemaName: string;
    task: string;
    fallbackError: string;
  }): Promise<T> {
    return this.parseStructured({
      model: this.lookupModel,
      messages: [{ role: 'user', content: prompt }],
      schema,
      effort: 'low',
      task,
      fallbackError,
    });
  }

  /** Runs a web-search lookup to a structured answer, resuming the turn when searching pauses it. */
  protected async searchAndParse<T>(prompt: string, schema: z.ZodType<T>, _schemaName: string, task: string): Promise<T> {
    const messages: MessageParam[] = [{ role: 'user', content: prompt }];
    for (let i = 0; i <= MAX_CONTINUATIONS; i++) {
      const response = await this.client.beta.messages
        .parse({
          model: this.lookupModel,
          max_tokens: 16000,
          ...FALLBACK,
          // Each search is a sequential step, so time grows with the budget. Most sites' pages either
          // show up in the first few searches or not at all, and pricing pages often block fetches.
          output_config: { effort: 'low', format: betaZodOutputFormat(schema) },
          tools: [
            { type: 'web_search_20260209', name: 'web_search', max_uses: 8 },
            { type: 'web_fetch_20260209', name: 'web_fetch', max_uses: 2 },
          ],
          messages,
        })
        .catch(toHttpError);

      // Searching hit the server's step limit; send the turn back as is and it resumes.
      if (response.stop_reason === 'pause_turn') {
        messages.push({ role: 'assistant', content: response.content as Anthropic.Beta.BetaContentBlockParam[] });
        continue;
      }
      if (response.stop_reason === 'refusal') throw new HttpError(422, `The AI declined to ${task}.`);
      if (!response.parsed_output) throw new HttpError(422, 'Couldn’t put together an estimate. Enter the value by hand instead.');
      return response.parsed_output;
    }
    throw new HttpError(504, 'Looking up the value took too long. Try again, or enter it by hand.');
  }

  async chat({ model, system, snapshot, history, userText, attachments, tools, onEvent, signal }: ChatTurnInput): Promise<ChatTurnResult> {
    const resolved = resolveTurnAttachments(undefined, attachments);
    const userContent = buildUserBlocks(userText, resolved, true);
    const messages: MessageParam[] = [...history.flatMap(toParams), { role: 'user', content: userContent }];
    const effort = this.effortFor(model);
    const hasDeferred = tools.some((t) => t.deferLoading);

    return runChatToolLoop({
      provider: PROVIDER,
      tools,
      initialUserMessage: initialStoredUserMessage(PROVIDER, [{ type: 'text', text: userText }], userText, attachments),
      onEvent,
      runStep: async ({ toolsByName, hasStreamedText, markStreamedText }) => {
        const runStream = (useDeferred: boolean) => {
          const toolDefs: Anthropic.Beta.BetaToolUnion[] = useDeferred
            ? [
                { type: 'tool_search_tool_bm25_20251119', name: 'tool_search_tool_bm25' },
                ...tools.map((t) => toToolDefinition(t, true)),
              ]
            : tools.map((t) => toToolDefinition(t, false));
          const stream = this.client.beta.messages.stream(
            {
              model,
              max_tokens: 64000,
              ...FALLBACK,
              output_config: { effort },
              // Caches the growing conversation across rounds and follow-up turns.
              cache_control: { type: 'ephemeral' },
              system: [
                // Dedicated breakpoint on the static prompt keeps `tools + SYSTEM_PROMPT` cached across new sessions.
                { type: 'text', text: system, cache_control: { type: 'ephemeral' } },
                { type: 'text', text: snapshot },
              ],
              tools: toolDefs,
              messages,
            },
            { signal },
          );
          stream.on('streamEvent', (event) => {
            // Separate answer text that resumes after a tool call.
            if (event.type === 'content_block_start' && event.content_block.type === 'text' && hasStreamedText()) {
              onEvent({ type: 'text', text: '\n\n' });
            }
          });
          stream.on('contentBlock', (block) => {
            if (block.type === 'tool_use') {
              onEvent({ type: 'lookup', label: toolLabel(toolsByName.get(block.name), block.name, block.input) });
            }
          });
          stream.on('text', (text) => {
            markStreamedText();
            onEvent({ type: 'text', text });
          });
          return stream.finalMessage();
        };

        const useDeferred = hasDeferred && !this.noDeferredTools.has(model);
        let message: Anthropic.Beta.BetaMessage;
        try {
          message = await runStream(useDeferred);
        } catch (err) {
          if (useDeferred && err instanceof Anthropic.BadRequestError && /defer_loading|tool_search/i.test(err.message)) {
            this.noDeferredTools.add(model);
            message = await runStream(false).catch(toHttpError);
          } else {
            toHttpError(err);
          }
        }

        const toolUses = message.content
          .filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use')
          .map((u) => ({ id: u.id, name: u.name, input: u.input }));
        // A truncated tool call can't be answered or replayed, so the whole turn fails instead.
        if (message.stop_reason === 'max_tokens' && toolUses.length) {
          throw new HttpError(502, 'The answer was cut off. Try a narrower question.');
        }

        const lookups = toolUses.map((u) => toolLabel(toolsByName.get(u.name), u.name, u.input));
        const assistantContent = message.content as Anthropic.Beta.BetaContentBlockParam[];
        messages.push({ role: 'assistant', content: assistantContent });

        const outcome =
          message.stop_reason === 'pause_turn'
            ? undefined
            : message.stop_reason === 'refusal'
              ? 'refused'
              : message.stop_reason === 'max_tokens'
                ? 'truncated'
                : message.stop_reason !== 'tool_use' || !toolUses.length
                  ? 'complete'
                  : undefined;

        const calls = message.stop_reason === 'pause_turn' ? [] : toolUses;
        return {
          assistantNative: assistantContent,
          text: textOf(message.content),
          lookups,
          outcome,
          calls,
          recordToolResults: (results) => {
            const toolResults: Anthropic.Beta.BetaToolResultBlockParam[] = calls.map((u, i) => ({
              type: 'tool_result',
              tool_use_id: u.id,
              content: results[i]!.content,
              is_error: results[i]!.isError || undefined,
            }));
            messages.push({ role: 'user', content: toolResults });
            return toolResults;
          },
        };
      },
    });
  }
}
