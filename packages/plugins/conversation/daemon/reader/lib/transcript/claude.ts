import { isFerretryChannelOrigin, unwrapFerretryChannel } from './channel.ts';
import { parseTranscriptJsonl } from './jsonl.ts';
import { ClaudeObservedInputObserver } from './observed-input.ts';
import type {
  TranscriptAttachment,
  TranscriptEvent,
  TranscriptEventMetadata,
  TranscriptInputObserver,
  TranscriptParseInput,
  TranscriptParseResult,
  TranscriptParser,
  TranscriptRecordContext,
  TranscriptRecordResult,
  TranscriptRole,
  TranscriptUsageEvent,
} from './types.ts';
import {
  normalizeTranscriptQuestions,
  transcriptJsonValue,
  transcriptNullableString,
  transcriptNumber,
  transcriptObject,
  transcriptRecordIssue,
  transcriptString,
} from './value.ts';

function claudeRole(value: unknown): TranscriptRole | undefined {
  return value === 'user' || value === 'assistant' || value === 'developer' || value === 'system' ? value : undefined;
}

function claudeMetadata(
  record: Record<string, unknown>,
  message: Record<string, unknown>,
  role: TranscriptRole,
  blockIndex?: number,
  context: TranscriptRecordContext = {},
): TranscriptEventMetadata {
  return {
    harness: 'claude',
    role,
    source: context.source,
    line: context.line,
    byteOffset: context.byteOffset,
    byteLength: context.byteLength,
    timestamp: transcriptString(record.timestamp),
    sessionId: transcriptString(record.sessionId) ?? context.sessionId,
    recordId: transcriptString(record.uuid),
    parentRecordId: transcriptNullableString(record.parentUuid),
    messageId: transcriptString(message.id),
    stopReason: transcriptString(message.stop_reason),
    blockIndex,
  };
}

function claudeAttachment(block: Record<string, unknown>): TranscriptAttachment | undefined {
  const type = transcriptString(block.type);
  if (type !== 'image' && type !== 'document' && type !== 'file' && type !== 'attachment') return undefined;

  const source = transcriptObject(block.source) ?? {};
  const name = transcriptString(block.name) ?? transcriptString(source.name);
  const mediaType =
    transcriptString(block.media_type) ??
    transcriptString(block.mediaType) ??
    transcriptString(source.media_type) ??
    transcriptString(source.mediaType);
  const uri =
    transcriptString(block.url) ??
    transcriptString(block.uri) ??
    transcriptString(block.file_id) ??
    transcriptString(source.url) ??
    transcriptString(source.uri);
  const data = transcriptString(block.data) ?? transcriptString(source.data);

  if (type === 'image') return uri?.trim() || data?.trim() ? { kind: 'image', name, mediaType, uri, data } : undefined;
  if (type === 'document') {
    const text = transcriptString(block.text) ?? transcriptString(source.text);
    if (!uri?.trim() && !data?.trim() && !text?.trim()) return undefined;
    return {
      kind: 'document',
      name,
      mediaType,
      uri,
      data,
      text,
    };
  }
  return uri?.trim() || data?.trim() ? { kind: 'file', name, mediaType, uri, data } : undefined;
}

/**
 * Whether Claude Code wrote this user record itself rather than taking it from the person.
 *
 * Claude states it on the record: `origin.kind` names who produced a prompt (`human` for the person;
 * `task-notification`, `peer`, `coordinator` for the harness's own events), and `isMeta` marks a record
 * its own UI never shows as a message (an image's size line, a skill's body, a scheduled prompt). A
 * compaction's summary (`isCompactSummary`, "This session is being continued…") and a record shown only
 * in the transcript view (`isVisibleInTranscriptOnly`) are the harness's too. A record carrying none of
 * these is the person's, which keeps every older transcript reading as it did.
 */
function harnessWritten(record: Record<string, unknown>): boolean {
  if (record.isMeta === true || record.isCompactSummary === true || record.isVisibleInTranscriptOnly === true) {
    return true;
  }
  const kind = transcriptString(transcriptObject(record.origin)?.kind);
  return kind !== undefined && kind !== '' && kind !== 'human';
}

/**
 * Whether Claude Code wrote this ASSISTANT record itself instead of taking it from the model.
 *
 * It names such a record's model `<synthetic>`: the "No response requested." it answers a background
 * notification with, an API error, a usage-limit notice. No request was made and no model spoke, so
 * the record is the harness's, exactly as a harness-written user record is.
 */
function synthetic(message: Record<string, unknown>): boolean {
  return message.model === '<synthetic>';
}

/**
 * The reasons on Claude Code's own error record (`isApiErrorMessage`, `error`) that turn a request away at the door: no model ran.
 * Every other one can come in the middle of an answer (`server_error`) or says nothing about it: never taken for free.
 */
const AT_THE_DOOR: ReadonlySet<unknown> = new Set(['authentication_failed', 'billing_error', 'rate_limit']);

/** A channel message's own words when it came through Ferretry's channel; any other text as it is. */
function unwrapped(text: string | undefined, channelled: boolean): string | undefined {
  return channelled && text !== undefined ? (unwrapFerretryChannel(text) ?? text) : text;
}

function isClaudeAttachmentType(type: string): boolean {
  return type === 'image' || type === 'document' || type === 'file' || type === 'attachment';
}

function claudeToolResultText(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return undefined;
  const parts = value.flatMap(item => {
    const block = transcriptObject(item);
    return block?.type === 'text' && typeof block.text === 'string' ? [block.text] : [];
  });
  return parts.length > 0 ? parts.join('\n') : undefined;
}

function claudeErrorMessage(value: unknown): { message?: string; code?: string } {
  if (typeof value === 'string') return { message: value };
  const error = transcriptObject(value);
  return {
    message: transcriptString(error?.message) ?? transcriptString(error?.error),
    code: transcriptString(error?.code) ?? transcriptString(error?.type),
  };
}

function claudeUsage(
  record: Record<string, unknown>,
  message: Record<string, unknown>,
  context: TranscriptRecordContext = {},
): TranscriptUsageEvent | undefined {
  const usage = transcriptObject(message.usage);
  if (usage === undefined) return undefined;

  const inputTokens = transcriptNumber(usage.input_tokens);
  const outputTokens = transcriptNumber(usage.output_tokens);
  const cachedInputTokens = transcriptNumber(usage.cache_read_input_tokens);
  const cacheCreationInputTokens = transcriptNumber(usage.cache_creation_input_tokens);
  // Anthropic prices a 5-minute and a 1-hour cache write differently, and reports the split in a
  // nested `cache_creation` object beside the total. It is read HERE, at the only place that sees
  // the harness record, because nothing downstream can recover a split from a total.
  const cacheCreation = transcriptObject(usage.cache_creation);
  const cacheWrite5mInputTokens = transcriptNumber(cacheCreation?.ephemeral_5m_input_tokens);
  const cacheWrite1hInputTokens = transcriptNumber(cacheCreation?.ephemeral_1h_input_tokens);
  const tokenValues = [inputTokens, outputTokens, cachedInputTokens, cacheCreationInputTokens].filter(
    (value): value is number => value !== undefined,
  );
  if (tokenValues.length === 4 && tokenValues.every(value => value === 0)) {
    return undefined;
  }

  const contextParts = [inputTokens, cachedInputTokens, cacheCreationInputTokens].filter(
    (value): value is number => value !== undefined,
  );
  const contextTokens = contextParts.length > 0 ? contextParts.reduce((total, value) => total + value, 0) : undefined;
  return {
    ...claudeMetadata(record, message, 'system', undefined, context),
    kind: 'usage',
    cachePolicy: 'write-ttl',
    usage: {
      inputTokens,
      outputTokens,
      cachedInputTokens,
      cacheCreationInputTokens,
      cacheWrite5mInputTokens,
      cacheWrite1hInputTokens,
      contextTokens,
      model: transcriptString(message.model),
    },
  };
}

export interface ClaudeParserOptions {
  /**
   * Read the end of a background command that Claude Code queues as an attachment while it is busy (`commandMode:
   * 'task-notification'`) as a message of its own. Only the timeline asks for it: the chat never shows these.
   */
  readonly endReports?: boolean;
}

/** Pure Claude Code JSONL parser implementing the shared transcript contract. */
export class ClaudeTranscriptParser implements TranscriptParser {
  readonly harness = 'claude' as const;

  constructor(private readonly options: ClaudeParserOptions = {}) {}

  /**
   * Claude Code's own copy of what a tool returned (a file's whole text, an edit's structured patch of
   * tens of thousands of lines). Every event is made from `message`, which carries the same result.
   */
  readonly ignoredRecordKeys = ['toolUseResult'] as const;

  parse(
    input: TranscriptParseInput,
    observer: TranscriptInputObserver = this.createInputObserver(),
  ): TranscriptParseResult {
    return parseTranscriptJsonl(this, input, observer);
  }

  createInputObserver(): TranscriptInputObserver {
    return new ClaudeObservedInputObserver();
  }

  parseRecord(value: unknown, context: TranscriptRecordContext = {}): TranscriptRecordResult {
    const record = transcriptObject(value);
    if (record === undefined) {
      return {
        events: [],
        issues: [transcriptRecordIssue(this.harness, context, 'invalid-record', 'Claude record must be an object')],
        recognized: true,
      };
    }

    const recordType = transcriptString(record.type);
    const message = transcriptObject(record.message) ?? {};
    const metadata = (role: TranscriptRole, blockIndex?: number): TranscriptEventMetadata =>
      claudeMetadata(record, message, role, blockIndex, context);
    const events: TranscriptEvent[] = [];
    const issues = [] as TranscriptRecordResult['issues'][number][];

    if (recordType === undefined && claudeRole(message.role) === undefined) {
      issues.push(
        transcriptRecordIssue(this.harness, context, 'invalid-record', 'Claude record has no valid type or role'),
      );
      return { events, issues, recognized: true };
    }

    // A SNAPSHOT OF THE NEXT REQUEST, NOT SOMETHING THAT HAPPENED (&B157). Claude Code (seen on 2.1.317) writes each
    // message it sends the model again as `api-request-blob`: an earlier tool call, a result, the owner's words, its own
    // system reminders — untimed, after the records they copy. Read as conversation they drew every `fy send` twice
    // (the copy with no time, and stealing the call's result so both said "Sending…") and leaked the reminders as
    // messages. Every block in one is either a copy of a real record or request scaffolding, so it says nothing.
    if (recordType === 'api-request-blob') return { events, issues, recognized: true };

    if (recordType === 'attachment') {
      const attachment = transcriptObject(record.attachment);
      const origin = transcriptObject(attachment?.origin);
      // A message through Ferretry's own channel is a person's words in all but the wrapper (see channel.ts): it draws as
      // the typed message it carries.
      const channelled = isFerretryChannelOrigin(origin);
      if (
        this.options.endReports === true &&
        attachment?.type === 'queued_command' &&
        attachment.commandMode === 'task-notification' &&
        typeof attachment.prompt === 'string'
      ) {
        events.push({
          ...metadata('user'),
          kind: 'message',
          text: attachment.prompt,
          inputSource: 'native-queue',
        });
        return { events, issues, recognized: true };
      }
      if (
        attachment?.type === 'queued_command' &&
        attachment.commandMode === 'prompt' &&
        (origin?.kind === 'human' || channelled)
      ) {
        // A prompt queued while Claude was busy is a string, or (seen on 2.1.281) content blocks: its text, and a
        // pasted image among them. This record is its only place in the chat once the request snapshots that
        // repeat it are dropped (&B157), so both shapes draw: the words as one message, each picture after them.
        const prompt = attachment.prompt;
        const parts = Array.isArray(prompt) ? prompt : [prompt];
        const words = parts
          .map((part, blockIndex) => ({
            blockIndex,
            text: unwrapped(
              typeof part === 'string'
                ? part
                : transcriptObject(part)?.type === 'text'
                  ? transcriptString(transcriptObject(part)?.text)
                  : undefined,
              channelled,
            ),
          }))
          .filter((part): part is { blockIndex: number; text: string } => (part.text?.trim().length ?? 0) > 0);
        // The words sit at their first block, so a picture pasted BEFORE them keeps a point of its own.
        const at = Array.isArray(prompt) ? words[0]?.blockIndex : undefined;
        if (words.length > 0)
          events.push({
            ...metadata('user', at),
            kind: 'message',
            text: words.map(part => part.text).join('\n'),
            inputSource: 'native-queue',
          });
        parts.forEach((part, blockIndex) => {
          const block = transcriptObject(part);
          const file = block === undefined ? undefined : claudeAttachment(block);
          if (file !== undefined)
            events.push({ ...metadata('user', blockIndex), kind: 'attachment', attachment: file });
        });
      }
      return { events, issues, recognized: true };
    }

    if (recordType === 'system' && record.subtype === 'bridge_status') {
      const url = transcriptString(record.url);
      if (url !== undefined && /^https:\/\/claude\.ai\/code\//u.test(url)) {
        events.push({
          ...metadata('system'),
          kind: 'attachment',
          attachment: { kind: 'remote-control', url },
        });
      }
      return { events, issues, recognized: true };
    }

    if (recordType === 'system' && record.subtype === 'compact_boundary') {
      const meta = transcriptObject(record.compactMetadata);
      const trigger = meta?.trigger === 'manual' || meta?.trigger === 'auto' ? meta.trigger : undefined;
      events.push({
        ...metadata('system'),
        kind: 'compaction',
        trigger,
        tokensBefore: transcriptNumber(meta?.preTokens),
        tokensAfter: transcriptNumber(meta?.postTokens),
      });
      return { events, issues, recognized: true };
    }

    if (recordType === 'system' && (record.subtype === 'error' || record.subtype === 'api_error')) {
      const normalized = claudeErrorMessage(record.error ?? record.message ?? record.content);
      if (normalized.message === undefined) {
        issues.push(
          transcriptRecordIssue(
            this.harness,
            context,
            'invalid-record',
            'Claude error record has no message',
            recordType,
          ),
        );
      } else {
        events.push({
          ...metadata('system'),
          kind: 'error',
          error: { message: normalized.message, code: normalized.code, recoverable: true },
        });
      }
      return { events, issues, recognized: true };
    }

    const role = claudeRole(message.role) ?? claudeRole(recordType);
    if (role === undefined) return { events, issues, recognized: false };

    const content = message.content ?? record.content;
    const blocks = Array.isArray(content) ? content : content === undefined ? [] : [content];
    // Ferretry's own channel: written by the harness (`isMeta`) but carrying another ferret's or the daemon's words, which
    // are a message in the chat like a typed one, not the harness's own record.
    const channelled = role === 'user' && isFerretryChannelOrigin(record.origin);
    const ownAnswer = role === 'assistant' && synthetic(message);
    const harnessSource =
      (role === 'user' && !channelled && harnessWritten(record)) || ownAnswer
        ? ({ inputSource: 'harness' } as const)
        : {};
    const refused =
      ownAnswer && record.isApiErrorMessage === true && AT_THE_DOOR.has(record.error)
        ? ({ turnedAway: true } as const)
        : {};
    // Claude marks a compaction's summary on the raw record. Every block it splits into carries the marker, so
    // the turn reader never has to guess the summary from where it sits (&B188).
    const source =
      role === 'user' && record.isCompactSummary === true
        ? { ...harnessSource, compactSummary: true as const }
        : harnessSource;
    for (let blockIndex = 0; blockIndex < blocks.length; blockIndex += 1) {
      const value = blocks[blockIndex];
      const blockMetadata = metadata(role, blockIndex);
      if (typeof value === 'string') {
        events.push({
          ...blockMetadata,
          ...source,
          ...refused,
          kind: 'message',
          text: unwrapped(value, channelled) ?? value,
        });
        continue;
      }

      const block = transcriptObject(value);
      const blockType = transcriptString(block?.type);
      if (block === undefined || blockType === undefined) {
        issues.push(
          transcriptRecordIssue(
            this.harness,
            context,
            'invalid-record',
            'Claude content block is not typed',
            recordType,
          ),
        );
        continue;
      }

      if (blockType === 'text' && typeof block.text === 'string') {
        events.push({
          ...blockMetadata,
          ...source,
          ...refused,
          kind: 'message',
          text: unwrapped(block.text, channelled) ?? block.text,
        });
        continue;
      }
      if (blockType === 'thinking' && role === 'assistant' && typeof block.thinking === 'string') {
        events.push({ ...blockMetadata, kind: 'reasoning', text: block.thinking, format: 'thinking' });
        continue;
      }
      if (blockType === 'tool_use' && role === 'assistant') {
        const id = transcriptString(block.id);
        const name = transcriptString(block.name);
        if (id === undefined || id.trim().length === 0 || name === undefined || name.trim().length === 0) {
          issues.push(
            transcriptRecordIssue(
              this.harness,
              context,
              'invalid-record',
              'Claude tool call lacks id or name',
              recordType,
              undefined,
              blockType,
            ),
          );
          continue;
        }
        const normalizedQuestions =
          name === 'AskUserQuestion' ? normalizeTranscriptQuestions(block.input) : { questions: [], invalidEntries: 0 };
        if (
          name === 'AskUserQuestion' &&
          (normalizedQuestions.questions.length === 0 || normalizedQuestions.invalidEntries > 0)
        ) {
          issues.push(
            transcriptRecordIssue(
              this.harness,
              context,
              'invalid-tool-input',
              normalizedQuestions.questions.length === 0
                ? 'Claude question tool input has no valid questions'
                : 'Claude question tool input contains malformed questions or options',
              recordType,
              undefined,
              blockType,
            ),
          );
        }
        events.push({
          ...blockMetadata,
          kind: 'tool-call',
          call: {
            id,
            name,
            input: transcriptJsonValue(block.input),
            ...(normalizedQuestions.questions.length > 0 ? { questions: normalizedQuestions.questions } : {}),
          },
        });
        continue;
      }
      if (blockType === 'tool_result') {
        const callId = transcriptString(block.tool_use_id);
        if (callId === undefined || callId.trim().length === 0) {
          issues.push(
            transcriptRecordIssue(
              this.harness,
              context,
              'invalid-record',
              'Claude tool result lacks call id',
              recordType,
              undefined,
              blockType,
            ),
          );
          continue;
        }
        const text = claudeToolResultText(block.content);
        events.push({
          ...metadata('tool', blockIndex),
          kind: 'tool-result',
          result: {
            callId,
            content: transcriptJsonValue(block.content),
            ...(text === undefined ? {} : { text }),
            isError: block.is_error === true || block.isError === true,
          },
        });
        continue;
      }

      const attachment = claudeAttachment(block);
      if (attachment !== undefined) {
        events.push({ ...blockMetadata, kind: 'attachment', attachment });
        continue;
      }
      if (isClaudeAttachmentType(blockType)) {
        issues.push(
          transcriptRecordIssue(
            this.harness,
            context,
            'invalid-record',
            'Claude attachment block has no usable content',
            recordType,
            undefined,
            blockType,
          ),
        );
        continue;
      }
      if (blockType === 'error') {
        const normalized = claudeErrorMessage(block);
        if (normalized.message !== undefined) {
          events.push({
            ...metadata('system', blockIndex),
            kind: 'error',
            error: { message: normalized.message, code: normalized.code, recoverable: true },
          });
        } else {
          issues.push(
            transcriptRecordIssue(
              this.harness,
              context,
              'invalid-record',
              'Claude error block has no message',
              recordType,
              undefined,
              blockType,
            ),
          );
        }
        continue;
      }

      issues.push(
        transcriptRecordIssue(
          this.harness,
          context,
          'unsupported-record',
          'Claude content block type is not supported',
          recordType,
          undefined,
          blockType,
        ),
      );
    }

    if (role === 'assistant' && message.stop_reason === 'end_turn') {
      events.push({ ...metadata('system'), kind: 'turn', state: 'completed' });
    }
    if (role === 'assistant') {
      const usage = claudeUsage(record, message, context);
      if (usage !== undefined) events.push(usage);
    }

    return { events, issues, recognized: true };
  }
}
