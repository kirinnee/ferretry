import type { HarnessTailRecord, TranscriptEntry, TurnUsage } from '@ferretry/core-ferrets/contract';
import type { Instant } from '@ferretry/std';

/**
 * READING CLAUDE CODE'S OWN RECORD OF A CONVERSATION (the transcript): one JSON object per line under
 * `<home>/projects/<folder>/<conversation>.jsonl`. Only the shapes a reader needs: who spoke, what they said,
 * and what each assistant turn spent. A line that is not one of those is skipped, never an error, because the
 * harness writes many other record kinds.
 */

type Json = Record<string, unknown>;

const asObject = (value: unknown): Json | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : undefined;

const asInstant = (value: unknown): Instant | undefined =>
  typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? (value as Instant) : undefined;

/** The visible text of a message's content: a string, or the text blocks of a list. */
/** The MCP server name Ferretry's own channel is registered under (Runtimes' fixed layer: `FERRETRY_MCP_SERVER`). */
const FERRETRY_CHANNEL_SERVER = 'ferretry';

/**
 * A message pushed through Ferretry's own MCP channel is recorded inside `<channel source="ferretry" …>\nTEXT\n</channel>`,
 * where TEXT is exactly what would have been typed. The words inside are what the conversation and the send tracker are
 * shown, with the `send_id` the tag names (the send they belong to); another server's wrapper, or text that is no wrapper,
 * is nothing here and stays as it is. The FIRST `source` names the server (Claude writes its own before the meta's).
 */
function channelMessage(text: string): { readonly text: string; readonly sendId?: string } | undefined {
  const found = /^\s*<channel((?:\s+[^\s=>]+="[^"]*")*)\s*>\n?([\s\S]*?)\n?<\/channel>\s*$/u.exec(text);
  if (found === null) return undefined;
  // Attribute by attribute, so a value that merely contains `send_id="` is not the attribute.
  const attributes = [...(found[1] ?? '').matchAll(/([^\s=>]+)="([^"]*)"/gu)];
  const attribute = (name: string): string | undefined => attributes.find(one => one[1] === name)?.[2];
  if (attribute('source') !== FERRETRY_CHANNEL_SERVER) return undefined;
  const sendId = attribute('send_id');
  return { text: found[2] ?? '', ...(sendId === undefined || sendId === '' ? {} : { sendId }) };
}

/**
 * The channel send an entry is, in its `data`: the `send_id` of the wrapper that was taken off. Conversation's send tracker
 * proves a channel send ONLY by an input that carries its own id, so identical messages never share a receipt; `data` is
 * read for nothing else on a message entry (a tool entry's `data` is its content, and a channel record is never one).
 */
const channelData = (sendId: string | undefined): { readonly channelSendId?: string } =>
  sendId === undefined ? {} : { channelSendId: sendId };

/** Whether a record's `origin` says it came through Ferretry's channel. */
const fromFerretryChannel = (origin: unknown): boolean => {
  const { kind, server } = asObject(origin) ?? {};
  return kind === 'channel' && server === FERRETRY_CHANNEL_SERVER;
};

function textOf(content: unknown): string | undefined {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return undefined;
  const parts = content.flatMap(block => {
    const object = asObject(block);
    return object?.type === 'text' && typeof object.text === 'string' ? [object.text] : [];
  });
  return parts.length === 0 ? undefined : parts.join('\n');
}

/**
 * What `data` says of an entry that is NOT a message but the harness's own record of an input it held or drained
 * (#45, the send tracker's proof; no contract change: `TranscriptEntry.data` carries it). Conversation reads these two
 * words and the entry's masked `text` and `at`, and shows such an entry as no message at all.
 *  - `queue-operation`: Claude's record of its input queue (`operation` `enqueue` while it HOLDS a prompt typed mid-turn,
 *    `dequeue`/`remove` when it lets go of one);
 *  - `queued-prompt`: the record Claude writes when it DRAINS a held prompt into the conversation (`originatedAt`: when
 *    the person typed it).
 */
const QUEUE_OPERATION_PROOF = 'queue-operation';
const QUEUED_PROMPT_PROOF = 'queued-prompt';

/**
 * The tool calls and tool results a message record carries, by their ids (`tool_use.id`, `tool_result.tool_use_id`), as
 * `TranscriptEntry.tools`. A reader that must know whether ONE call was made or answered (the question watch) matches
 * these exactly: the ids are not in the entry's text, which holds only what a person would read. Kept out of `data`, which
 * Conversation shows as a tool entry's content. Absent when the record carries no such block.
 */
function toolIdentity(blocks: readonly (Json | undefined)[]): NonNullable<TranscriptEntry['tools']> {
  const ids = (type: string, field: string): string[] =>
    blocks.flatMap(block => (block?.type === type && typeof block[field] === 'string' ? [block[field] as string] : []));
  const calls = ids('tool_use', 'id');
  const results = ids('tool_result', 'tool_use_id');
  return {
    ...(calls.length === 0 ? {} : { calls }),
    ...(results.length === 0 ? {} : { results }),
  };
}

const QUEUE_OPERATIONS: ReadonlySet<string> = new Set(['enqueue', 'dequeue', 'remove']);

/** The input-proof entry a line is, or `undefined` (a prompt typed mid-turn, held or drained by Claude's own queue). */
function proofEntry(record: Json, offset: number): TranscriptEntry | undefined {
  const at = asInstant(record.timestamp);
  if (record.type === 'queue-operation') {
    const operation = typeof record.operation === 'string' ? record.operation : undefined;
    const content = typeof record.content === 'string' ? record.content : undefined;
    if (at === undefined || operation === undefined || !QUEUE_OPERATIONS.has(operation) || content === undefined)
      return undefined;
    const channelled = channelMessage(content);
    return {
      id: `${QUEUE_OPERATION_PROOF}:${offset}`,
      at,
      role: 'system',
      text: channelled?.text ?? content,
      data: { proof: QUEUE_OPERATION_PROOF, operation, ...channelData(channelled?.sendId) },
    };
  }
  if (record.type !== 'attachment') return undefined;
  const attachment = asObject(record.attachment);
  if (attachment?.type !== 'queued_command' || attachment.commandMode !== 'prompt') return undefined;
  const channelled = fromFerretryChannel(attachment.origin);
  if (asObject(attachment.origin)?.kind !== 'human' && !channelled) return undefined;
  const prompt = textOf(attachment.prompt);
  const wrapped = channelled && prompt !== undefined ? channelMessage(prompt) : undefined;
  const text = wrapped?.text ?? prompt;
  const originatedAt = asInstant(attachment.timestamp) ?? asInstant(record.timestamp);
  const drained = at ?? originatedAt;
  if (text === undefined || text.trim() === '' || drained === undefined) return undefined;
  return {
    id: typeof record.uuid === 'string' ? record.uuid : `${QUEUED_PROMPT_PROOF}:${offset}`,
    at: drained,
    role: 'system',
    text,
    data: {
      proof: QUEUED_PROMPT_PROOF,
      ...(originatedAt === undefined ? {} : { originatedAt }),
      ...channelData(wrapped?.sendId),
    },
  };
}

/**
 * One transcript line as an entry, or `undefined` when it is not a conversation record. `offset` is the byte offset at which
 * the line begins in the FILE: it names an input-proof record, which carries no id of its own (an append-only file keeps it,
 * and every window that reads the line gives it the same one).
 */
export function parseEntry(line: string, offset = 0): TranscriptEntry | undefined {
  let record: Json | undefined;
  try {
    record = asObject(JSON.parse(line));
  } catch {
    return undefined;
  }
  if (record === undefined) return undefined;
  const proof = proofEntry(record, offset);
  if (proof !== undefined) return proof;
  const role = record.type === 'user' || record.type === 'assistant' ? record.type : undefined;
  const id = typeof record.uuid === 'string' ? record.uuid : undefined;
  const at = asInstant(record.timestamp);
  if (role === undefined || id === undefined || at === undefined) return undefined;
  const message = asObject(record.message);
  const content = message?.content;
  const blocks = Array.isArray(content) ? content.map(asObject) : [];
  const tool = blocks.some(block => block?.type === 'tool_use' || block?.type === 'tool_result');
  const written = textOf(content);
  const wrapped = written !== undefined && fromFerretryChannel(record.origin) ? channelMessage(written) : undefined;
  const text = wrapped?.text ?? written;
  const identity = toolIdentity(blocks);
  return {
    id,
    at,
    role: tool && text === undefined ? 'tool' : role,
    ...(text === undefined ? {} : { text }),
    ...(wrapped?.sendId === undefined ? {} : { data: channelData(wrapped.sendId) }),
    // Claude Code's own words in a reply's place (an API error, a limit): no model answered.
    ...(role === 'assistant' && message?.model === NO_MODEL ? { data: { synthetic: true } } : {}),
    ...(Object.keys(identity).length === 0 ? {} : { tools: identity }),
  };
}

/**
 * Every entry in the BYTES of a transcript, or of a window cut from it, in order. `startByte` is the window's place in the
 * FILE (0 for the whole file). A record that carries no id of its own (a queue record, a drained prompt) is named by the
 * byte offset at which its line begins IN THE FILE: an append-only file never moves it, so a whole read, a read of the
 * newest window and a read after the file has grown all name the same record the same way, and the evidence that has
 * claimed it (one delivered input confirms at most one send) keeps recognising it when the file first outgrows the
 * window. The offset is counted on the raw bytes, never on decoded text (an invalid byte decodes to a longer character
 * and would shift every later line by a window-dependent amount).
 */
export function parseEntries(bytes: Uint8Array, startByte = 0): readonly TranscriptEntry[] {
  const decoder = new TextDecoder();
  const entries: TranscriptEntry[] = [];
  let begin = 0;
  while (begin <= bytes.length) {
    const newline = bytes.indexOf(0x0a, begin);
    const finish = newline < 0 ? bytes.length : newline;
    const line = decoder.decode(bytes.subarray(begin, finish));
    if (line.trim() !== '') {
      const entry = parseEntry(line, startByte + begin);
      if (entry !== undefined) entries.push(entry);
    }
    if (newline < 0) break;
    begin = newline + 1;
  }
  return entries;
}

/** The model Claude Code writes on a record of its own (an API error, a limit notice): no model spoke it. */
const NO_MODEL = '<synthetic>';

/**
 * What each assistant turn spent, from the usage record Claude writes on it. A record Claude Code wrote itself with 0 tokens
 * names no model: read as a second model, it would leave the whole ferret without a price. One that states tokens keeps
 * the name as written, so those tokens are never charged at another model's rate.
 */
export function parseUsage(text: string): readonly TurnUsage[] {
  const turns: TurnUsage[] = [];
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    let record: Json | undefined;
    try {
      record = asObject(JSON.parse(line));
    } catch {
      continue;
    }
    if (record?.type !== 'assistant') continue;
    const at = asInstant(record.timestamp);
    const message = asObject(record.message);
    const usage = asObject(message?.usage);
    if (at === undefined || usage === undefined) continue;
    const num = (value: unknown): number | undefined => (typeof value === 'number' && value >= 0 ? value : undefined);
    const input = num(usage.input_tokens);
    const output = num(usage.output_tokens);
    if (input === undefined || output === undefined) continue;
    const cacheRead = num(usage.cache_read_input_tokens);
    const cacheWrite = num(usage.cache_creation_input_tokens);
    const spent = input + output + (cacheRead ?? 0) + (cacheWrite ?? 0) > 0;
    const model = message?.model === NO_MODEL && !spent ? undefined : message?.model;
    turns.push({
      turn: turns.length + 1,
      at,
      ...(typeof model === 'string' ? { model } : {}),
      inputTokens: input,
      outputTokens: output,
      ...(cacheRead === undefined ? {} : { cacheReadTokens: cacheRead }),
      ...(cacheWrite === undefined ? {} : { cacheWriteTokens: cacheWrite }),
    });
  }
  return turns;
}

const TAIL_USER_ROLES = new Set(['user', 'assistant']);

/**
 * Whether a record is the harness's own writing, not a person's: a meta record, a side chain, a record only the transcript
 * view shows, or one with an origin other than a human's. Ferretry's own channel is written as a meta record but carries a
 * ferret's or the daemon's words: a message, like a typed one.
 */
function writtenByHarness(record: Json): boolean {
  const origin = asObject(record.origin)?.kind;
  return (
    !fromFerretryChannel(record.origin) &&
    (record.isMeta === true ||
      record.isSidechain === true ||
      record.isVisibleInTranscriptOnly === true ||
      (typeof origin === 'string' && origin !== '' && origin !== 'human'))
  );
}

/** What Claude Code answers a command that set a level, in its own words; a wrong word, a mode and a skill are answered in others. */
const EFFORT_SET = /^<local-command-stdout>(?:Set effort level to|Effort level set to) ([a-z]+)\b/u;

/**
 * The level `/effort` set in this pane, typed or taken from its list, or nothing. Only from the line Claude Code writes itself for a
 * command it ran (`rowSource: "local"`): a message with the same words carries another mark. An answer's own `effort` proves nothing:
 * a skill or a command that names a level writes it there for its one turn (measured on 2.1.353).
 */
function effortSet(record: Json, content: unknown): string | undefined {
  if (record.rowSource !== 'local' || record.isSidechain === true || typeof content !== 'string') return undefined;
  return EFFORT_SET.exec(content)?.[1];
}

/**
 * The entries of a transcript window that a reply draft counts a turn and its replies by (`docs/reply-streaming.md`): every
 * entry, but a user record the harness wrote (the summary after a compaction, a meta record, a side chain) is left out, so
 * it never starts a turn. The same rule {@link parseTail} reads user records by.
 */
export function parseReplyEntries(bytes: Uint8Array): readonly TranscriptEntry[] {
  const entries: TranscriptEntry[] = [];
  for (const line of new TextDecoder().decode(bytes).split('\n')) {
    if (line.trim() === '') continue;
    let record: Json | undefined;
    try {
      record = asObject(JSON.parse(line));
    } catch {
      continue;
    }
    if (record === undefined) continue;
    if (record.type === 'user' && (record.isCompactSummary === true || writtenByHarness(record))) continue;
    const entry = parseEntry(line);
    if (entry !== undefined) entries.push(entry);
  }
  return entries;
}

/** An error code is a short identifier (`overloaded_error`, `429`); anything else is text and is not carried. */
const ERROR_CODE = /^[\w.:-]{1,64}$/u;

/** The code of a Claude error record's `error` value (`code`, else `type`), when it is a bare identifier. */
function errorCode(value: unknown): string | undefined {
  const error = asObject(value);
  const raw = error?.code ?? error?.type;
  const code = typeof raw === 'number' ? String(raw) : raw;
  return typeof code === 'string' && ERROR_CODE.test(code) ? code : undefined;
}

/**
 * The windows Claude Code 2.1.353 names in `rateLimitType` (read in the program: `five_hour`, `seven_day`,
 * `seven_day_opus`, `seven_day_sonnet`, `overage`, and it says new values may appear): used for our sentence only. WHICH
 * KIND of limit it is, is the harness's own `limit_kind`: `model` limits ONE model while the login still works with another,
 * `session` and `weekly` are the whole login's (seen on real lines); any other value, a new one included, is the login's too.
 */
const WINDOW_WORDS: Readonly<Record<string, string>> = {
  five_hour: 'its 5-hour usage limit',
  seven_day: 'its weekly usage limit',
  seven_day_opus: 'its weekly Opus limit',
  seven_day_sonnet: 'its weekly Sonnet limit',
};

/** The second line of a limit's notice that carries the instant the limit ends (epoch milliseconds). */
const RESET_LINE = 'until-ms: ';

/**
 * What Claude Code 2.1.353 writes when the subscription is at a limit: a SYNTHETIC assistant record (model `<synthetic>`)
 * with the top-level field `apiError: "usage_limit_reached"`. Only that field counts, never the words of the message (a
 * model can write any words) and never `error: "rate_limit"`, which a plain 429 of an API key carries too. The code says the
 * limit is the whole login's (`usage_limit_reached`) or one model's (`usage_limit_model`); the sentence is ours, from the
 * window's name, so the tail still carries no text the harness wrote.
 *
 * The kind is the harness's own `limit_kind` WHEN IT IS THERE. Claude Code 2.1.337 (the copy Ferretry downloads itself) has
 * no `limit_kind` at all (read in the program, no real record seen): the kind then stands in the window,
 * `rateLimitType` `seven_day_opus` or `seven_day_sonnet` being one model's, every other window and none given the login's.
 * Declared GAP: a limit answered as `error: "rate_limit"` WITHOUT `apiError` is not read at all.
 */
function loginLimitOf(
  record: Json,
  message: Json | undefined,
): { readonly code: string; readonly notice: string } | undefined {
  if (message?.model !== NO_MODEL || record.apiError !== 'usage_limit_reached') return undefined;
  const params = asObject(record.apiErrorParams);
  const info = asObject(params?.rate_limit_info);
  const window = typeof info?.rateLimitType === 'string' ? info.rateLimitType : '';
  const kind = params?.limit_kind;
  const oneModel =
    typeof kind === 'string' ? kind === 'model' : window === 'seven_day_opus' || window === 'seven_day_sonnet';
  // The record's own `resetsAt` (seconds) is the only time the tail may carry: as a number on a second line of OUR notice,
  // never as the harness's words. A reader of the first line (the sentence) sees no change.
  const resetsAt =
    typeof info?.resetsAt === 'number' && Number.isFinite(info.resetsAt) && info.resetsAt > 0
      ? info.resetsAt
      : undefined;
  return {
    code: oneModel ? 'usage_limit_model' : 'usage_limit_reached',
    notice: `The login hit ${WINDOW_WORDS[window] ?? 'its usage limit'}${resetsAt === undefined ? '' : `\n${RESET_LINE}${Math.round(resetsAt * 1000)}`}`,
  };
}

/**
 * The records of a window cut from the end of a file, with the turn marked as at work when the window cannot say where
 * the turn stands. A cut window drops its first line (the end of a record whose start is outside it), and what that cut
 * record was is unknown: a pasted image, a big tool result, a final message. So unless a message, a piece of work or a
 * turn boundary is read whole in the window, the turn is at work (never "no records": one idle-looking frame then
 * cannot end it). Records that say nothing of the turn (usage, a compaction, an error, a developer or system note) or
 * an unfinished last line after the cut one change nothing: only a record that says where the turn stands decides, and
 * that is the set the turn fold itself reads (it skips developer and system notes). Pure.
 */
export function markCutWindow(records: readonly HarnessTailRecord[], partial: boolean): readonly HarnessTailRecord[] {
  if (!partial) return records;
  if (records.some(decidesTurn)) return records;
  return [...records, { kind: 'work' }];
}

/** A record the turn fold reads for where the turn stands: not a developer or system note, which it skips. */
function decidesTurn(record: HarnessTailRecord): boolean {
  if (record.kind === 'message') return record.role === 'user' || record.role === 'assistant';
  return record.kind === 'work' || record.kind === 'turn';
}

/**
 * The records the turn watch and the live readout read from a transcript's END, without their text (`HarnessTailRecord`):
 * who spoke or worked and when, what each model call spent, where a turn ended and where the context was compacted.
 * `partial` says the text begins mid-record (a window cut from the end of a file), so its first line is not read.
 * A line that is not one of those is skipped, never an error.
 */
export function parseTail(text: string, partial: boolean): readonly HarnessTailRecord[] {
  const lines = text.split('\n');
  if (partial) lines.shift();
  const records: HarnessTailRecord[] = [];
  for (const line of lines) {
    if (line.trim() === '') continue;
    let record: Json | undefined;
    try {
      record = asObject(JSON.parse(line));
    } catch {
      continue;
    }
    if (record === undefined) continue;
    const at = asInstant(record.timestamp);
    const when = at === undefined ? {} : { at };
    if (record.type === 'system' && record.subtype === 'compact_boundary') {
      const metadata = asObject(record.compactMetadata);
      const before =
        typeof metadata?.preTokens === 'number' && metadata.preTokens >= 0 ? metadata.preTokens : undefined;
      const after =
        typeof metadata?.postTokens === 'number' && metadata.postTokens >= 0 ? metadata.postTokens : undefined;
      const trigger = metadata?.trigger === 'manual' || metadata?.trigger === 'auto' ? metadata.trigger : undefined;
      records.push({
        kind: 'compaction',
        ...when,
        ...(trigger === undefined ? {} : { trigger }),
        ...(before === undefined ? {} : { tokensBefore: before }),
        ...(after === undefined ? {} : { tokensAfter: after }),
      });
      continue;
    }
    if (record.type === 'system' && (record.subtype === 'api_error' || record.subtype === 'error')) {
      // The error's CODE only: its message is free text (and can echo a request), and the tail carries none.
      const code = errorCode(record.error ?? record.message ?? record.content);
      records.push({ kind: 'error', ...when, ...(code === undefined ? {} : { code }) });
      continue;
    }
    if (typeof record.type !== 'string' || !TAIL_USER_ROLES.has(record.type)) continue;
    // The summary Claude writes after compaction is the harness tidying its context, never a turn boundary or work.
    if (record.isCompactSummary === true) continue;
    const message = asObject(record.message);
    const content = message?.content;
    const blocks = Array.isArray(content) ? content.map(asObject) : [];
    const working = blocks.some(
      block => block?.type === 'tool_use' || block?.type === 'tool_result' || block?.type === 'thinking',
    );
    const hasText = typeof content === 'string' || blocks.some(block => block?.type === 'text');
    const harnessWrote = writtenByHarness(record);
    if (record.type === 'user') {
      const setEffort = effortSet(record, content);
      if (setEffort !== undefined) records.push({ kind: 'settings', ...when, setEffort });
      if (hasText && !working)
        records.push({
          kind: 'message',
          role: 'user',
          ...when,
          ...(harnessWrote ? { inputSource: 'harness' as const } : {}),
        });
      else if (working) records.push({ kind: 'work', ...when });
      continue;
    }
    if (hasText && !working)
      records.push({
        kind: 'message',
        role: 'assistant',
        ...when,
        ...(message?.model === NO_MODEL ? { inputSource: 'harness' as const } : {}),
      });
    else records.push({ kind: 'work', ...when });
    const usage = asObject(message?.usage);
    const num = (value: unknown): number | undefined => (typeof value === 'number' && value >= 0 ? value : undefined);
    const input = num(usage?.input_tokens);
    const output = num(usage?.output_tokens);
    if (usage !== undefined && (input !== undefined || output !== undefined)) {
      const cached = num(usage.cache_read_input_tokens);
      const created = num(usage.cache_creation_input_tokens);
      records.push({
        kind: 'usage',
        ...when,
        ...(typeof message?.id === 'string' ? { call: message.id } : {}),
        ...(input === undefined ? {} : { inputTokens: input }),
        ...(output === undefined ? {} : { outputTokens: output }),
        ...(cached === undefined ? {} : { cachedInputTokens: cached }),
        ...(created === undefined ? {} : { cacheCreationInputTokens: created }),
        contextTokens: (input ?? 0) + (cached ?? 0) + (created ?? 0),
        ...(typeof message?.model === 'string' ? { model: message.model } : {}),
      });
    }
    if (message?.stop_reason === 'end_turn') records.push({ kind: 'turn', state: 'completed', ...when });
    // The limit ends the turn with no end_turn of its own: the boundary first, its error right after (as Codex writes it).
    const limit = loginLimitOf(record, message);
    if (limit !== undefined)
      records.push({ kind: 'turn', state: 'completed', ...when }, { kind: 'error', ...when, ...limit });
  }
  return records;
}
