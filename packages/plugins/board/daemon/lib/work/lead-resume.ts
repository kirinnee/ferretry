/**
 * THE LEAD OF A TASK WHOSE ROUNDS MAY START HAS STOPPED: is it resumed? One pure rule. The SAME ferret is resumed or nobody is:
 * no answer here ever starts a new one.
 *
 * - `resume`: once for each yes of the owner (the version of the plan the yes was given to), then never again for that yes.
 * - `wait`: its login cannot run now. It says so, and is looked at again; the one resume is not used up.
 * - `ask`: the owner is asked, in ONE item, because going on would undo what they did, or because it cannot go on: they stopped it by
 *   hand, the Warden braked it, nobody can tell who stopped it, it cannot be resumed, or the one resume did not hold.
 *
 * "Nobody can tell" is read as "the owner did": the record of causes is written before each stop, so a stopped ferret whose record is
 * damaged, missing or silent about the stop may be one the owner ended.
 */
import type { FerretsApi } from '@ferretry/core-ferrets/contract';

/** What Ferrets answers when asked who started and stopped a ferret (an API without the read is `unavailable`, never "nobody"). */
export type CausesRead = Awaited<ReturnType<NonNullable<FerretsApi['causes']>>>;

export interface StoppedLead {
  /** The version of the plan the owner said yes to. */
  readonly version: number;
  /** The version its lead was last resumed for, if ever. */
  readonly resumedFor?: number | undefined;
  /** How Ferrets says it ended: a chosen stop, its own `signal done`, or an end nobody chose. `gone`: there is no record of it. */
  readonly ended: 'stopped' | 'completed' | 'crashed' | 'gone';
  readonly causes: CausesRead;
  /** Why its login cannot run a ferret now (out of quota, signed out), or nothing when it can. */
  readonly loginOut?: string | undefined;
}

export type LeadResume =
  | { readonly do: 'resume' }
  | { readonly do: 'wait'; readonly why: string }
  | { readonly do: 'ask'; readonly why: string };

const ask = (why: string): { readonly do: 'ask'; readonly why: string } => ({ do: 'ask', why });

/**
 * Who may have stopped a lead that is still resumed: another ferret that tidied up (or the lead itself), the daemon, a restart of the
 * machine, and the two plugins that stop ferrets for a task's work. Usage stops a ferret for ONE reason, its login's budget: that is a
 * wait, then a resume. Anything else is a brake or a stranger, and is asked about. The Warden's own reason is text for a person, which
 * Ferrets keeps from plugins, so here it is always unknown.
 */
const TIDY_PLUGINS: readonly string[] = ['board', 'loops'];
const BUDGET_PLUGIN = 'usage';

const UNKNOWN = 'its lead was stopped and nobody can tell by whom, so it is not started again without you';

/** Why the owner is asked about the way it stopped, or `undefined` when a resume undoes nothing. */
const braked = (lead: StoppedLead): string | undefined => {
  if (lead.causes.kind !== 'read') return UNKNOWN;
  const last = lead.causes.causes.at(-1);
  // The record holds no stop after its last start: an end nobody chose, or its own `signal done`, is told by Ferrets itself.
  if (last?.act !== 'stop') return lead.ended === 'stopped' ? UNKNOWN : undefined;
  const { actor } = last;
  switch (actor.kind) {
    case 'ferret':
    case 'daemon':
    case 'reboot':
      return undefined;
    case 'owner':
      return 'you stopped its lead, so it is not started again without you';
    case 'warden':
      return 'the Warden stopped its lead (its page says why), so it is not started again without you';
    case 'plugin':
      return actor.id === BUDGET_PLUGIN || TIDY_PLUGINS.includes(actor.id)
        ? undefined
        : `${actor.id} stopped its lead, so it is not started again without you`;
  }
};

export const leadResume = (lead: StoppedLead): LeadResume => {
  if (lead.ended === 'gone') return ask('its lead is gone and cannot go on');
  const brake = braked(lead);
  if (brake !== undefined) return ask(brake);
  if (lead.resumedFor === lead.version) return ask('its lead was started again once for this plan and stopped again');
  if (lead.loginOut !== undefined) return { do: 'wait', why: `its lead cannot start now: ${lead.loginOut}` };
  return { do: 'resume' };
};

/** What a resume that was refused means: a login that cannot run now is waited for, anything else is the owner's to decide. */
export const resumeRefused = (
  failure: { readonly code: string; readonly reason: string },
  loginOut?: string,
): Exclude<LeadResume, { readonly do: 'resume' }> =>
  failure.code === 'login_unavailable' || loginOut !== undefined
    ? { do: 'wait', why: `its lead cannot start now: ${loginOut ?? failure.reason}` }
    : ask(`its lead could not be started again: ${failure.reason}`);
