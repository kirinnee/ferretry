/**
 * THE TWO WORK WRITES ON THE WIRE (Work wiring E2): `POST /v1/board/tasks/:taskId/triage` writes a triage record, and
 * `POST /v1/board/tasks/:taskId/stage` moves the task to another stage. Both answer the task, as every write does.
 *
 * The request holds only what a CALLER knows. Everything the rules need beyond it (the discovery facts, whether the spec
 * splits, the stage the task left) is read from the stored task by the daemon, never taken from the body: a caller cannot
 * claim discovery ended, only record how it ended.
 */
import { z } from 'zod';
import { CardResponseSchema, MAX_TASK_BRIEF_LENGTH } from './wire.ts';
import { CardTitleSchema } from './card-vocabulary.ts';
import { AskIdTextSchema as AskIdSchema, CardRefSchema } from './refs.ts';
import { MAX_ANSWER_LENGTH, MAX_NEXT_CHANGE, MAX_NEXT_TASKS, MAX_WORK_SPEC_BYTES, specBytes } from './work-wire.ts';
import { APPROVERS } from './work/approval.ts';
import { WORK_REASON_MAX, WorkReasonSchema } from './work-events.ts';
import { AssumptionSchema, DiscoveryOutcomeSchema, MAX_ASSUMPTIONS } from './work/discovery.ts';
import { CardStageSchema } from './work/phases.ts';
import { GivenTriageSchema, TRIAGE_ROUTES } from './work/triage.ts';
import { TypedKindSchema, WorkSizeSchema } from './work/kinds.ts';

/** What a triage with a loop answer is refused with. */
const LOOP_GONE =
  'a task knows no loop any more, so nothing was triaged: send the triage again without "loop". For a loop, start one: fy round start';

/** `fy task triage`: the record, whole. The six clarity answers are fixed questions, so a record is never half-given. */
export const WorkTriageRequestSchema = z.strictObject({
  /** The answers as they were typed: what they mean together is judged by the daemon, on the task (`daemon/lib/work/triage-given.ts`), never by the schema that reads every stored task. */
  triage: GivenTriageSchema,
  /** Why the risk is less than the triage of the wish said, for a task that came out of a Discovery. */
  lessRisk: WorkReasonSchema.optional(),
  /** The open topic of the ferret's own that the task is put on; only while it stands on none. */
  topic: AskIdSchema.optional(),
  /** A name for the task, with its record. The daemon takes it only while the title is still the one it cut from the wish itself. */
  title: CardTitleSchema.optional(),
  /** The old loop answer: whoever still sends it (a tool, an app page from before an update) is told, and nothing of the triage is taken. */
  loop: z.never({ error: LOOP_GONE }).optional(),
});
export type WorkTriageRequest = z.infer<typeof WorkTriageRequestSchema>;
export type WorkTriageRequestInput = z.input<typeof WorkTriageRequestSchema>;

/** `fy task triage --new` (`POST /v1/board/triage`): the task is made from the owner's own words and triaged in one step. */
export const WorkTriageNewRequestSchema = WorkTriageRequestSchema.omit({ lessRisk: true, loop: true }).extend({
  /** The words of the wish, as they stand in a message of the owner's; absent: the newest message that asks for something. */
  ask: z.string().trim().min(1).max(MAX_TASK_BRIEF_LENGTH).optional(),
  /** Why it is another thing than the open task it looks like: it is made then, and this stands in its story. */
  another: WorkReasonSchema.optional(),
});
export type WorkTriageNewRequest = z.infer<typeof WorkTriageNewRequestSchema>;
export type WorkTriageNewRequestInput = z.input<typeof WorkTriageNewRequestSchema>;

/**
 * What discovery found, recorded on the task while it stands in `discovery`: assumptions it settled (by their text) and
 * ones it added, and how it ended. At least one of the three. `clear` is refused while a blocking assumption is open.
 */
export const WorkDiscoveryRecordSchema = z
  .strictObject({
    outcome: DiscoveryOutcomeSchema.optional(),
    settle: z.array(z.string().min(1)).max(MAX_ASSUMPTIONS).default([]),
    add: z.array(AssumptionSchema).max(MAX_ASSUMPTIONS).default([]),
  })
  .refine(record => record.outcome !== undefined || record.settle.length > 0 || record.add.length > 0, {
    message: 'a discovery record names an outcome, an assumption it settled, or an assumption it found',
  });
export type WorkDiscoveryRecord = z.infer<typeof WorkDiscoveryRecordSchema>;

/**
 * `fy task stage`: the stage to move to, why, and (while in discovery) what discovery found. The same stage with a
 * `discovery` record writes the record and moves nothing: that is how a fanned-out discovery stays where it is.
 */
export const WorkStageRequestSchema = z.strictObject({
  stage: CardStageSchema,
  reason: WorkReasonSchema.optional(),
  discovery: WorkDiscoveryRecordSchema.optional(),
});
export type WorkStageRequest = z.infer<typeof WorkStageRequestSchema>;
export type WorkStageRequestInput = z.input<typeof WorkStageRequestSchema>;

/** One next task of a Discovery, as it is asked for: what it is, its name, and the one line that says what it changes. */
export const NextTaskSchema = z.strictObject({
  kind: TypedKindSchema,
  title: CardTitleSchema,
  change: z.string().trim().min(1).max(MAX_NEXT_CHANGE),
});
export type NextTask = z.infer<typeof NextTaskSchema>;

/** `POST /v1/board/tasks/:taskId/answer` (`fy task answer`): what the Discovery found and the tasks that come out of it, in one write. */
export const WorkAnswerRequestSchema = z
  .strictObject({
    answer: z.string().trim().min(1).max(MAX_ANSWER_LENGTH).optional(),
    next: z.array(NextTaskSchema).max(MAX_NEXT_TASKS).default([]),
  })
  .refine(request => request.answer !== undefined || request.next.length > 0, {
    message: 'say what was found (answer), name a next task (next), or both',
  });
export type WorkAnswerRequest = z.infer<typeof WorkAnswerRequestSchema>;
export type WorkAnswerRequestInput = z.input<typeof WorkAnswerRequestSchema>;

/** `POST /v1/board/tasks/:taskId/unknown` (`fy task unknown`): something unknown came up on the way: a Discovery under the task, and the task waits for it. */
export const WorkUnknownRequestSchema = z.strictObject({
  question: z.string().trim().min(1).max(1_000),
  size: WorkSizeSchema.default('small'),
});
export type WorkUnknownRequest = z.infer<typeof WorkUnknownRequestSchema>;
export type WorkUnknownRequestInput = z.input<typeof WorkUnknownRequestSchema>;

/** What the owner can choose on a stop the rounds made (the Loops item's three buttons). Split is not offered. */
export const WORK_HOLD_CHOICES = ['more-rounds', 'new-spec', 'drop'] as const;
export const WorkHoldChoiceSchema = z.enum(WORK_HOLD_CHOICES);
export type WorkHoldChoice = z.infer<typeof WorkHoldChoiceSchema>;

/** The longest words an owner may add: the history reason also carries the choice's own label in front of them. */
export const WORK_HOLD_WORDS_MAX = WORK_REASON_MAX - 32;

/**
 * `POST /v1/board/tasks/:taskId/hold`: the owner's disposition of a stop the rounds made. `ask` is the key of the stop he
 * SAW (`work.ownerHold.ask`): the write acts only while that is still the task's current stop, so a press on an old item
 * (or a second device's press after the first) is refused as already answered and writes nothing.
 */
export const WorkHoldRequestSchema = z.strictObject({
  ask: z.string().min(1).max(200),
  choice: WorkHoldChoiceSchema,
  words: z.string().trim().min(1).max(WORK_HOLD_WORDS_MAX).optional(),
});
export type WorkHoldRequest = z.infer<typeof WorkHoldRequestSchema>;
export type WorkHoldRequestInput = z.input<typeof WorkHoldRequestSchema>;

/** The open-work list on the wire: the lines as a ferret reads them, how many open tasks there are, and how many the list was cut by. */
export const OpenWorkWireSchema = z.strictObject({
  lines: z.array(z.string()),
  total: z.number().int().nonnegative(),
  cut: z.number().int().nonnegative(),
});
export type OpenWorkWire = z.infer<typeof OpenWorkWireSchema>;

/** The task after the write, with what triage did beside it: the route it gave and the tasks it made for that route. */
export const WorkMoveResponseSchema = CardResponseSchema.extend({
  route: z.enum(TRIAGE_ROUTES).optional(),
  made: z.array(CardRefSchema).default([]),
  /** A make task's open-work list, asked for by its triage: the tasks its plan must say how it fits (`## Fits with the open work`). */
  openWork: OpenWorkWireSchema.optional(),
  /** What the ferret that wrote does now, as one sentence with its command: said only when the answer alone would leave it to guess. */
  next: z.string().min(1).optional(),
  /** It was at work as a tiny task and this triage says more: it stands at triage again, and what was changed stays. */
  grew: z.literal(true).optional(),
  /** What other plugins add after the write landed (`places`, core Asks): whole sentences, in their order; absent when none does. Never stored. */
  says: z.array(z.string().min(1)).optional(),
});
export type WorkMoveResponse = z.infer<typeof WorkMoveResponseSchema>;

/** What other plugins add to a verb's answer, each on a line of its own under it; nothing when none adds a word. */
export const saysLines = ({ says }: Pick<WorkMoveResponse, 'says'>): string =>
  (says ?? []).map(line => `\n${line}`).join('');

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The daemon's own shape as it goes on the wire: the task under `task`, like every other answer (see `wire-keys.ts`). */
export const workWire = (answer: WorkMoveResponse): unknown => {
  const { card, ...rest } = answer;
  return { ...rest, task: card };
};

/** A reader of our own answer: the task under either spelling, then the schema. */
export const readWorkMove = (raw: unknown): WorkMoveResponse => {
  if (!isRecord(raw) || !('task' in raw) || 'card' in raw) return WorkMoveResponseSchema.parse(raw);
  const { task, ...rest } = raw;
  return WorkMoveResponseSchema.parse({ ...rest, card: task });
};

// ── The spec's writes on the wire (Work wiring E3') ──────────────────────────────────────────────────────────────────
/*
 * THE SPEC WRITES ON THE WIRE (Work wiring E3'): `PUT /v1/board/tasks/:taskId/spec` writes a spec (a new version),
 * `POST .../spec/approve` says yes to it and `POST .../supersede` replaces an approved one after a change of mind.
 *
 * The requests hold only what a CALLER knows: the Markdown and the new words. WHO has to approve, what the spec says about its
 * steps, bound and decisions and which stage follows are read by the daemon from the stored task and the spec text, never from
 * the body (reviewer items A4, A5).
 */

/** A spec's Markdown: bounded in bytes and well formed, so what is stored reads back as written. */
export const SpecMarkdownSchema = z
  .string()
  .refine(text => text.trim() !== '', 'a spec has words')
  .refine(text => text.isWellFormed(), 'a spec is Markdown text with no unpaired surrogate characters')
  .refine(text => specBytes(text) <= MAX_WORK_SPEC_BYTES, `a spec is at most ${MAX_WORK_SPEC_BYTES} bytes`);

/** `fy task spec <id> --file f.md`: the whole spec, every time. */
export const WorkSpecRequestSchema = z.strictObject({ markdown: SpecMarkdownSchema });
export type WorkSpecRequest = z.infer<typeof WorkSpecRequestSchema>;

/** `fy task approve <id>`: says yes to the spec the task holds. Nothing else is claimed by the caller. */
export const WorkApproveRequestSchema = z.strictObject({ version: z.number().int().positive().optional() });
export type WorkApproveRequest = z.infer<typeof WorkApproveRequestSchema>;

/** `fy task supersede <id> --words ...`: the owner's new words, and optionally the new spec text. */
export const WorkSupersedeRequestSchema = z.strictObject({
  words: WorkReasonSchema,
  markdown: SpecMarkdownSchema.optional(),
});
export type WorkSupersedeRequest = z.infer<typeof WorkSupersedeRequestSchema>;

/** Where approval stands after a write: said yes (by whom), or waiting for whom. */
export const SPEC_APPROVAL_STATES = ['approved', 'waiting-owner', 'waiting-lead'] as const;

export const WorkApprovalAnswerSchema = z.strictObject({
  state: z.enum(SPEC_APPROVAL_STATES),
  approver: z.enum(APPROVERS),
  /** Which rules fired, in words: "the owner has to approve this" is only useful with its reason. */
  reasons: z.array(z.strictObject({ code: z.string().min(1), text: z.string().min(1) })).max(8),
});
export type WorkApprovalAnswer = z.infer<typeof WorkApprovalAnswerSchema>;

/**
 * `GET /v1/board/tasks/:taskId/spec`: where approval stands NOW, as the daemon decides it for the stored task (the same facts the
 * approve route reads, so the label and the button of a screen can never disagree with the click). `state` is `none` when no yes is
 * awaited (no spec, or the task is past the spec stage or parked); `canApprove` is whether THIS caller's yes would be taken.
 */
export const WorkSpecStateSchema = z.strictObject({
  task: CardRefSchema,
  stage: CardStageSchema,
  version: z.number().int().positive().nullable(),
  state: z.enum([...SPEC_APPROVAL_STATES, 'none']),
  approver: z.enum(APPROVERS).nullable(),
  canApprove: z.boolean(),
  reasons: z.array(z.strictObject({ code: z.string().min(1), text: z.string().min(1) })).max(8),
  /**
   * The agenda this daemon raised for the owner's yes to THIS version of the spec, while it is open (`A12`). A screen that draws the yes on an
   * agenda's row compares the agenda's id with this one: a row of any other agenda about the same task is not the gate.
   */
  agenda: AskIdSchema.optional(),
});
export type WorkSpecState = z.infer<typeof WorkSpecStateSchema>;

/** The task after a spec write, and where its approval stands (and, for a supersede, who is left to re-triage). */
export const WorkSpecResponseSchema = WorkMoveResponseSchema.extend({
  approval: WorkApprovalAnswerSchema,
  retriage: z.array(CardRefSchema).default([]),
});
export type WorkSpecResponse = z.infer<typeof WorkSpecResponseSchema>;

/** A reader of our own answer: the task under either spelling (`task` on the wire, `card` inside), then the schema. */
export const readWorkSpec = (raw: unknown): WorkSpecResponse => {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw) || !('task' in raw) || 'card' in raw)
    return WorkSpecResponseSchema.parse(raw);
  const { task, ...rest } = raw as Record<string, unknown>;
  return WorkSpecResponseSchema.parse({ ...rest, card: task });
};
