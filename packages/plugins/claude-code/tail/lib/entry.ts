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

/** The words inside Ferretry's own channel wrapper, or the text unchanged when it is no such wrapper. */
function unwrapChannel(text: string): string {
  const found = /^\s*<channel((?:\s+[^\s=>]+="[^"]*")*)\s*>\n?([\s\S]*?)\n?<\/channel>\s*$/u.exec(text);
  if (found === null) return text;
  const source = [...(found[1] ?? '').matchAll(/([^\s=>]+)="([^"]*)"/gu)].find(one => one[1] === 'source');
  return source?.[2] === FERRETRY_CHANNEL_SERVER ? (found[2] ?? '') : text;
}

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

/** Whether a user line is the person's (or Ferretry's channel's) words, not the harness writing into the user channel. */
function isPersonsWords(record: Json): boolean {
  if (record.isMeta === true || record.isVisibleInTranscriptOnly === true || record.isCompactSummary === true)
    return false;
  const origin = asObject(record.origin);
  const kind = asString(origin?.kind);
  if (kind === undefined || kind === '' || kind === 'human') return true;
  return kind === 'channel' && origin?.server === FERRETRY_CHANNEL_SERVER;
}

/** Ids for the records of one line: the line's uuid when it gives one record, `<uuid>:<n>` when it gives several. */
const idsFor = (base: string, count: number): ((index: number) => string) =>
  count === 1 ? () => base : index => `${base}:${index}`;

function userRecords(
  record: Json,
  base: string,
  at: Instant | undefined,
): { readonly records: UnifiedRecord[]; readonly proofs: SendProof[]; readonly text?: string } {
  const content = asObject(record.message)?.content;
  const results = blocksOf(content).filter(block => block.type === 'tool_result');
  const words = isPersonsWords(record) ? textOf(content) : undefined;
  const total = results.length + (words === undefined ? 0 : 1);
  const idOf = idsFor(base, total);
  const records: UnifiedRecord[] = [];
  const proofs: SendProof[] = [];
  for (const result of results) {
    const body = textOf(result.content);
    records.push({
      recordId: idOf(records.length),
      kind: 'tool-result',
      // The transcript names a tool only on its call: a result is matched to its call by `tool.id`.
      tool: { name: '', id: asString(result.tool_use_id) ?? '' },
      ...(body === undefined ? {} : { text: body }),
      ...(at === undefined ? {} : { at }),
    });
  }
  if (words !== undefined) {
    const recordId = idOf(records.length);
    const text = unwrapChannel(words);
    records.push({ recordId, kind: 'user', text, ...(at === undefined ? {} : { at }) });
    proofs.push({ key: base, recordId, via: 'transcript' });
  }
  return { records, proofs, ...(words === undefined ? {} : { text: words }) };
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
    const { records, proofs, text } = userRecords(record, base, at);
    // The summary after a compaction is the harness tidying its context: it neither starts a turn nor is one.
    const turn: TurnDecision | undefined =
      record.isCompactSummary === true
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
    const text = unwrapChannel(prompt);
    return {
      records: [{ recordId, kind: 'user', text, ...(at === undefined ? {} : { at }) }],
      proofs: [{ key: base, recordId, via: 'transcript' }],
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
  return undefined;
}
