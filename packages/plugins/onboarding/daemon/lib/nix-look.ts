/**
 * THE LOOK AT NIX: pure over what a probe saw. Nothing is run here. Four answers:
 *  - `there`: Nix answers as the PERSON (the installer's word "installed" is never used: it said so where nobody could use it);
 *  - `ours`: our own note says Ferretry installed it (words on the page only; it never allows a deletion);
 *  - `half`: a /nix without a working Nix (and whether our note says we began it): named, never cleaned by us;
 *  - `fits`, or the one sentence why not.
 * "Nix there already" means the installer never runs.
 */
import type { NixLook, ToolWay } from '../../contract/index.ts';
import { NIX_INSTALL_MB, NIX_VERSION, nixSystemOf } from './nix-pin.ts';

/** What the daemon saw on this computer. Every field is a plain fact; the caller finds them without running anything of ours as root. */
export interface NixProbe {
  readonly platform: string;
  readonly arch: string;
  /** /run/systemd/system exists. */
  readonly systemd: boolean;
  /** /etc/NIXOS exists. */
  readonly nixos: boolean;
  /** /nix exists (any kind). */
  readonly nixDir: boolean;
  /** `nix --version` (with the new commands switched on) answered as the person; its version word. */
  readonly nixAnswers: string | undefined;
  /** Our own note: absent, begun, or done. Words only. */
  readonly note: 'began' | 'done' | undefined;
  /** Free bytes where /nix goes (the root of the disk it would be on); `undefined` when it could not be told. */
  readonly freeBytes: number | undefined;
  /** Google Chrome is missing too (the room needed is then larger). */
  readonly chromeMissing: boolean;
  /** The person's choice (the tick box), when made. */
  readonly chosen: ToolWay | undefined;
}

const GB = 1_000_000_000;
const ROOM_WITH_CHROME = 2.5 * GB;
const ROOM = 1 * GB;

const gb = (bytes: number): string => `${(Math.floor(bytes / (GB / 10)) / 10).toFixed(1)} GB`;

/** The one sentence why Nix does not fit here, or `undefined` when it does. Order: what is true of the system first, then room. */
export function nixReason(probe: NixProbe): string | undefined {
  if (nixSystemOf(probe.platform, probe.arch) === undefined)
    return probe.platform === 'darwin'
      ? 'Nix has no installer for this Mac.'
      : 'Nix has no installer for this computer.';
  if (probe.nixos) return 'This is NixOS, which has its own Nix.';
  if (probe.platform === 'linux' && !probe.systemd) return 'Nix needs systemd, which this computer does not run.';
  const need = probe.chromeMissing ? ROOM_WITH_CHROME : ROOM;
  if (probe.freeBytes !== undefined && probe.freeBytes < need)
    return `This needs about ${probe.chromeMissing ? '2.5' : '1'} GB and only ${gb(probe.freeBytes)} are free.`;
  return undefined;
}

/** What this computer says about Nix. */
export function lookAtNix(probe: NixProbe): NixLook {
  const there = probe.nixAnswers !== undefined;
  const half = !there && probe.nixDir && !probe.nixos;
  const reason = there ? undefined : nixReason(probe);
  // A half /nix is never run over: the installer must not start where /nix is.
  const halfReason = half ? 'Nix is half installed on this computer.' : undefined;
  const why = reason ?? halfReason;
  const fits = there || why === undefined;
  const wantsNix = (): boolean => {
    if (probe.chosen === 'system') return false;
    if (there) return true;
    if (!fits || half) return false;
    // A Mac: the box is there but NOT ticked until one real Mac has tried it (owner decision, lizzette).
    return probe.chosen === 'nix' || probe.platform === 'linux';
  };
  return {
    there,
    ours: there && probe.note !== undefined,
    ...(probe.nixAnswers === undefined ? {} : { version: probe.nixAnswers }),
    ...(half ? { half: { began: probe.note === 'began' } } : {}),
    fits,
    ...(fits || why === undefined ? {} : { reason: why }),
    // The root lines for "What runs" are filled in by the read, which knows the system manager; none while Nix is there already.
    prelude: [],
    end: [],
    install: { version: NIX_VERSION, sizeMb: NIX_INSTALL_MB },
    way: wantsNix() ? 'nix' : 'system',
    ...(probe.chosen === undefined ? {} : { chosen: probe.chosen }),
  };
}
