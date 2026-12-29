import { z } from 'zod';
import { type Duration, milliseconds } from '@ferretry/std';
import { defineConfig } from './define.ts';
import type { RetentionRule } from './retention.ts';

/**
 * `config/retention.yaml` (CORE-20, docs/config-files.md): when each kind of thing leaves memory (`archiveAfter`) and
 * when it leaves the disk (`deleteAfter`), in ONE file, which replaces `archive.yaml` (one setting per fact).
 *
 * ```yaml
 * format: 1
 * kinds:
 *   ferret: { archiveAfter: 72h, deleteAfter: off }
 * ```
 *
 * A duration is whole hours (`72h`) or days (`7d`), 1 hour to 365 days, or `off`. A kind with no entry (or an entry
 * with no key) keeps the default in {@link RETENTION_DEFAULTS}. `deleteAfter` is `off` unless the owner sets it, and it
 * must be longer than `archiveAfter`: a thing is archived before it can be deleted. Deleting is what loosens, so an edit
 * that turns `deleteAfter` on or shortens it is held for the owner; an `archiveAfter` edit hides, never destroys, and
 * is never held.
 */

/** The longest age a rule holds: a year. */
export const RETENTION_MAX_HOURS = 24 * 365;
const HOUR_MS = 60 * 60_000;

const AGE = /^([1-9][0-9]*)([hd])$/u;

/** An age as written (`72h`, `7d`) or `off`. */
export const RetentionAgeSchema = z.union([
  z.literal('off'),
  z.string().superRefine((text, context) => {
    const hours = ageHours(text);
    if (hours === undefined || hours > RETENTION_MAX_HOURS)
      context.addIssue({
        code: 'custom',
        message: `an age is whole hours or days from 1h to 365d, like 72h or 7d, or off (got ${JSON.stringify(text)})`,
      });
  }),
]);
export type RetentionAge = z.infer<typeof RetentionAgeSchema>;

/** The hours an age names, or `undefined` for `off` and for text that is not an age. */
export function ageHours(text: string): number | undefined {
  const match = AGE.exec(text);
  if (match === null) return undefined;
  const count = Number(match[1]);
  return match[2] === 'd' ? count * 24 : count;
}

/** The age as a duration; `undefined` when it is `off` (the rule never runs). */
export function ageDuration(age: RetentionAge | undefined): Duration | undefined {
  if (age === undefined || age === 'off') return undefined;
  const hours = ageHours(age);
  return hours === undefined ? undefined : milliseconds(hours * HOUR_MS);
}

const RetentionRuleSchema = z.strictObject({
  archiveAfter: RetentionAgeSchema.optional(),
  deleteAfter: RetentionAgeSchema.optional(),
});

/** A kind's name: the same shape as a plugin's own kind (`ferret`, `task`, `ask`). */
const KIND_NAME = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;

export const RetentionYamlSchema = z
  .strictObject({
    format: z.literal(1).default(1),
    kinds: z.record(z.string().regex(KIND_NAME), RetentionRuleSchema).default({}),
  })
  .superRefine((file, context) => {
    for (const [kind, rule] of Object.entries(file.kinds)) {
      const effective = ruleOf(file, kind);
      const archive = ageDuration(effective.archiveAfter);
      const remove = ageDuration(effective.deleteAfter);
      if (remove !== undefined && (archive === undefined || (remove as number) <= (archive as number)))
        context.addIssue({
          code: 'custom',
          path: ['kinds', kind, 'deleteAfter'],
          message: `${kind}: deleteAfter must be longer than archiveAfter (a thing is archived before it is deleted)`,
        });
      if (rule.deleteAfter !== undefined && rule.deleteAfter !== 'off' && effective.archiveAfter === 'off')
        context.addIssue({
          code: 'custom',
          path: ['kinds', kind, 'archiveAfter'],
          message: `${kind}: deleteAfter needs an archiveAfter that is not off`,
        });
    }
  });
export type RetentionYaml = z.infer<typeof RetentionYamlSchema>;

/** What a kind keeps when the file says nothing: archive after a while, delete never. */
export const RETENTION_DEFAULTS: Readonly<Record<string, { archiveAfter: RetentionAge; deleteAfter: RetentionAge }>> = {
  ferret: { archiveAfter: '72h', deleteAfter: 'off' },
  task: { archiveAfter: '7d', deleteAfter: 'off' },
  ask: { archiveAfter: '7d', deleteAfter: 'off' },
};

/** What a deleted ferret leaves behind, said wherever a person deletes one: a harness keeps its own record of the talk. */
export const FERRET_TALK_STAYS = "What was said stays on this computer in the agent's own files.";

/**
 * Kinds that `deleteAfter` does not delete yet; `fy purge` does. For ferrets the setting never worked, so what is due may have piled up
 * for a long time: it starts only with a warning to the owner and time to switch it off.
 */
const BY_HAND_ONLY: ReadonlySet<string> = new Set(['ferret']);
const NOT_BY_ITSELF = 'This does not run yet: for now a ferret is deleted only by hand.';

/** A kind nobody listed in {@link RETENTION_DEFAULTS} is never touched until the owner names it. */
const UNLISTED = { archiveAfter: 'off', deleteAfter: 'off' } as const;

/** One kind's effective rule: the file's key, else the default, else off. */
export function ruleOf(
  file: Pick<RetentionYaml, 'kinds'> | undefined,
  kind: string,
): { readonly archiveAfter: RetentionAge; readonly deleteAfter: RetentionAge } {
  const base = RETENTION_DEFAULTS[kind] ?? UNLISTED;
  const own = file?.kinds[kind];
  return { archiveAfter: own?.archiveAfter ?? base.archiveAfter, deleteAfter: own?.deleteAfter ?? base.deleteAfter };
}

/** The rule as durations, for the runner. A kind that is deleted only by hand has no `deleteAfter` here, whatever the file says. */
export function retentionRule(file: Pick<RetentionYaml, 'kinds'> | undefined, kind: string): RetentionRule {
  const rule = ruleOf(file, kind);
  const archiveAfter = ageDuration(rule.archiveAfter);
  const deleteAfter = BY_HAND_ONLY.has(kind) ? undefined : ageDuration(rule.deleteAfter);
  return {
    ...(archiveAfter === undefined ? {} : { archiveAfter }),
    ...(deleteAfter === undefined ? {} : { deleteAfter }),
  };
}

/** Whether the file sets a `deleteAfter` that this kind does not follow yet: the runner says so once. */
export function deleteAfterAsleep(file: Pick<RetentionYaml, 'kinds'> | undefined, kind: string): boolean {
  return BY_HAND_ONLY.has(kind) && ruleOf(file, kind).deleteAfter !== 'off';
}

/**
 * What an edit loosens: destruction. `deleteAfter` going from off (or from nothing) to a time, or to a shorter one, would
 * delete data the old file kept, so it waits for the owner. Everything else only hides or keeps more.
 */
export function retentionLoosens(
  before: RetentionYaml | undefined,
  after: RetentionYaml | undefined,
): readonly string[] {
  const kinds = new Set([...Object.keys(before?.kinds ?? {}), ...Object.keys(after?.kinds ?? {})]);
  return [...kinds].flatMap(kind => {
    const was = ageDuration(ruleOf(before, kind).deleteAfter);
    const now = ageDuration(ruleOf(after, kind).deleteAfter);
    if (now === undefined) return [];
    if (BY_HAND_ONLY.has(kind))
      return was === undefined || (now as number) < (was as number)
        ? [
            `sets when archived ${kind} items are deleted: ${ruleOf(after, kind).deleteAfter} after they ended. ${NOT_BY_ITSELF} ${FERRET_TALK_STAYS}`,
          ]
        : [];
    if (was === undefined)
      return [`starts deleting archived ${kind} items ${ruleOf(after, kind).deleteAfter} after they ended`];
    return (now as number) < (was as number)
      ? [
          `deletes archived ${kind} items sooner (${ruleOf(before, kind).deleteAfter} -> ${ruleOf(after, kind).deleteAfter})`,
        ]
      : [];
  });
}

export const RetentionConfigFile = defineConfig({
  file: 'retention.yaml',
  schema: RetentionYamlSchema,
  axis: 'configure',
  loosens: retentionLoosens,
});
