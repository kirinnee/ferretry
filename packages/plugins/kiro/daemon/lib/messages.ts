import type { TranscriptEntry } from '@ferretry/core-ferrets/contract';
import { instantFromEpochMs } from '@ferretry/std';
import { z } from 'zod';
import { KIRO_SESSION_ID } from '../../contract/index.ts';

/**
 * Kiro's own saved conversation: `<KIRO_HOME>/sessions/<workspace-hash>/sess_<uuid>/messages.jsonl` (kiro-cli 3.11.1, measured
 * 2026-12-17; `tests/fixtures/session`). One JSON object per line, `{ id, timestamp, payload }`, appended as the turn runs. The
 * payload `type` says what it is: `user`, `assistant` (an `operationType` of `Say` is the reply, `Reasoning` is the model's private
 * thinking), `tool_call`, `tool_result`, and bookkeeping (`turn_start`, `turn_end`, `usage_summary`, `session_metadata`,
 * `pending_interaction`, `agent_note`, `session_start`…). Only the first four become entries.
 */
const RecordSchema = z.object({
  id: z.string().min(1),
  timestamp: z.string(),
  payload: z.looseObject({ type: z.string() }),
});
export type MessageRecord = z.output<typeof RecordSchema>;

/** The records a file holds, in order. A torn last line (a write still in flight), a blank line or a record of another shape is skipped. */
export function decodeMessages(text: string): readonly MessageRecord[] {
  const records: MessageRecord[] = [];
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    let json: unknown;
    try {
      json = JSON.parse(line);
    } catch {
      continue;
    }
    const parsed = RecordSchema.safeParse(json);
    if (parsed.success) records.push(parsed.data);
  }
  return records;
}

const UserSchema = z.looseObject({ content: z.string() });
const SaySchema = z.looseObject({ operationType: z.literal('Say'), content: z.string() });
const CallSchema = z.looseObject({
  toolCallId: z.string().min(1),
  title: z.string().optional(),
  args: z.looseObject({ command: z.string().optional() }).optional(),
});
const ResultSchema = z.looseObject({
  toolCallId: z.string().min(1),
  title: z.string().optional(),
  content: z.string().optional(),
});

/** What a person would read for a tool call: its title, and the command when it ran one. */
const callText = (call: z.output<typeof CallSchema>): string => {
  const title = call.title ?? 'Tool call';
  const command = call.args?.command;
  return command === undefined || command === '' ? title : `${title}: ${command}`;
};

/** An entry of Kiro's conversation: always has the text a person would read. */
export type MessageEntry = TranscriptEntry & { readonly text: string };

/**
 * The entries of a conversation: what the person asked, what Kiro said, and the tools it ran with their output. Reasoning, notes
 * to the model, approval menus and counters are not a reply and are left out. Ids are the record's own (a `-say`, `-call` or
 * `-result` suffix already tells a reply from its call), so an id read twice is the same entry.
 */
export function messageEntries(records: readonly MessageRecord[]): readonly MessageEntry[] {
  const entries: MessageEntry[] = [];
  for (const record of records) {
    const stamp = Date.parse(record.timestamp);
    if (Number.isNaN(stamp)) continue;
    const base = { id: record.id, at: instantFromEpochMs(stamp) };
    const { payload } = record;
    if (payload.type === 'user') {
      const user = UserSchema.safeParse(payload);
      if (user.success) entries.push({ ...base, role: 'user', text: user.data.content });
    } else if (payload.type === 'assistant') {
      const said = SaySchema.safeParse(payload);
      if (said.success) entries.push({ ...base, role: 'assistant', text: said.data.content });
    } else if (payload.type === 'tool_call') {
      const call = CallSchema.safeParse(payload);
      if (call.success)
        entries.push({ ...base, role: 'tool', text: callText(call.data), tools: { calls: [call.data.toolCallId] } });
    } else if (payload.type === 'tool_result') {
      const result = ResultSchema.safeParse(payload);
      if (result.success)
        entries.push({
          ...base,
          role: 'tool',
          text:
            result.data.content === undefined || result.data.content === ''
              ? (result.data.title ?? 'Tool result')
              : result.data.content,
          tools: { results: [result.data.toolCallId] },
        });
    }
  }
  return entries;
}

const SessionSchema = z.looseObject({
  id: z.string().regex(KIRO_SESSION_ID),
  title: z.string().optional(),
  workspacePaths: z.array(z.string()).optional(),
  createdAt: z.string().optional(),
  lastModifiedAt: z.string(),
});

export interface KiroSessionInfo {
  readonly id: string;
  readonly title?: string;
  /** Every folder the session was opened in (`workspacePaths`). */
  readonly workspaces: readonly string[];
  /** Epoch milliseconds the session was created; its last change when the file names no readable creation time. */
  readonly createdAt: number;
  /** Epoch milliseconds of the session's last change. */
  readonly updatedAt: number;
}

/** What `session.json` says about a conversation, or `undefined` when it is not one this reader understands. */
export function sessionInfo(text: string): KiroSessionInfo | undefined {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return undefined;
  }
  const parsed = SessionSchema.safeParse(json);
  if (!parsed.success) return undefined;
  const updatedAt = Date.parse(parsed.data.lastModifiedAt);
  if (Number.isNaN(updatedAt)) return undefined;
  const created = Date.parse(parsed.data.createdAt ?? '');
  return {
    id: parsed.data.id,
    ...(parsed.data.title === undefined ? {} : { title: parsed.data.title }),
    workspaces: parsed.data.workspacePaths ?? [],
    createdAt: Number.isNaN(created) ? updatedAt : created,
    updatedAt,
  };
}
