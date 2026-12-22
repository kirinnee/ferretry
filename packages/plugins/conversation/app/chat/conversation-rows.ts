/** The current conversation-log document, proved at the app edge and projected without a text-log round trip. */
import { z } from 'zod';
import { InstantSchema } from '@ferretry/std';
import { AppRefSchema } from '@ferretry/plugin-acp/contract';
import { RecordFieldsSchema } from '@ferretry/core-ferrets/contract';
import { isTranscriptImageMediaType, type TranscriptImageMarker } from '../../contract/index.ts';
import { parseSlashCommandText, withCommandOutput } from '../composer/slash-commands.ts';
import { messageEntries } from './message-entries.ts';
import { isHandoffRead, projectDeliveries } from './peer-delivery.ts';
import { classifySystemText } from './system-blocks.ts';
import { harnessNote } from './harness-note.ts';
import type { ToolCall, TranscriptEntry } from './transcript-entries.ts';
import { isTurnFileNarration } from './turn-file-narration.ts';
import { IMAGE_READ_TOOL } from './tool-extract.ts';

const count = z.number().int().nonnegative().safe();
export const ChatLogRowSchema = z.strictObject({
  id: z.string().min(1),
  version: z.strictObject({ epoch: count, seq: count }),
  kind: z.enum(['user', 'assistant-text', 'tool-call', 'tool-result', 'turn', 'error', 'note', 'gap']),
  text: z.string().optional(),
  at: InstantSchema.optional(),
  tool: z.strictObject({ name: z.string(), id: z.string() }).optional(),
  source: RecordFieldsSchema.shape.source,
  images: RecordFieldsSchema.shape.images,
  failed: RecordFieldsSchema.shape.failed,
  app: AppRefSchema.optional(),
  by: RecordFieldsSchema.shape.by,
  clippedFrom: RecordFieldsSchema.shape.clipped,
  clipped: z.literal(true).optional(),
  shortened: z.literal(true).optional(),
  omitted: count.optional(),
  reason: z.enum(['reconnect', 'too-large', 'source-rotated', 'unreadable']).optional(),
  filledBy: z.string().optional(),
});
type RowVersion = z.infer<typeof ChatLogRowSchema.shape.version>;
export type ChatLogRow = z.infer<typeof ChatLogRowSchema> & {
  /** App-only proof retained independently of the placeholder's display fields. Never accepted from the wire. */
  readonly damaged?: { readonly id?: string; readonly version?: RowVersion };
  readonly damagedToken?: string;
};
export const rowCoordinates = (row: ChatLogRow): { readonly id?: string; readonly version?: RowVersion } =>
  row.damaged ?? { id: row.id, version: row.version };

/** Skip wholly unproved placeholders and use a durable id, otherwise a proved log version. */
export function conversationCursor(rows: readonly ChatLogRow[], direction: 'before' | 'after') {
  for (
    let i = direction === 'before' ? 0 : rows.length - 1;
    i >= 0 && i < rows.length;
    i += direction === 'before' ? 1 : -1
  ) {
    const place = rowCoordinates(rows[i]!);
    if (place.id !== undefined) return direction === 'before' ? { beforeId: place.id } : { afterId: place.id };
    if (place.version !== undefined) {
      const cursor = `${place.version.epoch}.${place.version.seq}`;
      return direction === 'before' ? { before: cursor } : { after: cursor };
    }
  }
  return undefined;
}
// Sync documents and pages are immutable. Unchanged records need no second schema walk on each append.
const provedRows = new WeakMap<object, ChatLogRow>();
let unknownGap = 0;
let nextDamagedToken = 0;

/** A bad record keeps its position as a gap; only an unreadable document refuses the whole view. */
export function readConversationRows(value: unknown): readonly ChatLogRow[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const rows = value.map((raw: unknown, index) => {
    const held = raw !== null && typeof raw === 'object' ? provedRows.get(raw) : undefined;
    if (held !== undefined) return held;
    const parsed = ChatLogRowSchema.safeParse(raw);
    if (parsed.success) {
      provedRows.set(raw as object, parsed.data);
      return parsed.data;
    }
    const identity = z.object({ id: z.string().min(1) }).safeParse(raw);
    const place = z.object({ version: ChatLogRowSchema.shape.version }).safeParse(raw);
    const gap: ChatLogRow = {
      id: identity.success
        ? identity.data.id
        : place.success
          ? `gap:unreadable:${place.data.version.epoch}.${place.data.version.seq}`
          : `gap:unreadable:unknown:${unknownGap++}`,
      version: place.success ? place.data.version : { epoch: 0, seq: index },
      kind: 'gap',
      reason: 'unreadable',
      damaged: {
        ...(identity.success ? { id: identity.data.id } : {}),
        ...(place.success ? { version: place.data.version } : {}),
      },
      damagedToken: `unreadable:${nextDamagedToken++}`,
    };
    if (raw !== null && typeof raw === 'object') provedRows.set(raw, gap);
    return gap;
  });
  return rows;
}

function imagesOf(row: ChatLogRow): readonly TranscriptImageMarker[] {
  const { offset, length } = row.source ?? {};
  if (offset === undefined || length === undefined || length === 0) return [];
  return (row.images ?? []).map((type, ordinal) => ({
    handle: {
      recordOffset: offset,
      recordLength: length,
      ordinal,
      ...(row.source?.identity === undefined ? {} : { identity: row.source.identity }),
    },
    ...(isTranscriptImageMediaType(type) ? { mediaType: type } : {}),
  }));
}

function inputOf(text: string | undefined): unknown {
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

type MutableCall = { -readonly [K in keyof ToolCall]: ToolCall[K] };

/** The same chat rows for every harness. Record ids keep cards/selection alive; call ids pair updates across runs. */
export function conversationEntries(rows: readonly ChatLogRow[]): readonly TranscriptEntry[] {
  const entries: TranscriptEntry[] = [];
  const calls = new Map<string, MutableCall>();
  const origins = new Map<MutableCall, ChatLogRow[]>();
  let run: { readonly calls: MutableCall[]; readonly rows: ChatLogRow[] } | undefined;
  let pointer: string | undefined;
  const flush = (): void => {
    if (run === undefined || run.calls.length === 0) {
      run = undefined;
      return;
    }
    const offsets = run.rows.flatMap(row => (row.source?.offset === undefined ? [] : [row.source.offset]));
    const first = run.calls[0];
    if (first === undefined) return;
    entries.push({
      id: `tools:${first.key}`,
      kind: 'tool',
      text: run.calls.length === 1 ? 'ran a tool' : `ran ${run.calls.length} tools`,
      tools: run.calls,
      records: [...new Set(run.rows.map(row => row.id))],
      ...(run.rows[0]?.source?.identity === undefined ? {} : { sourceIdentity: run.rows[0].source.identity }),
      ...(offsets[0] === undefined ? {} : { offset: offsets[0], alsoAt: [...new Set(offsets.slice(1))] }),
    });
    run = undefined;
  };
  for (const [index, row] of rows.entries()) {
    if (run !== undefined && run.rows[0]?.source?.identity !== row.source?.identity) flush();
    const text = row.text ?? '';
    const at = row.at === undefined ? {} : { at: Date.parse(row.at) };
    const offset = row.source?.offset === undefined ? {} : { offset: row.source.offset };
    const base = {
      id: row.id,
      records: [row.id],
      text,
      version: row.version,
      ...(row.clipped === true || row.shortened === true || row.clippedFrom !== undefined ? { rest: row.id } : {}),
      ...(row.source?.identity === undefined ? {} : { sourceIdentity: row.source.identity }),
      ...at,
      ...offset,
    };
    if (row.kind === 'turn') {
      if (/^(?:end|completed|aborted)$/u.test(text)) pointer = undefined;
      continue;
    }
    if (row.kind === 'tool-call' || row.kind === 'tool-result') {
      const id = row.tool?.id;
      const callKey = id === undefined ? undefined : JSON.stringify([row.source?.identity, id]);
      if (row.kind === 'tool-call') {
        run ??= { calls: [], rows: [] };
        const use = { name: row.tool?.name ?? 'tool', input: inputOf(row.text) };
        if (pointer !== undefined && !isHandoffRead({ use }, pointer)) pointer = undefined;
        const call: MutableCall = {
          key: row.id,
          ...(row.clipped === true || row.shortened === true || row.clippedFrom !== undefined ? { rest: row.id } : {}),
          use,
          ...(id === undefined ? {} : { callId: id }),
          ...(row.at === undefined ? {} : { ts: row.at }),
        };
        run.calls.push(call);
        run.rows.push(row);
        if (callKey !== undefined) calls.set(callKey, call);
        origins.set(call, [row]);
      } else {
        const call = callKey === undefined ? undefined : calls.get(callKey);
        const metadataOnly = row.app !== undefined && row.text === undefined;
        const result = {
          text,
          ...(row.failed === true ? { isError: true } : {}),
          ...(row.images === undefined ? {} : { images: imagesOf(row) }),
          ...(row.omitted === undefined
            ? row.shortened === true
              ? { recordId: row.id }
              : {}
            : { omitted: row.omitted, recordId: row.id }),
        };
        if (call !== undefined) {
          if (!metadataOnly) call.result = result;
          if (row.app !== undefined) call.app = row.app;
          origins.get(call)?.push(row);
          if (run?.calls.includes(call)) run.rows.push(row);
        } else {
          run ??= { calls: [], rows: [] };
          const orphan: MutableCall = {
            key: row.id,
            use: { name: 'result' },
            ...(metadataOnly ? {} : { result }),
            orphanResult: true,
            ...(row.app === undefined ? {} : { app: row.app }),
          };
          run.calls.push(orphan);
          origins.set(orphan, [row]);
          run.rows.push(row);
        }
      }
      continue;
    }
    const images = imagesOf(row);
    const imageOnly = images.length > 0 && text === '';
    if (imageOnly && (run !== undefined || rows[index + 1]?.images !== undefined)) {
      run ??= { calls: [], rows: [] };
      const previous = run.calls.find(call => call.use.name === IMAGE_READ_TOOL);
      const all = [...(previous?.result?.images ?? []), ...images];
      const call = {
        key: previous?.key ?? row.id,
        use: { name: IMAGE_READ_TOOL, input: { count: all.length } },
        result: { images: all },
      };
      if (previous === undefined) run.calls.push(call);
      else run.calls[run.calls.indexOf(previous)] = call;
      origins.set(call, [...(previous === undefined ? [] : (origins.get(previous) ?? [])), row]);
      run.rows.push(row);
      pointer = undefined;
      continue;
    }
    const command = row.kind === 'user' || row.by === 'command' ? parseSlashCommandText(text) : null;
    if (command?.kind === 'caveat') continue;
    flush();
    const announcing = pointer !== undefined;
    pointer = undefined;
    if (command?.kind === 'command' || command?.kind === 'output') {
      const last = entries.at(-1);
      if (
        command.kind === 'output' &&
        last?.command !== undefined &&
        last.command.output === undefined &&
        last.command.tone === 'ok'
      ) {
        const combined = withCommandOutput(last.command, command);
        entries[entries.length - 1] = {
          ...last,
          text: [combined.name, combined.args, combined.output].filter(Boolean).join(' '),
          command: combined,
          records: [...(last.records ?? []), row.id],
        };
      } else {
        const shown =
          command.kind === 'command' ? command.command : withCommandOutput({ name: '', tone: 'ok' }, command);
        entries.push({
          ...base,
          kind: 'command',
          text: [shown.name, shown.args, shown.output].filter(Boolean).join(' '),
          command: shown,
        });
      }
    } else if (row.kind === 'user') {
      const made = messageEntries({ ...base, kind: 'user', label: 'You', ...(images.length === 0 ? {} : { images }) });
      entries.push(...made);
      pointer = made.at(-1)?.handoff?.path;
    } else if (row.kind === 'assistant-text') {
      if (!announcing || !isTurnFileNarration(text))
        entries.push({ ...base, kind: 'assistant', label: 'Assistant', ...(images.length === 0 ? {} : { images }) });
    } else if (row.kind === 'note') {
      const event = row.by === 'harness' ? harnessNote(text) : classifySystemText(text);
      entries.push({
        ...base,
        kind: 'system',
        ...(event === null ? {} : { text: event.summary ?? event.label, event }),
      });
    } else
      entries.push({
        ...base,
        kind: 'notice',
        label: 'System',
        alert: true,
        ...(row.kind === 'gap'
          ? { text: `Some conversation records are missing (${row.reason ?? 'reconnect'}).` }
          : {}),
      });
  }
  flush();
  return projectDeliveries(entries, 'fy').map(entry => {
    if (entry.tools === undefined) return entry;
    // A send splits a run into several cards. Attach places AFTER the split, from only the calls
    // that card actually draws, so a result cannot jump to an unrelated neighbour's card.
    const records = entry.tools.flatMap(call => origins.get(call) ?? []);
    const first = records[0];
    if (first === undefined) return entry;
    const offsets = [...new Set(records.flatMap(row => (row.source === undefined ? [] : [row.source.offset])))];
    const { offset: _offset, alsoAt: _alsoAt, sourceIdentity: _identity, ...rest } = entry;
    return {
      ...rest,
      records: [...new Set(records.map(row => row.id))],
      version: first.version,
      ...(first.source?.identity === undefined ? {} : { sourceIdentity: first.source.identity }),
      ...(offsets[0] === undefined ? {} : { offset: offsets[0], alsoAt: offsets.slice(1).sort((a, b) => a - b) }),
    };
  });
}
