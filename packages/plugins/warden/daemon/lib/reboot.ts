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
 * when the line was written) proves nothing. Unknown or damaged evidence leaves the ferret stopped.
 *
 * A ferret's cause record is a decision input, so it is read as one of FOUR things (`RebootRead`, Ferrets' own answer): a clean read,
 * a damaged one (some lines did not check, so the missing one could be somebody's stop), no file, or not readable at all. Only a
 * clean read is judged; anything else means the Warden does NOT revive the ferret by itself ({@link judgeCauses}), and says why.
 *
 * Pure: no IO, no clock, no globals.
 */

/** What a cause line is read for: a structural slice of the Ferrets cause record, so Warden imports no core type for it. */
export interface RebootCauseLine {
  readonly act: string;
  readonly bootId: string;
}

/** What Ferrets answered when asked for a ferret's causes (a structural slice of its `FerretCausesRead`). */
export type RebootRead =
  | { readonly kind: 'read'; readonly causes: readonly RebootCauseLine[] }
  | { readonly kind: 'damaged'; readonly causes: readonly RebootCauseLine[]; readonly unreadable: number }
  | { readonly kind: 'absent' }
  | { readonly kind: 'unavailable' };

/** What the cause record says of a death: the restart did it, it is an ordinary death, or the record cannot be trusted to say. */
export type CauseJudgement =
  | { readonly kind: 'reboot' }
  | { readonly kind: 'ordinary' }
  | { readonly kind: 'held'; readonly why: string };

/**
 * Judges a ferret's death from its cause record. A clean read is told apart as `reboot` or `ordinary` ({@link killedByReboot}).
 * Anything but a clean read is held, with a sentence for the lead: whether somebody stopped the ferret cannot be told, so
 * the Warden leaves it alone.
 */
export function judgeCauses(read: RebootRead, bootNow: string | undefined): CauseJudgement {
  switch (read.kind) {
    case 'read': {
      const last = read.causes.at(-1);
      if (last === undefined) return { kind: 'held', why: 'its cause record has no recorded launch' };
      if (last.act === 'stop') return { kind: 'held', why: 'its last recorded act is a stop, so it stays stopped' };
      if (last.act !== 'start' && last.act !== 'revive')
        return { kind: 'held', why: 'its last recorded act is unknown' };
      if (!knownBoot(bootNow) || !knownBoot(last.bootId))
        return { kind: 'held', why: 'its boot id is unknown, so the machine restart cannot be proved' };
      return { kind: last.bootId !== bootNow ? 'reboot' : 'ordinary' };
    }
    case 'damaged':
      return {
        kind: 'held',
        why: `its cause record is damaged (${read.unreadable} ${read.unreadable === 1 ? 'line' : 'lines'} unreadable), so whether somebody stopped it cannot be told`,
      };
    case 'absent':
      return { kind: 'held', why: 'it has no cause record, so whether somebody stopped it cannot be told' };
    case 'unavailable':
      return { kind: 'held', why: 'its cause record could not be read, so whether somebody stopped it cannot be told' };
  }
}

/** What a cause line carries when the host could not say its boot id (`UNKNOWN_BOOT_ID` in core/ferrets). */
export const UNKNOWN_BOOT = 'unknown';
const knownBoot = (id: string | undefined): boolean => id !== undefined && id !== '' && id !== UNKNOWN_BOOT;

/** The causes a reboot can kill: the ones that read as "the terminal vanished" or "a signal killed it", never a crash of its own. */
export function mayBeReboot(kind: string): boolean {
  return kind === 'terminal_gone' || kind === 'tmux_crashed' || kind === 'signal';
}

/**
 * Whether the ferret's record says a restart killed it: its latest cause is a start or a revive, written under a boot id that is
 * not `bootNow`. `causes` run oldest first (as Ferrets answers them).
 */
export function killedByReboot(causes: readonly RebootCauseLine[], bootNow: string | undefined): boolean {
  return judgeCauses({ kind: 'read', causes }, bootNow).kind === 'reboot';
}
