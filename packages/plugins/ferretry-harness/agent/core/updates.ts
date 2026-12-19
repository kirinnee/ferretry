/**
 * Journal event → the `session/update` the runner reads. One event is at most one update, and every update carries its event's
 * `seq` under `_meta["ferretry.dev"]` (the namespace and key the runner de-duplicates on). Pure.
 */
import type { JournalEvent } from './events.ts';
import { COMPACTION_UPDATE, META_NS } from '../../contract/index.ts';

/** The most of one tool payload put in an update, in characters: the journal keeps all of it, the chat a bound. */
const MAX_UPDATE_PAYLOAD = 32 * 1024;

function boundText(text: string, limit = MAX_UPDATE_PAYLOAD): string {
  if (text.length <= limit) return text;
  const half = Math.floor(limit / 2);
  return `${text.slice(0, half)}\n… [${text.length - limit} characters cut] …\n${text.slice(-half)}`;
}

/** A tool's input as the chat shows it: itself when it is small, else a bounded string of its JSON. */
export function boundInput(input: unknown): unknown {
  const json = JSON.stringify(input) ?? '';
  return json.length <= MAX_UPDATE_PAYLOAD ? input : boundText(json);
}

type Update = Record<string, unknown>;

export function updateOf(event: JournalEvent): Update | undefined {
  const meta = (extra: Record<string, unknown> = {}): Update => ({
    _meta: { [META_NS]: { seq: event.seq, ...extra } },
  });
  switch (event.kind) {
    case 'user':
      return { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: event.text }, ...meta() };
    case 'text':
      return { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: event.text }, ...meta() };
    case 'thought':
      return { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: event.text }, ...meta() };
    case 'tool-call':
      return {
        sessionUpdate: 'tool_call',
        toolCallId: event.id,
        title: event.title,
        kind: event.toolKind,
        status: 'pending',
        rawInput: boundInput(event.input),
        ...meta(),
      };
    case 'tool-start':
      return { sessionUpdate: 'tool_call_update', toolCallId: event.id, status: 'in_progress', ...meta() };
    case 'tool-result':
      return {
        sessionUpdate: 'tool_call_update',
        toolCallId: event.id,
        status: event.ok ? 'completed' : 'failed',
        rawOutput: boundText(event.text),
        ...meta(event.app === undefined ? {} : { app: event.app }),
      };
    case 'usage':
      // Only when the provider said its window: a made-up size would show a wrong percentage.
      return event.used === undefined || event.size === undefined
        ? undefined
        : { sessionUpdate: 'usage_update', used: event.used, size: event.size, ...meta() };
    case 'history':
      return event.compaction === undefined
        ? undefined
        : { sessionUpdate: COMPACTION_UPDATE, ...meta({ compaction: event.compaction }) };
    default:
      return undefined;
  }
}
