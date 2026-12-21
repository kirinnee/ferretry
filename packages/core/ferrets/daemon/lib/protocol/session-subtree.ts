/**
 * A LEAD'S ONE-TABLE VIEW OF ITS SUB-FERRETS — `GET /v1/sessions/:sessionId/subtree` and `fy status --subtree`
 * (docs/pack-mode.md § Checking on your sub-ferrets).
 *
 * Each live descendant of a session is one row: who, on what model, in what state, on which card and PR, and the
 * one line it last said (its card's newest note or its newest message to the asking lead). The daemon builds the
 * rows from what it already holds — the sessions registry, the board's cards and PR cache, each ferret's outbox —
 * so a lead reads state it did not have to carry in its context.
 *
 * This file also owns the SUBTREE WALK over session records, shared by `fy stop` and the route: lineage is read
 * from the registry's `parent` links, never from a request.
 */
import type { Instant } from '@ferretry/std';
import { z } from 'zod';
import type {
  FerretIngestEvidence,
  FerretLiveRead,
  FerretLoginChange,
  FerretLoginTimeline,
} from '../../../contract/index.ts';
import { PrChecksSchema, PrStateSchema } from './board.ts';
import { InstantSchema, PositiveIntegerSchema } from './common.ts';
import { type SessionConfig, SessionConfigSchema, type SessionState, type SessionView } from './session.ts';
import { SessionStatusSchema } from './session-base.ts';

/** The longest a row's last line may be, in characters (code points, so an emoji is one), ellipsis included. */
export const SUBTREE_LAST_LINE_MAX = 100;

/** How many characters a row's last line has — the one rule the daemon cuts by and the schema checks by. */
export const lastLineLength = (text: string): number => [...text].length;

/** The four settled terminal states have no live work left; `kill_failed` is not one — it is still to be dealt with. */
export const SESSION_ENDED_STATUSES: ReadonlySet<string> = new Set(['completed', 'failed', 'stalled', 'stopped']);

/** How a row's session is doing, in a lead's words. */
const SubtreeStateSchema = z.enum(['running', 'waiting', 'needs-you', 'ended']);

/** Where a row's last line came from: a note on its card, or a message it sent to the asking lead. */
const SubtreeLastSourceSchema = z.enum(['note', 'message']);

export const SubtreeRowSchema = z.strictObject({
  id: z.string().min(1),
  /** The ferret's callsign; its task name when it has none. */
  callsign: z.string().min(1),
  parent: z.string().min(1).optional(),
  /** 1 for a child of the asked session, 2 for a grandchild, and so on. */
  depth: PositiveIntegerSchema,
  model: z.string().min(1),
  state: SubtreeStateSchema,
  /** The session's own status, for a reader who needs more than the four-way state. */
  status: SessionStatusSchema,
  /** The task it works on (`&F767`) and that task's lane; absent for a ferret with no task. */
  task: z.strictObject({ ref: z.string().min(1), lane: z.string().min(1).optional() }).optional(),
  /** The former name of `task`: read for one release, never written. */
  card: z.strictObject({ ref: z.string().min(1), lane: z.string().min(1).optional() }).optional(),
  /** The card's PR — the open one when there are several, else the newest — as the board's PR cache last read it. */
  pr: z
    .strictObject({
      number: PositiveIntegerSchema,
      url: z.string().min(1),
      state: PrStateSchema,
      draft: z.boolean(),
      checks: PrChecksSchema,
    })
    .optional(),
  /** The newest of the card's last note and the last message it sent to the asking lead, cut to one line. */
  last: z
    .strictObject({
      at: InstantSchema,
      source: SubtreeLastSourceSchema,
      text: z
        .string()
        .min(1)
        .refine(text => lastLineLength(text) <= SUBTREE_LAST_LINE_MAX, {
          message: `at most ${SUBTREE_LAST_LINE_MAX} characters`,
        }),
    })
    .optional(),
  /** When it ended; present exactly on an `ended` row. */
  endedAt: InstantSchema.optional(),
});

// ── The walk ─────────────────────────────────────────────────────────────────────────────────────

/** The session's parent, trimmed; a blank one is none. */
export function parentOf(view: SessionView): string | undefined {
  const parent = view.config.parent?.trim();
  return parent ? parent : undefined;
}

/** Sessions keyed by their trimmed id; the first record of a repeated id wins. */
export function sessionsById(sessions: readonly SessionView[]): Map<string, SessionView> {
  const byId = new Map<string, SessionView>();
  for (const view of sessions) {
    const id = view.config.id.trim();
    if (id && !byId.has(id)) byId.set(id, view);
  }
  return byId;
}

/**
 * Breadth-first subtree walk: every session at or under `rootId`, with how deep it sits (the root is 0). The
 * visited set makes a malformed parent cycle terminate.
 */
export function subtreeDepths(byId: ReadonlyMap<string, SessionView>, rootId: string): Map<string, number> {
  const children = new Map<string, string[]>();
  for (const view of byId.values()) {
    const parent = parentOf(view);
    const childId = view.config.id.trim();
    if (!parent || !childId) continue;
    const existing = children.get(parent);
    if (existing) existing.push(childId);
    else children.set(parent, [childId]);
  }

  const depth = new Map<string, number>();
  const queue: Array<{ id: string; depth: number }> = [{ id: rootId, depth: 0 }];
  for (let index = 0; index < queue.length; index += 1) {
    const next = queue[index]!;
    if (depth.has(next.id)) continue;
    depth.set(next.id, next.depth);
    for (const child of children.get(next.id) ?? []) {
      if (!depth.has(child)) queue.push({ id: child, depth: next.depth + 1 });
    }
  }
  return depth;
}

/**
 * The model a session is actually running, for display.
 *
 * Precedence: what the harness reported > the configured model > the wrapper's declared hint.
 */
export function displayModel(
  config: Pick<SessionConfig, 'model' | 'modelHint'>,
  state: Pick<SessionState, 'observedModel'>,
): string {
  return state.observedModel?.trim() || config.model?.trim() || config.modelHint.trim() || 'default';
}

/**
 * What a session's documents say for the insights index, as v4 passed it to analytics ingestion: the model the operator
 * SELECTED (`config.model`; `observedModel` is transcript evidence and never stands in for it) and the send counter
 * (`state.turn`), with the readings the state recorded. A value the document does not carry is `null`.
 */
export function ingestEvidence(
  config: Pick<SessionConfig, 'model'>,
  state: Pick<SessionState, 'turn' | 'startedAt' | 'contextWindow' | 'contextPercent' | 'contextTokens'>,
): FerretIngestEvidence {
  return {
    selectedModel: config.model ?? null,
    turns: state.turn,
    startedAt: state.startedAt ?? null,
    contextWindow: state.contextWindow ?? null,
    contextEndPercent: state.contextPercent ?? null,
    contextTokens: state.contextTokens ?? null,
  };
}

/**
 * What `GET /v1/ferrets/:ferretId/live` serves: the turns and the context of the ferret's own state document, as they
 * stand now. A ferret whose documents did not parse (`undefined`) states nothing, and nothing is `null`, never zero.
 */
export function liveRead(evidence: FerretIngestEvidence | undefined): FerretLiveRead {
  return {
    turns: evidence?.turns ?? null,
    contextPercent: evidence?.contextEndPercent ?? null,
    contextWindow: evidence?.contextWindow ?? null,
    contextTokens: evidence?.contextTokens ?? null,
  };
}

/**
 * The sign-in a session spent over time (`FerretsApi.loginTimeline`), from the launches its config records: every committed
 * launch names the LOGIN it spends and whether it opened a new conversation. The login it started on is the first launch's
 * (when that launch opened a conversation; one that continued an earlier conversation says nothing of the calls before it,
 * which are then `undefined`, never a runtime name read as a login), and each launch on another login is a change at its
 * `at`. A launch on the same login is no change at all. `transcripts` is how many conversations the launches name: more than
 * one means the current transcript does not hold the earlier one's spend. A session with no launch recorded (it launched before
 * they were) is on `current` all along unless it moved, whose history then cannot say who spent what. `undefined` when the
 * document does not parse (PARTIAL, never "never launched").
 */
export function loginTimeline(config: unknown, current: string | undefined): FerretLoginTimeline | undefined {
  const parsed = SessionConfigSchema.pick({ launches: true, launchesOpenedBefore: true, moves: true }).safeParse(
    config,
  );
  if (!parsed.success) return undefined;
  const launches = parsed.data.launches ?? [];
  const head = launches[0];
  if (head === undefined)
    return { first: (parsed.data.moves ?? []).length === 0 ? current : undefined, changes: [], transcripts: 1 };
  const first = head.fresh ? head.login : undefined;
  const changes: FerretLoginChange[] = [];
  let login = first;
  for (const launch of launches) {
    if (launch.login === login) continue;
    login = launch.login;
    changes.push({ at: launch.at as Instant, login });
  }
  // Conversations opened by launches no longer kept count too; a first launch that is not the start of a conversation continues
  // one the records do not name (an earlier one, or the one a dropped launch opened).
  const before = parsed.data.launchesOpenedBefore ?? 0;
  const opened = launches.filter(launch => launch.fresh).length + before;
  return { first, changes, transcripts: head.fresh || before > 0 ? opened : opened + 1 };
}

/** The session config with one more launch recorded (the newest 1 000 are kept); a document that is not an object is left alone. */
export function withLaunch(
  config: unknown,
  launch: { readonly at: string; readonly login?: string; readonly fresh: boolean },
): unknown {
  if (typeof config !== 'object' || config === null || Array.isArray(config)) return config;
  const prior = SessionConfigSchema.pick({ launches: true, launchesOpenedBefore: true }).safeParse(config);
  const kept = prior.success ? (prior.data.launches ?? []) : [];
  const dropped = kept.slice(0, Math.max(0, kept.length - 999));
  const before =
    (prior.success ? (prior.data.launchesOpenedBefore ?? 0) : 0) + dropped.filter(entry => entry.fresh).length;
  return {
    ...config,
    launches: [...kept.slice(-999), launch],
    ...(before === 0 ? {} : { launchesOpenedBefore: before }),
  };
}
