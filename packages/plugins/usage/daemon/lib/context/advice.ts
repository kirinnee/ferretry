import type { FerretId, LaunchRecord, LaunchRecordEntry } from '@ferretry/core-ferrets/contract';
import type {
  ContextEvidence,
  ContextFixedLoad,
  ContextInsight,
  ContextMember,
  ContextRepeat,
  ContextSubFerret,
  ContextTurn,
  ContextUnreferenced,
  FixedLoadRow,
} from '../../../contract/index.ts';
import { estimatedTokens, serverKey, type Snapshot } from './fold.ts';

/** What one answer names of the repeated reads, the unread large results and the helpers. */
export const REPEATS_SHOWN = 12;
export const UNREFERENCED_SHOWN = 8;
export const SUB_FERRETS_SHOWN = 60;
const EVIDENCE_SHOWN = 8;
const NAMES_SHOWN = 6;
const AGAIN = { file: 'read again', url: 'fetched again', command: 'run again' } as const;

export interface RepeatsAnswer {
  readonly repeats: readonly ContextRepeat[];
  readonly repeatsTotal: number;
  /** What every repeated file's avoidable reads added (estimated tokens). */
  readonly avoidable: number;
  /** A table filled up and dropped its smallest rows: the list is a floor. */
  readonly partial: boolean;
  readonly unreferenced: readonly ContextUnreferenced[];
  /** The reads that EARNED `avoidable`, the largest file's first. */
  readonly earned: readonly ContextEvidence[];
  readonly earnedTotal: number;
}

/**
 * THE SAME READ AGAIN, across a pack: a part of a file (path AND range), a URL, or a command that only reads, by the key
 * Conversation hashed it to, never by name. `extra` is what every read after the first added (the mean result times the reads
 * beyond one); `avoidable` is the part that came within ONE stretch of one ferret's context, where the earlier read was still there.
 */
export function repeatsOf(sources: readonly { id: FerretId; fold: Snapshot }[]): RepeatsAnswer {
  const files = new Map<
    string,
    {
      label: string;
      kind: ContextRepeat['kind'];
      reads: number;
      tokens: number;
      avoidable: number;
      ferrets: Set<string>;
      turns: { ferret: FerretId; turn: number }[];
    }
  >();
  const groups: { avoidable: number; label: string; items: ContextEvidence[]; total: number }[] = [];
  const unreferenced: ContextUnreferenced[] = [];
  let partial = false;
  for (const { id, fold } of sources) {
    partial ||= fold.readsDropped > 0;
    for (const row of Object.values(fold.reads)) {
      const file = files.get(row.key) ?? {
        label: row.label,
        kind: row.kind,
        reads: 0,
        tokens: 0,
        avoidable: 0,
        ferrets: new Set<string>(),
        turns: [],
      };
      const avoidable = row.count > 1 ? (row.tokens * (row.count - 1)) / row.count : 0;
      file.reads += row.count;
      file.tokens += row.tokens;
      file.avoidable += avoidable;
      file.ferrets.add(id);
      for (const read of row.reads)
        if (file.turns.length < EVIDENCE_SHOWN) file.turns.push({ ferret: id, turn: read.turn });
      files.set(row.key, file);
      if (row.count > 1) {
        const first = row.reads[0]?.turn ?? 0;
        groups.push({
          avoidable,
          label: row.label,
          total: row.count - 1,
          items: row.reads.slice(1).map(read => ({
            ferret: id,
            turn: read.turn,
            detail:
              `${row.label} ${AGAIN[row.kind]}; first read at turn ${String(first)} and still in the context.`.slice(
                0,
                300,
              ),
            tokens: { tokens: read.tokens, estimated: true },
          })),
        });
      }
    }
    for (const big of fold.big)
      if (!big.touched)
        unreferenced.push({
          ferret: id,
          turn: big.turn,
          label: big.label,
          tokens: { tokens: big.tokens, estimated: true },
        });
  }
  const repeated = [...files.values()]
    .filter(file => file.reads > 1)
    .map(
      (file): ContextRepeat => ({
        kind: file.kind,
        label: file.label,
        times: file.reads,
        ferrets: file.ferrets.size,
        extra: { tokens: Math.round((file.tokens * (file.reads - 1)) / file.reads), estimated: true },
        avoidable: { tokens: Math.round(file.avoidable), estimated: true },
        turns: file.turns,
      }),
    )
    .sort((a, b) => b.extra.tokens - a.extra.tokens || a.label.localeCompare(b.label));
  groups.sort((a, b) => b.avoidable - a.avoidable || a.label.localeCompare(b.label));
  return {
    earned: groups.flatMap(group => group.items).slice(0, EVIDENCE_SHOWN),
    earnedTotal: groups.reduce((sum, group) => sum + group.total, 0),
    repeats: repeated.slice(0, REPEATS_SHOWN),
    repeatsTotal: repeated.length,
    avoidable: repeated.reduce((sum, file) => sum + file.avoidable.tokens, 0),
    partial,
    unreferenced: unreferenced
      .sort((a, b) => b.tokens.tokens - a.tokens.tokens || a.label.localeCompare(b.label))
      .slice(0, UNREFERENCED_SHOWN),
  };
}

/** One ferret of the scope, with what its read made of it. */
export interface Folded {
  readonly member: ContextMember;
  readonly fold: Snapshot;
}

/** A helper's brief down (the first message its parent wrote), result up (what its `signal done` wrote) and what it spent. */
export function subFerretsOf(
  folded: readonly Folded[],
  resultBytes: ReadonlyMap<string, number>,
): { rows: readonly ContextSubFerret[]; total: number } {
  const helpers = folded.filter(entry => entry.member.parent !== undefined);
  const rows = helpers.slice(0, SUB_FERRETS_SHOWN).map(({ member, fold }): ContextSubFerret => {
    const result = resultBytes.get(member.id);
    return {
      ferret: member.id,
      name: member.name,
      parent: member.parent as NonNullable<typeof member.parent>,
      brief: fold.firstUserBytes === null ? null : { tokens: estimatedTokens(fold.firstUserBytes), estimated: true },
      result: result === undefined ? null : { tokens: estimatedTokens(result), estimated: true },
      turns: fold.totals.turns,
      costUsdMicros: fold.totals.calls > 0 && fold.totals.unpricedCalls === 0 ? fold.totals.costMicros : null,
      peak: fold.peak?.tokens ?? null,
    };
  });
  return { rows, total: helpers.length };
}

// ── fixed load ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A launch is written just before the harness starts: a first event this close before it still belongs to the launch. */
const LAUNCH_SKEW_MS = 5_000;

function useOf(
  entry: LaunchRecordEntry,
  harness: string,
  fold: Snapshot | undefined,
  scope: { launchAt: number; whole: boolean; complete: boolean },
): { use: FixedLoadRow['use']; calls: number | null } {
  const table = entry.kind === 'mcp' ? fold?.servers : entry.kind === 'skill' ? fold?.skills : undefined;
  // Only the harness whose tool calls name a server and a skill can say; for any other nothing is tracked.
  if (table === undefined || fold === undefined || harness !== 'claude-code') return { use: 'not-tracked', calls: 0 };
  const key = serverKey(entry.name);
  const row = Object.hasOwn(table, key) ? table[key] : undefined;
  // Absence is "never used" only when everything that could have called it was read, in full, for this launch.
  const absent = { use: scope.complete && !fold.usesFull ? ('never-used' as const) : ('unknown' as const), calls: 0 };
  if (row === undefined) return absent;
  if (scope.whole) return { use: 'used', calls: row.calls };
  // A resumed ferret: only calls made since this launch count, and only a call with a time can be placed.
  if (row.untimed || row.lastAt === null) return { use: 'unknown', calls: 0 };
  if (row.lastAt < scope.launchAt) return absent;
  return { use: 'used', calls: row.firstAt !== null && row.firstAt >= scope.launchAt ? row.calls : null };
}

/**
 * What every request of the ferret carries, from its launch record (sizes counted from bytes: estimated) and its own first
 * request (measured). What the ferret CALLED is scoped to the recorded launch; a transcript read in part says "unknown" where
 * it would say "never used".
 */
export function fixedLoadOf(input: {
  readonly ferret: FerretId;
  readonly harness: string;
  readonly fold: Snapshot | undefined;
  readonly status: ContextMember['status'];
  readonly launch: LaunchRecord | undefined;
  readonly why: string;
}): ContextFixedLoad {
  const { fold, launch } = input;
  if (launch === undefined)
    return {
      ferret: input.ferret,
      record: { status: 'none', why: input.why },
      firstRequest: fold?.firstContext ?? null,
      rows: [],
      recorded: { tokens: 0, estimated: true },
      unrecorded: null,
    };
  const launchAt = Date.parse(launch.at);
  const first = fold?.firstAt;
  const whole = Number.isFinite(launchAt) && (first === undefined || first >= launchAt - LAUNCH_SKEW_MS);
  const scope = { launchAt, whole, complete: input.status === 'read' };
  const firstRequest = whole ? (fold?.firstContext ?? null) : null;
  const rows: FixedLoadRow[] = launch.entries.map(entry => ({
    kind: entry.kind,
    name: entry.name,
    ...(entry.source === undefined ? {} : { source: entry.source }),
    size: entry.bytes === null ? null : { tokens: estimatedTokens(entry.bytes), estimated: true as const },
    ...useOf(entry, input.harness, fold, scope),
  }));
  rows.sort((a, b) => (b.size?.tokens ?? -1) - (a.size?.tokens ?? -1) || a.name.localeCompare(b.name));
  const recorded = rows.reduce((sum, row) => sum + (row.size?.tokens ?? 0), 0);
  return {
    ferret: input.ferret,
    record: { status: 'recorded', at: launch.at },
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

// ── insights ───────────────────────────────────────────────────────────────────────────────────────────────────────────

const MIN_REPEAT_SAVINGS = 2_000;
const MIN_MISS_SAVINGS = 10_000;

/** The cache-miss reasons a person can change: a first call and a compaction are the cost of working. */
const AVOIDABLE_MISSES = {
  'ttl-gap': {
    words: 'a pause longer than the cache lives',
    rule: 'Keep a long task moving: avoid pausing more than 5 minutes between model requests, because the prompt cache expires and the whole context is billed again.',
  },
  'settings-change': {
    words: 'settings changed',
    rule: 'Do not change the model, effort or tools in the middle of a long task: a change discards the prompt cache and bills the whole context again.',
  },
  'model-switch': {
    words: 'the model changed',
    rule: 'Stay on one model for a task: switching models mid-task discards the prompt cache and bills the whole context again.',
  },
} as const;

const list = (names: readonly string[]): string =>
  names.length <= NAMES_SHOWN
    ? names.join(', ')
    : `${names.slice(0, NAMES_SHOWN).join(', ')} and ${String(names.length - NAMES_SHOWN)} more`;

function repeatInsight(answer: RepeatsAnswer): ContextInsight[] {
  if (answer.avoidable < MIN_REPEAT_SAVINGS) return [];
  const total = answer.repeatsTotal;
  return [
    {
      id: 'repeat-read',
      kind: 'repeat-read',
      title: `${String(total)} ${total === 1 ? 'read was' : 'reads were'} repeated in the same context`,
      detail: `A read that repeats while the earlier one is still in the context adds the same result twice. ${answer.repeats
        .slice(0, 3)
        .map(repeat => `${repeat.label} ×${String(repeat.times)}`)
        .join(', ')}.`,
      savings: { tokens: answer.avoidable, estimated: true },
      evidence: answer.earned.slice(0, EVIDENCE_SHOWN),
      evidenceTotal: answer.earnedTotal,
      rule: 'Read a file, a URL or a command output once per task and keep what you need from it; do not read it again unless it changed.',
    },
  ];
}

function missInsights(turns: readonly ContextTurn[], total: number): ContextInsight[] {
  return (Object.keys(AVOIDABLE_MISSES) as (keyof typeof AVOIDABLE_MISSES)[]).flatMap(reason => {
    const hit = turns
      .filter(turn => turn.miss?.reason === reason)
      .sort((a, b) => (b.miss?.tokens ?? 0) - (a.miss?.tokens ?? 0) || a.n - b.n);
    const tokens = hit.reduce((sum, turn) => sum + (turn.miss?.tokens ?? 0), 0);
    if (tokens < MIN_MISS_SAVINGS) return [];
    const { words, rule } = AVOIDABLE_MISSES[reason];
    return [
      {
        id: `cache-miss:${reason}`,
        kind: 'cache-miss' as const,
        title: `Cache missed ${String(hit.length)} ${hit.length === 1 ? 'time' : 'times'}: ${words}`,
        detail: `${String(tokens)} tokens of input were written to the cache again instead of read from it${
          total > turns.length ? `, counting only the newest ${String(turns.length)} of ${String(total)} turns` : ''
        }.`,
        savings: { tokens, estimated: false },
        evidence: hit.slice(0, EVIDENCE_SHOWN).map(turn => ({
          ferret: turn.ferret,
          turn: turn.n,
          detail: (turn.miss?.detail ?? words).slice(0, 300),
          tokens: { tokens: turn.miss?.tokens ?? 0, estimated: false },
        })),
        evidenceTotal: hit.length,
        rule,
      },
    ];
  });
}

/** A server or skill the launch loaded and the ferret never used: its size is not known (the harness's own prompt holds it). */
function idleInsight(fixed: ContextFixedLoad, kind: 'mcp' | 'skill'): ContextInsight[] {
  const names = fixed.rows.filter(row => row.kind === kind && row.use === 'never-used').map(row => row.name);
  if (names.length === 0) return [];
  const mcp = kind === 'mcp';
  const plural = names.length === 1 ? '' : 's';
  return [
    {
      id: `unused-${kind}`,
      kind: mcp ? 'unused-mcp' : 'unused-skill',
      title: `${String(names.length)} ${mcp ? 'MCP server' : 'skill'}${plural} loaded, never ${mcp ? 'called' : 'used'}`,
      detail: `${list(names)}: loaded at launch and ${mcp ? 'not called once' : 'not loaded once'} by this ferret. ${
        mcp ? 'Their tool definitions ride in every request.' : 'Each is listed in every request.'
      } The size is not known: it is part of the harness's own prompt, which no launch records.`,
      savings: null,
      evidence: [],
      evidenceTotal: 0,
      rule: `Do not load the ${list(names)} ${mcp ? 'MCP server(s)' : 'skill(s)'} for work that does not ${mcp ? 'call' : 'use'} them.`,
    },
  ];
}

/**
 * WHAT TO CHANGE, from a measured count or an exact match and never from a guess about wording. Sized savings come first, largest
 * first; one whose size is not known (a server loaded and never called) follows. Nothing here files anything.
 */
export function insightsOf(input: {
  readonly turns: readonly ContextTurn[];
  readonly turnsTotal: number;
  readonly repeats: RepeatsAnswer;
  readonly fixedLoad: ContextFixedLoad;
}): readonly ContextInsight[] {
  const sized = [...repeatInsight(input.repeats), ...missInsights(input.turns, input.turnsTotal)].sort(
    (a, b) => (b.savings?.tokens ?? 0) - (a.savings?.tokens ?? 0) || a.id.localeCompare(b.id),
  );
  return [...sized, ...idleInsight(input.fixedLoad, 'mcp'), ...idleInsight(input.fixedLoad, 'skill')];
}
