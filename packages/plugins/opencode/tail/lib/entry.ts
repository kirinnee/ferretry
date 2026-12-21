import type { UnifiedRecord } from '@ferretry/core-ferrets/contract';
import { instantFromEpochMs, type Instant } from '@ferretry/std';
import { assistantData, textData, toolData, userData, type PartRow } from './rows.ts';

/**
 * Part types this reader knows and sets aside ON PURPOSE (no record, no count): the model's reasoning never reaches a record, a
 * register or a gap. Every other part type this reader does not read is COUNTED by the caller.
 */
const KNOWN_IGNORED_PARTS: ReadonlySet<string> = new Set(['reasoning']);

export const isIgnoredPart = (type: string): boolean => KNOWN_IGNORED_PARTS.has(type);

/** The words of a finished tool: its error's message, else the text of its content, else a plain string output. */
function resultText(state: {
  readonly content?: readonly { readonly type: string; readonly text?: string | undefined }[] | undefined;
  readonly error?: { readonly message?: string | undefined } | undefined;
  readonly output?: unknown;
}): string {
  if (state.error !== undefined) return state.error.message ?? '';
  if (state.content !== undefined)
    return state.content
      .flatMap(item => (item.type === 'text' && item.text !== undefined ? [item.text] : []))
      .join('\n');
  return typeof state.output === 'string' ? state.output : '';
}

/** What a user message says: its record and the proof of the send (a typed send carries no id of ours, so the row's own id is the key). */
export function userRecords(id: string, data: unknown): { record: UnifiedRecord; at: Instant } | undefined {
  const parsed = userData.safeParse(data);
  if (!parsed.success) return undefined;
  const at = instantFromEpochMs(parsed.data.time.created);
  return { record: { recordId: id, kind: 'user', text: parsed.data.text, at }, at };
}

export interface Assistant {
  readonly created: number;
  /** The row has ended: `finish` is set (or `time.completed`). Its parts are then final. */
  readonly ended: boolean;
  readonly completed?: number;
  readonly tokens?: { readonly input: number; readonly output: number };
}

export function assistantOf(data: unknown): Assistant | undefined {
  const parsed = assistantData.safeParse(data);
  if (!parsed.success) return undefined;
  const { time, finish, tokens } = parsed.data;
  return {
    created: time.created,
    ended: finish !== undefined || time.completed !== undefined,
    ...(time.completed === undefined ? {} : { completed: time.completed }),
    ...(tokens === undefined ? {} : { tokens }),
  };
}

/** The records one part gives now (none while it is not final). `undefined` for a part this reader cannot read. */
export function partRecords(
  messageId: string,
  part: PartRow,
  context: { readonly ended: boolean; readonly laterPart: boolean; readonly at: Instant },
): readonly UnifiedRecord[] | undefined {
  if (part.type === 'text') {
    const parsed = textData.safeParse(part.data);
    if (!parsed.success) return undefined;
    // The text part is created EMPTY and rewritten once with the whole text: only a non-empty one is final, and it is written
    // when its row has ended or a later part of the message exists.
    if (parsed.data.text === '' || (!context.ended && !context.laterPart)) return [];
    return [
      { recordId: `${messageId}:${part.ordinal}`, kind: 'assistant-text', text: parsed.data.text, at: context.at },
    ];
  }
  if (part.type === 'tool') {
    const parsed = toolData.safeParse(part.data);
    const call = parsed.success ? (parsed.data.id ?? part.callId ?? undefined) : undefined;
    if (!parsed.success || call === undefined) return undefined;
    const { state, name } = parsed.data;
    const tool = { name: name ?? 'tool', id: call };
    const at = parsed.data.time === undefined ? context.at : instantFromEpochMs(parsed.data.time.created);
    // A call is final when its input has been parsed (`running`); its result when it is `completed` or `error`. While it streams: nothing.
    if (state.status !== 'running' && state.status !== 'completed' && state.status !== 'error') return [];
    const record = (suffix: 'call' | 'result', text: string | undefined): UnifiedRecord => ({
      recordId: `${call}:${suffix}`,
      kind: suffix === 'call' ? 'tool-call' : 'tool-result',
      tool,
      ...(text === undefined ? {} : { text }),
      at,
    });
    const asked = record('call', state.input === undefined ? undefined : JSON.stringify(state.input));
    return state.status === 'running' ? [asked] : [asked, record('result', resultText(state))];
  }
  return undefined;
}
