/**
 * WHICH STANDSTILLS ARE STILL TRUE. Today's runner remembers in its memory that a run of ITS loop stands still, and forgets it only when a
 * step of that task works again. When the run was ended and the task went on in the rebuild loop, no step of today's runner ever comes, so
 * after 45 minutes the owner would read that a task stands still while it is being built. Only a run that is active now, in this very
 * generation and under today's loop, can stand still there.
 */
import type { RoundRunRow } from '../../../contract/index.ts';
import type { StuckRun } from '../rounds/step-failing.ts';
import type { LoopElsewhere } from './ports.ts';

export const todaysStandstills = (
  found: { readonly stuck: readonly StuckRun[]; readonly recovered: readonly string[] },
  /** `undefined`: the runs could not be read, so nothing is left out and nothing is closed on it. */
  active: readonly RoundRunRow[] | undefined,
  elsewhere: Pick<LoopElsewhere, 'owns'>,
) => {
  if (active === undefined) return { ...found, active };
  const todays = active.filter(run => !elsewhere.owns(run));
  return {
    ...found,
    stuck: found.stuck.filter(each => todays.some(run => run.task === each.task && run.generation === each.generation)),
    active: new Set(todays.map(run => run.task)),
  };
};
