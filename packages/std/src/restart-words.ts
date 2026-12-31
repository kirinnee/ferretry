/**
 * What a restart of Ferretry does to the ferrets that work, in plain words: an update and a restart say it in the app, on the plugins page and in
 * `fy`. The first sentence is what the person wants to know, that their ferrets keep working. The second says who does not, and only when one
 * would: an agent in a terminal window goes on, and one spoken to directly goes on only where its harness says so (`AcpLaunch.runsOn`) and the
 * computer can hold it (Linux, on a disk that can give space back from a file in use). Kiro's does not say so yet; the day it does, its name
 * leaves the daemon's rule (`ferretsThatLoseTheTurn` in the updates plugin).
 */
const KEEP_WORKING = 'Your ferrets keep working. Only Ferretry itself is away for about a minute.';

/**
 * The words where nobody knows which ferrets lose their turn: a page that reads no update view, or an older computer whose view has no such field.
 * It says who it can be, on either kind of computer.
 */
export const RESTART_AND_FERRETS = `${KEEP_WORKING} A Kiro ferret loses the answer it is writing (on a Mac, so does any ferret other than Claude and Codex). Its chat stays.`;

/** A running ferret that a restart would cut in its answer: its callsign and the key of its harness. */
export interface LosingFerret {
  readonly callsign: string;
  readonly harness: string;
}

/** How a harness is called to a person; one not named here is called by its key. */
const MAKERS: Readonly<Record<string, string>> = {
  kiro: 'Kiro',
  opencode: 'OpenCode',
  copilot: 'Copilot',
  antigravity: 'Antigravity',
  dsh: 'DeepSeek',
  'ferretry-harness': 'Ferretry',
  acp: 'ACP',
};

const named = (ferret: LosingFerret): string => `${ferret.callsign} (${MAKERS[ferret.harness] ?? ferret.harness})`;

/**
 * What a restart says, by what is known. `undefined`: nobody knows, so the words that name who it can be. An empty list: no running ferret would
 * lose its turn, so there is no second sentence. Otherwise it names them: "Mara (Kiro) loses the answer it is writing. Its chat stays."
 */
export function restartWords(losing?: readonly LosingFerret[]): string {
  if (losing === undefined) return RESTART_AND_FERRETS;
  const [first, ...rest] = losing;
  if (first === undefined) return KEEP_WORKING;
  if (rest.length === 0) return `${KEEP_WORKING} ${named(first)} loses the answer it is writing. Its chat stays.`;
  const last = rest[rest.length - 1] as LosingFerret;
  const list = [first, ...rest.slice(0, -1)].map(named).join(', ');
  return `${KEEP_WORKING} ${list} and ${named(last)} lose the answer they are writing. Their chats stay.`;
}
