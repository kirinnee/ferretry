import type { AcpRecord } from '@ferretry/plugin-acp/contract';
import type { HarnessTailRecord, TranscriptEntry, TurnUsage } from '@ferretry/core-ferrets/contract';
import { instantFromEpochMs, type JsonValue } from '@ferretry/std';

const epoch = (record: AcpRecord): number => Date.parse(record.at);
const at = (record: AcpRecord) => instantFromEpochMs(epoch(record));

/**
 * One record with the id it is known by. The id comes from the AGENT'S sequence number, never from what the record says, so it is
 * the same on every read however far the newest-records window has moved and a re-sent event is one entry, not two.
 *
 * - A record that carries a `seq` is `s<seq>:<kind>` (one update can make two records, a tool result and its app).
 * - The runner writes some records itself (the prompt it sent, how a turn ended) and gives them no seq. Each is anchored to the
 *   record before it in the window: `s<seq>:<kind>+<n>` is the n-th seq-less record of that kind after `s<seq>`. The anchor is
 *   always older than the record, so the window moving past newer records never renames it. Only a seq-less record BEFORE the
 *   first seq in the window has no anchor and takes its own instant, `t<epochMs>:<kind>+<n>` (n counts records of that kind in
 *   the same millisecond): a window that cuts between two such records of one millisecond can rename the second. That edge is
 *   declared, not hidden: it needs the window to open inside a run of runner-only records.
 */
export interface Identified {
  readonly id: string;
  readonly record: AcpRecord;
}

export function identify(records: readonly AcpRecord[]): readonly Identified[] {
  const seen = new Set<string>();
  const out: Identified[] = [];
  let anchor: string | undefined;
  const after = new Map<string, number>();
  for (const record of records) {
    let id: string;
    if (record.seq !== undefined) {
      id = `s${record.seq}:${record.kind}`;
      anchor = `s${record.seq}`;
      after.clear();
    } else {
      const base = anchor === undefined ? `t${epoch(record)}` : anchor;
      const key = `${base}:${record.kind}`;
      const n = (after.get(key) ?? 0) + 1;
      after.set(key, n);
      id = `${key}+${n}`;
    }
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ id, record });
  }
  return out;
}

const tokens = (count: number | undefined): string => (count === undefined ? 'unknown' : `${count} tokens`);

/**
 * What a person reads from the runner's `acp-v1` record of this ferret: the prompts it was sent, what the agent said, each tool's
 * call and result, an MCP App a tool produced (its names and size, never its HTML), a compaction, what was asked of a person and
 * what was chosen, and what went wrong. Reasoning, usage and turn markers are not messages.
 */
export function transcriptEntries(records: readonly AcpRecord[]): readonly TranscriptEntry[] {
  return identify(records).flatMap(({ id, record }): TranscriptEntry[] => {
    switch (record.kind) {
      case 'user':
        return [{ id, at: at(record), role: 'user', text: record.text }];
      case 'assistant':
        return [{ id, at: at(record), role: 'assistant', text: record.text }];
      case 'tool':
        return [
          {
            id,
            at: at(record),
            role: 'tool',
            text: record.title ?? record.tool ?? 'tool call',
            data: { tool: record.tool ?? null, status: record.status ?? null, input: record.input ?? null },
            tools: { calls: [record.id] },
          },
        ];
      case 'tool-update':
        return [
          {
            id,
            at: at(record),
            role: 'tool',
            text: record.output ?? record.status ?? '',
            data: { status: record.status ?? null },
            tools: { results: [record.id] },
          },
        ];
      case 'app': {
        const { server, tool, resourceUri, sha256, bytes, csp, prefersBorder, serverDigest } = record.app;
        const app: Record<string, JsonValue> = {
          server,
          tool,
          resourceUri,
          sha256,
          bytes,
          ...(csp === undefined
            ? {}
            : {
                csp: {
                  ...(csp.connectDomains === undefined ? {} : { connectDomains: [...csp.connectDomains] }),
                  ...(csp.resourceDomains === undefined ? {} : { resourceDomains: [...csp.resourceDomains] }),
                },
              }),
          ...(prefersBorder === undefined ? {} : { prefersBorder }),
          ...(serverDigest === undefined ? {} : { serverDigest }),
        };
        return [
          {
            id,
            at: at(record),
            role: 'tool',
            text: `App from ${server}: ${tool}`,
            // `call` is the ACP call this app belongs to: the chat pairs the app with that call by id, never by guessing.
            data: { app, call: record.id },
            tools: { results: [record.id] },
          },
        ];
      }
      case 'compaction':
        return [
          {
            id,
            at: at(record),
            role: 'system',
            text: `Context compacted (${record.trigger}): ${tokens(record.tokensBefore)} before, ${tokens(record.tokensAfter)} after`,
          },
        ];
      case 'permission':
        return [
          {
            id,
            at: at(record),
            role: 'system',
            text:
              record.chose === undefined
                ? `Asked to allow: ${record.tool}`
                : `${record.auto === true ? 'Allowed once' : 'Chose'} “${record.chose}” for: ${record.tool}`,
          },
        ];
      case 'error':
        return [{ id, at: at(record), role: 'system', text: record.message }];
      default:
        return [];
    }
  });
}

/** One entry per model call that reported its token counts. The context-size updates (`used`/`size`) are not spend. */
export function transcriptUsage(records: readonly AcpRecord[]): readonly TurnUsage[] {
  const turns: TurnUsage[] = [];
  for (const { record } of identify(records)) {
    if (record.kind !== 'usage' || (record.inputTokens === undefined && record.outputTokens === undefined)) continue;
    turns.push({
      turn: turns.length + 1,
      at: at(record),
      inputTokens: record.inputTokens ?? 0,
      outputTokens: record.outputTokens ?? 0,
    });
  }
  return turns;
}

/** What the turn watch and the live readout read: what happened and when, never what was said. */
export function transcriptTail(records: readonly AcpRecord[]): readonly HarnessTailRecord[] {
  return identify(records).flatMap(({ record }): HarnessTailRecord[] => {
    const when = at(record);
    switch (record.kind) {
      case 'user':
        return [{ kind: 'message', role: 'user', at: when }];
      case 'assistant':
        return [{ kind: 'message', role: 'assistant', at: when }];
      case 'thought':
      case 'tool':
      case 'tool-update':
      case 'app':
      case 'permission':
        return [{ kind: 'work', at: when }];
      case 'turn':
        return [{ kind: 'turn', state: record.state, at: when }];
      case 'usage':
        return [
          {
            kind: 'usage',
            at: when,
            ...(record.inputTokens === undefined ? {} : { inputTokens: record.inputTokens }),
            ...(record.outputTokens === undefined ? {} : { outputTokens: record.outputTokens }),
            ...(record.used === undefined ? {} : { contextTokens: record.used }),
          },
        ];
      case 'compaction':
        return [
          {
            kind: 'compaction',
            at: when,
            trigger: record.trigger === 'manual' ? 'manual' : 'auto',
            ...(record.tokensBefore === undefined ? {} : { tokensBefore: record.tokensBefore }),
            ...(record.tokensAfter === undefined ? {} : { tokensAfter: record.tokensAfter }),
          },
        ];
      case 'error':
        return [{ kind: 'error', at: when }];
      default:
        return [];
    }
  });
}

/**
 * The stat `transcriptStamp` answers: it moves whenever the ferret's record grows or its newest record changes. `file` names
 * the transcript (the ferret and the agent's session, never a path), `size` is the number of records read, `mtimeMs` the newest
 * record's instant.
 */
export function stampOf(
  ferret: string,
  session: string | undefined,
  records: readonly AcpRecord[],
): { readonly file: string; readonly size: number; readonly mtimeMs: number } | undefined {
  const newest = records.at(-1);
  if (newest === undefined || session === undefined) return undefined;
  return { file: `acp:${ferret}:${session}`, size: records.length, mtimeMs: epoch(newest) };
}
