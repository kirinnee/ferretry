import { parseTranscriptJsonl } from './jsonl.ts';
import { CodexObservedInputObserver } from './observed-input.ts';
import type {
  TranscriptAttachment,
  TranscriptEvent,
  TranscriptEventMetadata,
  TranscriptInputObserver,
  TranscriptJsonValue,
  TranscriptParseInput,
  TranscriptParseResult,
  TranscriptParser,
  TranscriptRecordContext,
  TranscriptRecordResult,
  TranscriptRole,
} from './types.ts';
import {
  normalizeTranscriptQuestions,
  transcriptJsonValue,
  transcriptNumber,
  transcriptObject,
  transcriptRecordIssue,
  transcriptString,
  transcriptText,
} from './value.ts';

function codexRole(value: unknown): TranscriptRole | undefined {
  return value === 'user' || value === 'assistant' || value === 'developer' || value === 'system' ? value : undefined;
}

function codexMetadata(
  record: Record<string, unknown>,
  payload: Record<string, unknown>,
  role: TranscriptRole,
  context: TranscriptRecordContext,
  blockIndex?: number,
): TranscriptEventMetadata {
  return {
    harness: 'codex',
    role,
    source: context.source,
    line: context.line,
    byteOffset: context.byteOffset,
    byteLength: context.byteLength,
    timestamp: transcriptString(record.timestamp),
    sessionId:
      transcriptString(payload.session_id) ??
      (record.type === 'session_meta' ? transcriptString(payload.id) : undefined) ??
      context.sessionId,
    recordId: transcriptString(record.id),
    itemId: transcriptString(payload.id),
    messageId: payload.type === 'message' ? transcriptString(payload.id) : undefined,
    turnId: transcriptString(payload.turn_id),
    phase: transcriptString(payload.phase),
    blockIndex,
  };
}

function codexToolName(itemType: string, payload: Record<string, unknown>): string | undefined {
  const explicit = transcriptString(payload.name);
  if (explicit !== undefined) return explicit;
  switch (itemType) {
    case 'local_shell_call':
      return 'local_shell';
    case 'web_search_call':
      return 'web_search';
    case 'computer_call':
      return 'computer';
    case 'apply_patch_call':
      return 'apply_patch';
    case 'mcp_call':
      return 'mcp';
    case 'tool_search_call':
      return 'tool_search';
    case 'image_generation_call':
      return 'image_generation';
    default:
      return undefined;
  }
}

function isCodexToolCall(itemType: string): boolean {
  switch (itemType) {
    case 'function_call':
    case 'custom_tool_call':
    case 'local_shell_call':
    case 'web_search_call':
    case 'computer_call':
    case 'apply_patch_call':
    case 'mcp_call':
    case 'tool_call':
    case 'tool_search_call':
    case 'image_generation_call':
      return true;
    default:
      return false;
  }
}

function isCodexToolOutput(itemType: string): boolean {
  switch (itemType) {
    case 'function_call_output':
    case 'custom_tool_call_output':
    case 'local_shell_call_output':
    case 'web_search_call_output':
    case 'computer_call_output':
    case 'apply_patch_call_output':
    case 'mcp_call_output':
    case 'tool_call_output':
    case 'tool_search_output':
      return true;
    default:
      return false;
  }
}

const absent = (value: unknown): boolean =>
  value === undefined || value === null || (Array.isArray(value) && value.length === 0);

/**
 * A reasoning item that carries only the provider's encrypted thought. Codex writes one for almost every step
 * (`{summary: [], content: null, encrypted_content}`): there is nothing to show and nothing is missing. A summary or content
 * that is there and holds no text is still a broken record.
 */
const isSealedReasoning = (payload: Record<string, unknown>): boolean =>
  absent(payload.summary) &&
  absent(payload.content) &&
  (transcriptString(payload.encrypted_content)?.trim() ?? '') !== '';

/**
 * Items Codex writes for itself, in the shape it writes them: the tools it offered the model, and a changed reasoning effort
 * (the next `turn_context` states it too). Neither is something said or done in the conversation, so neither is a gap.
 */
const isCodexBookkeeping = (itemType: string, payload: Record<string, unknown>): boolean =>
  (itemType === 'additional_tools' && Array.isArray(payload.tools)) ||
  (itemType === 'configuration_update' && transcriptObject(payload.reasoning) !== undefined);

/** What stands where Codex sealed the words one of its sub-agents sent another: they exist, and nobody but Codex can read them. */
const SEALED_WORDS = '[encrypted by Codex]';

/**
 * The words of one message between Codex's own sub-agents: its readable header (what kind, which task, who sent it) and its payload,
 * or {@link SEALED_WORDS} in the payload's place. `undefined` when a block is of a kind this does not know, or none holds a word.
 */
function codexAgentMessage(content: unknown): string | undefined {
  if (!Array.isArray(content)) return undefined;
  const parts: string[] = [];
  for (const value of content) {
    const block = transcriptObject(value);
    const words =
      block?.type === 'input_text'
        ? block.text
        : block?.type === 'encrypted_content'
          ? block.encrypted_content
          : undefined;
    if (typeof words !== 'string') return undefined;
    if (words.trim() !== '') parts.push(block?.type === 'encrypted_content' ? SEALED_WORDS : words.trimEnd());
  }
  return parts.length === 0 ? undefined : parts.join('\n');
}

function codexToolFailed(payload: Record<string, unknown>): boolean {
  const status = transcriptString(payload.status)?.toLowerCase();
  return (
    payload.is_error === true ||
    payload.isError === true ||
    payload.success === false ||
    status === 'failed' ||
    status === 'error' ||
    status === 'incomplete' ||
    status === 'cancelled'
  );
}

function isCodexMessageBlock(role: TranscriptRole, blockType: string | undefined): boolean {
  if (blockType === undefined || blockType === 'text') return true;
  if (role === 'assistant') return blockType === 'output_text' || blockType === 'refusal';
  return blockType === 'input_text';
}

function codexToolInput(payload: Record<string, unknown>): {
  readonly value: TranscriptJsonValue;
  readonly invalidEmbeddedJson: boolean;
} {
  if ('arguments' in payload) {
    const raw = payload.arguments;
    if (typeof raw !== 'string') {
      return {
        value: transcriptJsonValue(raw),
        invalidEmbeddedJson: raw === null || typeof raw !== 'object',
      };
    }
    const trimmed = raw.trim();
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      return {
        value: transcriptJsonValue(parsed),
        invalidEmbeddedJson: parsed === null || typeof parsed !== 'object',
      };
    } catch {
      return { value: raw, invalidEmbeddedJson: true };
    }
  }
  if ('input' in payload) return { value: transcriptJsonValue(payload.input), invalidEmbeddedJson: false };
  if ('action' in payload) return { value: transcriptJsonValue(payload.action), invalidEmbeddedJson: false };
  if ('execution' in payload) {
    return { value: { execution: transcriptJsonValue(payload.execution) }, invalidEmbeddedJson: false };
  }
  if ('revised_prompt' in payload) {
    return {
      value: { revisedPrompt: transcriptJsonValue(payload.revised_prompt) },
      invalidEmbeddedJson: false,
    };
  }
  return { value: {}, invalidEmbeddedJson: false };
}

function codexAttachment(block: Record<string, unknown>): TranscriptAttachment | undefined {
  const type = transcriptString(block.type);
  if (
    type !== 'input_image' &&
    type !== 'image' &&
    type !== 'input_file' &&
    type !== 'file' &&
    type !== 'input_audio' &&
    type !== 'audio'
  )
    return undefined;
  const source = transcriptObject(block.source) ?? {};
  const uri =
    transcriptString(block.image_url) ??
    transcriptString(block.audio_url) ??
    transcriptString(block.file_url) ??
    transcriptString(block.file_id) ??
    transcriptString(block.url) ??
    transcriptString(source.url);
  const data = transcriptString(block.data) ?? transcriptString(block.file_data) ?? transcriptString(source.data);
  const mediaType =
    transcriptString(block.media_type) ?? transcriptString(block.mime_type) ?? transcriptString(source.media_type);
  const name = transcriptString(block.name) ?? transcriptString(block.filename);
  if (!uri?.trim() && !data?.trim()) return undefined;
  if (type === 'input_image' || type === 'image') return { kind: 'image', name, mediaType, uri, data };
  if (type === 'input_audio' || type === 'audio') return { kind: 'audio', name, mediaType, uri, data };
  return { kind: 'file', name, mediaType, uri, data };
}

function isCodexAttachmentType(type: string | undefined): boolean {
  return (
    type === 'input_image' ||
    type === 'image' ||
    type === 'input_file' ||
    type === 'file' ||
    type === 'input_audio' ||
    type === 'audio'
  );
}

function codexError(payload: Record<string, unknown>): { message?: string; code?: string } {
  const nested = transcriptObject(payload.error);
  return {
    message:
      transcriptString(payload.message) ??
      transcriptString(payload.text) ??
      transcriptString(nested?.message) ??
      transcriptString(nested?.error),
    code:
      transcriptString(payload.code) ??
      transcriptString(nested?.code) ??
      transcriptString(nested?.codex_error_info) ??
      transcriptString(nested?.type),
  };
}

/** Pure Codex rollout JSONL parser implementing the shared transcript contract. */
export class CodexTranscriptParser implements TranscriptParser {
  readonly harness = 'codex' as const;

  parse(
    input: TranscriptParseInput,
    observer: TranscriptInputObserver = this.createInputObserver(),
  ): TranscriptParseResult {
    return parseTranscriptJsonl(this, input, observer);
  }

  createInputObserver(): TranscriptInputObserver {
    return new CodexObservedInputObserver();
  }

  parseRecord(value: unknown, context: TranscriptRecordContext = {}): TranscriptRecordResult {
    const record = transcriptObject(value);
    if (record === undefined) {
      return {
        events: [],
        issues: [transcriptRecordIssue(this.harness, context, 'invalid-record', 'Codex record must be an object')],
        recognized: true,
      };
    }

    const recordType = transcriptString(record.type);
    const payload = transcriptObject(record.payload) ?? {};
    const itemType = transcriptString(payload.type);
    const events: TranscriptEvent[] = [];
    const issues = [] as TranscriptRecordResult['issues'][number][];

    if (recordType === undefined) {
      issues.push(transcriptRecordIssue(this.harness, context, 'invalid-record', 'Codex record has no type'));
      return { events, issues, recognized: true };
    }
    if (recordType === 'event_msg' && itemType === undefined) {
      issues.push(
        transcriptRecordIssue(
          this.harness,
          context,
          'invalid-record',
          'Codex event message has no item type',
          recordType,
        ),
      );
      return { events, issues, recognized: true };
    }

    if ((recordType === 'event_msg' && itemType === 'thread_settings_applied') || recordType === 'turn_context') {
      const settings =
        recordType === 'turn_context'
          ? payload
          : (transcriptObject(payload.thread_settings) ?? transcriptObject(record.thread_settings) ?? {});
      const model = transcriptString(settings.model);
      const reasoningEffort = transcriptString(settings.reasoning_effort) ?? transcriptString(settings.effort);
      const serviceTier = transcriptString(settings.service_tier);
      if (model === undefined && reasoningEffort === undefined && serviceTier === undefined) {
        issues.push(
          transcriptRecordIssue(
            this.harness,
            context,
            'invalid-record',
            'Codex settings record has no settings',
            recordType,
            itemType,
          ),
        );
      } else {
        events.push({
          ...codexMetadata(record, payload, 'system', context),
          kind: 'settings',
          ...(recordType === 'turn_context' ? {} : { checkpoint: true as const }),
          settings: { model, reasoningEffort, ...(serviceTier === undefined ? {} : { serviceTier }) },
        });
      }
      return { events, issues, recognized: true };
    }

    if (
      recordType === 'event_msg' &&
      (itemType === 'task_started' || itemType === 'task_complete' || itemType === 'turn_aborted')
    ) {
      const state = itemType === 'task_started' ? 'started' : itemType === 'task_complete' ? 'completed' : 'aborted';
      events.push({ ...codexMetadata(record, payload, 'system', context), kind: 'turn', state });
      // A turn that ENDED ON A FAILURE says so on its boundary: `task_complete` carries `error` when the
      // provider refused the turn (`codex_error_info: usage_limit_exceeded` — the login is out of quota),
      // and dropping it would read a turn that never ran a step as one that finished its work.
      if (state === 'aborted' || (state === 'completed' && transcriptObject(payload.error) !== undefined)) {
        const normalized = codexError(payload);
        if (normalized.message !== undefined) {
          events.push({
            ...codexMetadata(record, payload, 'system', context),
            kind: 'error',
            error: { message: normalized.message, code: normalized.code, recoverable: true },
          });
        }
      }
      return { events, issues, recognized: true };
    }

    if (recordType === 'event_msg' && itemType === 'agent_reasoning') {
      const text = transcriptString(payload.text);
      if (text === undefined) {
        issues.push(
          transcriptRecordIssue(
            this.harness,
            context,
            'invalid-record',
            'Codex reasoning record has no text',
            recordType,
            itemType,
          ),
        );
      } else {
        events.push({
          ...codexMetadata(record, payload, 'assistant', context),
          kind: 'reasoning',
          text,
          format: 'reasoning',
        });
      }
      return { events, issues, recognized: true };
    }

    if (recordType === 'event_msg' && itemType === 'token_count') {
      // Rate-limit-only notifications carry no usage record to account for.
      if (payload.info === null || payload.info === undefined) return { events, issues, recognized: true };
      const info = transcriptObject(payload.info) ?? {};
      // A context-window notification has no per-request accounting row.
      if (info.last_token_usage === null || info.last_token_usage === undefined)
        return { events, issues, recognized: true };
      const last = transcriptObject(info.last_token_usage) ?? {};
      const sessionTotalTokens = transcriptNumber(transcriptObject(info.total_token_usage)?.total_tokens);
      // Codex's `input_tokens` INCLUDES the cached tokens. The event states input as the uncached part only (one
      // meaning everywhere, see `TurnUsage`), so the cache is taken out here, where the vendor's meaning is known.
      const grossInputTokens = transcriptNumber(last.input_tokens);
      const outputTokens = transcriptNumber(last.output_tokens);
      const cachedInputTokens = transcriptNumber(last.cached_input_tokens);
      const cacheCreationInputTokens = transcriptNumber(last.cache_write_input_tokens);
      const inputTokens =
        grossInputTokens === undefined
          ? undefined
          : Math.max(0, grossInputTokens - (cachedInputTokens ?? 0) - (cacheCreationInputTokens ?? 0));
      const reasoningTokens = transcriptNumber(last.reasoning_output_tokens);
      const contextWindow = transcriptNumber(info.model_context_window);
      if ([grossInputTokens, outputTokens, cachedInputTokens, reasoningTokens].every(value => value === 0)) {
        return { events, issues, recognized: true };
      }
      const contextParts = [grossInputTokens, outputTokens].filter((value): value is number => value !== undefined);
      const contextTokens =
        contextParts.length > 0 ? contextParts.reduce((total, value) => total + value, 0) : undefined;
      events.push({
        ...codexMetadata(record, payload, 'system', context),
        kind: 'usage',
        cachePolicy: 'read-only',
        usage: {
          inputTokens,
          outputTokens,
          cachedInputTokens,
          cacheCreationInputTokens,
          reasoningTokens,
          contextTokens,
          contextWindow,
          ...(sessionTotalTokens === undefined ? {} : { sessionTotalTokens }),
        },
      });
      return { events, issues, recognized: true };
    }

    if (recordType === 'compacted') {
      const text = transcriptString(payload.message);
      if (text === undefined) {
        issues.push(
          transcriptRecordIssue(
            this.harness,
            context,
            'invalid-record',
            'Codex compaction record has no summary',
            recordType,
          ),
        );
      } else {
        events.push({ ...codexMetadata(record, payload, 'system', context), kind: 'compaction' });
        events.push({ ...codexMetadata(record, payload, 'system', context), kind: 'message', text });
      }
      return { events, issues, recognized: true };
    }

    if (
      (recordType === 'event_msg' && (itemType === 'error' || itemType === 'stream_error')) ||
      recordType === 'error'
    ) {
      const normalized = codexError(recordType === 'error' ? record : payload);
      if (normalized.message === undefined) {
        issues.push(
          transcriptRecordIssue(
            this.harness,
            context,
            'invalid-record',
            'Codex error record has no message',
            recordType,
            itemType,
          ),
        );
      } else {
        events.push({
          ...codexMetadata(record, payload, 'system', context),
          kind: 'error',
          error: { message: normalized.message, code: normalized.code, recoverable: true },
        });
      }
      return { events, issues, recognized: true };
    }

    if (recordType === 'event_msg' && (itemType === 'user_message' || itemType === 'agent_message')) {
      return { events, issues, recognized: true };
    }
    if (recordType !== 'response_item') return { events, issues, recognized: false };
    if (itemType === undefined) {
      issues.push(
        transcriptRecordIssue(this.harness, context, 'invalid-record', 'Codex response item has no type', recordType),
      );
      return { events, issues, recognized: true };
    }

    if (itemType === 'message') {
      const role = codexRole(payload.role);
      if (role === undefined) {
        issues.push(
          transcriptRecordIssue(
            this.harness,
            context,
            'invalid-record',
            'Codex message has an invalid role',
            recordType,
            itemType,
          ),
        );
        return { events, issues, recognized: true };
      }
      const content = Array.isArray(payload.content) ? payload.content : [payload.content];
      for (let blockIndex = 0; blockIndex < content.length; blockIndex += 1) {
        const value = content[blockIndex];
        const metadata = codexMetadata(record, payload, role, context, blockIndex);
        if (typeof value === 'string') {
          events.push({ ...metadata, kind: 'message', text: value });
          continue;
        }
        const block = transcriptObject(value);
        const blockType = transcriptString(block?.type);
        const text = transcriptString(block?.text) ?? transcriptString(block?.output_text);
        if (text !== undefined && isCodexMessageBlock(role, blockType)) {
          events.push({ ...metadata, kind: 'message', text });
          continue;
        }
        if (block !== undefined) {
          const attachment = codexAttachment(block);
          if (attachment !== undefined) {
            events.push({ ...metadata, kind: 'attachment', attachment });
            continue;
          }
        }
        if (isCodexAttachmentType(blockType)) {
          issues.push(
            transcriptRecordIssue(
              this.harness,
              context,
              'invalid-record',
              'Codex attachment block has no usable content',
              recordType,
              itemType,
              blockType,
            ),
          );
          continue;
        }
        issues.push(
          transcriptRecordIssue(
            this.harness,
            context,
            block === undefined ? 'invalid-record' : 'unsupported-record',
            block === undefined ? 'Codex message block is not an object' : 'Codex message block type is not supported',
            recordType,
            itemType,
            blockType,
          ),
        );
      }
      if (events.length === 0 && issues.length === 0) {
        issues.push(
          transcriptRecordIssue(
            this.harness,
            context,
            'invalid-record',
            'Codex message has no content',
            recordType,
            itemType,
          ),
        );
      }
      return { events, issues, recognized: true };
    }

    if (isCodexBookkeeping(itemType, payload)) return { events, issues, recognized: true };

    if (itemType === 'reasoning') {
      if (isSealedReasoning(payload)) return { events, issues, recognized: true };
      const summary = Array.isArray(payload.summary) ? payload.summary : [];
      const content = Array.isArray(payload.content) ? payload.content : [];
      const text = transcriptText([...summary, ...content]);
      if (text === undefined) {
        issues.push(
          transcriptRecordIssue(
            this.harness,
            context,
            'invalid-record',
            'Codex reasoning item has no text',
            recordType,
            itemType,
          ),
        );
      } else {
        events.push({
          ...codexMetadata(record, payload, 'assistant', context),
          kind: 'reasoning',
          text,
          format: 'reasoning',
        });
      }
      return { events, issues, recognized: true };
    }

    if (itemType === 'agent_message') {
      const text = codexAgentMessage(payload.content);
      // Said to or by another agent, never by the person nor as this agent's answer: `developer`, which every reader of either skips.
      if (text !== undefined) {
        events.push({ ...codexMetadata(record, payload, 'developer', context), kind: 'message', text });
        return { events, issues, recognized: true };
      }
    }

    if (isCodexToolCall(itemType)) {
      const id = transcriptString(payload.call_id) ?? transcriptString(payload.id);
      const name = codexToolName(itemType, payload);
      if (id === undefined || id.trim().length === 0 || name === undefined || name.trim().length === 0) {
        issues.push(
          transcriptRecordIssue(
            this.harness,
            context,
            'invalid-record',
            'Codex tool call lacks id or name',
            recordType,
            itemType,
          ),
        );
        return { events, issues, recognized: true };
      }
      const input = codexToolInput(payload);
      if (input.invalidEmbeddedJson) {
        issues.push(
          transcriptRecordIssue(
            this.harness,
            context,
            'invalid-tool-input',
            'Codex tool arguments contain malformed embedded JSON',
            recordType,
            itemType,
          ),
        );
      }
      const questionTool = /^(request_user_input|askuserquestion)$/iu.test(name);
      const normalizedQuestions = questionTool
        ? normalizeTranscriptQuestions(input.value)
        : { questions: [], invalidEntries: 0 };
      if (
        questionTool &&
        !input.invalidEmbeddedJson &&
        (normalizedQuestions.questions.length === 0 || normalizedQuestions.invalidEntries > 0)
      ) {
        issues.push(
          transcriptRecordIssue(
            this.harness,
            context,
            'invalid-tool-input',
            normalizedQuestions.questions.length === 0
              ? 'Codex question tool input has no valid questions'
              : 'Codex question tool input contains malformed questions or options',
            recordType,
            itemType,
          ),
        );
      }
      events.push({
        ...codexMetadata(record, payload, 'assistant', context),
        kind: 'tool-call',
        call: {
          id,
          name,
          input: input.value,
          ...(normalizedQuestions.questions.length > 0 ? { questions: normalizedQuestions.questions } : {}),
        },
      });
      const generatedImage = itemType === 'image_generation_call' ? transcriptString(payload.result) : undefined;
      if (generatedImage !== undefined) {
        if (generatedImage.trim().length > 0) {
          events.push({
            ...codexMetadata(record, payload, 'assistant', context),
            kind: 'attachment',
            attachment: { kind: 'image', data: generatedImage },
          });
        } else {
          issues.push(
            transcriptRecordIssue(
              this.harness,
              context,
              'invalid-record',
              'Codex generated image has no usable content',
              recordType,
              itemType,
            ),
          );
        }
      }
      return { events, issues, recognized: true };
    }

    if (isCodexToolOutput(itemType)) {
      const callId = transcriptString(payload.call_id) ?? transcriptString(payload.id);
      if (callId === undefined || callId.trim().length === 0) {
        issues.push(
          transcriptRecordIssue(
            this.harness,
            context,
            'invalid-record',
            'Codex tool result lacks call id',
            recordType,
            itemType,
          ),
        );
        return { events, issues, recognized: true };
      }
      if (!('output' in payload || 'result' in payload || 'tools' in payload || 'content' in payload)) {
        issues.push(
          transcriptRecordIssue(
            this.harness,
            context,
            'invalid-record',
            'Codex tool result has no content',
            recordType,
            itemType,
          ),
        );
        return { events, issues, recognized: true };
      }
      const content = payload.output ?? payload.result ?? payload.tools ?? payload.content ?? null;
      const text = transcriptText(content);
      events.push({
        ...codexMetadata(record, payload, 'tool', context),
        kind: 'tool-result',
        result: {
          callId,
          content: transcriptJsonValue(content),
          ...(text === undefined ? {} : { text }),
          isError: codexToolFailed(payload),
        },
      });
      return { events, issues, recognized: true };
    }

    issues.push(
      transcriptRecordIssue(
        this.harness,
        context,
        'unsupported-record',
        'Codex response item type is not supported',
        recordType,
        itemType,
      ),
    );
    return { events, issues, recognized: true };
  }
}

/** How much of a rollout's start is read for its header: the header record carries the session's instructions, so it is long. */
export const CODEX_HEADER_BYTES = 32 * 1024;

/**
 * The conversation a Codex rollout holds, named by Codex itself: the `id` of its `session_meta` header record. It
 * is the rollout's own fact, so a renamed or moved file keeps it and a different conversation has another; the path
 * never enters it. `undefined` when the header is not whole in `head` (an unfinished record is no identity).
 */
export function codexConversationId(head: string): string | undefined {
  for (const line of head.split('\n').slice(0, 8)) {
    try {
      const record: unknown = JSON.parse(line);
      const payload = transcriptObject((record as { payload?: unknown } | null)?.payload);
      if ((record as { type?: unknown } | null)?.type === 'session_meta') return transcriptString(payload?.id);
    } catch {
      /* A line that is not a whole record is not identity evidence. */
    }
  }
  return undefined;
}
