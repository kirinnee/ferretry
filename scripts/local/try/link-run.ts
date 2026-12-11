/**
 * `fy-try link <pr> --out <file>` as a function of its seams, so a test can drive it with a fake instance and prove what it says
 * and what it never says. `fy-try.ts` supplies the real seams (`docker exec`, the slot table, the link file, the lock).
 *
 * WHAT THIS MAY SAY: where a file is and how long its link lasts, which of the two is true being decided by what the DAEMON minted
 * (`linkVerdict`). WHAT IT NEVER SAYS: the link, the code, or any line of the pairing screen. The screen is read into memory, the
 * one link line is cut out and handed to `write`, and nothing else of it is kept or passed on.
 */
import {
  type LinkVerdict,
  type SlotRecord,
  deviceCount,
  expiresSecondsOf,
  linkLineOf,
  linkRefusal,
  linkVerdict,
  linkWrittenSentence,
  shouldRemint,
} from './lib.ts';

export interface LinkRequest {
  readonly pr: number;
  readonly out: string;
  readonly replace: boolean;
  readonly rollMinutes: number | undefined;
  readonly ownerAsked: boolean;
}

export interface LinkDeps {
  /** The slot table's record for this PR. */
  record(pr: number): SlotRecord | undefined;
  running(slot: number): boolean;
  /** `docker exec … fy pair --no-wait`: its output stays in memory and in this module. */
  mint(slot: number): { readonly code: number; readonly out: string; readonly err: string };
  /** `fy device ls --json` parsed, or `undefined`. */
  devices(slot: number): unknown;
  /** Writes the link line into the file (exclusive, or replacing). A sentence when it refuses. */
  write(file: string, line: string, replace: boolean): string | undefined;
  /** Deletes the file. A sentence when it refuses. */
  forget(file: string): string | undefined;
  /** Takes the one-minter lock for the slot; a sentence when it is held. Released by the caller's exit. */
  lock(slot: number): string | undefined;
  /** What may be printed. */
  say(line: string): void;
  now(): number;
  sleep(ms: number): Promise<void>;
  /** Called once with the function that ends a roll on Ctrl-C or SIGTERM. */
  onStop(stop: (signal: string, exitCode: number) => void): void;
}

export type LinkOutcome =
  | { readonly ok: true; readonly exitCode: number }
  | { readonly ok: false; readonly sentence: string };

const refuse = (sentence: string): LinkOutcome => ({ ok: false, sentence });
/** How often a roll looks at the device count and the clock. */
export const ROLL_POLL_MS = 5000;

export async function runLink(deps: LinkDeps, request: LinkRequest): Promise<LinkOutcome> {
  const { pr, out, replace, rollMinutes } = request;
  const record = deps.record(pr);
  if (record === undefined) return refuse(`PR ${pr} has no instance; run: fy-try up ${pr}`);
  const slot = record.slot;
  // Before anything is minted: a real-login instance needs the owner's ask on the build AND on this call.
  const refusal = linkRefusal(record, request.ownerAsked);
  if (refusal !== undefined) return refuse(refusal);
  if (!deps.running(slot)) return refuse(`fy-try-${slot} is not running; run: fy-try up ${pr}`);
  const locked = deps.lock(slot);
  if (locked !== undefined) return refuse(locked);

  let first = true;
  type Minted =
    | { readonly verdict: Extract<LinkVerdict, { kind: 'ok' }>; readonly at: number }
    | { readonly refusal: string };
  const mintOnce = (): Minted => {
    const screen = deps.mint(slot);
    // Only the exit status is reported on a failure, never a line of what the screen held.
    if (screen.code !== 0) return { refusal: `the instance could not mint a code (fy pair exited ${screen.code})` };
    const line = linkLineOf(screen.out, pr);
    if (line === undefined) {
      return {
        refusal:
          'the instance printed no link for this PR (it has not found the hosted relay yet, or it is not a build of this PR); wait a minute and run again',
      };
    }
    const verdict = linkVerdict(record.logins, expiresSecondsOf(screen.out));
    if (verdict.kind === 'refused') return { refusal: verdict.sentence };
    const refused = deps.write(out, line, replace || !first);
    if (refused !== undefined) return { refusal: refused };
    first = false;
    return { verdict, at: deps.now() };
  };

  let current = mintOnce();
  if ('refusal' in current) return refuse(current.refusal);
  deps.say(linkWrittenSentence(pr, out, current.verdict.minutes));
  if (current.verdict.note !== undefined) deps.say(current.verdict.note);
  if (rollMinutes === undefined) return { ok: true, exitCode: 0 };

  // --roll: keep the file holding a live link until the time ends or this is stopped; then delete the file. It mints again ONLY
  // when a device has paired (that code is spent) or when the code is about to expire, never earlier.
  let devicesAtMint = deviceCount(deps.devices(slot));
  const until = deps.now() + rollMinutes * 60_000;
  const state: { ended?: LinkOutcome } = {};
  const finish = (sentence: string, exitCode: number): void => {
    if (state.ended !== undefined) return;
    const gone = deps.forget(out);
    deps.say(gone === undefined ? `${sentence}; deleted ${out}` : `${sentence}; ${gone}`);
    state.ended = { ok: true, exitCode };
  };
  deps.onStop((signal, exitCode) => finish(`${signal}: stopped`, exitCode));
  deps.say(
    `keeping a live link in ${out} for up to ${rollMinutes} minutes; a fresh one is written only after a device pairs or just before the code expires`,
  );
  while (state.ended === undefined && deps.now() < until) {
    await deps.sleep(ROLL_POLL_MS);
    if (state.ended !== undefined) break;
    if (!deps.running(slot)) {
      finish(`fy-try-${slot} stopped`, 1);
      break;
    }
    const now = deps.now();
    if (now >= until) break;
    const devicesNow = deviceCount(deps.devices(slot));
    const why = shouldRemint({
      now,
      mintedAt: current.at,
      expiresAt: current.at + current.verdict.seconds * 1000,
      devicesNow,
      devicesAtMint,
    });
    if (why === undefined) continue;
    const again = mintOnce();
    if ('refusal' in again) {
      finish(`could not keep the link fresh (${again.refusal})`, 1);
      break;
    }
    current = again;
    devicesAtMint = devicesNow ?? devicesAtMint;
    if (why === 'paired') deps.say('paired; fresh link written');
  }
  finish(`the ${rollMinutes} minutes are up`, 0);
  return state.ended ?? { ok: true, exitCode: 0 };
}
