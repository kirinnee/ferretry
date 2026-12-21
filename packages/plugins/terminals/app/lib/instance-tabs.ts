/**
 * WHAT A TERMINAL OR A JOB SAYS ABOUT ITSELF AS A WORKSPACE TAB. The shell draws one tab per registered `PanelInstance`
 * (title, who opened it, running or ended, in use); these two functions are the whole mapping from the daemon's views,
 * so the deck and the jobs section register the same words and the tests pin them in one place.
 */
import type { PanelInstance } from '@ferretry/kernel/manifest';
import type { JobView, TerminalView } from '../../contract/index.ts';
import type { TerminalLinkState } from './terminal-co-control.ts';

/** The person at a device, or at the machine itself. */
const YOU = 'You';
/** An agent opened it and nothing in the view names which ferret (the deck knows only its own ferret's session id). */
const A_FERRET = 'A ferret';

/**
 * What a shell is doing, from facts the deck holds: a ferret or a job typing into it is `working`; a link the daemon refused is an
 * `error`; anything else is `idle`. A shell has no "needs you": nothing in its view asks the person. A link that is only coming
 * up or coming back is NOT a status: it flips every time a socket opens or closes, and a tab whose facts change then is
 * registered again (a tab just closed would come back for a moment).
 */
const terminalStatus = (terminal: TerminalView, link: TerminalLinkState): PanelInstance['status'] =>
  link === 'refused' ? 'error' : terminal.inUse !== undefined ? 'working' : 'idle';

/** One shell as a tab. `ended` is the deck's own fact: a shell whose stream closed with the ended code (it left the listing, the deck kept its last view). */
export function terminalInstance(
  terminal: TerminalView,
  ended = false,
  link: TerminalLinkState = 'idle',
): PanelInstance {
  const opener =
    terminal.openedBy === undefined
      ? undefined
      : terminal.openedBy.by === 'agent'
        ? // `inUse` names the ferret typing into it; otherwise the opener is an agent we cannot name.
          terminal.inUse?.by === 'ferret'
          ? terminal.inUse.name
          : A_FERRET
        : YOU;
  return {
    id: terminal.id,
    label: terminal.title,
    ...(opener === undefined ? {} : { opener }),
    state: ended ? 'ended' : 'running',
    inUse: !ended && terminal.inUse !== undefined,
    status: terminalStatus(terminal, link),
    glyph: 'terminal',
  };
}

/**
 * One job as a tab. An `exited` or `lost` job stays as an `ended` tab until it is cleared. A running job is in use when a
 * ferret waits on its output (an attachment) or a ferret started it: the same rule the Stop ask applies.
 */
export function jobInstance(job: JobView): PanelInstance {
  const running = job.state === 'running';
  return {
    id: job.id,
    label: job.name,
    opener: job.startedBy.by === 'agent' ? A_FERRET : YOU,
    state: running ? 'running' : 'ended',
    inUse: running && (job.attachments > 0 || job.startedBy.by === 'agent'),
    // A running job is working; one the daemon lost track of is an error; one that finished is just ended.
    status: running ? 'working' : job.state === 'lost' ? 'error' : 'idle',
    glyph: 'job',
  };
}
