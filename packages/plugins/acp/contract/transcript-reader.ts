import type { KernelPorts, RedactionScope } from '@ferretry/kernel/contract';
import type { Harness, TranscriptEntry, TurnUsage } from '@ferretry/core-ferrets/contract';
import { instantFromEpochMs, milliseconds, type JsonValue } from '@ferretry/std';
import type { AcpApi, AcpRecord } from './index.ts';

/** The records one read of the transcript holds: the runner keeps them in a bounded tail, so this is its whole window. */
const WINDOW = 5000;
const POLL = milliseconds(1000);

const at = (record: AcpRecord) => instantFromEpochMs(Date.parse(record.at));

/**
 * What a person reads from the runner's `acp-v1` record of a ferret: the prompts it was sent, what the agent said, each
 * tool's call and result, what was asked of a person and what was chosen, and what went wrong. Reasoning, usage and turn
 * markers are not messages. An entry's id names its content (the record's time, kind and body, counted when the same
 * appears twice), so it is the same on every read however far the newest-records window has moved.
 */
export async function acpTranscriptEntries(records: readonly AcpRecord[]): Promise<readonly TranscriptEntry[]> {
  // Hashed with the platform's Web Crypto (a global: a contract imports no `node:` module).
  const bases = await Promise.all(
    records.map(async record => {
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(record)));
      return [...new Uint8Array(digest)]
        .map(byte => byte.toString(16).padStart(2, '0'))
        .join('')
        .slice(0, 20);
    }),
  );
  const seen = new Map<string, number>();
  const idOf = (index: number): string => {
    const base = bases[index] as string;
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return count === 1 ? base : `${base}-${count}`;
  };
  return records.flatMap((record, index): TranscriptEntry[] => {
    switch (record.kind) {
      case 'user':
        return [{ id: idOf(index), at: at(record), role: 'user', text: record.text }];
      case 'assistant':
        return [{ id: idOf(index), at: at(record), role: 'assistant', text: record.text }];
      case 'tool':
        return [
          {
            id: idOf(index),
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
            id: idOf(index),
            at: at(record),
            role: 'tool',
            text: record.output ?? record.status ?? '',
            data: { status: record.status ?? null },
            tools: { results: [record.id] },
          },
        ];
      case 'permission':
        return [
          {
            id: idOf(index),
            at: at(record),
            role: 'system',
            text:
              record.chose === undefined
                ? `Asked to allow: ${record.tool}`
                : `${record.auto === true ? 'Allowed once' : 'Chose'} “${record.chose}” for: ${record.tool}`,
          },
        ];
      case 'error':
        return [{ id: idOf(index), at: at(record), role: 'system', text: record.message }];
      default:
        return [];
    }
  });
}

/** One entry per turn that reported its token counts. The context-size updates (`used`/`size`) are not spend. */
export function acpTranscriptUsage(records: readonly AcpRecord[]): readonly TurnUsage[] {
  const turns: TurnUsage[] = [];
  for (const record of records) {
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

/** Every string inside a JSON value, masked (arrays and objects are walked; nothing else changes). */
export const maskJson = async (value: JsonValue, mask: (text: string) => Promise<string>): Promise<JsonValue> => {
  if (typeof value === 'string') return await mask(value);
  if (Array.isArray(value)) {
    const items: JsonValue[] = [];
    for (const item of value) items.push(await maskJson(item, mask));
    return items;
  }
  if (typeof value === 'object' && value !== null) {
    const fields: Array<[string, JsonValue]> = [];
    for (const [key, item] of Object.entries(value)) fields.push([key, await maskJson(item, mask)]);
    return Object.fromEntries(fields);
  }
  return value;
};

/** The scope's sliced `textAsync` when it has one (the event loop gets a turn between slices), else its `text`. */
const asyncMask =
  (scope: RedactionScope) =>
  async (text: string): Promise<string> =>
    scope.textAsync === undefined ? scope.text(text) : await scope.textAsync(text);

/**
 * The transcript and usage readers of a harness whose ferrets run on the ACP runner. They read the runner's own `acp-v1`
 * record through the port (nothing here opens a file) and mask every entry as it leaves: the runner hides what it handed
 * the agent, the kernel hides every other secret. A port that is not there reads as an empty transcript.
 */
export function acpHarnessReaders(
  kernel: Pick<KernelPorts, 'redaction' | 'clock'>,
  acp: () => AcpApi | undefined,
): Pick<Harness, 'transcript' | 'usage'> {
  const records = async (ferret: string) => (await acp()?.records(ferret, WINDOW)) ?? [];
  const entriesOf = async (ferret: string): Promise<readonly TranscriptEntry[]> => {
    const entries = await acpTranscriptEntries(await records(ferret));
    return await kernel.redaction.read(async scope => {
      const text = asyncMask(scope);
      const masked: TranscriptEntry[] = [];
      for (const entry of entries)
        masked.push({
          ...entry,
          ...(entry.text === undefined ? {} : { text: await text(entry.text) }),
          ...(entry.data === undefined ? {} : { data: await maskJson(entry.data, text) }),
        });
      return masked;
    });
  };
  return {
    transcript: {
      async read(ferret, after, limit) {
        const entries = await entriesOf(ferret);
        const cursor = after === undefined ? -1 : entries.findIndex(entry => entry.id === after);
        if (after !== undefined && cursor === -1) return [];
        const rest = entries.slice(cursor + 1);
        return limit === undefined ? rest : rest.slice(0, Math.max(0, Math.floor(limit)));
      },
      async find(ferret, id) {
        return (await entriesOf(ferret)).find(entry => entry.id === id);
      },
      async *follow(ferret, signal) {
        const seen = new Set<string>();
        while (!signal.aborted) {
          for (const entry of await entriesOf(ferret)) {
            if (signal.aborted) return;
            if (seen.has(entry.id)) continue;
            seen.add(entry.id);
            yield entry;
          }
          if (signal.aborted) return;
          try {
            // read-scoped: none — sleeps on the clock; reads no text
            await kernel.clock.sleep(POLL, signal);
          } catch (error) {
            if (!signal.aborted) throw error;
          }
        }
      },
    },
    usage: {
      async turns(ferret, since) {
        return acpTranscriptUsage(await records(ferret)).filter(turn => since === undefined || turn.at >= since);
      },
    },
  };
}
