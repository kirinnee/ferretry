import type { RecordFields, TurnState, UnifiedRecord, UsageValue } from '@ferretry/core-ferrets/contract';
import { instantFromEpochMs, type Instant } from '@ferretry/std';
import { AcpRecordSchema, type AcpRecord } from '../../contract/index.ts';

/** What one line of the record file says: at most one row, and what it says of the turn and the usage. */
export interface Interpreted {
  readonly row?: Omit<UnifiedRecord, 'recordId' | 'source' | 'at'>;
  /** The id part an agent's numbering gives this record; absent for one only its place names. */
  readonly numbered?: string;
  readonly turn?: TurnState;
  readonly usage?: UsageValue;
  /** Records are missing from the file here: the log says so as a gap. */
  readonly gap?: true;
  readonly at: Instant;
}

/** The record a line holds, or `undefined` for a line that is not one of the runner's records. */
function recordOf(line: string): AcpRecord | undefined {
  try {
    const held: unknown = JSON.parse(line);
    if (typeof held !== 'object' || held === null) return undefined;
    // The state port stamps each line with its file's format; the record schema is the line without it.
    const { format: _format, ...record } = held as Record<string, unknown>;
    return AcpRecordSchema.safeParse(record).data;
  } catch {
    return undefined;
  }
}

const tokens = (count: number | undefined): string => (count === undefined ? 'unknown' : `${count} tokens`);

const note = (text: string): Interpreted['row'] => ({ kind: 'note', by: 'harness' satisfies RecordFields['by'], text });

/**
 * What one record means. `own` is the record of Ferretry's own agent: only that one names an MCP App or tells of a compaction
 * (chosen by the file's format, which a harness's code names, never by anything written in the file).
 */
function meaning(record: AcpRecord, own: boolean, at: Instant): Omit<Interpreted, 'at' | 'numbered'> {
  switch (record.kind) {
    case 'user':
      return { row: { kind: 'user', text: record.text } };
    case 'assistant':
      return { row: { kind: 'assistant-text', text: record.text } };
    case 'thought':
      // Reasoning is never a row.
      return {};
    case 'tool':
      return {
        row: {
          kind: 'tool-call',
          tool: { name: record.title ?? record.tool ?? 'tool call', id: record.id },
          ...(record.input === undefined ? {} : { text: record.input }),
        },
      };
    case 'tool-update':
      return {
        row: {
          kind: 'tool-result',
          tool: { name: 'tool', id: record.id },
          text: record.output ?? record.status ?? '',
          ...(record.status === 'failed' ? { failed: true as const } : {}),
        },
      };
    case 'app':
      return own
        ? {
            row: {
              kind: 'tool-result',
              // `id` is the call this app belongs to: the chat pairs the two by it, never by guessing.
              tool: { name: record.app.tool, id: record.id },
              // No words: the chat takes a tool-result's text in place of the call's real output, so the app's row carries the app alone.
              app: record.app,
            },
          }
        : {};
    case 'compaction':
      return own
        ? {
            row: note(
              `Context compacted (${record.trigger}): ${tokens(record.tokensBefore)} before, ${tokens(record.tokensAfter)} after`,
            ),
          }
        : {};
    case 'permission':
      return record.chose === undefined
        ? { row: note(`Asked to allow: ${record.tool}`), turn: 'waiting_approval' }
        : {
            row: note(`${record.auto === true ? 'Allowed once' : 'Chose'} “${record.chose}” for: ${record.tool}`),
            // A one-time allow the launch gave was never a question: the turn did not wait for it.
            ...(record.auto === true ? {} : { turn: 'working' as const }),
          };
    case 'error':
      return { row: { kind: 'error', text: record.message } };
    case 'turn':
      return {
        row: {
          kind: 'turn',
          text: record.state === 'started' ? 'start' : record.state === 'completed' ? 'end' : 'aborted',
        },
        turn:
          record.state === 'started'
            ? 'working'
            : record.cause === 'agent-exited' || record.cause === 'daemon-restart'
              ? 'exited'
              : 'idle',
      };
    case 'gap':
      return {
        gap: true,
        row: note(
          record.reason === 'tool-ids-reset'
            ? 'Tool pairing was reset because its saved correlation salt could not be read; earlier calls may not pair with later results'
            : `${record.missing} record${record.missing === 1 ? '' : 's'} of this conversation (about ${Math.ceil(record.bytes / 1024)} KiB) could not be written to its log`,
        ),
      };
    case 'usage':
      return record.inputTokens === undefined && record.outputTokens === undefined
        ? {}
        : {
            usage: {
              ...(record.inputTokens === undefined ? {} : { inputTokens: record.inputTokens }),
              ...(record.outputTokens === undefined ? {} : { outputTokens: record.outputTokens }),
              at,
            },
          };
  }
}

export function interpretLine(line: string, own: boolean): Interpreted | undefined {
  const record = recordOf(line);
  if (record === undefined) return undefined;
  const at = instantFromEpochMs(Date.parse(record.at));
  return {
    ...meaning(record, own, at),
    // An agent that numbers its updates may send one again after a resume: the number, not the place, names it.
    // A piece of a long message adds its place: each piece of one block has an id that does not change if it is written again.
    ...(record.seq === undefined
      ? {}
      : {
          numbered: `s${record.seq}:${record.kind}${'piece' in record && record.piece !== undefined ? `:${record.piece.index}` : ''}`,
        }),
    at,
  };
}
