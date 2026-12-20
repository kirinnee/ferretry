/** What a cause line is read for: a structural slice of the Ferrets cause record, so Warden imports no core type for it. */
export interface RebootCauseLine {
  readonly act: string;
  readonly bootId: string;
  readonly at?: string;
}

/** What Ferrets answered when asked for a ferret's causes (a structural slice of its `FerretCausesRead`). */
export type RebootRead =
  | { readonly kind: 'read'; readonly causes: readonly RebootCauseLine[] }
  | { readonly kind: 'damaged'; readonly causes: readonly RebootCauseLine[]; readonly unreadable: number }
  | { readonly kind: 'absent' }
  | { readonly kind: 'unavailable' };

/** The launch boot, or evidence that cannot authorize a start. A prior boot proves no death. */
export type CauseJudgement =
  | { readonly kind: 'previous_boot' }
  | { readonly kind: 'ordinary' }
  | { readonly kind: 'held'; readonly why: string };

/**
 * Judges a ferret's death from its cause record. A clean read is told apart as `reboot` or `ordinary` (a different boot is never proof of a reboot death).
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
      return { kind: last.bootId !== bootNow ? 'previous_boot' : 'ordinary' };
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
