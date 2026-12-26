/**
 * NIX FIRST, THE WORDS AS PLAIN VALUES (no React, no calls): the Express card line, the Custom box, the "from" word of a row, the reason a
 * Nix was left out and the foot lines. The words are final (design of 26 Dec); the daemon's read only chooses among them. One owner of every
 * sentence, so Express, Custom and Settings never say different things.
 */

/** Why Nix does not fit, as the daemon's look names it (a fixed word, never text of the machine). */
export type NixReason =
  | 'no-systemd'
  | 'no-room'
  | 'intel-mac'
  | 'unreachable'
  | 'bad-checksum'
  | 'installer-failed'
  | 'half';

/** What the pages need to know of Nix on this computer, one value from the daemon's read. */
export interface NixLook {
  /** Nix answers as the person already (never run the installer). */
  readonly there: boolean;
  /** Our own note says Ferretry put it there. */
  readonly ours: boolean;
  /** `undefined`: it fits; else the reason it does not. */
  readonly reason?: NixReason;
  /** Free room in bytes, said in the "no room" sentence. */
  readonly freeBytes?: number;
  /** The way chosen: Nix or the system's own manager. */
  readonly way: 'nix' | 'system';
}

const GB = 1_000_000_000;
export const freeWords = (bytes: number): string => `${(Math.floor(bytes / (GB / 10)) / 10).toFixed(1)} GB`;

/** The sentence for a reason Nix is left out; `free` fills the room sentence. */
export function reasonWords(reason: NixReason, freeBytes?: number): string {
  switch (reason) {
    case 'no-systemd':
      return 'Nix needs systemd, which this computer does not run.';
    case 'no-room':
      return `This needs about 2.5 GB and only ${freeBytes === undefined ? 'less' : freeWords(freeBytes)} ${freeBytes === undefined ? 'is' : 'are'} free.`;
    case 'intel-mac':
      return 'Nix has no installer for this Mac.';
    case 'unreachable':
      return 'This computer could not reach releases.nixos.org.';
    case 'bad-checksum':
      return 'The Nix download was not the file we expect, so it was not run.';
    case 'installer-failed':
      return 'The Nix installer stopped.';
    case 'half':
      return 'Nix is half installed on this computer.';
  }
}

/** The row E5: shown in the working list when Nix was left out and the system's manager took over. */
export const leftOutRow = (manager: string): string => `Nix was left out, so we use ${manager}`;

/** The Express card's extra line; the words about the password go when sudo asks nothing. */
export function expressNixLine(look: NixLook, names: string, manager: string, asks: boolean): string {
  const pass = asks ? ' Needs your computer’s password once.' : '';
  if (look.way === 'system' && look.reason !== undefined) return `Installs ${names} with ${manager}.${pass}`;
  if (look.there) return `Installs ${names} with the Nix on this computer.`;
  return `Installs Nix, ${names}. A few minutes, 1.5 GB${asks ? ', your computer’s password once' : ''}.`;
}

/** The Custom tick box (C1). `undefined` where Nix does not fit: no box, the one line below says so. */
export function nixBox(
  look: NixLook,
  manager: string,
  mac: boolean,
): { title: string; line: string; ticked: boolean } | undefined {
  if (look.reason !== undefined) return undefined;
  if (look.there)
    return {
      title: 'Use the Nix on this computer',
      line: 'Into a folder of Ferretry’s own. Your Nix settings stay as they are.',
      ticked: true,
    };
  return {
    title: 'Install tools with Nix',
    line: `Installs Nix first. A minute or two, 400 MB with these programs.`,
    // A Mac has not been tried with a real one: the box is there, not ticked.
    ticked: !mac,
  };
}

/** The line that stands in place of the box when Nix does not fit, and the line for the off state. */
export const noBoxLine = (reason: NixReason, manager: string, freeBytes?: number): string =>
  `Uses ${manager}. Nix does not fit here: ${reasonWords(reason, freeBytes).replace(/\.$/u, '')}.`;
export const offLine = (manager: string): string =>
  `Off: everything but Chrome comes from ${manager}, this computer’s own packages.`;

/** "from Nix" / "from Google" / "from apt": the words of a row. */
export function fromWords(id: string, ticked: boolean, manager: string): string {
  if (id === 'chrome') return 'from Google';
  return `from ${ticked ? 'Nix' : manager}`;
}

/** The one line on the password page. */
export const passwordFromLine = 'From Nix: tmux, git, fonts, sign-in window. From Google: Chrome.';
export const passwordInstallLine = (computer: string): string =>
  `To install Nix and the missing programs on ${computer}.`;

/** The foot line, by stage. */
export const footNixWords = (stage: 'nix' | 'tools'): string =>
  stage === 'nix' ? 'Nix is installing. You can go on.' : 'tmux and git are installing. You can go on.';

/** The rows of the first-ferret list (E4): "Nix is ready" once it is. */
export const nixRow = (done: boolean): string => (done ? 'Nix is ready' : 'Installing Nix');

/** E6: nobody gave a password and tmux is missing. */
export const ONE_LINE_TITLE = 'One line for you';
export const oneLineWords = (computer: string): string =>
  `No ferret can start without tmux. Run this in a terminal on ${computer}:`;
