/**
 * NIX FIRST, THE WORDS AS PLAIN VALUES (no React, no calls): the Express card line, the Custom box, the "from" word of a row, the foot
 * lines and the rows of the first-ferret list. The words are final (design of 26 Dec); the daemon's read (`ToolsView.nix`) only chooses
 * among them, and its `reason` is already one plain sentence. One owner of every sentence, so Express, Custom and Settings agree.
 */
import type { NixLook, ToolRow, ToolSource, ToolWay } from '../../../contract/index.ts';

/** A source as a person reads it. */
const SOURCE_WORDS: Readonly<Record<ToolSource, string>> = {
  nix: 'Nix',
  google: 'Google',
  apt: 'apt',
  dnf: 'dnf',
  brew: 'Homebrew',
};

/** "from Nix" / "from Google" / "from apt": the words on a row, for the way that is chosen; nothing when the daemon names none. */
export function fromWords(row: ToolRow, way: ToolWay): string | undefined {
  const source = row.from?.[way] ?? row.from?.system;
  return source === undefined ? undefined : `from ${SOURCE_WORDS[source]}`;
}

/** Whether Nix can be used here at all: it is there, or it fits. */
export const nixUsable = (look: NixLook): boolean => look.there || look.fits;

/** The Custom tick box (C1); `undefined` where Nix does not fit: no box, the one line below says why. */
export function nixBox(look: NixLook): { title: string; line: string; ticked: boolean } | undefined {
  if (!nixUsable(look)) return undefined;
  if (look.there)
    return {
      title: 'Use the Nix on this computer',
      line: 'Into a folder of Ferretry’s own. Your Nix settings stay as they are.',
      ticked: look.chosen === undefined ? look.way === 'nix' : look.chosen === 'nix',
    };
  return {
    title: 'Install tools with Nix',
    line: `Installs Nix first. A minute or two, ${look.install.sizeMb} MB with these programs.`,
    // Follows the read's own way (a Mac says system there: the box is there, not ticked).
    ticked: look.chosen === undefined ? look.way === 'nix' : look.chosen === 'nix',
  };
}

/** Under the list instead of the box: Nix does not fit, or the box is off. */
export const noBoxLine = (manager: string, reason: string | undefined): string =>
  `Uses ${manager}. Nix does not fit here${reason === undefined ? '.' : `: ${reason.charAt(0).toLowerCase()}${reason.slice(1)}`}`;
export const offLine = (manager: string): string =>
  `Off: everything but Chrome comes from ${manager}, this computer’s own packages.`;

/** The one line on the password page, and its first line. */
export const passwordFromLine = 'From Nix: tmux, git, fonts, sign-in window. From Google: Chrome.';
export const passwordInstallLine = (computer: string): string =>
  `To install Nix and the missing programs on ${computer}.`;

/** The foot line while Nix works: "Nix is installing" first, then the programs through it. */
export const nixFootWords = (): string => 'Nix is installing. You can go on.';

/** The two rows at the top of the first-ferret list (E4, E5). */
export function nixRow(
  state: 'waiting' | 'installing' | 'ready' | 'left-out',
  manager: string,
): { words: string; neutral: boolean } {
  if (state === 'ready') return { words: 'Nix is ready', neutral: false };
  if (state === 'left-out') return { words: `Nix was left out, so we use ${manager}`, neutral: true };
  return { words: 'Installing Nix', neutral: false };
}

/** E6: the title of the page that gives the one line. */
export const ONE_LINE_TITLE = 'One line for you';

/**
 * The words of a row that is only OFFERED (never ticked by itself). On a computer that had Nix before us and apt or dnf, Chrome is left out
 * so the system's manager is never touched; where Google has no Chrome at all, Chromium from Nix is offered with its size.
 */
export function offeredWords(
  manager: 'apt' | 'dnf' | 'brew' | 'nix' | 'none',
  nixThere: boolean,
  nixMb: number | undefined,
): string {
  if (nixThere && (manager === 'apt' || manager === 'dnf'))
    return `Google’s Chrome needs ${manager}, so we left it out. Tick it to install it.`;
  return `Google has no Chrome for this system. Chromium from Nix: about ${nixMb === undefined ? '2' : Math.round(nixMb / 1000)} GB.`;
}
