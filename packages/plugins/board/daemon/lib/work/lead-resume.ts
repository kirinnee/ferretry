/**
 * THE LEAD OF A TASK WHOSE ROUNDS MAY START HAS STOPPED: is it resumed? One pure rule. The SAME ferret is resumed or nobody is:
 * no answer here ever starts a new one.
 *
 * - `resume`: once for each yes of the owner (the version of the plan the yes was given to), then never again for that yes.
 * - `wait`: its login cannot run now. It says so, and is looked at again; the one resume is not used up.
 * - `ask`: the owner is asked, in ONE item, because going on would undo what they did, or because it cannot go on: they stopped it by
 *   hand, the Warden braked it, nobody can tell who stopped it, it cannot be resumed, or the one resume did not hold.
 *
 * The owner's "Go on" answers every stop before it: the ferret is resumed once more, and only a stop after it is asked about.
 *
 * "Nobody can tell" is read as "the owner did": the record of causes is written before each stop, so a ferret whose record cannot be
 * read, or a stopped one whose record is missing or silent about the stop, may be one the owner ended.
 */
import type { FerretEndCause, FerretsApi } from '@ferretry/core-ferrets/contract';

/** What Ferrets answers when asked who started and stopped a ferret (an API without the read is `unavailable`, never "nobody"). */
export type CausesRead = Awaited<ReturnType<NonNullable<FerretsApi['causes']>>>;

export interface StoppedLead {
  /** The version of the plan the owner said yes to. */
  readonly version: number;
  /** The version its lead was last to be resumed for, and since when, if ever: written down before the resume, which may not have come. */
  readonly resumed?: { readonly version: number; readonly at: string } | undefined;
  /**
   * How Ferrets says it ended: a chosen stop, its own `signal done`, or an end nobody chose. `closed`: its program was left in the ordinary
   * way, which a person at its terminal does. `signed-out`: its login ended. `unknown`: Ferrets does not say. `gone`: there is no record of it.
   */
  readonly ended: 'stopped' | 'completed' | 'crashed' | 'closed' | 'signed-out' | 'unknown' | 'gone';
  readonly causes: CausesRead;
  /** When the owner said "Go on" to this version, if they did: a stop before that is answered by it. */
  readonly goOn?: string | undefined;
  /** Why its login cannot run a ferret now (out of quota, signed out), or nothing when it can. */
  readonly loginOut?: string | undefined;
}

export type LeadResume =
  | { readonly do: 'resume' }
  | { readonly do: 'wait'; readonly why: string }
  /** `gone`: there is nobody left to start again. */
  | { readonly do: 'ask'; readonly why: string; readonly gone?: true };

const ask = (why: string): { readonly do: 'ask'; readonly why: string } => ({ do: 'ask', why });

/**
 * Who may have stopped a lead that is still resumed: another ferret that tidied up (or the lead itself), the daemon, a restart of the
 * machine, and the two plugins that stop ferrets for a task's work. Usage stops a ferret for ONE reason, its login's budget: that is a
 * wait, then a resume. Anything else is a brake or a stranger, and is asked about. The Warden's own reason is text for a person, which
 * Ferrets keeps from plugins, so here it is always unknown.
 */
const TIDY_PLUGINS: readonly string[] = ['board', 'loops'];
const BUDGET_PLUGIN = 'usage';

/**
 * How a ferret that is not live ended, in the words this rule knows. The ordinary end of a lead whose plan is written is `completed` (its own
 * `signal done`) or a stop by its lead or the daemon: both are resumed. Only `clean_exit` is a program somebody left in its terminal.
 */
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

const CLOSED = 'its ferret was closed in its own terminal, maybe by you, so it needs your word';
const UNKNOWN = 'its ferret was stopped and it is not known by whom, so it needs your word';

/** Whether the owner's "Go on" came after everything the record knows: then nothing it says is undone by a resume. */
const answered = ({ goOn, causes }: StoppedLead): boolean =>
  goOn !== undefined && (causes.kind !== 'read' || causes.causes.every(each => Date.parse(each.at) < Date.parse(goOn)));

/** Why the owner is asked about the way it stopped, or `undefined` when a resume undoes nothing. */
const braked = (lead: StoppedLead): string | undefined => {
  if (answered(lead)) return undefined;
  // A record that cannot be read may hold a stop by the owner. None at all holds no stop: then how it ended says it.
  if (lead.causes.kind !== 'read' && lead.causes.kind !== 'absent') return UNKNOWN;
  const last = lead.causes.kind === 'read' ? lead.causes.causes.at(-1) : undefined;
  // The record holds no stop after its last start: an end nobody chose, or its own `signal done`, is told by Ferrets itself.
  if (last?.act !== 'stop') {
    if (lead.ended === 'closed') return CLOSED;
    return lead.ended === 'stopped' || lead.ended === 'unknown' ? UNKNOWN : undefined;
  }
  const { actor } = last;
  switch (actor.kind) {
    case 'ferret':
    case 'daemon':
    case 'reboot':
      return undefined;
    case 'owner':
      return 'you stopped its ferret, so it is not started again without you';
    case 'warden':
      return 'the Warden stopped its ferret (its page says why), so it is not started again without you';
    case 'plugin':
      return actor.id === BUDGET_PLUGIN || TIDY_PLUGINS.includes(actor.id)
        ? undefined
        : `${actor.id} stopped its ferret, so it is not started again without you`;
  }
};

/**
 * Whether the one resume of this version was made: its mark is written first, so the daemon may have ended between the two. Ferrets writes a line
 * before it starts one again; without such a line since the mark it never came to it. A record that cannot say so counts as made.
 */
const cameBack = ({ version, resumed, causes }: StoppedLead): boolean =>
  resumed?.version === version &&
  (causes.kind !== 'read' ||
    causes.causes.some(each => each.act !== 'stop' && !(Date.parse(each.at) < Date.parse(resumed.at))));

export const leadResume = (lead: StoppedLead): LeadResume => {
  if (lead.ended === 'gone') return { ...ask('its ferret is gone and cannot go on'), gone: true };
  const brake = braked(lead);
  if (brake !== undefined) return ask(brake);
  if (cameBack(lead))
    return ask(
      lead.ended === 'signed-out'
        ? 'its ferret was started again and its login ended: sign in to it first'
        : 'its ferret was started again once for this plan and stopped again',
    );
  if (lead.loginOut !== undefined) return { do: 'wait', why: `its ferret cannot start now: ${lead.loginOut}` };
  return { do: 'resume' };
};

/** What a resume that was refused means: a login that cannot run now is waited for, anything else is the owner's to decide. */
export const resumeRefused = (
  failure: { readonly code: string; readonly reason: string },
  loginOut?: string,
): Exclude<LeadResume, { readonly do: 'resume' }> =>
  failure.code === 'login_unavailable' || loginOut !== undefined
    ? { do: 'wait', why: `its ferret cannot start now: ${loginOut ?? failure.reason}` }
    : ask(`its ferret could not be started again: ${failure.reason}`);
