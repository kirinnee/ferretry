import type { LaunchRecord, LaunchRecordEntry } from '@ferretry/core-ferrets/contract';
import type { ContextFixedLoad, FixedLoadRow } from '../../../contract/index.ts';
import type { FoldSnapshot } from './fold-state.ts';
import { estimatedTokens, serverKey } from './tool-kind.ts';

/** The harness whose tool calls name an MCP server (`mcp__server__tool`) and a skill (the `Skill` tool). */
const NAMES_ITS_CALLS = 'claude-code';

function useOf(
  entry: LaunchRecordEntry,
  harness: string,
  fold: FoldSnapshot | undefined,
): { use: FixedLoadRow['use']; calls: number } {
  const table = entry.kind === 'mcp' ? fold?.servers : entry.kind === 'skill' ? fold?.skills : undefined;
  if (table === undefined || fold === undefined || harness !== NAMES_ITS_CALLS) return { use: 'not-tracked', calls: 0 };
  const key = serverKey(entry.name);
  const calls = Object.hasOwn(table, key) ? (table[key] as number) : 0;
  if (calls > 0) return { use: 'used', calls };
  // A full table may have left this name out: that is "not tracked", never "never called".
  return { use: fold.usesFull ? 'not-tracked' : 'never-used', calls: 0 };
}

/**
 * What every request of the ferret carries, from its launch record and its own first request. Pure.
 * Sizes are counted from the recorded bytes (estimated); the first request's context is measured.
 */
export function fixedLoadOf(input: {
  readonly ferret: ContextFixedLoad['ferret'];
  readonly harness: string;
  readonly fold: FoldSnapshot | undefined;
  readonly launch: LaunchRecord | undefined;
  readonly why: string;
}): ContextFixedLoad {
  const firstRequest = input.fold?.firstContext ?? null;
  if (input.launch === undefined)
    return {
      ferret: input.ferret,
      record: { status: 'none', why: input.why },
      firstRequest,
      rows: [],
      recorded: { tokens: 0, estimated: true },
      unrecorded: null,
    };
  const rows: FixedLoadRow[] = input.launch.entries.map(entry => ({
    kind: entry.kind,
    name: entry.name,
    ...(entry.source === undefined ? {} : { source: entry.source }),
    size: entry.bytes === null ? null : { tokens: estimatedTokens(entry.bytes), estimated: true as const },
    ...useOf(entry, input.harness, input.fold),
  }));
  rows.sort((a, b) => (b.size?.tokens ?? -1) - (a.size?.tokens ?? -1) || a.name.localeCompare(b.name));
  const recorded = rows.reduce((sum, row) => sum + (row.size?.tokens ?? 0), 0);
  return {
    ferret: input.ferret,
    record: { status: 'recorded', at: input.launch.at },
    firstRequest,
    rows,
    recorded: { tokens: recorded, estimated: true },
    // The recorded parts are counted at 4 bytes a token and can overshoot what the first request held: then it says nothing.
    unrecorded:
      firstRequest === null || recorded > firstRequest
        ? null
        : { tokens: firstRequest - recorded, estimated: true as const },
  };
}
