/**
 * WHEN A QUIET WINDOW PROVES A TASK (Work wiring E14): the pure decision. It reads two stored tasks and the facts loops sent, and
 * says whether the watch's parent is proven by this window. It moves nothing (the service does, through part A's table in
 * `stagedWork`) and owns no number: "quiet" and "covered" are Part D's `windowState` verdict, carried in `end.canProve`.
 *
 * A window proves a task only when ALL of these hold; each failure has its own sentence, so the lead is told exactly why:
 *
 * 1. the window passed quiet and covered (`end.canProve`): a stopped watch, a window with a wake, or one the daemon slept
 *    through proves nothing;
 * 2. the watch is a `watch` task with a PARENT, and the parent is a `make` task still open (not dropped);
 * 3. the parent's spec is APPROVED and its `Proven check` names this watch as `&F12` (a person's choice, never a guess);
 * 4. the parent stands at `built` (or `proven`, an earlier call that did not finish).
 */
import { type Task, type WindowEnd } from '../../../contract/index.ts';
import { provenCheckNames } from './spec-facts.ts';

export type ProofVerdict =
  /** The parent is to be moved to done through proven; `from` is where it stands now (`built`, or `proven` when a call stopped half way). */
  | { readonly kind: 'prove'; readonly from: 'built' | 'proven' }
  /** Nothing to prove, and the sentence that says why. */
  | { readonly kind: 'none'; readonly reason: string }
  /** The parent was proven (and finished) before: a repeat of the same call. */
  | { readonly kind: 'already' };

const none = (reason: string): ProofVerdict => ({ kind: 'none', reason });

export const proofVerdict = (watch: Task, parent: Task | undefined, end: WindowEnd): ProofVerdict => {
  if (end.state === 'stopped') return none('the watch was stopped, and a stopped watch proves nothing');
  if (end.state === 'passed-with-wakes') return none('the window had a wake, so it proves nothing');
  if (!end.canProve)
    return none(`only ${String(end.checks)} of ${String(end.expected)} expected checks ran: a proof needs 80%`);
  if (watch.work?.kind !== 'watch') return none('this task is not a watch');
  if (parent === undefined) return none('the watch has no parent task to prove');
  const work = parent.work;
  if (work?.kind !== 'make') return none('the watch parent is not a make task');
  if (parent.dropped !== null) return none('the make task was dropped');
  if (work.stage === 'done' && work.milestones?.provenAt !== undefined) return { kind: 'already' };
  if (work.spec?.approved === undefined) return none('the make task has no approved spec');
  if (!provenCheckNames(work.spec.markdown, watch.id))
    return none(`the spec's Proven check does not name &${watch.id}`);
  if (work.stage !== 'built' && work.stage !== 'proven')
    return none(`the make task stands at ${work.stage}, not built: nothing to prove yet`);
  return { kind: 'prove', from: work.stage };
};
