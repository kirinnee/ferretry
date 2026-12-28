import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';
import {
  AgendaIdSchema,
  AskFullSchema,
  AskIdSchema,
  AskRowSchema,
  AskItemSchema,
  AskListSnapshotSchema,
  MAX_AGENDA_SUBJECT_LENGTH,
} from '@ferretry/core-asks/contract/v2';
import { FerretIdSchema } from '@ferretry/core-ferrets/contract';

/** The id the daemon agenda goes by: the daemon's own ledger for notices that belong to no ferret. */
export const DAEMON_AGENDA_ID = 'machine-agenda';

// ─── agenda mode, per ferret ─────────────────────────────────────────────────────────────────────────────────────
/** `PATCH /v1/ferrets/:ferret/agenda-mode`: whether a ferret is told to keep an agenda. */
export const AgendaModePatchSchema = z.strictObject({ enabled: z.boolean() });
export type AgendaModePatch = z.infer<typeof AgendaModePatchSchema>;

export const AgendaModeSchema = z.strictObject({
  enabled: z.boolean(),
  /** A running ferret was instructed at launch, so a change reaches it only at its next launch. */
  restartRequired: z.boolean(),
  note: z.string().min(1),
});
export type AgendaMode = z.infer<typeof AgendaModeSchema>;

export const AgendaModePatchResultSchema = z.strictObject({
  ferret: FerretIdSchema,
  enabled: z.boolean(),
  restartRequired: z.boolean(),
  note: z.string().min(1),
});
export type AgendaModePatchResult = z.infer<typeof AgendaModePatchResultSchema>;

// ─── the roll-up ─────────────────────────────────────────────────────────────────────────────────────────────────
export const AGENDA_OPEN_MAX_LIMIT = 500;
export const AGENDA_OPEN_DEFAULT_LIMIT = 200;

/**
 * `view=summary` answers every item as a LIST ROW: the long prose a list row never draws (the situation, what is decided and
 * still open, the impact, the context, the main tab, the ferret's own tabs, the folded detail) is left off, and the row
 * stays whole for what a task draws and answers with (title, why, ask and options, questions, form fields, versions
 * and the revisions' names). A row is about a kilobyte, so a lead's whole roll-up is small enough to hold on the device
 * and to ask again for the cost of a header. The full item is the ferret's board read, on a tap. Absent, every item is
 * whole, as the CLI and the connector read it.
 */
export const AGENDA_OPEN_SUMMARY = 'summary';

/** The item fields a summary row leaves off (and each revision's `previous`): prose a list row never draws. */
export const AGENDA_SUMMARY_OMITS = [
  'premise',
  'decided',
  'stillOpen',
  'impact',
  'context',
  'whereWeAre',
  'tabs',
  'detail',
] as const;

export const AgendaOpenQuerySchema = z.strictObject({
  after: z.string().min(1).max(128).optional(),
  limit: z.number().int().min(1).max(AGENDA_OPEN_MAX_LIMIT).optional(),
  view: z.literal(AGENDA_OPEN_SUMMARY).optional(),
});
export type AgendaOpenQuery = z.infer<typeof AgendaOpenQuerySchema>;

/** One ferret's asks in the roll-up: every ask still open or parked (snoozed or replied). */
export const AgendaOpenSessionSchema = z.strictObject({
  sessionId: z.string().min(1),
  items: z.array(AskItemSchema).min(1).max(20),
});
export type AgendaOpenSession = z.infer<typeof AgendaOpenSessionSchema>;

/** One page, in ferret-id order. A ferret is never split across pages; `next` is the `after` for the following page. */
export const AgendaOpenPageSchema = z.strictObject({
  sessions: z.array(AgendaOpenSessionSchema),
  next: z.string().min(1).optional(),
  /** The read behind this page hit its cap (5 pages of 200 open asks): the oldest asks of the machine are not in it. */
  truncated: z.literal(true).optional(),
});
export type AgendaOpenPage = z.infer<typeof AgendaOpenPageSchema>;

// ─── clearing the agent ferrets' backlog ─────────────────────────────────────────────────────────────────────────
export const AGENDA_CLEAR_AGENTS_NOTE = 'cleared: agent-ferret backlog';
export const AgendaClearAgentsRequestSchema = z.strictObject({
  dryRun: z.boolean().optional(),
  /** Only this ferret's items, whatever its mode: a person is stopping it. */
  ferret: z.string().min(1).max(200).optional(),
});
export type AgendaClearAgentsRequest = z.infer<typeof AgendaClearAgentsRequestSchema>;
/** How many asks the call dismissed (or, on a dry run, would), on how many agent ferrets' agendas. */
export const AgendaClearAgentsResultSchema = z.strictObject({
  cleared: z.number().int().nonnegative(),
  ferrets: z.number().int().nonnegative(),
});
export type AgendaClearAgentsResult = z.infer<typeof AgendaClearAgentsResultSchema>;

// ─── the daemon agenda ───────────────────────────────────────────────────────────────────────────────────────────
/** The machine's own asks; `truncated` when a read hit its cap, so the list says "there is more" instead of dropping asks silently. */
export const DaemonAgendaSchema = AskListSnapshotSchema.extend({ truncated: z.literal(true).optional() });
export type DaemonAgenda = z.infer<typeof DaemonAgendaSchema>;
/** What an owner verb on the daemon agenda answers: the board, and `replayed` when it was already applied for that request id. */
export const DaemonAgendaAnswerSchema = z.intersection(
  DaemonAgendaSchema,
  z.object({ replayed: z.literal(true).optional() }),
);
export type DaemonAgendaAnswer = z.infer<typeof DaemonAgendaAnswerSchema>;
/** The owner's few verbs on the daemon agenda: dismiss, snooze, unsnooze, resolve. Raising and editing are the daemon's. */
export const DaemonAgendaActionSchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('dismiss'),
    id: z.string().regex(/^A[1-9][0-9]*$/u),
    note: z.string().max(64_000).optional(),
  }),
  z.strictObject({ action: z.literal('snooze'), id: z.string().regex(/^A[1-9][0-9]*$/u), until: InstantSchema }),
  z.strictObject({ action: z.literal('unsnooze'), id: z.string().regex(/^A[1-9][0-9]*$/u) }),
  z.strictObject({
    action: z.literal('resolve'),
    id: z.string().regex(/^A[1-9][0-9]*$/u),
    note: z.string().max(64_000).optional(),
  }),
]);
export type DaemonAgendaAction = z.infer<typeof DaemonAgendaActionSchema>;

// ─── buzz ────────────────────────────────────────────────────────────────────────────────────────────────────────
/** The only moments the phone buzzes (docs/notifications.md): a stop, a deadline, a buzzed notice, a snooze wake, a card's ask. */
export const BUZZ_KINDS = ['stopped', 'deadline', 'notice', 'snooze-wake', 'card-ask', 'approve-on-phone'] as const;
export const BuzzKindSchema = z.enum(BUZZ_KINDS);
export type BuzzKind = z.infer<typeof BuzzKindSchema>;

/** One line of `state/agenda/buzzes.jsonl`: the ledger that keeps a moment from buzzing twice. Holds no endpoint or key. */
export const BuzzRecordSchema = z.strictObject({
  format: z.literal(1),
  key: z.string().min(1),
  at: InstantSchema,
  kind: BuzzKindSchema,
  ferret: FerretIdSchema.optional(),
  ask: z.string().min(1).optional(),
  title: z.string().min(1),
  enrolled: z.number().int().nonnegative(),
});
export type BuzzRecord = z.infer<typeof BuzzRecordSchema>;

/** `state/agenda/seen.json`: when the owner last saw each ask, so an unread badge can clear. */
export const AGENDA_SEEN_FORMAT = 1;
export const SeenFileSchema = z.strictObject({
  format: z.literal(AGENDA_SEEN_FORMAT),
  seen: z.record(z.string(), z.record(z.string(), InstantSchema)),
});
export type SeenFile = z.infer<typeof SeenFileSchema>;

/**
 * `state/agenda/notices.json`: since when a notice counts on this machine (the first start with this rule: written once, never moved), and which
 * words of a notice that only tells the owner has seen. The notice itself stays open: its raiser finds it again by its key and ends it.
 */
export const NoticesFileSchema = z.strictObject({
  format: z.literal(1),
  since: InstantSchema,
  seen: z.record(z.string(), z.strictObject({ version: z.number().int().positive(), at: InstantSchema })),
});
export type NoticesFile = z.infer<typeof NoticesFileSchema>;

/** The most notices one look or one press may name: more than any list draws at once. */
export const NOTICES_ACT_MAX = 200;

/**
 * `POST /v1/agenda/notices`: `seen` for the told ones that were drawn and left, `got-it` for the one press on the old ones. Each is named with the
 * version of the words that were drawn: one with newer words is left as it is.
 */
export const NoticesActSchema = z.strictObject({
  act: z.enum(['seen', 'got-it']),
  asks: z
    .array(z.strictObject({ id: AskIdSchema, version: z.number().int().positive() }))
    .min(1)
    .max(NOTICES_ACT_MAX),
});
export type NoticesAct = z.infer<typeof NoticesActSchema>;
/** The ones that need nothing more now, also when another device was first; one that is not in it is still as it was. */
export const NoticesActedSchema = z.strictObject({ done: z.array(AskIdSchema) });
export type NoticesActed = z.infer<typeof NoticesActedSchema>;

/** `config/agenda.yaml`: nothing here widens authority or spend. */
export const AgendaConfigSchema = z.strictObject({
  /** Agenda mode for new ferrets (a ferret's own recorded switch wins). */
  agendaMode: z.boolean().default(true),
  /** A ferret whose reply asks the owner to act without raising an ask is reminded once. */
  agendaNudge: z.boolean().default(true),
  /** An ask's `neededBy` within this many hours buzzes once. */
  deadlineWarnHours: z.number().positive().default(3),
});
export type AgendaConfig = z.infer<typeof AgendaConfigSchema>;

// ─── seen: the owner opened an ask ───────────────────────────────────────────────────────────────────────────────
/** The tag an ask's buzz goes out under, and where a tap on it opens: Asks' (core), because Access sends that buzz. */
export { agendaAskBuzzTag, askBuzzPath } from '@ferretry/core-asks/contract/v2';
/** The tag a stop's buzz goes out under: it is about the ferret, not one ask. */
export const agendaStopBuzzTag = (ferret: string): string => `agenda-${ferret}`;

/** The ask's own page in the Inbox (`/agenda/:ferret/:ask`). A buzz opens the ferret's chat instead (`agendaNotificationPath`). */
export const agendaAskPath = (ferret: string, ask: string): string =>
  `/agenda/${encodeURIComponent(ferret)}/${encodeURIComponent(ask)}`;

/**
 * `POST /v1/push/seen`: the owner opened an ask in the app, so its buzz comes down on every OTHER device. Names the ask
 * and nothing more; which device asked is the credential's, never the body's.
 */
export const PushSeenRequestSchema = z.strictObject({
  /** A board's id: a ferret's, or the daemon agenda's. */
  sessionId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u, 'a board id'),
  agendaId: z.string().regex(/^A[1-9][0-9]*$/u, 'an ask id is A and a number'),
});
export type PushSeenRequest = z.infer<typeof PushSeenRequestSchema>;

/** The most tags one `seen` answers (an ask's own, and the ferret's stop tag). */
export const PUSH_SEEN_MAX_TAGS = 8;
const BuzzTagSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[^\p{Cc}\p{Cf}\s]+$/u);
/** Whether a clear went out, and the tags it named (empty when nothing of that ask's was still up). */
export const PushSeenResponseSchema = z.strictObject({
  cleared: z.boolean(),
  tags: z.array(BuzzTagSchema).max(PUSH_SEEN_MAX_TAGS),
});
export type PushSeenResponse = z.infer<typeof PushSeenResponseSchema>;

// ─── the per-ferret switch ───────────────────────────────────────────────────────────────────────────────────────
/** `state/agenda/modes.json`: each ferret's own recorded agenda mode. A recorded value always wins over the default. */
export const AGENDA_MODES_FORMAT = 1;
export const ModesFileSchema = z.strictObject({
  format: z.literal(AGENDA_MODES_FORMAT),
  modes: z.record(z.string(), z.strictObject({ enabled: z.boolean(), at: InstantSchema })),
});
export type ModesFile = z.infer<typeof ModesFileSchema>;

// ─── the turn-end check's cap ───────────────────────────────────────────────────────────────────────────────────
/**
 * `state/agenda/nudges.json`: the one turn-end nudge each ferret may hold. A ferret listed here has been nudged and no
 * message but Agenda's own has reached it since, so it is never nudged again (the loop guard that survives a restart).
 */
export const AGENDA_NUDGES_FORMAT = 1;
export const NudgesFileSchema = z.strictObject({
  format: z.literal(AGENDA_NUDGES_FORMAT),
  nudged: z.record(z.string(), z.strictObject({ sendId: z.string().min(1), at: InstantSchema })),
});
export type NudgesFile = z.infer<typeof NudgesFileSchema>;

// ─── the rest nudge's counters ──────────────────────────────────────────────────────────────────────────────────
/**
 * `state/agenda/rest-nudges.json`: for each ferret, each item resting on it that has been nudged: the rest it was nudged
 * in (`since`, when this daemon first saw the item resting; 0 nudges = seen, not yet nudged), how many nudges that rest has had, when the last went, and its send id. A
 * count is written BEFORE its send, so a restart never nudges an item more often than its cap allows.
 */
export const AGENDA_REST_NUDGES_FORMAT = 1;
export const RestNudgeRecordSchema = z.strictObject({
  since: InstantSchema,
  nudges: z.number().int().nonnegative(),
  at: InstantSchema,
  sendId: z.string().min(1),
});
export type RestNudgeRecord = z.infer<typeof RestNudgeRecordSchema>;
export const RestNudgesFileSchema = z.strictObject({
  format: z.literal(AGENDA_REST_NUDGES_FORMAT),
  ferrets: z.record(z.string(), z.record(z.string(), RestNudgeRecordSchema)),
});
export type RestNudgesFile = z.infer<typeof RestNudgesFileSchema>;

/** The push text limits (a lock screen shows little): title and body are clipped at a word. Asks' (core), which sends the ask buzz. */
export { AGENDA_PUSH_BODY_LENGTH, AGENDA_PUSH_TITLE_LENGTH } from '@ferretry/core-asks/contract/v2';

// ─── the open summary a ferret's row carries ──────────────────────────────────────────────────────────────────────
/**
 * A ferret's open asks, as its list row carries them: what makes a conversation read as UNREAD until the owner has
 * dealt with it. It is absent when nothing is open, so its absence means "nothing waits on the owner", never
 * "unknown". The board itself (`GET /v1/ferrets/:ferretId/agenda`) has every item in full.
 */
export const SessionAgendaSummarySchema = z.object({
  /** How many items are open. */
  open: z.number().int().positive(),
  /** The oldest open item — the one a row opens to. */
  first: AgendaIdSchema,
  /** That item's one-line ask, for a row's preview. */
  ask: z
    .string()
    .trim()
    .min(1)
    .max(MAX_AGENDA_SUBJECT_LENGTH)
    .regex(/^[^\r\n]*$/u, 'must be a single line'),
  /** When the NEWEST open item was raised: "newest needing you first" sorts by it. */
  latestAt: z.iso.datetime({ offset: true }),
  /**
   * How many of the `open` items are in discussion (`waitingFor: 'discussion'`): still being talked through in the
   * ferret's chat, not on the owner's queue, so they are not counted as needing the owner. Absent when none is.
   */
  discussing: z.number().int().positive().optional(),
  /** The ferret works in AGENDA MODE (a switchable instruction section, off by default): the chat draws its agenda. */
  agendaMode: z.literal(true).optional(),
  /** The ferret is STOPPED on the owner: idle, with at least one item on the owner's turn. */
  stopped: z.literal(true).optional(),
});
export type SessionAgendaSummary = z.infer<typeof SessionAgendaSummarySchema>;

// ─── the ask reads (G1): Find pages, one ask, and its child pages ───────────────────────────────────────────────────
/** The most rows the Agenda's first screen asks for (PLAN §8: 25 rows ≈ 13 KiB). */
export const AGENDA_FIRST_PAGE = 25;
/** The most rows of a child page (messages) one read asks for. */
export const AGENDA_CHILD_PAGE = 25;

/** What an unknown cursor or a `since` the store cannot serve says: re-read page one. */
const PageShape = {
  v: z.literal(1),
  entity: z.string().min(1),
  next: z.string().min(1).nullable(),
  version: z.number().int().nonnegative(),
  indexedAt: z.string().min(1),
  total: z.strictObject({ n: z.number().int().nonnegative(), exact: z.boolean() }).optional(),
  stale: z.strictObject({ reason: z.string() }).optional(),
  reset: z.literal(true).optional(),
};

/** `GET /v1/agenda/asks`: one v2 Find page of summary rows. */
/**
 * Where an open notice that is no Request stands, said by the MACHINE (`daemon/lib/notices.ts`): `counts` waits for the owner's Got it; `told` only
 * tells; `seen` told, and the owner has seen exactly these words; `old` would count, but was there before notices counted at all.
 */
export const NoticeAsSchema = z.enum(['counts', 'told', 'seen', 'old']);
export type NoticeAs = z.infer<typeof NoticeAsSchema>;

/** A row as the Agenda serves it: the ask's own row, and for an open notice where it stands. */
export const AgendaRowSchema = AskRowSchema.extend({ noticeAs: NoticeAsSchema.optional() });
export type AgendaRow = z.infer<typeof AgendaRowSchema>;

export const AskRowsPageSchema = z.strictObject({ ...PageShape, rows: z.array(AgendaRowSchema) });
export type AskRowsPage = z.infer<typeof AskRowsPageSchema>;

const AskTabSchema = z.strictObject({
  tab: z.string(),
  body: z.string(),
  offset: z.number().int().nonnegative().optional(),
});
const AskMessageSchema = z.strictObject({
  seq: z.number().int(),
  who: z.string(),
  text: z.string(),
  at: z.string(),
});
const AskVersionSchema = z.strictObject({ v: z.number().int(), at: z.string(), summary: z.string() });

/** `GET /v1/agenda/asks/:ask/tabs|messages|versions`: a child page of one ask. */
export const AskTabsPageSchema = z.strictObject({ ...PageShape, rows: z.array(AskTabSchema) });
export const AskMessagesPageSchema = z.strictObject({ ...PageShape, rows: z.array(AskMessageSchema) });
export const AskVersionsPageSchema = z.strictObject({ ...PageShape, rows: z.array(AskVersionSchema) });
export type AskTabsPage = z.infer<typeof AskTabsPageSchema>;
export type AskMessagesPage = z.infer<typeof AskMessagesPageSchema>;
export type AskVersionsPage = z.infer<typeof AskVersionsPageSchema>;

/** `GET /v1/agenda/asks/:ask`: the full ask. */
export { AskFullSchema };
export type { AskFull } from '@ferretry/core-asks/contract/v2';
/** What the app calls a row: the ask's own, with where an open notice stands. */
export type AskRow = AgendaRow;
