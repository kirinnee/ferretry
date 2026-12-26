import type { DoctorFinding } from '@ferretry/kernel/contract';
import type { DoctorRun } from '@ferretry/kernel/manifest';

/** What the check needs to judge: nothing is launched, and no start file is read or parsed. */
export interface OwnKillDoctorPorts {
  /** Whether this computer is Linux: only there does a ferret have a group of its own. */
  readonly onLinux: () => boolean;
  /** Whether ferret limits are on (a ferret has a slice of its own only then); `undefined` when it cannot be told. */
  readonly limitsOn: () => Promise<boolean | undefined>;
  /** The folder after both files are there, or `undefined` when it is not private or a file cannot be written. */
  readonly folder: () => Promise<string | undefined>;
}

const OK_DETAIL =
  "Every ferret finds Ferretry's own pkill and killall first. Under Claude that holds in a new shell, a script and a task runner too, also behind a Nix wrapper or direnv. Where a start file or a program builds PATH from nothing, the real ones can come first again: bash -l, nix develop -c, direnv exec, and Codex.";

/**
 * THE `own-kill` DOCTOR ROW (docs/ferret-limits.md, "pkill and killall"): not applicable without a slice of its own (not Linux, limits off),
 * a warning when the folder is not private or a file cannot be written (a ferret then has the real tools, as before), otherwise ok
 * with what stays true. It launches nothing.
 */
export function ownKillDoctor(ports: OwnKillDoctorPorts): DoctorRun {
  return async (): Promise<DoctorFinding> => {
    if (!ports.onLinux())
      return {
        state: 'ok',
        notApplicable: true,
        detail: 'only on Linux: a ferret has no group of its own here, so they send nothing',
      };
    if ((await ports.limitsOn()) === false)
      return {
        state: 'ok',
        notApplicable: true,
        detail:
          "ferret limits are off, so a ferret has no slice of its own and Ferretry's pkill and killall send nothing",
      };
    const folder = await ports.folder();
    if (folder === undefined)
      return {
        state: 'warn',
        detail:
          "Ferretry's own pkill and killall could not be put in place: their folder is not a plain folder only you can change, or a file in it cannot be written. A ferret then has the real pkill, which judges the whole computer.",
        fix: 'Make the folder state/agent-homes/own-kill inside the Ferretry state home a plain folder with mode 700 (or remove it so it is made again), and check the disk; the next ferret start tries again. The daemon log names the reason.',
      };
    return { state: 'ok', detail: OK_DETAIL };
  };
}
