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
  cloudflare: 'Cloudflare',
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
export const nixUsable = (look: NixLook): boolean => look.fits;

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
export const offLine = (manager: string): string =>
  `Off: everything but Chrome comes from ${manager}, this computer’s own packages.`;

/**
 * A /nix is there but no Nix answers; it is left alone (never cleaned, never run over). Where our own note says WE began it, the system's
 * manager takes over with a press; where we did not, nothing is installed for the person and the line by hand is the system's.
 */
export const halfWords = (manager: string, began: boolean): string =>
  began
    ? `Nix is half installed on this computer, so we use ${manager}.`
    : 'Nix is half installed on this computer, so nothing is installed for you. The line to run yourself is below.';
export const noBoxLine = (
  manager: string,
  reason: string | undefined,
  half?: { readonly began: boolean },
  there = false,
): string => {
  if (half !== undefined) return halfWords(manager, half.began);
  // Nix answers but cannot be used here: tmux and git do not come from the system's manager, so only the read's own sentence stands.
  if (there) return reason ?? '';
  return `Uses ${manager}. Nix does not fit here${reason === undefined ? '.' : `: ${reason.charAt(0).toLowerCase()}${reason.slice(1)}`}`;
};
/** A package manager as a person says it; "the system" where the daemon knows none. */
export const managerWord = (manager: 'apt' | 'dnf' | 'brew' | 'nix' | 'none'): string =>
  ({ apt: 'apt', dnf: 'dnf', brew: 'Homebrew', nix: 'Nix', none: 'the system' })[manager];

/** The one line on the password page: built from what is REALLY installed ("From Nix: tmux, git. From Google: Chrome."); nothing when no row says. */
export function passwordFromLine(rows: readonly ToolRow[], way: ToolWay): string | undefined {
  const groups = new Map<string, string[]>();
  for (const row of rows) {
    const source = row.from?.[way] ?? row.from?.system;
    if (source === undefined) continue;
    const name = row.label.startsWith('Google ')
      ? row.label.slice('Google '.length)
      : `${row.label.charAt(0).toLowerCase()}${row.label.slice(1)}`;
    groups.set(SOURCE_WORDS[source], [...(groups.get(SOURCE_WORDS[source]) ?? []), name]);
  }
  if (groups.size === 0) return undefined;
  return [...groups].map(([source, names]) => `From ${source}: ${names.join(', ')}.`).join(' ');
}

/** The first line of the password page, said only where Nix really is installed. */
export const passwordInstallLine = (computer: string): string =>
  `To install Nix and the missing programs on ${computer}.`;

/** The foot line while Nix works: "Nix is installing" first, then the programs through it. */
export const nixFootWords = (): string => 'Nix is installing. You can go on.';

/** The two rows at the top of the first-ferret list (E4, E5). */
export function nixRow(
  state: 'waiting' | 'installing' | 'ready' | 'left-out',
  manager: string | undefined,
): { words: string; neutral: boolean } {
  if (state === 'ready') return { words: 'Nix is ready', neutral: false };
  if (state === 'left-out')
    return {
      words: manager === undefined ? 'Nix was left out' : `Nix was left out, so we use ${manager}`,
      neutral: true,
    };
  return { words: 'Installing Nix', neutral: false };
}

/**
 * THE NIX STEP (Express and Custom, first run): Nix is its own first step, said before the press and never installed in silence. The
 * words are plain values; the folders are the daemon's (`NixLook.folder`), never a guess of the page.
 */
export const NIX_STEP_TITLE = 'Ferretry needs Nix';
export const NIX_STEP_LINE =
  'Nix installs programs without touching the ones you have. Ferretry gets its programs through it.';
export const NIX_PRESS = 'Install Nix';
/** The three facts on the Nix page; "Asks" only where sudo asks for the password. */
export function nixFacts(look: NixLook, asks: boolean): readonly { readonly label: string; readonly value: string }[] {
  return [
    { label: 'Goes to', value: `${look.folder?.nix ?? '/nix'}, for the whole computer` },
    { label: 'Size', value: `About ${look.install.sizeMb} MB with the programs` },
    ...(look.folder?.programs === undefined ? [] : [{ label: 'Programs folder', value: look.folder.programs }]),
    ...(asks ? [{ label: 'Asks', value: 'Your computer’s password, once' }] : []),
  ];
}
/** The line before the press that says what comes by itself after it. */
export const thenWords = (names: readonly string[]): string =>
  `Then it installs ${names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`}.`;
/** What does not work when the person leaves the Nix step for now, in half a sentence. */
export const skipWords = (tmuxMissing: boolean): string =>
  tmuxMissing
    ? 'If you skip this, tmux stays missing and no ferret can start.'
    : 'If you skip this, these programs stay missing.';
/** The row at the top of the programs page where Nix is there already (E4): its version and its folder. */
export function nixThereWords(look: NixLook): string {
  const name = look.version === undefined ? 'Nix' : `Nix ${look.version}`;
  return `${name} is already on this computer, in ${look.folder?.nix ?? '/nix'}. Your Nix settings stay as they are.`;
}
/** "Where it goes" of one program row: the folder as it is on this computer; nothing when the daemon names none. */
export function whereWords(
  row: ToolRow,
  way: ToolWay,
  look: NixLook | undefined,
  manager: 'apt' | 'dnf' | 'brew' | 'nix' | 'none',
): string | undefined {
  const source = row.from?.[way] ?? row.from?.system;
  if (source === undefined) return undefined;
  if (source === 'nix')
    return look?.folder?.programs === undefined ? undefined : `Ferretry’s own folder: ${look.folder.programs}`;
  return `The system’s own folders, put there by ${source === 'google' ? managerWord(manager) : SOURCE_WORDS[source]}.`;
}

/** E6: the title of the page that gives the one line. */
export const ONE_LINE_TITLE = 'One line for you';

/**
 * The words of a row that is only OFFERED (never ticked by itself). On a computer that had Nix before us and apt or dnf, Chrome is left out
 * so the system's manager is never touched; where Google has no Chrome at all, Chromium from Nix is offered with its size.
 */
export function offeredWords(
  row: ToolRow,
  manager: 'apt' | 'dnf' | 'brew' | 'nix' | 'none',
  nixThere: boolean,
): string {
  // Nix was there before us and Google's Chrome needs the system's manager (a Mac's Homebrew too): we leave it out and never touch it unasked.
  if (nixThere && row.from?.system === 'google' && manager !== 'none' && manager !== 'nix')
    return `Google’s Chrome needs ${managerWord(manager)}, so we left it out. Tick it to install it.`;
  const mb = row.sizeMb?.nix;
  return `Google has no Chrome for this system. Chromium from Nix: about ${mb === undefined ? '2' : Math.round(mb / 1000)} GB.`;
}
