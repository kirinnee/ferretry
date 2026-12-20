import type { SendProof, UnifiedRecord, UsageValue } from '@ferretry/core-ferrets/contract';
import { InstantSchema, type Instant } from '@ferretry/std';

/**
 * ONE LINE OF CLAUDE CODE'S TRANSCRIPT as the unified conversation sees it. Claude writes one JSON object per line and
 * one line per content block of a model reply, so a reply is several lines that share a message id. A line that is not a
 * conversation record is `undefined` here: the harness writes many other kinds, and none of them is an error.
 *
 * Pure: the time of everything comes from the record itself.
 */

type Json = Record<string, unknown>;

/** Whether a line says the turn is at work or ended, and when. `at` is absent when the line carries no usable time. */
export interface TurnDecision {
  readonly state: 'working' | 'idle';
  readonly at?: Instant;
}

export interface Interpreted {
  readonly records: readonly UnifiedRecord[];
  readonly proofs: readonly SendProof[];
  readonly turn?: TurnDecision;
  readonly usage?: UsageValue;
  readonly at?: Instant;
}

const asObject = (value: unknown): Json | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : undefined;

const asString = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);

const asInstant = (value: unknown): Instant | undefined => {
  const parsed = InstantSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
};

const asCount = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;

/** The MCP server name Ferretry's own channel is registered under. */
const FERRETRY_CHANNEL_SERVER = 'ferretry';
/** What Claude writes as the person's message when its turn is cut short. */
const INTERRUPT_PREFIX = '[Request interrupted by user';

/** What a person's message is once Ferretry's channel wrapper is taken off: the words, and the wrapper's `send_id`. */
interface Unwrapped {
  readonly text: string;
  readonly sendId?: string;
}

/** The words inside Ferretry's own channel wrapper (and its `send_id`), or the text unchanged when it is no such wrapper. */
function unwrapChannel(text: string): Unwrapped {
  const found = /^\s*<channel((?:\s+[^\s=>]+="[^"]*")*)\s*>\n?([\s\S]*?)\n?<\/channel>\s*$/u.exec(text);
  if (found === null) return { text };
  // Attribute by attribute, so a value that merely contains `send_id="` is not the attribute.
  const attributes = [...(found[1] ?? '').matchAll(/([^\s=>]+)="([^"]*)"/gu)];
  const attribute = (name: string): string | undefined => attributes.find(one => one[1] === name)?.[2];
  if (attribute('source') !== FERRETRY_CHANNEL_SERVER) return { text };
  const sendId = attribute('send_id');
  return { text: found[2] ?? '', ...(sendId === undefined || sendId === '' ? {} : { sendId }) };
}

/**
 * The key a send is proven by. A CHANNEL send is keyed by the wrapper's `send_id`: Ferretry's send ledger minted that id
 * before it sent, so it can match the proof to its attempt. A TYPED send (no wrapper, or one with no id) is keyed by the
 * Claude user-message uuid (`base`), which a later step links to the typed attempt.
 */
const proofKey = (sendId: string | undefined, base: string): string => sendId ?? base;

/**
 * The tags Claude writes around a local slash command (`/cost`, `/model`) and its output (stdout, or stderr when it
 * failed) in the user channel. The WHOLE content must be such tag pairs: a person's message that merely starts with a
 * tag is still the person's.
 */
const LOCAL_COMMAND =
  /^\s*(?:<(command-name|command-message|command-args|local-command-stdout|local-command-stderr)>(?:(?!<\/\1>)[\s\S])*<\/\1>\s*)+$/u;

/** The text blocks of a content value (a string, or a list of blocks), joined; `undefined` when there is none. */
function textOf(content: unknown): string | undefined {
  if (typeof content === 'string') return content === '' ? undefined : content;
  if (!Array.isArray(content)) return undefined;
  const parts = content.flatMap(block => {
    const object = asObject(block);
    return object?.type === 'text' && typeof object.text === 'string' && object.text !== '' ? [object.text] : [];
  });
  return parts.length === 0 ? undefined : parts.join('\n');
}

const blocksOf = (content: unknown): readonly Json[] =>
  Array.isArray(content) ? content.map(asObject).filter((block): block is Json => block !== undefined) : [];

/** The media type of a picture block, as the log names it; a type that is not an `image/...` word is still counted, as `image/unknown`. */
function mediaTypeOf(block: Json): string {
  const type = asString(asObject(block.source)?.media_type);
  return type !== undefined && /^image\/[a-z0-9][a-z0-9.+-]{0,59}$/u.test(type) ? type : 'image/unknown';
}

/** The media types of the pictures among blocks, in order (the position is the handle's ordinal within the line). */
const picturesOf = (blocks: readonly Json[]): readonly string[] =>
  blocks.filter(block => block.type === 'image').map(mediaTypeOf);

/**
 * What a local slash command line or its output says, as the person would read it: the command and its arguments (`/model opus`),
 * or the output's own words. Empty when there are none.
 */
function localCommandWords(said: string): string {
  const inner = (tag: string): string[] =>
    [...said.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`, 'gu'))]
      .map(found => (found[1] ?? '').trim())
      .filter(part => part !== '');
  const command = [...inner('command-name'), ...inner('command-args')].join(' ');
  return [command, ...inner('local-command-stdout'), ...inner('local-command-stderr')]
    .filter(part => part !== '')
    .join('\n');
}

/** A background task's completion notice: the harness writing into the user channel, shown as a note. */
const isTaskNotice = (record: Json): boolean => asString(asObject(record.origin)?.kind) === 'task-notification';

/** Whether an origin is Ferretry's own channel: only the harness writes it, so only it may carry a `send_id` proof. */
function isFerretryChannel(origin: unknown): boolean {
  const object = asObject(origin);
  return object?.kind === 'channel' && object.server === FERRETRY_CHANNEL_SERVER;
}

/** Whether a user line is the person's (or Ferretry's channel's) words, not the harness writing into the user channel. */
function isPersonsWords(record: Json): boolean {
  const origin = asObject(record.origin);
  // Ferretry's own channel is written as a meta record but carries a ferret's or the daemon's words: checked first.
  if (isFerretryChannel(origin)) return true;
  if (record.isMeta === true || record.isVisibleInTranscriptOnly === true || record.isCompactSummary === true)
    return false;
  const kind = asString(origin?.kind);
  return kind === undefined || kind === '' || kind === 'human';
}

/** Ids for the records of one line: the line's uuid when it gives one record, `<uuid>:<n>` when it gives several. */
const idsFor = (base: string, count: number): ((index: number) => string) =>
  count === 1 ? () => base : index => `${base}:${index}`;

function userRecords(
  record: Json,
  base: string,
  at: Instant | undefined,
): {
  readonly records: UnifiedRecord[];
  readonly proofs: SendProof[];
  readonly text?: string;
  readonly local: boolean;
} {
  const content = asObject(record.message)?.content;
  const blocks = blocksOf(content);
  const results = blocks.filter(block => block.type === 'tool_result');
  const mine = isPersonsWords(record);
  const said = mine ? textOf(content) : undefined;
  // A local slash command and its output are the harness writing into the user channel: a note by the command, no proof, no turn.
  const local = said !== undefined && LOCAL_COMMAND.test(said);
  const words = local ? undefined : said;
  const pictures = mine && !local ? picturesOf(blocks) : [];
  // A message of only pictures is still the person's message: a row with no text.
  const sent = words !== undefined || pictures.length > 0;
  const notice = !mine && isTaskNotice(record) ? textOf(content) : undefined;
  const noted = local ? localCommandWords(said) : (notice ?? '');
  const total = results.length + (sent ? 1 : 0) + (noted === '' ? 0 : 1);
  const idOf = idsFor(base, total);
  const stamp = at === undefined ? {} : { at };
  const records: UnifiedRecord[] = [];
  const proofs: SendProof[] = [];
  for (const result of results) {
    const body = textOf(result.content);
    const held = picturesOf(blocksOf(result.content));
    records.push({
      recordId: idOf(records.length),
      kind: 'tool-result',
      // The transcript names a tool only on its call: a result is matched to its call by `tool.id`.
      tool: { name: '', id: asString(result.tool_use_id) ?? '' },
      ...(body === undefined ? {} : { text: body }),
      ...(held.length === 0 ? {} : { images: held }),
      ...(result.is_error === true ? { failed: true as const } : {}),
      ...stamp,
    });
  }
  if (sent) {
    const recordId = idOf(records.length);
    // Only a line the harness wrote as Ferretry's channel is unwrapped: a person's typed wrapper text is just words.
    const { text, sendId } =
      words === undefined
        ? { text: undefined, sendId: undefined }
        : isFerretryChannel(record.origin)
          ? unwrapChannel(words)
          : { text: words, sendId: undefined };
    records.push({
      recordId,
      kind: 'user',
      ...(text === undefined ? {} : { text }),
      ...(pictures.length === 0 ? {} : { images: pictures }),
      ...stamp,
    });
    proofs.push({ key: proofKey(sendId, base), recordId, via: 'transcript' });
  }
  if (noted !== '')
    records.push({
      recordId: idOf(records.length),
      kind: 'note',
      by: local ? 'command' : 'harness',
      text: noted,
      ...stamp,
    });
  return { records, proofs, local, ...(words === undefined ? {} : { text: words }) };
}

interface Part {
  readonly kind: 'assistant-text' | 'tool-call';
  readonly text: string;
  readonly tool?: { readonly name: string; readonly id: string };
}

function assistantRecords(record: Json, base: string, at: Instant | undefined): UnifiedRecord[] {
  const message = asObject(record.message);
  const parts = blocksOf(message?.content).flatMap((block): Part[] => {
    if (block.type === 'text' && typeof block.text === 'string' && block.text !== '')
      return [{ kind: 'assistant-text' as const, text: block.text }];
    if (block.type === 'tool_use' && typeof block.id === 'string' && typeof block.name === 'string')
      return [
        {
          kind: 'tool-call' as const,
          text: JSON.stringify(block.input ?? {}),
          tool: { name: block.name, id: block.id },
        },
      ];
    // Thinking has no kind in the unified conversation: it is left out, never summarised.
    return [];
  });
  const idOf = idsFor(base, parts.length);
  return parts.map((part, index) => ({ recordId: idOf(index), ...part, ...(at === undefined ? {} : { at }) }));
}

/** The words of an error line: a plain string, or an object's `message` (or `error`); `undefined` when there are none. */
function errorWords(value: unknown): string | undefined {
  const words =
    typeof value === 'string' ? value : (asString(asObject(value)?.message) ?? asString(asObject(value)?.error));
  return words === undefined || words === '' ? undefined : words;
}

function usageOf(record: Json, at: Instant | undefined): UsageValue | undefined {
  const usage = asObject(asObject(record.message)?.usage);
  const input = asCount(usage?.input_tokens);
  const output = asCount(usage?.output_tokens);
  if (at === undefined || (input === undefined && output === undefined)) return undefined;
  return {
    ...(input === undefined ? {} : { inputTokens: input }),
    ...(output === undefined ? {} : { outputTokens: output }),
    at,
  };
}

/**
 * The line as records, send proofs, and what it says of the turn. `offset` is where the line begins in the file: the
 * id of a line that carries no uuid, so a re-read gives the same record the same id.
 */
export function interpretLine(record: Json, offset: number): Interpreted | undefined {
  const type = record.type;
  const at = asInstant(record.timestamp);
  const base = asString(record.uuid) ?? `claude:${offset}`;
  // A subagent's chatter in the main file is not this conversation (a newer Claude keeps it in files of its own).
  if ((type === 'assistant' || type === 'user') && record.isSidechain === true) return undefined;

  if (type === 'assistant') {
    const stopped = asObject(record.message)?.stop_reason === 'end_turn';
    const usage = usageOf(record, at);
    return {
      records: assistantRecords(record, base, at),
      proofs: [],
      turn: { state: stopped ? 'idle' : 'working', ...(at === undefined ? {} : { at }) },
      ...(usage === undefined ? {} : { usage }),
      ...(at === undefined ? {} : { at }),
    };
  }

  if (type === 'user') {
    const { records, proofs, text, local } = userRecords(record, base, at);
    // The summary after a compaction, and a local slash command, are the harness tidying: neither starts a turn nor is one.
    const turn: TurnDecision | undefined =
      record.isCompactSummary === true || local
        ? undefined
        : {
            state: text?.startsWith(INTERRUPT_PREFIX) === true ? 'idle' : 'working',
            ...(at === undefined ? {} : { at }),
          };
    return { records, proofs, ...(turn === undefined ? {} : { turn }), ...(at === undefined ? {} : { at }) };
  }

  if (type === 'attachment') {
    // A prompt typed while the harness was at work: held in its queue, then drained into the conversation.
    const attachment = asObject(record.attachment);
    const fromPerson =
      attachment?.type === 'queued_command' &&
      attachment.commandMode === 'prompt' &&
      asObject(attachment.origin) !== undefined &&
      isPersonsWords({ origin: attachment.origin });
    const prompt = fromPerson ? textOf(attachment.prompt) : undefined;
    if (prompt === undefined) return undefined;
    const recordId = base;
    const { text, sendId } = isFerretryChannel(attachment?.origin)
      ? unwrapChannel(prompt)
      : { text: prompt, sendId: undefined };
    return {
      records: [{ recordId, kind: 'user', text, ...(at === undefined ? {} : { at }) }],
      proofs: [{ key: proofKey(sendId, base), recordId, via: 'transcript' }],
      ...(at === undefined ? {} : { at }),
    };
  }

  if (type === 'system' && record.subtype === 'compact_boundary') {
    // A manual `/compact` runs at an idle prompt, so the boundary ends it; an automatic one is mid-turn, which goes on.
    const manual = asObject(record.compactMetadata)?.trigger === 'manual';
    return {
      records: [{ recordId: base, kind: 'turn', text: 'compaction', ...(at === undefined ? {} : { at }) }],
      proofs: [],
      ...(manual ? { turn: { state: 'idle' as const, ...(at === undefined ? {} : { at }) } } : {}),
      ...(at === undefined ? {} : { at }),
    };
  }
  if (type === 'system' && (record.subtype === 'error' || record.subtype === 'api_error')) {
    // The harness's own failure (a rate limit, an API error): its words, keyed by the line, and nothing about the turn.
    const text = errorWords(record.error ?? record.message ?? record.content);
    if (text === undefined) return undefined;
    return {
      records: [{ recordId: base, kind: 'error', text, ...(at === undefined ? {} : { at }) }],
      proofs: [],
      ...(at === undefined ? {} : { at }),
    };
  }
  return undefined;
}
