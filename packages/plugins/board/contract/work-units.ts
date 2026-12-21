/**
 * WHAT A WORK UNIT SAYS, as `GET /v1/board/work/units` answers and `fy board units` reads it (Work 5.0 wiring W2).
 *
 * A unit is the set of tasks ONE agent owns on ONE branch: tasks of ONE project that claim an overlapping file, or that wait on one
 * another, are one piece of work and are built in order, never in parallel branches. Units are DERIVED on every read from
 * the live tasks and are never stored; a task whose stage is not yet live (not triaged, still being specced, parked) is in
 * no unit. The grouping rule is `daemon/lib/work/units.ts`; this file is only the shape a reader and a coder agent share.
 */
import { z } from 'zod';
import { BoardProjectIdSchema, CardIdSchema } from './refs.ts';

/** `unit-F11693`: `unit-` and the id of the member with the lowest number (the unit's first task), so the id holds while that task stays in the unit. */
const WORK_UNIT_ID_PATTERN = /^unit-[BFIC][1-9][0-9]{0,8}$/u;
const WorkUnitIdSchema = z.string().regex(WORK_UNIT_ID_PATTERN);
export type WorkUnitId = z.infer<typeof WorkUnitIdSchema>;

/** Why two tasks are one unit: they claim overlapping files (`path` is the first clashing claim of `tasks`), or `task` waits on `on`. */
const WorkUnitLinkSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('file'), tasks: z.tuple([CardIdSchema, CardIdSchema]), path: z.string().min(1) }),
  z.strictObject({ kind: z.literal('wait'), task: CardIdSchema, on: CardIdSchema }),
]);
export type WorkUnitLink = z.infer<typeof WorkUnitLinkSchema>;

export const WorkUnitSchema = z.strictObject({
  id: WorkUnitIdSchema,
  /** The project the tasks belong to: a unit never spans two (a branch is one repository's, and the same relative file name in two projects is two files). */
  project: BoardProjectIdSchema,
  /** The tasks of the unit in the order they are built: a task after every task it waits for, then by id. */
  tasks: z.array(CardIdSchema).min(1),
  /** Every file the tasks claim, once each, in path order. */
  files: z.array(z.string().min(1)),
  /** What joined the tasks: one entry per pair the rule linked. Empty for a unit of one. */
  links: z.array(WorkUnitLinkSchema),
  /** Waits that form a loop can never be built in order: the tasks on the loop (empty when the order is clear). */
  cycle: z.array(CardIdSchema),
});
export type WorkUnit = z.infer<typeof WorkUnitSchema>;

export const WorkUnitsReportSchema = z.strictObject({
  /** When the units were derived (the daemon's clock). */
  at: z.string(),
  /** In order of each unit's first task. */
  units: z.array(WorkUnitSchema),
  /** Quarantined rows omitted from these units; readable work still answers. */
  unreadable: z.array(CardIdSchema).optional(),
});
export type WorkUnitsReport = z.infer<typeof WorkUnitsReportSchema>;

/** The unit named for its first task: the one place the id is spelled. */
export const workUnitIdOf = (first: string): WorkUnitId => WorkUnitIdSchema.parse(`unit-${first}`);
