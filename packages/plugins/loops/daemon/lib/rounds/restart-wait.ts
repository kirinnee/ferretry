/**
 * What to say about a stopped member of a loop after a COMPUTER restart. Ferretry brings a ferret whose terminal vanished back on its own,
 * so a look that calls it dead at once starts a second builder in the same folder. Knows nothing of the runner or the store: the caller hands
 * in what it read and how to stop.
 */
import type { RoleStanding } from './ports.ts';

/** How long a member whose terminal vanished in a restart still counts as live (the same ten minutes as the start line's grace). */
export const RESTART_GRACE_MS = 10 * 60_000;
/** A settle a moment before Ferretry's own start still belongs to the same start. */
const BOOT_SLACK_MS = 60_000;

export interface StoppedMember {
  /** Why it ended (`terminal_gone`, `stopped`, `completed` ...); `undefined` when no cause is known. */
  readonly cause: string | undefined;
  /** When it ended. */
  readonly endedAtMs: number;
  readonly nowMs: number;
  /** When this Ferretry started. */
  readonly bootedAtMs: number;
  /** Whether Ferretry's resume has since said a final no for this member (asked only while it is still waited for). */
  readonly resumeSaidNo: () => Promise<boolean>;
  /** A polite stop of this member. */
  readonly stop: () => Promise<void>;
}

/** Whether the member is still waited for: its terminal vanished after this start, in the first ten minutes of it. */
export const waitsForRestart = (member: Omit<StoppedMember, 'resumeSaidNo' | 'stop'>): boolean =>
  member.cause === 'terminal_gone' &&
  member.endedAtMs >= member.bootedAtMs - BOOT_SLACK_MS &&
  member.nowMs - member.bootedAtMs < RESTART_GRACE_MS &&
  member.nowMs - member.endedAtMs < RESTART_GRACE_MS;

/**
 * 'live' while the member is waited for. Otherwise 'ended', and its end is written down FIRST with a polite stop (over a stopped ferret it
 * kills nothing and restates the end as a stop), or the resume pass, a second boot and the Warden would bring the old one back beside the
 * new one. A stop that fails answers 'live': the next look asks again. Any end that is not a vanished terminal (a person's stop, a limit,
 * a crash, a clean end) is final and stops nothing.
 */
export const standingAfterRestart = async (member: StoppedMember): Promise<RoleStanding> => {
  if (member.cause !== 'terminal_gone') return 'ended';
  if (waitsForRestart(member) && !(await member.resumeSaidNo())) return 'live';
  try {
    await member.stop();
  } catch {
    return 'live';
  }
  return 'ended';
};
