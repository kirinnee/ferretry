/**
 * THE ONE-PRESS SAVE: the Warden form's one save of `warden.yaml` AND the "allowed for automatic moves" mark of the
 * logins it names (the mark lives in each login's own file, docs/auto-moves.md), covered by ONE passkey.
 *
 * Kept in its own file so `wire.ts` stays small. Names only: a login is named by its id, never by anything it holds.
 */
import { z } from 'zod';

/** A login's id as a file name carries it (`config/logins/<id>.yaml`). */
export const OnePressLoginIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/u, 'a login id is letters, digits, dots, dashes and underscores');

/**
 * The marks one save changes: logins to ALLOW for automatic moves (a loosening) and logins to STOP allowing (a
 * tightening, written first). A login in neither keeps its mark.
 */
export const WardenAutoMoveLoginsSchema = z
  .strictObject({
    allow: z.array(OnePressLoginIdSchema).max(32),
    stop: z.array(OnePressLoginIdSchema).max(32),
  })
  .refine(marks => marks.allow.every(id => !marks.stop.includes(id)), {
    message: 'a login cannot be both allowed and stopped in one save',
  });
export type WardenAutoMoveLogins = z.infer<typeof WardenAutoMoveLoginsSchema>;

/** One login as the form lists it: its id, its kind and whether its mark is in effect. */
export const WardenLoginMarkSchema = z.strictObject({
  id: OnePressLoginIdSchema,
  harness: z.string().max(40).optional(),
  allowAutoMove: z.boolean(),
});
export type WardenLoginMark = z.infer<typeof WardenLoginMarkSchema>;

/** One file of a one-press save, in the order it is written. */
export const OnePressStepSchema = z.strictObject({
  /** `warden.yaml` or `logins/<id>.yaml`. */
  file: z.string().min(1).max(100),
  kind: z.enum(['mark', 'settings']),
  /** For a mark: the login's id and what it becomes. */
  id: OnePressLoginIdSchema.optional(),
  allowed: z.boolean().optional(),
  /**
   * `waiting` (not started), `running` (started; may or may not be in effect), `done` (in effect), `held` (written but
   * waits for the owner: NOT in effect), `failed` (refused, not in effect).
   */
  status: z.enum(['waiting', 'running', 'done', 'held', 'failed']),
});
export type OnePressStep = z.infer<typeof OnePressStepSchema>;

/** `state/warden/one-press.json`: the plan of the save in progress, or of the last one that did not finish. */
export const OnePressPlanFileSchema = z.strictObject({
  format: z.literal(1),
  startedAt: z.string().max(40),
  steps: z.array(OnePressStepSchema).max(80),
});
export type OnePressPlanFile = z.infer<typeof OnePressPlanFileSchema>;

/**
 * What a one-press save answers beside the settings view: every file it meant to write, in write order, and whether it
 * is in effect. `unfinished` is true when a file is `running` (the daemon ended, or the write failed, with no word of
 * whether it landed) or `waiting`: the page then says which files are in effect, which may be, and which wait.
 */
export const OnePressReportSchema = z.strictObject({
  startedAt: z.string().max(40),
  files: z.array(OnePressStepSchema).max(80),
  unfinished: z.boolean(),
});
export type OnePressReport = z.infer<typeof OnePressReportSchema>;

/** One plain sentence of where a save stands: what is in effect, what waits for the owner, what may be, what never started. */
export function onePressSentence(report: OnePressReport): string {
  const of = (...statuses: OnePressStep['status'][]): string[] =>
    report.files.filter(step => statuses.includes(step.status)).map(step => step.file);
  return [
    of('done').length > 0 ? `In effect: ${of('done').join(', ')}.` : '',
    of('held').length > 0 ? `Waiting for your OK: ${of('held').join(', ')}.` : '',
    of('running').length > 0 ? `May be in effect: ${of('running').join(', ')}.` : '',
    of('waiting', 'failed').length > 0 ? `Not saved: ${of('waiting', 'failed').join(', ')}.` : '',
  ]
    .filter(part => part !== '')
    .join(' ');
}
