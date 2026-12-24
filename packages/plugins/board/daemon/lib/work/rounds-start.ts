/**
 * MAY THIS TASK'S ROUNDS START BY THEMSELVES? One pure rule, read by the planner when it plans and by the reconciler right before
 * the effect, so the two can never disagree. It holds only what makes a start without a hand on it allowed; order,
 * places and money stay the scheduler's, which judges this task like any other.
 *
 * - The spec version the task holds NOW has the OWNER's own yes, given from a device that may start ferrets. A lead's yes, or
 *   "it needed none", starts nothing by itself.
 * - That yes was given AFTER starting by itself was switched on. An older one was said to a machine that waited for a hand, so the
 *   switch never sets a backlog going.
 * - One start for each version, for good: a run of this version that ended (passed, out of money, stopped by hand) is never followed
 *   by another one by itself. Only a new version with a yes is.
 * - Nothing it waits for is open: no other task, no block, and its deadline is not over. The scheduler judges this for the plan; here it is
 *   read again for an order that is already out.
 * - The owner did not pick "Leave it" for this version when its rounds did not start.
 * - No question about the task is open. Questions that cannot be read are not "none": the task waits.
 * - Its lead runs. One that stopped is `lead-resume.ts`'s to judge: this rule is read again once it runs.
 * - The lead may hold the task; a helper that holds it is at work on it, and is left alone.
 *
 * Pure and total: every answer that is no yes says why in words the owner reads.
 */
import { saysRepeats, type Task } from '../../../contract/index.ts';
import { isOwnersStart, NOT_STARTED_BY_ITSELF, startAuthorityRefusal } from './start-authority.ts';
import type { WorkTask } from './to-scheduler.ts';

export interface RoundsStartFacts {
  /** Whether other tasks stand under it: its work is theirs. */
  readonly parent: boolean;
  /** Who holds it now, of the ferrets that are live. */
  readonly holder: 'nobody' | 'lead' | 'helper';
  /** Whether its topic has a lead, running or not. */
  readonly lead: boolean;
  /** What it still waits for, in words, or nothing. */
  readonly waitsFor?: string | undefined;
  /** How many open questions name it, or `unknown` when they could not be read. */
  readonly questions: number | 'unknown';
  /** When starting by itself was switched on (the last time it went from off to not off), or `unknown` when no record says it. */
  readonly switchedOn: string;
  /** Whether a run was there for the version it holds, started by hand or by itself. */
  readonly run: 'none' | 'had' | 'unknown';
}

export type RoundsStart =
  | { readonly start: true; readonly version: number }
  /** `unread`: it is not that something stands in the way, but that nobody can say. */
  | { readonly start: false; readonly why: string; readonly unread?: true };

const no = (why: string): { readonly start: false; readonly why: string } => ({ start: false, why });
const unread = (why: string): RoundsStart => ({ ...no(why), unread: true });

/** The version of the spec that has the owner's own yes and when it was given, or why there is none. The event is the proof, never the summary beside the spec. */
export const ownersYes = (
  task: Pick<Task, 'history'> & Pick<WorkTask, 'work'>,
):
  | { readonly start: true; readonly version: number; readonly at: string }
  | { readonly start: false; readonly why: string } => {
  const spec = task.work.spec;
  if (spec?.approved === undefined) return no('its plan has no yes yet');
  const said = task.history
    .filter(event => event.type === 'spec-approved')
    .findLast(event => event.version === spec.version);
  if (said === undefined) return no('nothing records who approved this version of its plan');
  if (spec.approved.via !== 'owner' || said.via !== 'owner' || said.actor.kind !== 'owner')
    return no('its plan was not approved by the owner');
  if (said.actor.via === 'limited-device') {
    // The owner's own start after it, from a device that may start ferrets, stands for that yes. The host's key does not: it proves nobody.
    const own = task.history.find(
      event =>
        event.seq > said.seq && isOwnersStart(event) && event.actor.kind === 'owner' && event.actor.via === undefined,
    );
    return own === undefined
      ? no(`${NOT_STARTED_BY_ITSELF}; its ferret starts it`)
      : { start: true, version: spec.version, at: own.at };
  }
  // The host's own key is also what a ferret uses that left its credential out: it proves nobody.
  if (said.actor.via !== undefined)
    return no('approved with fy on this computer: say yes on the agenda, or its ferret starts it');
  return { start: true, version: spec.version, at: said.at };
};

export const roundsStart = (task: WorkTask, facts: RoundsStartFacts): RoundsStart => {
  const { work } = task;
  if (work.kind !== 'make') return no('only a make task has rounds');
  if (task.dropped !== null || work.stage !== 'work') return no('it is not at work');
  if (work.ownerHold !== undefined) return no('it stopped and waits for your choice on the agenda');
  if (facts.parent) return no('the tasks under it do the work');
  const yes = ownersYes(task);
  if (!yes.start) return yes;
  // Strictly after, and false on an instant that does not parse: a time nobody can read, or the same one, is an old yes, never a new one.
  if (!(Date.parse(yes.at) > Date.parse(facts.switchedOn)))
    return no('its yes is older than the switch: its ferret starts it');
  const authority = startAuthorityRefusal(task);
  if (authority !== undefined) return no(authority);
  // A row of a list carries no text: without it nobody knows whether the plan repeats, so it is no yes.
  const markdown = work.spec?.markdown;
  if (markdown === undefined) return no('the text of its plan was not read');
  if (saysRepeats(markdown)) return no('it repeats: each run gets its own task');
  if (work.selfStart?.ran === yes.version || facts.run === 'had')
    return no(`version ${String(yes.version)} of its plan already had its rounds; a new version can start again`);
  if (work.selfStart?.pick?.version === yes.version && work.selfStart.pick.said === 'leave')
    return no('you chose to leave it: a new version of its plan can start again');
  if (facts.run === 'unknown') return unread('whether it already had rounds could not be read');
  if (facts.waitsFor !== undefined) return no(facts.waitsFor);
  if (facts.questions === 'unknown') return unread('its open questions could not be read');
  if (facts.questions > 0)
    return no(
      facts.questions === 1 ? 'a question about it is open' : `${String(facts.questions)} questions about it are open`,
    );
  if (facts.holder === 'helper') return no('a helper works on it');
  if (!facts.lead) return no('it has no ferret');
  return { start: true, version: yes.version };
};

/** The one name of a start: the same task and version is the same run, whatever is replayed. */
export const roundsKeyOf = (task: string, version: number): string => `work-rounds:${task}:v${String(version)}`;
