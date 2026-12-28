import { z } from 'zod';
import type { AntigravityLeft, AntigravityUsage, AntigravityUsageWindow } from '../../contract/index.ts';

/**
 * WHAT IS LEFT ON THE MACHINE'S ANTIGRAVITY SIGN-IN: the wire contract is `contract/usage.ts`.
 *
 * agy answers `agy usage --json` with its models in GROUPS, each group with a weekly and a 5-hour bucket (`remaining_fraction`, and a
 * `reset_time` that is MISSING where nothing was used). It is read by group and window; a window this build does not know stays, shown
 * by its own name. A bucket with no readable number is left out (unknown is not zero), and an answer with no bucket at all is "cannot
 * read", never an empty list. The command spends nothing and the program is the maker's own, run with the machine's sign-in home.
 */

const BucketSchema = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  window: z.string().optional(),
  remaining_fraction: z.number().finite(),
  reset_time: z.string().optional(),
});

const AnswerSchema = z.object({
  command: z.object({
    data: z.object({ groups: z.array(z.object({ name: z.string().min(1), buckets: z.array(z.unknown()) })) }),
  }),
});

const clamp = (value: number): number => Math.max(0, Math.min(1, value));

/** One bucket as a window, or nothing when it has no readable number or no name to say it by. */
function windowOf(raw: unknown): AntigravityUsageWindow | undefined {
  const bucket = BucketSchema.safeParse(raw);
  if (!bucket.success) return undefined;
  const { id, name, window, remaining_fraction: left, reset_time: reset } = bucket.data;
  const word = (window ?? id ?? name ?? '').trim();
  if (word === '') return undefined;
  const at = reset === undefined ? Number.NaN : Date.parse(reset);
  return {
    window: word.slice(0, 40),
    name: (name ?? word).trim().slice(0, 120) || word.slice(0, 40),
    left: clamp(left),
    ...(Number.isFinite(at) && at >= 0 ? { resetAt: Math.trunc(at) } : {}),
  };
}

const CANNOT_READ = 'Antigravity answered, but not in a form this version of Ferretry can read.';

/** The text `agy usage --json` printed, as groups and windows; the sentence saying why when it cannot be read. */
export function parseAntigravityUsage(text: string): AntigravityUsage {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { state: 'unavailable', reason: CANNOT_READ };
  }
  const answer = AnswerSchema.safeParse(json);
  if (!answer.success) return { state: 'unavailable', reason: CANNOT_READ };
  const groups = answer.data.command.data.groups.flatMap(group => {
    const windows = group.buckets.flatMap(raw => windowOf(raw) ?? []);
    return windows.length === 0 ? [] : [{ name: group.name.slice(0, 120), windows: windows.slice(0, 12) }];
  });
  return groups.length === 0
    ? { state: 'unavailable', reason: CANNOT_READ }
    : { state: 'read', groups: groups.slice(0, 12) };
}

/** What the reader needs: where the program is, one run of `usage --json` (its output, or nothing when it did not finish), and the clock. */
export interface AntigravityUsageDeps {
  program(): Promise<{ readonly binary: string } | undefined>;
  run(binary: string): Promise<string | undefined>;
  nowMs(): number;
}

/** A reading is kept this long, so a page that is opened twice asks agy once. */
const KEEP_MS = 60_000;
/** A failure is kept shorter: the person may have fixed the cause. */
const KEEP_FAILURE_MS = 10_000;

/** Reads once at a time and keeps the last answer for a short while. It writes nothing and holds nothing the program printed beyond that answer. */
export class AntigravityUsageReader {
  private kept: { readonly until: number; readonly answer: AntigravityUsage } | undefined;
  private running: Promise<AntigravityUsage> | undefined;
  /** The last numbers, for the lists; they outlive the minute, because they are shown with their time. */
  private last: AntigravityLeft['last'];
  /** The newest try: when it ended and, where it brought no numbers, why. */
  private tried: { readonly at: number; readonly reason?: string } | undefined;
  /** Which sign-in the numbers are of: a look that began under an earlier one keeps nothing. */
  private account = 0;

  constructor(private readonly deps: AntigravityUsageDeps) {}

  read(): Promise<AntigravityUsage> {
    if (this.kept !== undefined && this.kept.until > this.deps.nowMs()) return Promise.resolve(this.kept.answer);
    if (this.running === undefined) {
      const look = this.look().finally(() => {
        // Only its own place: after `forget` a newer look may stand there.
        if (this.running === look) this.running = undefined;
      });
      this.running = look;
    }
    return this.running;
  }

  /** A new sign-in ended well: the numbers and the reason so far may be another account's, so nothing of them is said again. */
  forget(): void {
    this.account += 1;
    this.kept = undefined;
    this.last = undefined;
    this.tried = undefined;
    this.running = undefined;
  }

  /** What a list may say at once: it starts nothing. */
  held(): AntigravityLeft {
    // Never any numbers: nobody can say that this machine is signed in, so there is nothing to say, not even why.
    if (this.last === undefined) return {};
    const now = this.deps.nowMs();
    const groups = this.last.groups.flatMap(group => {
      const windows = group.windows.filter(each => each.resetAt === undefined || each.resetAt > now);
      return windows.length === 0 ? [] : [{ ...group, windows }];
    });
    const reason = this.tried?.reason;
    return {
      ...(groups.length === 0 ? {} : { last: { at: this.last.at, groups } }),
      ...(reason === undefined ? {} : { reason }),
    };
  }

  /** The same after a new look, unless one ended less than a minute ago: opening lists never asks agy more often, a failure included. */
  async left(): Promise<AntigravityLeft> {
    if (this.tried === undefined || this.deps.nowMs() - this.tried.at >= KEEP_MS) await this.read();
    return this.held();
  }

  private async look(): Promise<AntigravityUsage> {
    const account = this.account;
    const answer = await this.ask();
    // Somebody signed in while agy was asked: whose numbers these are nobody can say. Who waits for them gets the new look's.
    if (account !== this.account) return await this.read();
    const at = this.deps.nowMs();
    this.tried = { at, ...(answer.state === 'read' ? {} : { reason: answer.reason }) };
    if (answer.state === 'read') this.last = { at, groups: answer.groups };
    this.kept = { until: this.deps.nowMs() + (answer.state === 'read' ? KEEP_MS : KEEP_FAILURE_MS), answer };
    return answer;
  }

  private async ask(): Promise<AntigravityUsage> {
    const program = await this.deps.program();
    if (program === undefined)
      return { state: 'unavailable', reason: 'Antigravity is not installed on this computer.' };
    const text = await this.deps.run(program.binary);
    if (text === undefined)
      return { state: 'unavailable', reason: 'Antigravity did not answer. Sign in first, or try again in a moment.' };
    return parseAntigravityUsage(text);
  }
}
