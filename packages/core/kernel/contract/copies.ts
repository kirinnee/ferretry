/**
 * The documents and words of the copy a new build makes before it opens a home, and of the way back to it. ONE file, in
 * the contract, because two programs must agree on them: the daemon (which makes the copy, and puts it back) and `fy
 * update` (which counts the room before it swaps anything, leaves the request to put back, and says where the copy
 * lies). Each document is a file of its own with its own `format`: a new fact is never a new field in an old file.
 *
 *  - `state/kernel/last-build.json` — which build had this home last, and whether it ever served. Both 5.0 previews
 *    say `5.0.0`, so a build is told apart by its stamp (`BUILD_TIME`, the unix time of its commit), the same fact
 *    `GET /v1/health` already says.
 *  - `backups/<name>/copy.json` — what ONE copy holds: from which build to which, every file with its size, the rules
 *    that left things out and what they left out. A put-back reads it; it never reads "not in the copy" as "delete".
 *  - `backups/put-back-request.json` — what `fy update` leaves when the new build never proved itself: the name of the
 *    copy the OLD build puts back at its next start, under the home lock, before it opens anything.
 *  - `backups/put-back-journal.json` — the put-back's steps and how far it got, so a crash is finished (or never
 *    started) by the next start and no start ever serves a half put-back home.
 *  - `backups/last-put-back.json` — what the last put-back did, for the update that asked and for a person.
 *
 * Space: is there room for a copy, and what is done when there is not — ONE function and one set of sentences, read by
 * the daemon's boot and by `fy update` before it swaps anything, so they can never disagree.
 */
import { z } from 'zod';
const WhySchema = z.enum(['private', 'outside-writer']);
const RuleSchema = z.strictObject({ place: z.string().min(1), why: WhySchema });

export const LAST_BUILD_PATH = 'state/kernel/last-build.json';
export const BACKUPS_FOLDER = 'backups';
export const COPY_LIST_NAME = 'copy.json';

/** A build as the copy tells it apart: version, commit stamp, and the digest of every form it stores. */
const BuildSchema = z.strictObject({
  version: z.string().min(1),
  /** The unix seconds of the commit (`BUILD_TIME`); `0` for a source run or a test that defined none. */
  buildTime: z.number().int().nonnegative(),
  /** {@link storedFormsDigest}: changes whenever a store's format or schema list does. */
  forms: z.string().min(1),
});
export type Build = z.infer<typeof BuildSchema>;

export const LastBuildSchema = z.strictObject({
  format: z.literal(1),
  build: BuildSchema,
  /** When this build first started on the home (ms since the epoch). */
  startedAt: z.number().int().nonnegative(),
  /** Set once this build SERVED (listened and answered): only then may an older copy be given up. */
  servedAt: z.number().int().nonnegative().optional(),
});
export type LastBuild = z.infer<typeof LastBuildSchema>;

export const CopyListSchema = z.strictObject({
  format: z.literal(1),
  /** The build that held the home when the copy was made; absent: the home had data but no record (a build before this piece). */
  from: BuildSchema.optional(),
  /** Whether `from` had ever served: a copy of a home a failed build had touched is not "last good". */
  fromServed: z.boolean(),
  to: BuildSchema,
  at: z.number().int().nonnegative(),
  /** Every file in the copy, home-relative, with its size. */
  files: z.array(z.strictObject({ path: z.string().min(1), size: z.number().int().nonnegative() })),
  /** The rules in force at the copy (the NEW build's list): a place a put-back leaves exactly as it is. */
  rules: z.array(RuleSchema),
  /** What the rules actually left out on this disk, top-most paths only. */
  skipped: z.array(
    z.strictObject({ path: z.string().min(1), why: z.enum(['private', 'outside-writer', 'not-a-file', 'unreadable']) }),
  ),
});
export type CopyList = z.infer<typeof CopyListSchema>;

/** The rules the running build copies by, written at each start so `fy update` can count what a copy would take. */
export const COPY_RULES_PATH = 'state/kernel/copy-rules.json';

export const CopyRulesSchema = z.strictObject({ format: z.literal(1), rules: z.array(RuleSchema) });
export type CopyRules = z.infer<typeof CopyRulesSchema>;

const segmentMatches = (pattern: string, segment: string): boolean => {
  if (!pattern.includes('*')) return pattern === segment;
  const expression = pattern.split('*').map(part => part.replaceAll(/[.+?^${}()|[\]\\]/gu, '\\$&'));
  return new RegExp(`^${expression.join('[^/]+')}$`, 'u').test(segment);
};

/**
 * Whether `place` is `path` or a folder `path` is inside. Both home-relative. A `*` in the place matches one segment (or
 * part of one), never an empty one, so `state/ferrets/sessions/*\/environment.json` covers each ferret's file and not
 * the folder around it.
 */
export function placeCovers(place: string, path: string): boolean {
  const wanted = place.split('/');
  const given = path.split('/');
  if (given.length < wanted.length) return false;
  return wanted.every((segment, at) => segmentMatches(segment, given[at] as string));
}

/**
 * A name in a request or a journal is INPUT: anything could have written it. A copy is one plain name inside `backups/`
 * (the stamp, the versions and the commit stamp it was made with): no slash, no `..`, nothing a link or a path could ride on.
 */
export const CopyNameSchema = z
  .string()
  .regex(/^\d{8}T\d{6}Z-[\w.-]+$/u)
  .refine(name => !name.includes('..'));

/** Where a put-back moves things aside: `undone-<stamp>`, one plain name. */
export const AsideNameSchema = z.string().regex(/^undone-\d{8}T\d{6}Z$/u);

/** A file a put-back may touch: inside `state/`, every segment a plain name. */
export const StatePathSchema = z
  .string()
  .regex(/^state\/[^\\\0]+$/u)
  .refine(path => path.split('/').every(segment => segment !== '' && segment !== '.' && segment !== '..'));

export const PUT_BACK_REQUEST_PATH = 'backups/put-back-request.json';
export const PUT_BACK_JOURNAL_PATH = 'backups/put-back-journal.json';
export const LAST_PUT_BACK_PATH = 'backups/last-put-back.json';

/** What `fy update` asks of the OLD build: put the copy named here back, under the lock, before anything is opened. */
export const PutBackRequestSchema = z.strictObject({
  format: z.literal(1),
  /** The folder name inside `backups/`. */
  copy: CopyNameSchema,
  /** The build that is to put it back (the one the update came from): a request meant for another build is never done. */
  for: BuildSchema,
  at: z.number().int().nonnegative(),
});
export type PutBackRequest = z.infer<typeof PutBackRequestSchema>;

export const PutBackJournalSchema = z.strictObject({
  format: z.literal(1),
  copy: CopyNameSchema,
  at: z.number().int().nonnegative(),
  /** Where what is replaced or added lies afterwards: `backups/<aside>`. */
  aside: AsideNameSchema,
  steps: z.array(z.strictObject({ do: z.enum(['aside', 'restore']), path: StatePathSchema })),
});
export type PutBackJournal = z.infer<typeof PutBackJournalSchema>;

/** How far a put-back got, kept apart from the steps so the many are written once and the few are written often. */
export const PUT_BACK_PROGRESS_PATH = 'backups/put-back-progress.json';
export const PutBackProgressSchema = z.strictObject({
  format: z.literal(1),
  /** How many steps are done AND durable; a step is idempotent, so the one after this is simply run again. */
  next: z.number().int().nonnegative(),
});

export const LastPutBackSchema = z.strictObject({
  format: z.literal(1),
  copy: z.string().min(1),
  at: z.number().int().nonnegative(),
  outcome: z.enum(['done', 'stopped']),
  restored: z.number().int().nonnegative(),
  setAside: z.number().int().nonnegative(),
  /** The folder in `backups/` that holds what was set aside (absent when nothing was). */
  aside: z.string().min(1).optional(),
  /** Why it stopped, one sentence. */
  sentence: z.string().min(1).optional(),
  /** The request stays and its reason goes away by itself: starting the same build again does it. Absent: it does not. */
  retry: z.literal(true).optional(),
});
export type LastPutBack = z.infer<typeof LastPutBackSchema>;

const MB = 1_000_000;
const BLOCK = 4_096;
const FIXED_RESERVE = 64 * MB;

export interface CopySize {
  readonly files: number;
  readonly bytes: number;
  readonly biggest: number;
}

/** How many bytes the copy and what must stay free beside it take. */
export function spaceNeeded(size: CopySize): number {
  return size.bytes + size.files * BLOCK + size.biggest + FIXED_RESERVE;
}

export type SpaceDecision =
  | { readonly kind: 'room' }
  /** Not enough, but the new build reads and writes the same forms: nothing it does can lose what the old one could read. */
  | { readonly kind: 'without-copy'; readonly note: string }
  | { readonly kind: 'refuse'; readonly sentence: string };

const megabytes = (bytes: number): string => `${Math.ceil(bytes / MB)} MB`;

/** `free` unknown (the disk would not say) counts as room: a copy that then fails for space lands here again. */
export function decideSpace(input: {
  readonly need: number;
  readonly free: number | undefined;
  /** Whether the digest of stored forms equals the last build's record (false when there is no record). */
  readonly sameForms: boolean;
}): SpaceDecision {
  const { need, free, sameForms } = input;
  if (free === undefined || free >= need) return { kind: 'room' };
  if (sameForms)
    return {
      kind: 'without-copy',
      note: `There is not enough room for a copy of your data (${megabytes(need)} needed, ${megabytes(free)} free). This build stores everything in the same forms as the last one, so it started without a copy. Free ${megabytes(need - free)} to get one at the next update.`,
    };
  return {
    kind: 'refuse',
    sentence: `Ferretry saves a copy of your data before a new version starts, and there is not enough room for it: ${megabytes(need)} needed, ${megabytes(free)} free. Free ${megabytes(need - free)} or more, then start again. Nothing was changed.`,
  };
}

/**
 * Room for putting a copy back: the files it writes are counted like a copy of them (the set-asides are renames and free
 * nothing). A sentence when there is not enough, said before anything moves; `undefined` when there is, or the disk will not say.
 */
export function putBackRoomSentence(size: CopySize, free: number | undefined): string | undefined {
  const need = spaceNeeded(size);
  if (free === undefined || free >= need) return undefined;
  return `Ferretry needs ${megabytes(need)} free to put your copy of your data back and there is ${megabytes(free)}. Free ${megabytes(need - free)} or more, then start Ferretry again. Nothing was changed.`;
}

/**
 * What the last start said about the copy, for `fy daemon status` to say when no daemon answers: a start refused before it
 * opened the home, or one that started with no copy for want of room. Removed by the next start that copied or needed none.
 */
export const LAST_START_PATH = 'backups/last-start.json';
export const LastStartSchema = z.strictObject({
  format: z.literal(1),
  at: z.number().int().nonnegative(),
  kind: z.enum(['refused', 'without-copy']),
  sentence: z.string().min(1).max(4000),
});
export type LastStart = z.infer<typeof LastStartSchema>;
