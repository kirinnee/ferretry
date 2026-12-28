/**
 * EXPRESS INSTALLS THE MISSING PROGRAMS (the model, pure): which tools a press would install, the words of the first question's extra line,
 * the foot line while they install, the row of the working page and the lines of the end page. It reads one `ToolsView` (the machine's read
 * carries the running job, so a reload finds it again) and decides nothing about screens: `express-flow.tsx` and `pages.tsx` draw it.
 */
import type { InstallJob, ToolId, ToolsView, ToolWay } from '../../../contract/index.ts';
import { halfWords, nixFootWords, nixRow, passwordInstallLine } from '../host-tools/nix-words.ts';
import type { Task } from './express-model.ts';
import { defaultWay, initialTicks, needsPassword, sentenceNames } from '../host-tools/tools-model.ts';

/** "tmux, git and Chrome": a list in running text. */
function andList(names: readonly string[]): string {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

const label = (view: ToolsView, id: ToolId): string => view.tools.find(row => row.id === id)?.label ?? id;
/** A tool's name in running text: small letters, but a brand keeps its name and Chrome is "Chrome" where it is a name in a list. */
const named = (view: ToolsView, id: ToolId): string => (id === 'chrome' ? 'Chrome' : sentenceNames([label(view, id)]));

/** What a press on Express would install: the really missing needed and recommended tools Ferretry has a command for. */
export interface ToolsPlan {
  readonly ids: readonly ToolId[];
  /** Every name, as the password page says them ("tmux, git, Google Chrome, sign-in window, fonts"). */
  readonly all: readonly string[];
  /** The names the first question says (tmux, git, Chrome; the sign-in window and the fonts are named on the password page). */
  readonly head: readonly string[];
  /** Every name too, for the card when sudo asks nothing: the press IS the consent, so the card says all of it. */
  readonly every: readonly string[];
  /** How this system gets them, in one word for a person ("apt", "dnf", "Homebrew"); nothing when it is not one of those. */
  readonly manager: string | undefined;
  /** The way the press takes: Nix first where it fits (or is there), else the system's own manager. */
  readonly via: ToolWay;
  /** Nix is there already: the card says "with the Nix on this computer". */
  readonly nixThere: boolean;
  /** A /nix is there but no Nix answers: the card says it is left alone. */
  readonly halfNix: { readonly began: boolean } | undefined;
  readonly chrome: boolean;
  /** sudo asks for a password. */
  readonly asks: boolean;
}

const QUIET: readonly ToolId[] = ['x11', 'fonts'];

/** The way this system installs, as the first page says it: somebody who wants Nix sees it before the press and can take Advanced. */
const WAYS: Readonly<Record<ToolsView['manager'], string | undefined>> = {
  apt: 'apt',
  dnf: 'dnf',
  brew: 'Homebrew',
  nix: undefined,
  none: undefined,
};

export function planOf(view: ToolsView | undefined): ToolsPlan | undefined {
  if (view === undefined || view.job?.state === 'running') return undefined;
  const ids = initialTicks(view);
  if (ids.length === 0) return undefined;
  const loud = ids.filter(id => !QUIET.includes(id));
  return {
    ids,
    all: ids.map(id => label(view, id)),
    head: (loud.length === 0 ? ids : loud).map(id => named(view, id)),
    every: ids.map(id => named(view, id)),
    manager: WAYS[view.manager],
    via: defaultWay(view) ?? 'system',
    nixThere: view.nix?.there === true,
    halfNix: view.nix?.half,
    chrome: ids.includes('chrome'),
    asks: needsPassword(view, ids, defaultWay(view)),
  };
}

/** The extra line in the Express card; nothing when nothing is missing or the read did not answer. */
export function installLine(plan: ToolsPlan | undefined): string | undefined {
  if (plan === undefined) return undefined;
  const time = plan.chrome ? 'A few minutes, 1.5 GB' : 'A minute or two';
  // Where sudo asks, the short names stay and the password page names the rest; where it asks nothing the press is the consent: all of it.
  const names = plan.asks ? plan.head : plan.every;
  const pass = plan.asks ? ', your computer’s password once' : '';
  if (plan.via === 'nix') {
    // Nix is there: nothing to install but the programs, with the Nix of this computer; else Nix comes first, named.
    if (plan.nixThere) return `Installs ${andList(names)} with the Nix on this computer.`;
    return `Installs ${andList(['Nix', ...names])}. ${time}${pass}.`;
  }
  const system = `Installs ${andList(names)}${plan.manager === undefined ? '' : ` with ${plan.manager}`}. ${time}${pass}.`;
  return plan.halfNix !== undefined
    ? `${system} ${halfWords(plan.manager ?? 'the system', plan.halfNix.began)}`
    : system;
}

/** The press is the Nix step: Nix has to be installed here (it fits, it is not there, it is not half there). */
export const nixStepNeeded = (plan: ToolsPlan | undefined, view: ToolsView | undefined): boolean =>
  plan !== undefined && plan.via === 'nix' && !plan.nixThere && plan.halfNix === undefined && view?.nix !== undefined;

/** The sentence under the password page's title. */
export const passwordWords = (computer: string, plan: ToolsPlan): string =>
  plan.via === 'nix' && !plan.nixThere
    ? passwordInstallLine(computer)
    : `To install on ${computer}: ${sentenceNames(plan.all)}.`;

const WORKING: readonly InstallJob['tools'][number]['state'][] = ['waiting', 'installing'];

/**
 * A press went out, there is no job any more and something is still missing: the install may have been cut by the daemon ending, or ended with
 * one program failed and a later restart; the program cannot tell, so the page says only what is always true ("tmux and git are still
 * missing.") and offers the press again; nothing is said before a press went out, while a job
 * runs, or when the person went on without.
 */
export interface RestartedNote {
  readonly words: string;
  readonly press: string;
}

export function restartedNote(view: ToolsView | undefined, pressed: boolean): RestartedNote | undefined {
  if (!pressed || view === undefined || view.job !== undefined) return undefined;
  const plan = planOf(view);
  if (plan === undefined) return undefined;
  const loud = plan.ids.filter(id => !QUIET.includes(id));
  const ids = loud.length === 0 ? plan.ids : loud;
  const names = andList(ids.map(id => named(view, id)));
  return {
    words: `${names} ${verbOf(ids)} still missing.`,
    press: `Install ${names}`,
  };
}

/** The tools the running job has not finished (the page only needs their ids and names). */
export function workingIds(view: ToolsView | undefined): readonly ToolId[] {
  const job = view?.job;
  if (job === undefined || job.state !== 'running') return [];
  return job.tools.filter(tool => WORKING.includes(tool.state)).map(tool => tool.id);
}

/** "is" or "are": more than one name, or a name that is a plural itself ("Fonts"). */
const verbOf = (ids: readonly ToolId[]): 'is' | 'are' => (ids.length === 1 && ids[0] !== 'fonts' ? 'is' : 'are');

/** The foot line of the pages while the programs install; nothing when nothing installs. */
export function footNote(view: ToolsView | undefined): string | undefined {
  // Nix comes first: its line stands until it is ready, then the programs through it.
  const nix = view?.job?.state === 'running' ? view.job.nix?.state : undefined;
  if (nix === 'waiting' || nix === 'installing') return nixFootWords();
  const working = workingIds(view);
  // Only the names of the card (tmux, git, Chrome); the sign-in window and the fonts are named only when nothing else is left.
  const loud = working.filter(id => !QUIET.includes(id));
  const ids = loud.length === 0 ? working : loud;
  if (view === undefined || ids.length === 0) return undefined;
  return `${andList(ids.map(id => named(view, id)))} ${verbOf(ids)} installing. You can go on.`;
}

/** Where tmux stands: the first ferret needs this one, and no other. */
export type TmuxState = 'here' | 'installing' | 'missing' | 'failed' | 'unknown';

export function tmuxOf(view: ToolsView | undefined): TmuxState {
  if (view === undefined) return 'unknown';
  const row = view.tools.find(item => item.id === 'tmux');
  const tool = view.job?.tools.find(item => item.id === 'tmux');
  if (row === undefined || row.state === 'present' || tool?.state === 'here') return 'here';
  if (tool !== undefined && view.job?.state === 'running' && WORKING.includes(tool.state)) return 'installing';
  if (tool?.state === 'failed') return 'failed';
  return 'missing';
}

/** What goes on BEHIND the first answer: the sign-in window, the fonts and Chrome. The first ferret waits for tmux (and git) only. */
const BEHIND: readonly ToolId[] = ['x11', 'fonts', 'chrome'];

/** The rows of the working page: Nix ("Nix is ready", or "Nix was left out" with its reason) and "Installing tmux and git". */
export function installRows(view: ToolsView | undefined): readonly Task[] {
  if (view === undefined) return [];
  const job = view.job;
  const nix = job?.nix;
  const manager = WAYS[view.manager];
  const rows: Task[] = [];
  if (nix !== undefined) {
    const row = nixRow(nix.state, manager);
    rows.push({
      id: 'nix',
      words: row.words,
      state: nix.state === 'ready' ? 'done' : nix.state === 'left-out' ? 'left-out' : 'now',
      ...(nix.state === 'left-out' && nix.why !== undefined ? { reason: nix.why } : {}),
    });
  }
  const ids = workingIds(view).filter(id => !BEHIND.includes(id));
  if (ids.length > 0)
    rows.push({ id: 'tools', words: `Installing ${andList(ids.map(id => named(view, id)))}`, state: 'now' });
  return rows;
}

/** The end page: what still installs behind the first answer. */
export function stillInstalling(view: ToolsView | undefined): string | undefined {
  const ids = workingIds(view);
  if (view === undefined || ids.length === 0) return undefined;
  const names = ids.map(id => label(view, id));
  return `${andList(names)} ${verbOf(ids)} still installing.`;
}

/** The end page: a tool other than tmux that did not install is one quiet line with the way to Settings, never a stop. */
export function didNotInstall(view: ToolsView | undefined): string | undefined {
  const job = view?.job;
  if (view === undefined || job === undefined || job.state !== 'finished') return undefined;
  const ids = job.tools.filter(tool => tool.state === 'failed' && tool.id !== 'tmux').map(tool => tool.id);
  if (ids.length === 0) return undefined;
  const names = ids.map(id => label(view, id));
  return `${andList(names)} did not install. Settings, Computer tools has the way to try again.`;
}
