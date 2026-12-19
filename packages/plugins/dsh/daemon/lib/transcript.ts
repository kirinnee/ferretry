import { createHash } from 'node:crypto';
import type { AcpRecord } from '@ferretry/plugin-acp/contract';
import type { TranscriptEntry, TurnUsage } from '@ferretry/core-ferrets/contract';
import { instantFromEpochMs } from '@ferretry/std';

const at = (record: AcpRecord) => instantFromEpochMs(Date.parse(record.at));

/**
 * What a person reads from the runner's `acp-v1` record of this ferret: the prompts it was sent, what the agent said, each tool's
 * call and result, what was asked of a person and what was chosen, and what went wrong. Reasoning, usage and turn markers are not
 * messages. An entry's id names its content (the record's time, kind and body, counted when the same appears twice), so it is the
 * same on every read however far the newest-records window has moved.
 */
export function transcriptEntries(records: readonly AcpRecord[]): readonly TranscriptEntry[] {
  const seen = new Map<string, number>();
  const idOf = (record: AcpRecord): string => {
    const base = createHash('sha256').update(JSON.stringify(record)).digest('hex').slice(0, 20);
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return count === 1 ? base : `${base}-${count}`;
  };
  return records.flatMap((record): TranscriptEntry[] => {
    switch (record.kind) {
      case 'user':
        return [{ id: idOf(record), at: at(record), role: 'user', text: record.text }];
      case 'assistant':
        return [{ id: idOf(record), at: at(record), role: 'assistant', text: record.text }];
      case 'tool':
        return [
          {
            id: idOf(record),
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
            id: idOf(record),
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
            id: idOf(record),
            at: at(record),
            role: 'system',
            text:
              record.chose === undefined
                ? `Asked to allow: ${record.tool}`
                : `${record.auto === true ? 'Allowed once' : 'Chose'} “${record.chose}” for: ${record.tool}`,
          },
        ];
      case 'error':
        return [{ id: idOf(record), at: at(record), role: 'system', text: record.message }];
      default:
        return [];
    }
  });
}

/** One entry per turn that reported its token counts. The context-size updates (`used`/`size`) are not spend. */
export function transcriptUsage(records: readonly AcpRecord[]): readonly TurnUsage[] {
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
