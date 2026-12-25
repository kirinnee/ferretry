/**
 * A SNOOZE: a task that is not wanted before a time, or before something happens. It is a fact of its own beside the stage, so a plan
 * can be approved while its task sleeps, and the task stands in the lane Parked until it wakes.
 *
 * WHY it is not a dependency: `depend` says the work NEEDS another task, and every one of them must happen. A snooze says "not before",
 * and the FIRST of its ends wakes the task. Whether another task is done is read from the same facts for both, so they never disagree.
 *
 * A snooze can delay what the owner asked for, so it always says who set it and why. What wakes it is judged from facts at every look
 * (`daemon/lib/work/snooze.ts`), never by a timer that fires: a computer that was off finds the time passed at its first look.
 */
import { PositiveIntegerSchema } from '@ferretry/std';
import { z } from 'zod';
import { BoardInstantSchema, FerretRefSchema } from './refs.ts';
import { WorkCardIdSchema } from './work/kinds.ts';

export const MAX_SNOOZE_ENDS = 8;
export const MAX_SNOOZE_WHY_LENGTH = 300;
/** The longest a FERRET may put a task to sleep for: longer is a question for the owner. */
export const MAX_FERRET_SNOOZE_MS = 14 * 24 * 60 * 60_000;

/** A GitHub repository, `owner/name`. */
const RepoSchema = z
  .string()
  .max(200)
  .regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u, 'a repository, owner/name');

/** A version as releases are compared by: three numbers, no "v". Anything else could never be reached, so it is refused. */
const ReleaseVersionSchema = z
  .string()
  .max(64)
  .regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u, 'a version like 5.1.0');

/** One thing that wakes a snoozed task. */
export const SnoozeEndSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('time'), at: BoardInstantSchema }),
  z.strictObject({ kind: z.literal('merged'), repo: RepoSchema, number: PositiveIntegerSchema }),
  z.strictObject({ kind: z.literal('done'), task: WorkCardIdSchema }),
  /**
   * A release: this version or a higher one, or (without a version) the first one published after the snooze was set. Without a
   * repository it is the one of the task's project.
   */
  z.strictObject({
    kind: z.literal('release'),
    repo: RepoSchema.optional(),
    version: ReleaseVersionSchema.optional(),
  }),
]);
export type SnoozeEnd = z.infer<typeof SnoozeEndSchema>;

/** Who set it: the owner in person, or the ferret that typed it. */
export const SnoozeBySchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('owner') }),
  z.strictObject({ kind: z.literal('ferret'), ferret: FerretRefSchema, name: z.string().min(1).max(200) }),
]);
export type SnoozeBy = z.infer<typeof SnoozeBySchema>;

/** The text two ends are the same by: a GitHub repository ignores case. */
export const snoozeEndKey = (end: SnoozeEnd): string => {
  switch (end.kind) {
    case 'time':
      return `time ${String(Date.parse(end.at))}`;
    case 'merged':
      return `merged ${end.repo.toLowerCase()}#${String(end.number)}`;
    case 'done':
      return `done ${end.task}`;
    case 'release':
      return `release ${end.repo?.toLowerCase() ?? 'own'} ${end.version ?? 'next'}`;
  }
};

const SnoozeWhySchema = z.string().trim().min(1).max(MAX_SNOOZE_WHY_LENGTH);

const SnoozeEndsSchema = z
  .array(SnoozeEndSchema)
  .min(1)
  .max(MAX_SNOOZE_ENDS)
  .refine(ends => new Set(ends.map(snoozeEndKey)).size === ends.length, 'each end is named once');

/** `fy task snooze`: puts the task to sleep, or replaces the snooze it has. */
export const SnoozeActionSchema = z.strictObject({
  action: z.literal('snooze'),
  ends: SnoozeEndsSchema,
  why: SnoozeWhySchema,
  asked: SnoozeWhySchema.optional(),
});

/** `fy task wake`: ends the snooze now. The daemon asks the same when an end came, and says which. */
export const WakeActionSchema = z.strictObject({ action: z.literal('wake'), reason: SnoozeWhySchema.optional() });

export const WorkSnoozeSchema = z.strictObject({
  since: BoardInstantSchema,
  by: SnoozeBySchema,
  why: SnoozeWhySchema,
  /** The owner's own words that asked for it, found in a message they wrote. */
  asked: SnoozeWhySchema.optional(),
  /** The first of these wakes the task. */
  ends: SnoozeEndsSchema,
  /** When somebody was told that none of the ends can come any more: that is said once, also after a restart. */
  toldAt: BoardInstantSchema.optional(),
});
export type WorkSnooze = z.infer<typeof WorkSnoozeSchema>;

/** "Mon 28 Dec, 9:00 AM", in the zone of whoever reads it. */
export const snoozeTime = (at: string, zone?: string): string => {
  const parts = new Intl.DateTimeFormat('en-US', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
    ...(zone === undefined ? {} : { timeZone: zone }),
  }).formatToParts(new Date(at));
  const part = (type: Intl.DateTimeFormatPartTypes): string => parts.find(each => each.type === type)?.value ?? '';
  return `${part('weekday')} ${part('day')} ${part('month')}, ${part('hour')}:${part('minute')} ${part('dayPeriod')}`;
};

/** What one end waits for, as it follows "Waits until": "pull request 41 is merged". */
export const snoozeEndWords = (end: SnoozeEnd, zone?: string): string => {
  switch (end.kind) {
    case 'time':
      return snoozeTime(end.at, zone);
    case 'merged':
      return `pull request ${String(end.number)} is merged`;
    case 'done':
      return `&${end.task} is done`;
    case 'release':
      return end.version === undefined ? 'the next release' : `version ${end.version} is released`;
  }
};

/** The one line a card shows. With several ends the first one is named and the rest are counted. */
export const snoozeLine = (snooze: Pick<WorkSnooze, 'ends'>, zone?: string): string => {
  const [first, ...rest] = snooze.ends;
  if (first === undefined) return 'Waits';
  const words = `Waits until ${snoozeEndWords(first, zone)}`;
  return rest.length === 0 ? words : `${words}, or ${String(rest.length)} more`;
};

/**
 * Who set it and why, as the owner reads it: "You asked: Monday", or "Snoozed by nova: waits for the new logo". The owner's words
 * were found in what the owner wrote when the snooze was set.
 */
export const snoozeWhy = (snooze: Pick<WorkSnooze, 'by' | 'why' | 'asked'>): string => {
  if (snooze.by.kind === 'owner') return `You asked: ${snooze.why}`;
  const said = snooze.asked === undefined ? '' : ` (you said: "${snooze.asked}")`;
  return `Snoozed by ${snooze.by.name}: ${snooze.why}${said}`;
};
