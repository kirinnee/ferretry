/**
 * Did the machine's restart kill this ferret? (design: lifecycle "Machine restarted".)
 *
 * Every start, stop and revive of a ferret writes its cause before it happens, carrying the machine's boot id
 * (`core/ferrets` causes). A ferret whose LATEST cause is a start or a revive written under another boot id than the one now
 * was running when the machine went down, and nobody stopped it: the reboot killed it, and the Warden brings it back
 * (`revive.ts`, cause `reboot`, spend cap first, small batches, leads first).
 *
 * Everything else stays as it is: a ferret whose latest cause is a STOP (yours, a lead's, the Warden's: a stop with a cause)
 * is never read as killed, a ferret last started under THIS boot died of something else, and a boot id that is unknown (now, or
 * when the line was written) proves nothing, so it is never read as a reboot. Fail closed: when in doubt it is an ordinary
 * death and goes through the ordinary rules.
 *
 * Pure: no IO, no clock, no globals.
 */

/** What a cause line is read for: a structural slice of the Ferrets cause record, so Warden imports no core type for it. */
export interface RebootCauseLine {
  readonly act: string;
  readonly bootId: string;
}

/** What a cause line carries when the host could not say its boot id (`UNKNOWN_BOOT_ID` in core/ferrets). */
export const UNKNOWN_BOOT = 'unknown';

/** The causes a reboot can kill: the ones that read as "the terminal vanished" or "a signal killed it", never a crash of its own. */
export function mayBeReboot(kind: string): boolean {
  return kind === 'terminal_gone' || kind === 'tmux_crashed' || kind === 'signal';
}

/**
 * Whether the ferret's record says a restart killed it: its latest cause is a start or a revive, written under a boot id that is
 * not `bootNow`. `causes` run oldest first (as Ferrets answers them).
 */
export function killedByReboot(causes: readonly RebootCauseLine[], bootNow: string | undefined): boolean {
  if (bootNow === undefined || bootNow === '' || bootNow === UNKNOWN_BOOT) return false;
  const last = causes.at(-1);
  if (last === undefined || last.act === 'stop') return false;
  return last.bootId !== '' && last.bootId !== UNKNOWN_BOOT && last.bootId !== bootNow;
}
