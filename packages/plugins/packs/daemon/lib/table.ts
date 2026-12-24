/**
 * THE PACK TABLE A LEAD READS (`GET /v1/ferrets/:ferretId/pack`, `fy pack`; docs/pack-mode.md). Today's subtree table.
 *
 * Everything here is read from facts the caller hands in — the ferrets Ferrets holds, each one's sitrep lines and its
 * open blockers, and what each last sent the asking ferret (`sent`: ONE queue read for the whole table) — in ONE pass, at most {@link PackTableLimits.concurrency} reads at once. THE EXCERPTS ARE MASKED WHOLE
 * BEFORE THEY ARE CUT, in one redaction batch per table, and a redactor that fails withholds every excerpt
 * ({@link readPackTable}). Nothing here reads a secret store itself: `redact` is the kernel's `Redaction.read`.
 *
 * Lineage comes from the ferrets' `parent` links and nothing else: the request names only the root.
 */
import type { FerretState, FerretSummary, SitrepLine } from '@ferretry/core-ferrets/contract';
import type { SessionSpend } from '@ferretry/plugin-usage/contract';
import { type Instant, InstantSchema, instantFromEpochMs } from '@ferretry/std';
import {
  PACK_ENDED_WINDOW_MS,
  PACK_LAST_LINE_MAX,
  type PackAncestorRow,
  type PackRow,
  type PackRowState,
  type PackTable,
} from '../../contract/index.ts';
import { mapBounded } from './bounded.ts';
import type { LastSent } from './last-sent.ts';
import { type PackFigures, spendOf, unreadWhy } from './figures.ts';

/** One member of the pack, in tree order. */
export interface PackMember {
  readonly ferret: FerretSummary;
  readonly depth: number;
}

const parentOf = (ferret: FerretSummary): string | undefined => {
  const parent = ferret.parent?.trim();
  return parent ? parent : undefined;
};

/** Ferrets keyed by their trimmed id; the first record of a repeated id wins. */
function ferretsById(ferrets: readonly FerretSummary[]): Map<string, FerretSummary> {
  const byId = new Map<string, FerretSummary>();
  for (const ferret of ferrets) {
    const id = ferret.id.trim();
    if (id && !byId.has(id)) byId.set(id, ferret);
  }
  return byId;
}

/**
 * Breadth-first walk: every ferret at or under `rootId`, with how deep it sits (the root is 0). The visited set
 * makes a malformed parent cycle terminate.
 */
function packDepths(byId: ReadonlyMap<string, FerretSummary>, rootId: string): Map<string, number> {
  const children = new Map<string, string[]>();
  for (const ferret of byId.values()) {
    const parent = parentOf(ferret);
    const childId = ferret.id.trim();
    if (!parent || !childId) continue;
    const existing = children.get(parent);
    if (existing) existing.push(childId);
    else children.set(parent, [childId]);
  }
  const depth = new Map<string, number>();
  const queue: Array<{ id: string; depth: number }> = [{ id: rootId, depth: 0 }];
  for (let index = 0; index < queue.length; index += 1) {
    const next = queue[index];
    if (next === undefined) continue;
    if (depth.has(next.id)) continue;
    depth.set(next.id, next.depth);
    for (const child of children.get(next.id) ?? [])
      if (!depth.has(child)) queue.push({ id: child, depth: next.depth + 1 });
  }
  return depth;
}

const isEnded = (ferret: FerretSummary): boolean => ferret.state === 'stopped';

/**
 * The ferrets ABOVE `rootId`: its parent, that one's parent, and so on up to the first ferret nobody started, oldest
 * first. The walk stops at a parent no longer held (purged) and at a loop (no daemon writes one, but the visited set
 * makes a malformed record end the walk instead of ending the daemon). `mayShow` is asked of each, nearest first, and the
 * chain is cut at the first refusal, so what is returned is always one unbroken line down to the asked ferret.
 */
export function packAncestors(
  ferrets: readonly FerretSummary[],
  root: FerretSummary,
  mayShow: (id: string) => boolean = () => true,
): readonly FerretSummary[] {
  const byId = ferretsById(ferrets);
  const seen = new Set<string>([root.id.trim()]);
  const up: FerretSummary[] = [];
  for (let id = parentOf(root); id !== undefined && !seen.has(id); ) {
    const ferret = byId.get(id);
    if (ferret === undefined || !mayShow(id)) break;
    seen.add(id);
    up.push(ferret);
    id = parentOf(ferret);
  }
  return up.reverse();
}

/**
 * The ferrets to list: every live one, and every one that ended inside `windowMs`, in tree order (a ferret, then its
 * own helpers, then the next sibling; siblings by name). An ended ferret with no readable end time cannot be shown to
 * be recent, so it is left out. A descendant of a left-out ferret still has its row.
 */
export function packMembers(
  ferrets: readonly FerretSummary[],
  rootId: string,
  nowMs: number,
  windowMs: number = PACK_ENDED_WINDOW_MS,
): readonly PackMember[] {
  const byId = ferretsById(ferrets);
  const depths = packDepths(byId, rootId);
  const recent = (ferret: FerretSummary): boolean => {
    if (!isEnded(ferret)) return true;
    const endedMs = Date.parse(ferret.stateAt);
    return !Number.isNaN(endedMs) && nowMs - endedMs <= windowMs;
  };
  // Each member's sort key is the names from the root down to it, so comparing keys element by element lists a
  // ferret directly before its own descendants.
  const keyOf = (id: string): readonly string[] => {
    const key: string[] = [];
    for (let current = byId.get(id); current && current.id.trim() !== rootId; ) {
      key.unshift(`${current.name.toLowerCase()}\u0000${current.id}`);
      const parent = parentOf(current);
      current = parent === undefined ? undefined : byId.get(parent);
    }
    return key;
  };
  return [...depths]
    .filter(([id]) => id !== rootId)
    .flatMap(([id, depth]) => {
      const ferret = byId.get(id);
      return ferret !== undefined && recent(ferret) ? [{ ferret, depth, key: keyOf(id) }] : [];
    })
    .sort((a, b) => {
      for (let index = 0; index < Math.min(a.key.length, b.key.length); index += 1) {
        const order = (a.key[index] ?? '').localeCompare(b.key[index] ?? '');
        if (order !== 0) return order;
      }
      return a.key.length - b.key.length;
    })
    .map(({ ferret, depth }) => ({ ferret, depth }));
}

/** The first non-blank line of `text`, whitespace collapsed and cut to `max` characters with an ellipsis. */
export function oneLine(text: string, max: number = PACK_LAST_LINE_MAX): string {
  const first =
    text
      .split('\n')
      .map(line => line.trim())
      .find(line => line !== '') ?? '';
  const collapsed = first.replace(/\s+/gu, ' ');
  const characters = [...collapsed];
  return characters.length <= max
    ? collapsed
    : `${characters
        .slice(0, max - 1)
        .join('')
        .trimEnd()}…`;
}

/**
 * How a ferret is doing, in a lead's words. `needs-you` is an idle ferret with an open ask naming it as the
 * blocker; `waiting` is an idle one; `running` is starting or working.
 */
export function packRowState(state: FerretState, blockers: number): PackRowState {
  if (state === 'stopped') return 'ended';
  if (state === 'idle') return blockers > 0 ? 'needs-you' : 'waiting';
  return 'running';
}

/** What a row last said, before it is masked or cut: the whole text. */
interface LastCandidate {
  readonly at: Instant;
  readonly source: 'note' | 'message';
  readonly text: string;
}

/**
 * What a ferret itself reported: a line kind that says what it wrote. A task line is its task, not a report; a `turn` line
 * is the daemon's ("2 messages are waiting to be typed", "Waiting on your answer") and not something the ferret said.
 */
const isReport = (line: SitrepLine): boolean => line.kind !== 'card' && line.kind !== 'task' && line.kind !== 'turn';

/**
 * The newest of a ferret's own reports, in full: its reporting sitrep lines and the newest message it sent the asking ferret
 * (`sent`); a note wins a tie.
 */
function newestLine(
  ferret: FerretSummary,
  lines: readonly SitrepLine[],
  sent: LastSent | undefined,
): LastCandidate | undefined {
  // A line with no time of its own is dated by when the ferret last changed state.
  const changed = InstantSchema.safeParse(ferret.stateAt);
  const said: LastCandidate[] = sent === undefined ? [] : [{ at: sent.at, source: 'message', text: sent.text }];
  return lines
    .filter(line => isReport(line) && line.text.trim() !== '')
    .flatMap((line): LastCandidate[] => {
      const at = line.at ?? (changed.success ? changed.data : undefined);
      return at === undefined
        ? []
        : [{ at, source: line.kind === 'note' ? ('note' as const) : ('message' as const), text: line.text }];
    })
    .concat(said)
    .reduce<LastCandidate | undefined>(
      (best, next) =>
        best === undefined ||
        Date.parse(next.at) > Date.parse(best.at) ||
        (Date.parse(next.at) === Date.parse(best.at) && next.source === 'note' && best.source !== 'note')
          ? next
          : best,
      undefined,
    );
}

/** The task a ferret works on, from its task sitrep line: the reference it carries and the lane it sits in. */
function taskOf(lines: readonly SitrepLine[]): PackRow['task'] {
  const line = lines.find(candidate => candidate.kind === 'card' && candidate.ref !== undefined);
  return line?.ref === undefined
    ? undefined
    : { ref: line.ref, ...(line.lane === undefined ? {} : { lane: line.lane }) };
}

/** The task's PR, from the same task line. */
export function prOf(lines: readonly SitrepLine[]): PackRow['pr'] {
  return lines.find(candidate => candidate.kind === 'card' && candidate.ref !== undefined)?.pr;
}

/** What a row says when the caller may not read that ferret's spend. */
export const SPEND_HIDDEN_WHY = 'Not shown to this device.';

/** The text shown in place of an excerpt that could not be masked. */
export const EXCERPT_WITHHELD = '[excerpt withheld]';

/** The bounds on one table's excerpt work (today's `SUBTREE_LIMITS`). */
export interface PackTableLimits {
  /** Sitrep reads at the same time. */
  readonly concurrency: number;
  /** Rows that get an excerpt at all; the rest are listed without one. Live rows are served before ended ones. */
  readonly excerptRows: number;
  /** Of those rows, how many may be recently ended ones. */
  readonly endedRows: number;
  /** Excerpt text, in UTF-8 bytes, masked across the whole table. */
  readonly textBytes: number;
  /** Excerpt text, in UTF-8 bytes, for any one row: a longer candidate gets no excerpt rather than a cut one. */
  readonly rowBytes: number;
}

export const PACK_TABLE_LIMITS: PackTableLimits = {
  concurrency: 4,
  excerptRows: 64,
  endedRows: 8,
  textBytes: 8 * 1024 * 1024,
  rowBytes: 1024 * 1024,
};

/**
 * The members that get an excerpt: live ones in tree order up to `excerptRows`, then recently ended ones up to
 * `endedRows` and whatever room is left. Returns their positions in `members`.
 */
function excerptEligible(members: readonly PackMember[], limits: PackTableLimits): ReadonlySet<number> {
  const positions = members.map((_, index) => index);
  const live = positions.filter(index => !isEnded((members[index] as PackMember).ferret));
  const ended = positions.filter(index => isEnded((members[index] as PackMember).ferret));
  const liveChosen = live.slice(0, limits.excerptRows);
  const endedChosen = ended.slice(0, Math.min(limits.endedRows, Math.max(0, limits.excerptRows - liveChosen.length)));
  return new Set([...liveChosen, ...endedChosen]);
}

/** What one table is read from. */
export interface PackTableReads {
  /** The ferret the table is for. */
  readonly root: FerretSummary;
  /** Every ferret that may be in the pack (the root's descendants are found by their parent links). */
  readonly ferrets: readonly FerretSummary[];
  /** One member's sitrep lines and how many open asks name it as their blocker; `undefined` when it has none. */
  sitrep(ferret: string): Promise<{ readonly lines: readonly SitrepLine[]; readonly blockers: number } | undefined>;
  /**
   * Masks every secret in each WHOLE text, in order, under ONE vault open. It rejects when it cannot be sure, and the
   * table then withholds its excerpts rather than show text it did not scrub.
   */
  redact(texts: readonly string[]): Promise<readonly string[]>;
  /**
   * The model a member is actually running (the harness's report, then its configured model; `FerretsApi.displayModel`),
   * or `undefined` when it cannot say, and the row then shows the model it was started with.
   */
  model?(ferret: string): Promise<string | undefined>;
  /**
   * One member's context fullness (`readFigures`), read only for the members that get an excerpt: the same bound, so a pack
   * of 60 live and 300 ended ferrets costs at most {@link PackTableLimits.excerptRows} reads. The rest say, in a sentence,
   * that they were not read.
   */
  figures?(ferret: string, ended: boolean): Promise<PackFigures>;
  /**
   * What every member has spent, as Usage reads it (`UsageApi.sessionSpend`), in ONE call for the whole pack: it answers at
   * once from cached folds and never reads a transcript, so it needs no bound. `undefined` means Usage is off; a rejection
   * means it could not be asked, and every row says so.
   */
  spend?(ferrets: readonly string[]): Promise<ReadonlyMap<string, SessionSpend> | undefined>;
  /**
   * Whether the CALLER may read this member's spend (Usage's own per-ferret reach, `ferretReach`). Asking for the pack is
   * not that permission. A member it refuses is never sent to Usage and its row carries no number, only
   * {@link SPEND_HIDDEN_WHY}. Absent, every member is readable (a person's table).
   */
  mayReadSpend?(ferret: string): boolean;
  /**
   * Whether the CALLER may see this ferret ABOVE the asked one at all (the same lineage test that let it ask for the pack).
   * A refusal cuts the line of ancestors there. Absent, every ancestor is shown (a person's table).
   */
  mayShowAbove?(ferret: string): boolean;
  /**
   * The newest message each of these members sent the ASKING ferret (the owner's view: the pack's root), in ONE read for the whole
   * table (`lastSentBy` over that one ferret's queue). A member it does not list sent none. It is asked only for the members that
   * get an excerpt, and a rejection reads as none: the note and the sitrep lines still say what they can.
   */
  sent?(members: readonly string[]): Promise<ReadonlyMap<string, LastSent>>;
  readonly nowMs: number;
  readonly endedWindowMs?: number;
}

/** What the pack's shape and state need and nothing else: its members in tree order, and each one's sitrep. */
export interface PackFacts {
  /** The asked ferret first (depth 0), then everything under it. */
  readonly members: readonly PackMember[];
  /** Each member's sitrep lines and open-ask count, in the same order; `undefined` when it has none or could not be read. */
  readonly sitreps: readonly ({ readonly lines: readonly SitrepLine[]; readonly blockers: number } | undefined)[];
}

/**
 * The facts the state log reads, and the first thing the table reads: the members and their sitreps, in at most
 * {@link PackTableLimits.concurrency} reads at once. No model, no figures, no excerpts and no redaction — a reader that needs
 * only who is in the pack and what state it is in (a PR, an open ask) never pays for the rest.
 */
export async function readPackFacts(
  reads: Pick<PackTableReads, 'root' | 'ferrets' | 'sitrep' | 'nowMs' | 'endedWindowMs'>,
  limits: PackTableLimits = PACK_TABLE_LIMITS,
): Promise<PackFacts> {
  // The asked ferret is read like the rest (depth 0) so the Pack view can draw it as the tree's root; it leaves `rows` and
  // becomes `self`, so every existing reader of `rows` sees what it saw.
  const below = packMembers(reads.ferrets, reads.root.id.trim(), reads.nowMs, reads.endedWindowMs);
  const members: readonly PackMember[] = [{ ferret: reads.root, depth: 0 }, ...below];
  const sitreps = await mapBounded(members, limits.concurrency, async ({ ferret }) => {
    try {
      return await reads.sitrep(ferret.id);
    } catch {
      return undefined;
    }
  });
  return { members, sitreps };
}

/**
 * The table for `reads.root`: its live pack and the recently ended. THE EXCERPTS ARE MASKED BEFORE THEY ARE CUT (today's
 * `subtree.ts`): each whole candidate goes through ONE redaction batch for the table and only then to one line, because
 * masking after the cut misses a secret that straddles it. If the redactor fails, no excerpt is shown at all
 * ({@link EXCERPT_WITHHELD}), never the raw text. The reads are bounded: {@link PackTableLimits}.
 */
export async function readPackTable(
  reads: PackTableReads,
  limits: PackTableLimits = PACK_TABLE_LIMITS,
): Promise<PackTable> {
  const facts = await readPackFacts(reads, limits);
  // The ferrets above the asked one are read like the rest but come LAST, so every bound below serves the pack first.
  const above = packAncestors(reads.ferrets, reads.root, reads.mayShowAbove);
  const aboveSitreps = await mapBounded(above, limits.concurrency, async ferret => {
    try {
      return await reads.sitrep(ferret.id);
    } catch {
      return undefined;
    }
  });
  const members: readonly PackMember[] = [...facts.members, ...above.map(ferret => ({ ferret, depth: 0 }))];
  const sitreps = [...facts.sitreps, ...aboveSitreps];
  const models = await mapBounded(members, limits.concurrency, async ({ ferret }) => {
    try {
      return await reads.model?.(ferret.id);
    } catch {
      return undefined;
    }
  });
  // The bounds are the whole table's, the asked ferret's included: it is read FIRST (it is the first member, live or ended like
  // any other), and its row and its bytes count against the same caps as everyone's, so a table can never mask more than the
  // limits say.
  const eligible = excerptEligible(members, limits);
  const figures = await mapBounded(members, limits.concurrency, async ({ ferret }, index) => {
    if (reads.figures === undefined || !eligible.has(index)) return undefined;
    try {
      return await reads.figures(ferret.id, isEnded(ferret));
    } catch {
      return undefined;
    }
  });
  const mayRead = (ferret: string): boolean => reads.mayReadSpend?.(ferret) ?? true;
  const spends = await readSpends(
    reads,
    members.filter(({ ferret }) => mayRead(ferret.id)),
  );
  let remaining = limits.textBytes;
  // What each member sent the asking ferret: one read, for the members that get an excerpt and are in the pack (not above it).
  const reporters = members.flatMap(({ ferret }, index) =>
    eligible.has(index) && index < facts.members.length ? [ferret.id] : [],
  );
  const sentBy: ReadonlyMap<string, LastSent> =
    reads.sent === undefined || reporters.length === 0
      ? new Map()
      : await reads.sent(reporters).catch((): ReadonlyMap<string, LastSent> => new Map());
  const candidates = members.map((member, index) => {
    // What a ferret above said is not shown: only names, ids, states and figures, like the rest of what a caller may see of it.
    if (!eligible.has(index) || index >= facts.members.length) return undefined;
    const candidate = newestLine(member.ferret, sitreps[index]?.lines ?? [], sentBy.get(member.ferret.id));
    if (candidate === undefined) return undefined;
    const bytes = new TextEncoder().encode(candidate.text).length;
    if (bytes > limits.rowBytes || bytes > remaining) return undefined;
    remaining -= bytes;
    return candidate;
  });
  const lasts = await excerpts(candidates, reads.redact);
  const built = members.map(({ ferret, depth }, index) => {
    const lines = sitreps[index]?.lines ?? [];
    const state = packRowState(ferret.state, sitreps[index]?.blockers ?? 0);
    const parent = parentOf(ferret);
    const task = taskOf(lines);
    const pr = prOf(lines);
    const last = lasts[index];
    const measured = figures[index];
    const spent = mayRead(ferret.id)
      ? spendOf(spends.found?.get(ferret.id), spends.why)
      : { spendWhy: SPEND_HIDDEN_WHY, spendHidden: true as const };
    return {
      id: ferret.id,
      name: ferret.name,
      ...(parent === undefined ? {} : { parent }),
      depth,
      model: models[index] ?? ferret.model ?? 'default',
      state,
      ferretState: ferret.state,
      ...(task === undefined ? {} : { task }),
      ...(pr === undefined ? {} : { pr }),
      ...(last === undefined ? {} : { last }),
      ...(state === 'ended' ? { endedAt: ferret.stateAt } : {}),
      ...(reads.spend === undefined ? {} : spent),
      ...(reads.figures === undefined ? {} : (measured ?? unreadWhy(limits.excerptRows))),
    };
  });
  const [self, ...rest] = built;
  const rows = rest.slice(0, facts.members.length - 1);
  // A ferret above names its own parent only when that parent is in the line too: the oldest one the caller may see must not
  // leak the id of one it may not.
  const shownAbove = new Set<string>(above.map(ferret => ferret.id));
  const ancestors = rest.slice(facts.members.length - 1).map(({ depth: _depth, parent, ...row }, index) => ({
    ...row,
    ...(parent !== undefined && shownAbove.has(parent) ? { parent } : {}),
    above: above.length - index,
  })) as PackAncestorRow[];
  return {
    root: { id: reads.root.id, name: reads.root.name },
    at: instantFromEpochMs(reads.nowMs),
    endedWindowMs: reads.endedWindowMs ?? PACK_ENDED_WINDOW_MS,
    ...(self === undefined ? {} : { self }),
    ...(ancestors.length === 0 ? {} : { ancestors }),
    rows: rows as PackRow[],
  };
}

/** Usage's reading of every member in one call, or the sentence every row says when there is none. */
async function readSpends(
  reads: Pick<PackTableReads, 'spend'>,
  members: readonly PackMember[],
): Promise<{ readonly found?: ReadonlyMap<string, SessionSpend>; readonly why: string }> {
  if (reads.spend === undefined) return { why: 'Usage is off, so no spend is read.' };
  try {
    if (members.length === 0) return { why: 'Usage gave no reading for this ferret.' };
    const found = await reads.spend(members.map(({ ferret }) => ferret.id));
    return found === undefined
      ? { why: 'Usage is off, so no spend is read.' }
      : { found, why: 'Usage gave no reading for this ferret.' };
  } catch {
    return { why: 'Usage could not be asked just now, so no spend is shown.' };
  }
}

/** Every candidate masked whole in ONE batch, then cut to a line; a redactor that fails withholds them all. */
async function excerpts(
  candidates: readonly (LastCandidate | undefined)[],
  redact: PackTableReads['redact'],
): Promise<PackRow['last'][]> {
  const present = candidates.flatMap((candidate, index) => (candidate === undefined ? [] : [{ candidate, index }]));
  if (present.length === 0) return candidates.map(() => undefined);
  const masked = await redact(present.map(({ candidate }) => candidate.text)).catch(() => undefined);
  const safe = masked?.length === present.length ? masked : undefined;
  const lasts: PackRow['last'][] = candidates.map(() => undefined);
  present.forEach(({ candidate, index }, position) => {
    if (safe === undefined) {
      lasts[index] = { at: candidate.at, source: candidate.source, text: EXCERPT_WITHHELD };
      return;
    }
    const text = oneLine(safe[position] as string);
    lasts[index] = text === '' ? undefined : { at: candidate.at, source: candidate.source, text };
  });
  return lasts;
}
