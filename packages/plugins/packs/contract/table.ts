/**
 * A LEAD'S ONE-TABLE VIEW OF ITS PACK — `GET /v1/ferrets/:ferretId/pack` and `fy pack` (docs/pack-mode.md § Checking
 * on your helpers). Today's `fy status --subtree`: the word is the lead's pack now (§1.2).
 *
 * Each live ferret below the asked one is one row: who, on what model, in what state, on which card and PR, and the one line
 * it last said. The daemon builds the rows from what Ferrets holds (its children and its sitrep lines), so a lead
 * reads state it did not have to carry in its context.
 */
import { FerretStateSchema } from '@ferretry/core-ferrets/contract';
import { InstantSchema, NonNegativeIntegerSchema, PositiveIntegerSchema } from '@ferretry/std';
import { z } from 'zod';

/** How long after it ended a ferret below still has a row, marked `ended`: long enough to read a result. */
export const PACK_ENDED_WINDOW_MS = 2 * 60 * 60_000;

/** The longest a row's last line may be, in characters (code points, so an emoji is one), ellipsis included. */
export const PACK_LAST_LINE_MAX = 100;

/** How many characters a row's last line has — the one rule the daemon cuts by and the schema checks by. */
export const lastLineLength = (text: string): number => [...text].length;

/** How a row's ferret is doing, in a lead's words. */
export const PackRowStateSchema = z.enum(['running', 'waiting', 'needs-you', 'ended']);
export type PackRowState = z.infer<typeof PackRowStateSchema>;

/** The task a row's ferret works on: its reference and the lane it sits in. */
const PackRowTaskSchema = z.strictObject({ ref: z.string().min(1), lane: z.string().min(1).optional() });

/**
 * What a ferret has spent, as USAGE read it (`UsageApi.sessionSpend`: the Context view's own fold, so both show one number).
 * Counts are measured. `costUsd` is the sum of the calls Usage could price: a FLOOR when `unpricedCalls` is above zero or
 * `partial` is set, and while the ferret still runs it is a running figure the reader marks `~`. A cost that could not be
 * priced at all has no `costUsd` and says why in `costWhy`; it is never a zero. A session Usage has not read yet, or cannot,
 * has no `spend` at all: the row's `spendWhy` says which.
 */
export const PackSpendSchema = z.strictObject({
  /** Gross input tokens over every turn (cache reads and writes included). */
  inputTokens: NonNegativeIntegerSchema,
  outputTokens: NonNegativeIntegerSchema,
  /** The part of `inputTokens` served from the cache. */
  cachedInputTokens: NonNegativeIntegerSchema,
  turns: NonNegativeIntegerSchema,
  /** Dollars at the prices in force when Usage priced the session; absent while unpriced (see `costWhy`). */
  costUsd: z.number().finite().nonnegative().optional(),
  /** Calls whose cost is NOT in `costUsd` (no rate for their model, or none named). */
  unpricedCalls: PositiveIntegerSchema.optional(),
  /** Why a cost is missing, or only a floor. */
  costWhy: z.string().min(1).optional(),
  /** Set when the session is read only so far (still being read, or cut by a limit): every figure here is a floor. */
  partial: z.string().min(1).optional(),
});
export type PackSpend = z.infer<typeof PackSpendSchema>;

/**
 * How full the context window is. `now` is the last reading of a live ferret; `last` is the final one of an ended
 * ferret. It is NOT a peak: the peak is not recorded per ferret yet (`contextWhy` on the row says so).
 */
export const PackContextSchema = z.strictObject({
  percent: z.number().finite().min(0).max(100),
  basis: z.enum(['now', 'last']),
  tokens: NonNegativeIntegerSchema.optional(),
  window: PositiveIntegerSchema.optional(),
});
export type PackContext = z.infer<typeof PackContextSchema>;

export const PackRowSchema = z.strictObject({
  id: z.string().min(1),
  /** The ferret's name. */
  name: z.string().min(1),
  parent: z.string().min(1).optional(),
  /** 1 for a child of the asked ferret, 2 for a grandchild, and so on. */
  depth: PositiveIntegerSchema,
  /** The model it runs (what it was started with; `default` when it named none), as today's table showed. */
  model: z.string().min(1),
  state: PackRowStateSchema,
  /** The ferret's own state, for a reader who needs more than the four-way row state. */
  ferretState: FerretStateSchema,
  /** The task it works on (`&F767`) and that task's lane, as its task line says. */
  task: PackRowTaskSchema.optional(),
  /** The task's PR — the open one when there are several, else the newest — as the board's PR cache last read it. */
  pr: z
    .strictObject({
      number: PositiveIntegerSchema,
      url: z.string().min(1),
      state: z.enum(['unknown', 'open', 'closed', 'merged']),
      draft: z.boolean(),
      checks: z.enum(['none', 'pending', 'passing', 'failing']),
      /** When GitHub says it was opened, and merged, as the board's PR cache holds them; absent when the cache has no such time. */
      openedAt: InstantSchema.optional(),
      mergedAt: InstantSchema.optional(),
    })
    .optional(),
  /** The newest line a plugin added to its sitrep, cut to one line. */
  last: z
    .strictObject({
      at: InstantSchema,
      source: z.enum(['note', 'message']),
      text: z
        .string()
        .min(1)
        .refine(text => lastLineLength(text) <= PACK_LAST_LINE_MAX, {
          message: `at most ${PACK_LAST_LINE_MAX} characters`,
        }),
    })
    .optional(),
  /** When it ended; present exactly on an `ended` row. */
  endedAt: InstantSchema.optional(),
  /** What it has spent. Optional so an older reader keeps parsing; absent, `spendWhy` says why. */
  spend: PackSpendSchema.optional(),
  /** One plain sentence on why `spend` is absent (never read, or its harness cannot be asked). */
  spendWhy: z.string().min(1).optional(),
  /** Set when the caller may not read this ferret's spend (Usage's per-ferret reach): no number was sent, and the pack total leaves it out. */
  spendHidden: z.literal(true).optional(),
  /** How full its context is; absent, `contextWhy` says why. */
  context: PackContextSchema.optional(),
  contextWhy: z.string().min(1).optional(),
});
export type PackRow = z.infer<typeof PackRowSchema>;

/** The asked ferret as the tree's root: a row at depth 0, read like the rest but not one of `rows`. */
export const PackSelfRowSchema = PackRowSchema.extend({ depth: NonNegativeIntegerSchema });
export type PackSelfRow = z.infer<typeof PackSelfRowSchema>;

/**
 * A ferret ABOVE the asked one: its parent (`above` 1), that one's parent (2), up to the first ferret nobody started. It is read
 * like any row (name, model, state, figures), but is not a member of the pack: the pack's totals leave it out. `spendHidden`
 * says when the caller may not read its figures.
 */
export const PackAncestorRowSchema = PackRowSchema.omit({ depth: true }).extend({ above: PositiveIntegerSchema });
export type PackAncestorRow = z.infer<typeof PackAncestorRowSchema>;

export const PackTableSchema = z.strictObject({
  root: z.strictObject({ id: z.string().min(1), name: z.string().min(1) }),
  /** When the daemon read the rows. */
  at: InstantSchema,
  /** The window an ended ferret stays listed for. */
  endedWindowMs: NonNegativeIntegerSchema,
  /** The asked ferret itself (depth 0), so a reader can draw the whole tree and total the pack; absent in an older table. */
  self: PackSelfRowSchema.optional(),
  /** The ferrets above the asked one, oldest first (the one nobody started, then down to the asked ferret's parent). Absent or empty when it has none, or the caller may not see them. */
  ancestors: z.array(PackAncestorRowSchema).optional(),
  /** Tree order: a ferret, then its own helpers, then the next sibling. */
  rows: z.array(PackRowSchema),
});
export type PackTable = z.infer<typeof PackTableSchema>;

/** What happened in a pack, in the words of the State changes log. */
export const PACK_EVENT_KINDS = ['started', 'ended', 'pr-opened', 'merged', 'idle'] as const;
export const PackEventKindSchema = z.enum(PACK_EVENT_KINDS);
export type PackEventKind = z.infer<typeof PackEventKindSchema>;

/** The most events one read may ask for, and what it gets without asking. */
export const PACK_EVENTS_MAX = 200;
export const PACK_EVENTS_DEFAULT = 50;

export const PackEventSchema = z.strictObject({
  at: InstantSchema,
  /** The ferret the line is about. */
  ferret: z.string().min(1),
  kind: PackEventKindSchema,
  /** A short sentence: names and numbers only, never a ferret's own words. */
  text: z.string().min(1),
});
export type PackEvent = z.infer<typeof PackEventSchema>;

/** What is true of a ferret right now but has no time of its own to date it by (see {@link PackEventsSchema}). */
export const PACK_STATUS_KINDS = ['asked', 'ci-failing', 'pr-open', 'pr-merged'] as const;
export const PackStatusKindSchema = z.enum(PACK_STATUS_KINDS);
export type PackStatusKind = z.infer<typeof PackStatusKindSchema>;
/** The most current-status lines one read returns. */
export const PACK_STATUS_MAX = 50;

export const PackStatusSchema = z.strictObject({
  ferret: z.string().min(1),
  kind: PackStatusKindSchema,
  /** A short sentence in the present tense: names and numbers only. */
  text: z.string().min(1),
});
export type PackStatus = z.infer<typeof PackStatusSchema>;

/**
 * `GET /v1/ferrets/:ferretId/pack/events?limit=` — the pack's state changes, newest first, each dated by ITS OWN source:
 * a ferret's birth and state changes by the Ferrets record, a PR's opening and merge by the times GitHub gave the board.
 * `total` counts every event, so the app can say how many a `limit` left out.
 *
 * What the daemon can only say is TRUE NOW — a failing check (GitHub gives no time for it), a question waiting on you (the
 * ask's time is not read here), a PR whose opening time the board never cached — is `status`: current lines with no time,
 * never an event dated by some other clock. `statusTotal` counts every such line before the cut at {@link PACK_STATUS_MAX}.
 */
export const PackEventsSchema = z.strictObject({
  root: z.strictObject({ id: z.string().min(1), name: z.string().min(1) }),
  at: InstantSchema,
  total: NonNegativeIntegerSchema,
  events: z.array(PackEventSchema),
  status: z.array(PackStatusSchema).default([]),
  statusTotal: NonNegativeIntegerSchema.default(0),
});
export type PackEvents = z.infer<typeof PackEventsSchema>;
