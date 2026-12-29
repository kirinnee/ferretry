/**
 * WHO STOPPED A TASK'S FERRET, as far as the board may know: one pure rule. Nothing means that it ended by itself, so an answer of the owner's may start it.
 *
 * "Nobody can tell" is read as "the owner did": the record of causes is written before each stop, so a ferret whose record cannot be read, or a stopped one
 * whose record is missing or silent about the stop, may be one the owner ended.
 */
import type { FerretEndCause, FerretsApi } from '@ferretry/core-ferrets/contract';

/** What Ferrets answers when asked who started and stopped a ferret (an API without the read is `unavailable`, never "nobody"). */
type CausesRead = Awaited<ReturnType<NonNullable<FerretsApi['causes']>>>;

export interface StoppedLead {
  /**
   * How Ferrets says it ended: a chosen stop, its own `signal done`, or an end nobody chose. `closed`: its program was left in the ordinary
   * way, which a person at its terminal does. `signed-out`: its login ended. `unknown`: Ferrets does not say. `gone`: there is no record of it.
   */
  readonly ended: 'stopped' | 'completed' | 'crashed' | 'closed' | 'signed-out' | 'unknown' | 'gone';
  readonly causes: CausesRead;
  /** When it ended, as its own record says: a terminal closed by hand has no row among the causes. */
  readonly endedAt?: string;
}

/** Who stopped it, for the rule and for the question: a word that never changes, and when it was stopped, since a second stop is another trouble. */
export interface LeadStop {
  readonly code: string;
  readonly why: string;
  readonly at?: string;
  /** When a terminal was closed: `at` is then the start before it, which names the trouble. */
  readonly closedAt?: string;
}

/**
 * Who may have stopped a ferret that an answer still starts: another ferret that tidied up (or the ferret itself), the daemon, a restart of the machine, and
 * the plugins that stop ferrets for a task's work or for a login's budget. The Warden's own reason is text for a person, which Ferrets keeps from plugins.
 */
const TIDY_PLUGINS: readonly string[] = ['board', 'loops', 'usage'];

/** How a ferret that is not live ended, in the words this rule knows. Only `clean_exit` is a program somebody left in its terminal. */
export const endedAs = (cause: FerretEndCause['kind'] | undefined): StoppedLead['ended'] => {
  switch (cause) {
    case 'stopped':
    case 'completed':
      return cause;
    case 'clean_exit':
      return 'closed';
    case undefined:
      return 'unknown';
    case 'tmux_crashed':
    case 'terminal_gone':
    case 'signal':
    case 'agent_crashed':
    case 'start_failed':
      return 'crashed';
    case 'login_ended':
      return 'signed-out';
  }
};

const CLOSED = 'its ferret was closed in its own terminal, maybe by you';
const UNKNOWN = 'its ferret was stopped and it is not known by whom';

export const stopOf = ({ ended, causes, endedAt }: StoppedLead): LeadStop | undefined => {
  if (causes.kind !== 'read' && causes.kind !== 'absent') return { code: 'unknown-stop', why: UNKNOWN };
  const rows = causes.kind === 'read' ? causes.causes : [];
  // The owner's stop holds whatever came after it, until the owner starts it: Ferrets' own rule.
  const own = rows.findLast(each => each.actor.kind === 'owner');
  const last = own?.act === 'stop' ? own : rows.at(-1);
  const since = last === undefined ? {} : { at: last.at };
  // The record holds no stop after its last start: an end nobody chose, or its own `signal done`, is told by Ferrets itself.
  if (last?.act !== 'stop') {
    if (ended === 'closed')
      return { code: 'closed', why: CLOSED, ...since, ...(endedAt === undefined ? {} : { closedAt: endedAt }) };
    return ended === 'stopped' || ended === 'unknown' ? { code: 'unknown-stop', why: UNKNOWN, ...since } : undefined;
  }
  const { actor } = last;
  if (actor.kind === 'owner') return { code: 'your-stop', why: 'you stopped its ferret', ...since };
  if (actor.kind === 'warden')
    return { code: 'warden', why: 'the Warden stopped its ferret (its page says why)', ...since };
  return actor.kind !== 'plugin' || TIDY_PLUGINS.includes(actor.id)
    ? undefined
    : { code: 'plugin', why: `${actor.id} stopped its ferret`, ...since };
};
