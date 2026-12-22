import type { LaunchRecord, LaunchRecordEntry } from '@ferretry/core-ferrets/contract';
import type { ContextFixedLoad, ContextMember, FixedLoadRow } from '../../../contract/index.ts';
import type { FoldSnapshot } from './fold-state.ts';
import { estimatedTokens, serverKey } from './tool-kind.ts';

/** The harness whose tool calls name an MCP server (`mcp__server__tool`) and a skill (the `Skill` tool). */
const NAMES_ITS_CALLS = 'claude-code';

/** A launch is written just before the harness starts: a first event this close before it still belongs to the launch. */
const LAUNCH_SKEW_MS = 5_000;

/** What the transcript can say about THIS launch: its start, whether the whole transcript is this launch, and whether it was read in full. */
interface Scope {
  readonly launchAt: number;
  /** The transcript began inside this launch: every call in it is this launch's. A resumed ferret's earlier calls are not. */
  readonly whole: boolean;
  readonly complete: boolean;
}

function useOf(
  entry: LaunchRecordEntry,
  harness: string,
  fold: FoldSnapshot | undefined,
  scope: Scope,
): { use: FixedLoadRow['use']; calls: number | null } {
  const table = entry.kind === 'mcp' ? fold?.servers : entry.kind === 'skill' ? fold?.skills : undefined;
  if (table === undefined || fold === undefined || harness !== NAMES_ITS_CALLS) return { use: 'not-tracked', calls: 0 };
  const key = serverKey(entry.name);
  const row = Object.hasOwn(table, key) ? table[key] : undefined;
  // Absence is "never used" only when everything that could have called it was read, in full, for this launch.
  const absent = (): { use: FixedLoadRow['use']; calls: number } => ({
    use: scope.complete && !fold.usesFull ? 'never-used' : 'unknown',
    calls: 0,
  });
  if (row === undefined) return absent();
  if (scope.whole) return { use: 'used', calls: row.calls };
  // A resumed ferret: only calls made since this launch count, and only a call with a time can be placed.
  if (row.untimed || row.lastAt === null) return { use: 'unknown', calls: 0 };
  if (row.lastAt < scope.launchAt) return absent();
  return { use: 'used', calls: row.firstAt !== null && row.firstAt >= scope.launchAt ? row.calls : null };
}

/**
 * What every request of the ferret carries, from its launch record and its own first request. Pure.
 * Sizes are counted from the recorded bytes (estimated); the first request's context is measured. What the ferret CALLED is
 * scoped to the recorded launch: after a resume, the earlier launches' calls and first request are not this launch's, and
 * a transcript that was read only in part, or not at all, says "unknown" where it would otherwise say "never used".
 */
export function fixedLoadOf(input: {
  readonly ferret: ContextFixedLoad['ferret'];
  readonly harness: string;
  readonly fold: FoldSnapshot | undefined;
  readonly status: ContextMember['status'];
  readonly launch: LaunchRecord | undefined;
  readonly why: string;
}): ContextFixedLoad {
  const launchAt = input.launch === undefined ? Number.NaN : Date.parse(input.launch.at);
  const first = input.fold?.firstAt;
  const whole = Number.isFinite(launchAt) && (first === undefined || first >= launchAt - LAUNCH_SKEW_MS);
  const scope: Scope = { launchAt, whole, complete: input.status === 'read' };
  const firstRequest = whole ? (input.fold?.firstContext ?? null) : null;
  if (input.launch === undefined)
    return {
      ferret: input.ferret,
      record: { status: 'none', why: input.why },
      firstRequest: input.fold?.firstContext ?? null,
      rows: [],
      recorded: { tokens: 0, estimated: true },
      unrecorded: null,
    };
  const rows: FixedLoadRow[] = input.launch.entries.map(entry => ({
    kind: entry.kind,
    name: entry.name,
    ...(entry.source === undefined ? {} : { source: entry.source }),
    size: entry.bytes === null ? null : { tokens: estimatedTokens(entry.bytes), estimated: true as const },
    ...useOf(entry, input.harness, input.fold, scope),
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
