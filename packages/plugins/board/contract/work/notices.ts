/**
 * WHAT IS TRUE OF A PULL REQUEST AND WAITS FOR SOMEBODY (`state/board/pull-notices.json`, docs/board.md "A pull request waits for nobody"). A notice stands
 * from the look that found it until it is no longer true, and it is open until a ferret takes it: told is not taken.
 */
import { PositiveIntegerSchema } from '@ferretry/std';
import { z } from 'zod';
import { BoardInstantSchema, CardIdSchema, FerretRefSchema } from '../refs.ts';

/** The longest line a notice keeps; the rest is cut. */
export const MAX_NOTICE_LINE = 600;
/**
 * How long a take lasts, in hours: the first, the second and so on, and from the fifth on the last. What is still true then is open again, so an "I have it" that
 * was forgotten is found, and one that nobody can cure today does not wake its ferret every hour. A new push is a new notice, and begins at the first.
 */
export const NOTICE_TAKE_HOURS = [1, 2, 4, 8, 24] as const;
/** The longest anybody may wait on purpose. */
export const MAX_NOTICE_WAIT_MS = 24 * 60 * 60_000;

const PULL_STATES = [
  'merged',
  'closed',
  'red',
  'green',
  'changes',
  'conflict',
  'hangs',
  'no-checks',
  'review',
  'comment',
  'owner-merge',
] as const;

/** Whom a telling is for: the ferret it waits for, the same one once more, that one's lead, and at the very end the owner (on an item, never by a message). */
const NOTICE_STEPS = ['first', 'again', 'lead', 'owner'] as const;
export type NoticeStep = (typeof NOTICE_STEPS)[number];

/** One telling. `unheard`: it can not reach that ferret (it is stopped and may not be started, or the words were lost). */
const NoticeToldSchema = z.strictObject({
  step: z.enum(NOTICE_STEPS),
  /** The ferret; `owner` at the last step. */
  to: FerretRefSchema,
  at: BoardInstantSchema,
  sendId: z.string().min(1).max(128),
  /** When it went in, kept here: the record of a message leaves its ledger after some hundred others. */
  heardAt: BoardInstantSchema.optional(),
  unheard: z.literal(true).optional(),
});
export type NoticeTold = z.infer<typeof NoticeToldSchema>;

const NoticeTakenSchema = z.strictObject({
  /** The ferret, or `owner`; `nobody`: news whose ferrets all let it pass, which is over for them too. */
  by: z.string().min(1),
  at: BoardInstantSchema,
  /** Open again then, if it is still true; absent: news, which one take ends. */
  until: BoardInstantSchema.optional(),
  /** Why somebody waits on purpose. */
  why: z.string().min(1).max(MAX_NOTICE_LINE).optional(),
});
export type NoticeTaken = z.infer<typeof NoticeTakenSchema>;

const PullNoticeSchema = z.strictObject({
  n: PositiveIntegerSchema,
  /** `owner/name#12`, lower case. */
  pull: z.string().min(1),
  url: z.string().min(1),
  /** The task it hangs on, or the ferret that follows it: always one of the two. */
  task: CardIdSchema.optional(),
  follower: FerretRefSchema.optional(),
  state: z.enum(PULL_STATES),
  /** What makes it this one and no other: the merge commit, the head commit, the review's id. */
  of: z.string(),
  line: z.string().min(1).max(MAX_NOTICE_LINE),
  since: BoardInstantSchema.optional(),
  /** `owner`: no ferret is woken for it and no clock runs; it stands on the item of its lead until it is over. */
  waitsFor: z.enum(['lead', 'owner']),
  /** True before this machine began to look: listed, and told to nobody. */
  quiet: z.literal(true).optional(),
  /** News: it stands until it is taken, once. */
  once: z.literal(true).optional(),
  openedAt: BoardInstantSchema,
  told: z.array(NoticeToldSchema).default([]),
  taken: NoticeTakenSchema.optional(),
  /** A take or a wait of it ran out: a ferret had it once. */
  hadIt: z.literal(true).optional(),
  /** When it was taken, the first times (no wait on purpose): so long it is still so. */
  takes: z.array(BoardInstantSchema).max(NOTICE_TAKE_HOURS.length).optional(),
});
export type PullNotice = z.infer<typeof PullNoticeSchema>;

/** One that is over, kept a while so that a late "take" is answered with what became of it. */
const NoticeOverSchema = z.strictObject({
  n: PositiveIntegerSchema,
  pull: z.string().min(1),
  state: z.enum(PULL_STATES),
  at: BoardInstantSchema,
});
export type NoticeOver = z.infer<typeof NoticeOverSchema>;

export const PullNoticesFileSchema = z.strictObject({
  format: z.literal(1),
  /** The next number: one is never used twice. */
  next: PositiveIntegerSchema,
  open: z.array(PullNoticeSchema),
  over: z.array(NoticeOverSchema).default([]),
  /** The tellings of the last hour: a ferret is told only so often. */
  wakes: z.array(z.strictObject({ to: FerretRefSchema, at: BoardInstantSchema })).default([]),
});
export type PullNoticesFile = z.infer<typeof PullNoticesFileSchema>;

/** `GET /v1/board/notices`. */
export const NoticeListSchema = z.strictObject({ at: BoardInstantSchema, notices: z.array(PullNoticeSchema) });
export type NoticeList = z.infer<typeof NoticeListSchema>;

/** `POST /v1/board/notices/take`: "I have it", of notices and of tasks, or, with `waitMinutes` and `why`, "I wait on purpose", of notices alone. */
export const NoticeTakeRequestSchema = z
  .strictObject({
    notices: z.array(PositiveIntegerSchema).max(50).default([]),
    tasks: z.array(CardIdSchema).max(50).optional(),
    waitMinutes: PositiveIntegerSchema.max(MAX_NOTICE_WAIT_MS / 60_000).optional(),
    why: z.string().trim().min(1).max(MAX_NOTICE_LINE).optional(),
  })
  .refine(asked => asked.notices.length + (asked.tasks?.length ?? 0) > 0, { message: 'it names no notice and no task' })
  .refine(asked => (asked.waitMinutes === undefined) === (asked.why === undefined), {
    message: 'waiting on purpose needs both: how long, and why',
  })
  .refine(asked => asked.why === undefined || (asked.tasks?.length ?? 0) === 0, {
    message: 'waiting on purpose is said of a notice, not of a task',
  });
export type NoticeTakeRequest = z.infer<typeof NoticeTakeRequestSchema>;

export const NoticeTakeResponseSchema = z.strictObject({
  taken: z.array(PullNoticeSchema),
  over: z.array(NoticeOverSchema),
  unknown: z.array(PositiveIntegerSchema),
  /** The tasks that were named, each with what became of it. Absent: none was. */
  tasks: z
    .array(z.strictObject({ id: CardIdSchema, is: z.enum(['taken', 'over', 'unknown']) }))
    .optional(),
});
export type NoticeTakeResponse = z.infer<typeof NoticeTakeResponseSchema>;
