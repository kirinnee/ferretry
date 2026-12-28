/**
 * The scheduler's own input shapes (work-model.md "Board and scheduling").
 *
 * WHY its own types: the scheduler is pure and ships before the card contract (part A) and the storage
 * (part E) exist. It states the few facts it needs about a card and nothing else, so wiring is a mapping
 * from the stored card to this shape, and nothing here changes when the stored card grows a field.
 *
 * Every shape is a zod schema, parsed once at the boundary (`parseScheduleInput`); past that the code
 * works on trusted, readonly values and never re-validates.
 */
import { err, InstantSchema, ok, type Result } from '@ferretry/std';
import { z } from 'zod';
import { StalledCodeSchema } from '../../../contract/work-plan.ts';

const CardIdSchema = z.string().min(1);
export type CardId = z.infer<typeof CardIdSchema>;

/** The four stored priorities. `null` on a card means "inherit". */
const PrioritySchema = z.enum(['urgent', 'high', 'normal', 'low']);
export type Priority = z.infer<typeof PrioritySchema>;

/**
 * A block is `{ kind, on, freedBy }` plus whether it is still in the way. `kind` is an OPEN set (any
 * non-empty string): a new kind needs no change here. `on` is the card it waits for, or `null` when it
 * waits for something that is not a card (an owner decision, a date, a login). `open` is decided by the
 * caller from the freed-by event, because only the board knows whether that event has happened.
 */
const SchedulerBlockSchema = z.object({
  kind: z.string().min(1),
  on: CardIdSchema.nullable(),
  freedBy: z.string().min(1),
  open: z.boolean(),
});
export type SchedulerBlock = z.infer<typeof SchedulerBlockSchema>;

/**
 * The card states the scheduler distinguishes. Only `ready` and `stalled` (a ready card that did not fit
 * last time) are ever assigned; `running` is occupied; `done`, `superseded` and `dropped` are finished
 * and count for nothing; every other state is somebody else's phase and is left alone.
 */
const SchedulerStateSchema = z.enum([
  'new',
  'triage',
  'discovery',
  'spec',
  'ready',
  'running',
  'blocked',
  'stalled',
  'built',
  'proving',
  'parked',
  'done',
  'superseded',
  'dropped',
  'failed',
]);
export type SchedulerState = z.infer<typeof SchedulerStateSchema>;

const SchedulerCardSchema = z.object({
  id: CardIdSchema,
  parent: CardIdSchema.nullable(),
  project: z.string().min(1),
  priority: PrioritySchema.nullable(),
  emergency: z.boolean(),
  state: SchedulerStateSchema,
  /** A leaf goes to a helper ferret; a card with children stays with the lead. */
  leaf: z.boolean(),
  /**
   * The topic whose lead ferret holds this card when it is a parent. Optional: absent means the top of the
   * card's own tree stands in for it, so cards of one tree share one lead and capacity counts that lead once.
   */
  topic: z.string().min(1).optional(),
  deadline: InstantSchema.nullable(),
  blocks: z.array(SchedulerBlockSchema),
  createdAt: InstantSchema,
  /**
   * Why nothing in this scheduler's caller can start this card yet (a make or watch task nobody holds: its rounds or timer are the
   * lead's own until the wave starter lands). The card stays in the plan, stalled with this reason, and takes NO capacity: work that
   * can start behind it starts. Its deadline and any run reservation are unchanged.
   */
  waits: z.string().min(1).optional(),
  /** The code the wait is reported by: `lead` (the default) or `unit` (an earlier step of its unit runs first). */
  waitsCode: StalledCodeSchema.optional(),
  /** The unit (W2) the card is a step of: only ONE step of a unit starts, and none while the unit is in `activeUnits` (W1). */
  unit: z.string().min(1).optional(),
  /** Its place in its unit's build order (W2: 0 is built first). A unit's steps are tried in this order, whatever their priority (W1). */
  unitOrder: z.number().int().nonnegative().optional(),
  /** The idle live ferret that would take this step instead of a new one (the unit's own agent): it needs no new place, and takes one step per plan (W1). */
  carrier: z.string().min(1).optional(),
  /** What starting it is expected to spend today, in whole USD MICROS (1 USD = 1_000_000). Optional: absent means free for the budget check. */
  costMicros: z.number().int().nonnegative().optional(),
});
export type SchedulerCard = z.infer<typeof SchedulerCardSchema>;

/** How much may run at once, and optionally how much may be spent in a day. */
const CapacitySchema = z.object({
  maxRunning: z.number().int().nonnegative(),
  /** The daily spend limit in whole USD MICROS: every money figure is an integer, so sums and the "exactly at the limit" test are exact. */
  usdPerDayMicros: z.number().int().nonnegative().optional(),
  /** What the caller says is already spent today, in micros (so the scheduler never reads a ledger). */
  spentMicrosToday: z.number().int().nonnegative().optional(),
  /** How many ferrets of today have no known price: the limit cannot be checked while there is one, so nothing starts under it. */
  noPriceToday: z.number().int().nonnegative().optional(),
  /** How many costs in `spentMicrosToday` are known only as "at least" and stand in it at the most they can be: said beside a limit that is passed. */
  uncertainToday: z.number().int().nonnegative().optional(),
});
export type Capacity = z.infer<typeof CapacitySchema>;

/**
 * One ferret working a card right now: a card several ferrets work (its assignee, its round ferrets) has one entry each, and the same
 * ferret on the same card is one entry. A helper holds one card. A lead holds every parent card of its
 * topic under ONE lead ferret; capacity counts slots per tree (see scheduler.ts), not per card.
 */
const RunningEntrySchema = z.object({
  card: CardIdSchema,
  as: z.enum(['helper', 'lead']),
  /**
   * How many ferrets work this card right now: an integer of at least 1, 1 when absent. A make card in a round runs
   * its builder or fixer and its reviewers at once, and every one of them is a ferret that counts toward capacity. A
   * lead is one ferret whatever it holds, so the weight is read for a helper only.
   */
  ferrets: z.number().int().min(1).optional(),
  /**
   * The live ferret that works this card. Capacity counts FERRETS (D6): entries that name the same ferret are ONE ferret, one
   * slot, however many cards it holds, and a card whose ferret is named here is still counted after its task closed. Absent: an
   * anonymous ferret of its own (a hand-built input, or a card this plan has just assigned).
   */
  ferret: z.string().min(1).optional(),
});
export type RunningEntry = z.infer<typeof RunningEntrySchema>;

const ScheduleInputSchema = z
  .object({
    cards: z.array(SchedulerCardSchema),
    /** Capacity per project id. A project with no entry has no capacity: its cards stall, never run (the mapper gives every project the default). */
    projects: z.record(z.string(), CapacitySchema),
    machine: CapacitySchema,
    running: z.array(RunningEntrySchema),
    /**
     * Cards a pause may never take a slot from: they still hold their slot (it counts toward every ceiling) but the plan must not choose
     * one as the victim of an emergency. The caller names the cards of a project it leaves alone this pass; absent is none.
     */
    notPreemptible: z.array(CardIdSchema).optional(),
    /**
     * The ACTIVE make runs, keyed by RUN and never by who holds the task or whether it has children: `card` is the run's task and
     * `pending` the ferrets the run has not launched yet (its start weight less the ferrets of the run that are live: the holder and
     * the roles already running). Every pending ferret takes a place in the project and on the machine until the run ends, so a role
     * Loops has not launched yet (between two ticks, or two rounds) is never handed to another task. A lead that holds a run's task is
     * WORKING (it runs the rounds): it lends nothing. Absent: no run.
     */
    rounds: z.array(z.strictObject({ card: CardIdSchema, pending: z.number().int().nonnegative() })).optional(),
    /**
     * Whether an emergency may pause a running card for its slot (default: yes). The caller says no while it cannot act on a pause, so
     * no card is assigned a place a pause that never happens would free.
     */
    preemption: z.boolean().optional(),
    /** The units a live ferret works a step of at `work`: no other step of them is admitted (W1). Absent: none. */
    activeUnits: z.array(z.string().min(1)).optional(),
  })
  .superRefine((input, ctx) => {
    const ids = new Set<string>();
    for (const card of input.cards) {
      if (ids.has(card.id)) ctx.addIssue({ code: 'custom', message: `duplicate task id ${card.id}` });
      ids.add(card.id);
    }
    const running = new Set<string>();
    for (const entry of input.running) {
      if (!ids.has(entry.card))
        ctx.addIssue({ code: 'custom', message: `running task ${entry.card} is not a task in this input` });
      // A card is held by several ferrets (its assignee and its round roles), one entry each; one ferret twice on a card is a mistake.
      const key = `${entry.card}\u0000${entry.ferret ?? ''}`;
      if (running.has(key)) ctx.addIssue({ code: 'custom', message: `duplicate running task ${entry.card}` });
      running.add(key);
    }
  });
export type ScheduleInput = z.infer<typeof ScheduleInputSchema>;

/** Parse raw input once; a refusal names what is wrong so a caller can show it. */
export function parseScheduleInput(raw: unknown): Result<ScheduleInput, string> {
  const parsed = ScheduleInputSchema.safeParse(raw);
  return parsed.success ? ok(parsed.data) : err(parsed.error.issues.map(i => i.message).join('; '));
}

/** Priorities as the scheduler ranks them: `emergency` sits above `urgent` and is a flag, never stored as one. */
export type EffectivePriority = Priority | 'emergency';
