/**
 * THE SPEC GATE OF A DECISIONS ROW (Work E16), the panel Board puts in the Agenda's `agenda.decision-action` slot: on the ONE row whose
 * agenda is the owner's yes to a task's spec or to its design, it shows "Spec version N" or "Design version N" and leads to that text. The yes is said THERE, under the text: what is
 * approved is shown, so no Approve stands on a row that shows none of it. The Agenda hands the row's agenda id and tasks and a way to say
 * "this option is mine", which the panel says, so the row draws no Approve of its own either.
 *
 * WHICH ROW IS THE GATE is the daemon's word, not a guess: `GET .../spec` names the open agenda it raised for the version the task holds
 * (`agenda`), and the panel draws only when that is THIS row's agenda, for a task whose yes is awaited (the owner’s, or one its lead decides about) and whose yes THIS
 * caller may say (`canApprove`). Any other agenda about the same task (a plain Yes/No about it, one with an option that happens to be
 * called `approve`), an agenda of a replaced version, or a state that says no yes is awaited, draws nothing and claims nothing: the row
 * keeps its own actions. A design is asked the same way: `GET .../design` says `waits`, `canApprove` and its `agenda`.
 */

import { RouteLink } from '@ferretry/app/ui';
import type { AppComponent, PanelProps } from '@ferretry/kernel/manifest';
import { type ReactNode, useEffect, useState } from 'react';
import { formatTaskRef, isDecisionActionSlotProps, SPEC_APPROVE } from '../../contract/index.ts';
import { THIS_MACHINE } from '../lib/machine.ts';
import { navigateTo } from '../lib/navigate.ts';
import { designTabPath, taskPagePath } from '../lib/paths.ts';
import type { BoardRuntime } from './runtime.ts';

interface Gate {
  readonly of: 'spec' | 'design';
  readonly task: string;
  readonly version: number;
}

/** The task whose spec's or design's yes IS this agenda (and waits for this owner), as the daemon says it now; none when no read says so. */
const gateOf = async (runtime: BoardRuntime, agenda: string, tasks: readonly string[]): Promise<Gate | null> => {
  for (const task of tasks) {
    // The store's port answers `null` when the daemon cannot say; it never throws.
    const state = await runtime.store.specState(THIS_MACHINE, task);
    if (
      state !== null &&
      (state.state === 'waiting-owner' || state.state === 'waiting-lead') &&
      state.canApprove &&
      state.version !== null &&
      state.agenda === agenda
    )
      return { of: 'spec', task, version: state.version };
    const design = await runtime.store.designOf(THIS_MACHINE, task).catch(() => null);
    if (design !== null && design.state === 'waits' && design.canApprove && design.agenda === agenda)
      return { of: 'design', task, version: design.version };
  }
  return null;
};

/** `agenda.decision-action` — the version a task's spec or design waits on, and the way to it, on the agenda that is its yes. */
export const specGate = (runtime: BoardRuntime): AppComponent<PanelProps> =>
  function SpecGate(props: PanelProps): ReactNode {
    const slot = isDecisionActionSlotProps(props) ? props : null;
    const [gate, setGate] = useState<Gate | null>(null);
    const agenda = slot?.agenda ?? '';
    const tasks = slot?.tasks.join(' ') ?? '';
    const stamp = slot?.stamp ?? '';
    const claim = slot?.claim;
    // biome-ignore lint/correctness/useExhaustiveDependencies: `stamp` reads the spec again: the topic moved
    useEffect(() => {
      let live = true;
      gateOf(runtime, agenda, tasks === '' ? [] : tasks.split(' ')).then(found => live && setGate(found));
      return () => {
        live = false;
      };
    }, [agenda, tasks, stamp]);
    const claiming = gate !== null;
    useEffect(() => claim?.(claiming ? [SPEC_APPROVE] : []), [claim, claiming]);
    if (slot === null) return null;
    return (
      <>
        {gate === null ? null : (
          <div className="fy-board-spec-gate" data-spec-gate={gate.task}>
            <p className="fy-board-topic__muted">
              {gate.of === 'design' ? 'Design' : 'Spec'} version {gate.version} of {formatTaskRef({ id: gate.task })}
            </p>
            <RouteLink
              className="kt-btn"
              onNavigate={navigateTo}
              to={gate.of === 'design' ? designTabPath(gate.task) : taskPagePath(gate.task)}
            >
              {gate.of === 'design' ? 'Read the design' : 'Read the plan'}
            </RouteLink>
          </div>
        )}
      </>
    );
  };
