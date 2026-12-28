/**
 * WHAT THE TOOLS PAGE DECIDES from one read of the machine and the install job (pure: no React, no clock). The same decisions draw
 * the first-run page and the Settings tab, so the two never say different things.
 */
import { zonedWords } from '@ferretry/std';
import {
  byHandAll,
  type InstallJob,
  type JobTool,
  type ToolId,
  type ToolRow,
  type ToolsView,
  type ToolWay,
} from '../../../contract/index.ts';

export type ToolsRead = { readonly kind: 'view'; readonly view: ToolsView } | { readonly kind: 'unreadable' };

/** Whether the first-run page shows: a required or recommended tool is missing. Extras alone never open it. */
export const showsInFirstRun = (view: ToolsView): boolean =>
  view.tools.some(row => row.state === 'missing' && row.need !== 'extra');

/** A missing tool Ferretry can get with its own command (a tool with only a line for a terminal is not tickable). */
/**
 * THE ONE FUNCTION FOR THE WAY (Custom and Express both use it): where Nix does not fit, the system's, whatever was chosen before (a kept
 * "nix" does not outlive a broken-off install or too little room); else the person's kept choice, else the read's own. `undefined` where the read has no Nix
 * part. `row.get` is the SYSTEM's text wherever the system has one; the Nix text is `row.nixGet`: what is drawn and what is sent follow ONE way.
 */
export const defaultWay = (view: ToolsView): ToolWay | undefined =>
  view.nix === undefined ? undefined : !view.nix.fits ? 'system' : (view.nix.chosen ?? view.nix.way);

/**
 * A tool Ferretry can get in this way (a tool with only a line for a terminal is not tickable). What Ferretry loads itself (`load`: the
 * tunnel's program) goes by no way, and it is the one that can be ticked while it is here: a newer release of Ferretry's own copy.
 */
export const isTickable = (row: ToolRow, way: ToolWay | undefined): boolean =>
  row.load !== undefined ||
  (row.state === 'missing' &&
    (way === 'nix' ? row.nixGet !== undefined : row.get !== undefined && 'command' in row.get));

/** What is ticked when the page opens: every required and recommended tool Ferretry can get, never an extra. */
export const initialTicks = (view: ToolsView): readonly ToolId[] =>
  view.tools
    .filter(row => isTickable(row, defaultWay(view)) && row.need !== 'extra' && row.offered !== true)
    .map(row => row.id);

/** The ids a press sends: ticked AND still missing and tickable (a tool that arrived meanwhile is not sent). */
export const pressIds = (
  view: ToolsView,
  ticked: readonly ToolId[],
  way: ToolWay | undefined = defaultWay(view),
): readonly ToolId[] => view.tools.filter(row => isTickable(row, way) && ticked.includes(row.id)).map(row => row.id);

export const mainLabel = (count: number): string => `Install ${count} ${count === 1 ? 'tool' : 'tools'}`;

/** The needed and recommended tools the machine still lacks. */
const missingNeeded = (view: ToolsView): readonly ToolRow[] =>
  view.tools.filter(row => row.state === 'missing' && row.need !== 'extra');

/** Where the page stands: nothing pressed yet, an install under way, every tool installed, or some that did not work. */
export type Phase = 'idle' | 'running' | 'done' | 'failed';

/**
 * @param job the daemon's job, once one was pressed
 * @param working a press was sent and its answer has not come yet
 * @param looked the person pressed "Check again" and the machine was read afresh
 * @param settled the machine was read again after the job ended: "done" is said only from that reading
 */
export function phaseOf(
  view: ToolsView,
  job: InstallJob | undefined,
  working: boolean,
  looked: boolean,
  settled = true,
): Phase {
  if (working || job?.state === 'running' || (job !== undefined && !settled)) return 'running';
  if (job !== undefined) return outcomeOf(job) === 'all-here' ? 'done' : 'failed';
  return looked && !showsInFirstRun(view) ? 'done' : 'idle';
}

/** The heading: how many tools the page offers to get, or how the install stands. */
export function titleOf(view: ToolsView, phase: Phase = 'idle', failed = 0): string {
  if (phase === 'running') return 'Installing your tools';
  if (phase === 'done') return missingNeeded(view).length === 0 ? 'Your tools are ready' : 'Installed';
  if (phase === 'failed') return failed === 1 ? 'One tool did not install' : 'Some tools did not install';
  const missing = view.tools.filter(row => row.state === 'missing' && row.need !== 'extra').length;
  return missing === 1 ? 'One tool is missing' : 'A few tools are missing';
}

/** The one line under the heading: only what is true for this machine. Nothing for a failed install (the rows say why). */
export function lineOf(view: ToolsView, phase: Phase = 'idle', machine?: string): string | undefined {
  if (phase === 'running') return 'This can take a few minutes. You can leave this page; it goes on.';
  if (phase === 'done') {
    // "Everything Ferretry needs" only when the fresh reading has every needed and recommended tool (a person may untick one, or a
    // second browser may have pressed first with a shorter list).
    const left = missingNeeded(view).map(row => row.label);
    if (left.length === 0) return 'Everything Ferretry needs is on this computer.';
    const names = left.length === 1 ? left.join('') : `${left.slice(0, -1).join(', ')} and ${left.at(-1)}`;
    return `${names} ${left.length === 1 ? 'is' : 'are'} not installed. You can get ${left.length === 1 ? 'it' : 'them'} later in Settings, Computer tools.`;
  }
  if (phase === 'failed') return undefined;
  const way = defaultWay(view);
  const tickable = view.tools.some(row => isTickable(row, way) && row.need !== 'extra');
  // A tool with neither a press nor a line (no release of the tunnel's program for this computer) says so itself, in its note.
  const byHand = view.tools.some(row => row.state === 'missing' && row.get !== undefined && !isTickable(row, way));
  if (tickable && byHand)
    return 'Ferretry can get some of them for you. For the rest it shows one line to run in your own terminal.';
  // Nothing is said under the heading while Ferretry can get them: the list says it all.
  // Only extras are left and Ferretry can get them (most computers have no tunnel program): there is no line to paste.
  if (tickable || !byHand) return undefined;
  if (view.manager === 'none')
    return 'Ferretry does not know which package manager this computer uses. Install these yourself, then press Check again.';
  return `Open a terminal on ${machine ?? 'this computer'} and paste this line, then press Check again.`;
}

/** The reason of a tool that did not install when the daemon sent none: we keep nothing of what the package manager said. */
export const FAILED_WORDS = 'It did not install.';
export const FAILED_WITH_LINE_WORDS = 'It did not install. Its line under Do it yourself shows why.';

/** Tool names in running text: the first letter small, except a brand ("Google Chrome"); joined with commas. */
export function sentenceNames(names: readonly string[]): string {
  return names
    .map(name => (/^(?:Google|Cloudflare) /u.test(name) ? name : `${name.charAt(0).toLowerCase()}${name.slice(1)}`))
    .join(', ');
}

export const JOB_WORDS: Readonly<Record<JobTool['state'], string>> = {
  waiting: 'Waiting',
  installing: 'Installing…',
  here: 'Installed',
  failed: 'Not installed',
};

/**
 * The rows of the ONE list, in the page's order: every tool that is here (it says "Installed", no tick) and every missing one Ferretry can
 * get (a tick). `extras` picks the extras (gh, jq), which stand in one closed line apart; a missing tool only a terminal line can get is
 * not in it (it has its own line below).
 */
export const listedRows = (
  view: ToolsView,
  extras: boolean,
  way: ToolWay | undefined = defaultWay(view),
): readonly ToolRow[] =>
  view.tools.filter(row => (row.need === 'extra') === extras && (row.state === 'present' || isTickable(row, way)));

/** What a row says of a newer release of Ferretry's own copy. */
export const updateWords = (load: { readonly version: string; readonly sizeMb: number }): string =>
  `Update to ${load.version} · from Cloudflare · ${load.sizeMb} MB · used at the tunnel’s next start`;

/** Where a tool comes from, in a word or two, said on its row: Chrome from Google's own source, the rest from the way chosen. */
export function sourceOf(view: ToolsView, row: ToolRow, viaNix: boolean): string {
  if (row.id === 'chrome') return 'Google';
  if (viaNix) return 'Nix';
  return { apt: 'apt', dnf: 'dnf', brew: 'Homebrew', nix: 'Nix', none: '' }[view.manager];
}

/** The tools that only have a line for the person's own terminal, with that line. */
export function byHandRows(
  view: ToolsView,
): readonly { readonly id: ToolId; readonly label: string; readonly line: string }[] {
  return view.tools.flatMap(row =>
    row.state === 'missing' && row.get !== undefined && 'byHand' in row.get
      ? [{ id: row.id, label: row.label, line: row.get.byHand }]
      : [],
  );
}

/**
 * What a person runs in their own terminal for the tools Ferretry cannot get here: ONE line for every needed and recommended one (a
 * person must not copy four lines), and each extra's own line apart (an extra is never run unasked).
 */
export function byHandPlan(view: ToolsView): {
  readonly all: string;
  readonly extras: readonly { readonly id: ToolId; readonly label: string; readonly line: string }[];
  /** With no known package manager the entries are SENTENCES: shown as words, with no code block and no copy button, never joined. */
  readonly words: readonly { readonly id: ToolId; readonly label: string; readonly line: string }[];
} {
  if (view.manager === 'none') return { all: '', extras: [], words: byHandRows(view) };
  const rows = byHandRows(view);
  const wanted = view.tools.filter(row => row.need !== 'extra').map(row => row.id);
  const ids = rows.filter(row => wanted.includes(row.id)).map(row => row.id);
  return { all: byHandAll(view, ids), extras: rows.filter(row => !wanted.includes(row.id)), words: [] };
}

/**
 * "What runs": the EXACT lines for the ticked tools, in the page's order, and where each comes from. `lines` is the whole script's text
 * (the fixed lines before, each tool's own lines, the fixed lines after): what is shown is what runs.
 */
export function whatRuns(
  view: ToolsView,
  ticked: readonly ToolId[],
  way?: ToolWay,
): { readonly from: readonly string[]; readonly lines: string } | undefined {
  const rows = view.tools.filter(row => isTickable(row, way) && ticked.includes(row.id));
  if (rows.length === 0) return undefined;
  // The way `nix` runs the daemon's Nix text (fixed lines before and after, empty where Nix is there already) and each row's own Nix line.
  // What Ferretry loads itself runs no line at all: its address stands with the sources, and the fixed lines are only shown around others.
  const loaded = rows.flatMap(row =>
    row.load === undefined
      ? []
      : [
          `${row.id} ${row.load.version} from ${row.load.url} (${row.load.sizeMb} MB; size and SHA-256 are checked), into Ferretry’s own folder`,
        ],
  );
  if (way === 'nix' && view.nix !== undefined) {
    const nix = view.nix;
    const own = rows.flatMap(row => (row.nixGet === undefined ? [] : [row.nixGet]));
    return {
      from: [...own.flatMap(get => get.from), ...loaded],
      lines: own.length === 0 ? '' : [...nix.prelude, ...own.map(get => get.command), ...nix.end].join('\n'),
    };
  }
  const commands = rows.flatMap(row => (row.get !== undefined && 'command' in row.get ? [row.get.command] : []));
  const from = rows.flatMap(row => (row.get !== undefined && 'command' in row.get ? row.get.from : []));
  return {
    from: [...from, ...loaded],
    lines: commands.length === 0 ? '' : [...view.prelude, ...commands, ...view.end].join('\n'),
  };
}

/**
 * Whether this press needs the computer's password: sudo asks AND (the way is the system's, or the Nix part runs something as root, or a
 * chosen program needs root). Nix there before us with nothing needing root = no password page and no word about a password.
 */
export function needsPassword(view: ToolsView, ids: readonly ToolId[], way: ToolWay | undefined): boolean {
  if (view.password === undefined) return false;
  // What Ferretry loads itself is the person's own: it never asks for a password.
  if (view.tools.every(row => !ids.includes(row.id) || row.load !== undefined)) return false;
  if (way !== 'nix' || view.nix === undefined) return true;
  return view.nix.prelude.length > 0 || view.tools.some(row => ids.includes(row.id) && row.nixGet?.root === true);
}

/** Whether a job is still going: the page reads the machine every second while it is. */
export const isRunning = (job: InstallJob | undefined): boolean => job?.state === 'running';

/** After a finished job: every tool is here, or some did not work. */
function outcomeOf(job: InstallJob): 'all-here' | 'some-failed' {
  return job.tools.every(tool => tool.state === 'here') ? 'all-here' : 'some-failed';
}

/** The tools of a finished job that did not work (the press "Try again" sends them). */
export const failedIds = (job: InstallJob): readonly ToolId[] =>
  job.tools.filter(tool => tool.state === 'failed').map(tool => tool.id);

/** Fixed words of the password part (the daemon never writes them, no ferret can). */
export const PASSWORD_WORDS = 'Goes to sudo once. Not kept.';
export const PASSWORD_LABEL = 'Password';
export const OWN_TERMINAL_WORDS = 'Or paste this into your own terminal';
export const PAUSED_WORDS = 'Too many wrong passwords. Try again a little later, or use your own terminal.';
/** The pause with the clock time it ends at, in the app's own time words (never "in 15 minutes": that is false ten minutes later). */
export const pausedWords = (untilMs: number, zone: string): string =>
  `Too many wrong passwords. You can try again at ${zonedWords(untilMs, zone)}, or use your own terminal.`;
export const TIMED_OUT_WORDS = 'Ended after two minutes without an answer. Nothing was changed.';
/** After this long with the field open and nothing sent, it is emptied and closed. */
export const PASSWORD_IDLE_MS = 120_000;
export const wrongPasswordWords = (triesLeft: number | undefined): string =>
  triesLeft === undefined
    ? 'That password was not accepted. Nothing was changed.'
    : `That password was not accepted. Nothing was changed. ${triesLeft === 1 ? '1 try' : `${triesLeft} tries`} left.`;
/** The program line that is shown above the commands when a password is given: the commands run through this one sudo. */
export const SUDO_LINE = "/usr/bin/sudo -k -S -p '' -- /bin/sh -c <the commands below>";

/** Said when the daemon was restarted while an install ran and something is still missing. */
export const RESTARTED_WORDS = 'Ferretry was restarted while it installed. These are still missing.';

/** Said above the line a person runs by hand after a tool did not install. */
export const RUN_BY_HAND_THEN_AGAIN = 'Or run this in your own terminal, then press Try again.';

/** Whether a needed or recommended tool is still missing that only a terminal line can get (the page then offers "Check again"). */
export const waitsForHand = (view: ToolsView): boolean =>
  view.tools.some(row => row.state === 'missing' && row.need !== 'extra' && !isTickable(row, defaultWay(view)));

export const COULD_NOT_READ = 'Couldn’t check which tools this machine has. That says nothing about any of them.';
