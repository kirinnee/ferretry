/**
 * THE SPEC GATE OF A DECISIONS ROW (Work E16), the panel Board puts in the Agenda's `agenda.decision-action` slot: on the ONE row whose
 * agenda is the owner's yes to a task's spec, it shows "Spec version N" and an Approve that makes the same call the task's own page makes
 * (`approveSpec`), so the yes has one owner. The Agenda hands the row's agenda id and tasks and a way to say "this option is mine"; it
 * hears back only that the yes was taken (`onDone`), then reads the topic again, and the agenda the spec raised has closed.
 *
 * WHICH ROW IS THE GATE is the daemon's word, not a guess: `GET .../spec` names the open agenda it raised for the version the task holds
 * (`agenda`), and the panel draws only when that is THIS row's agenda, for a task whose yes is awaited (`waiting-owner`) and whose yes THIS
 * caller may say (`canApprove`). Any other agenda about the same task (a plain Yes/No about it, one with an option that happens to be
 * called `approve`), an agenda of a replaced version, or a state that says no yes is awaited, draws nothing and claims nothing: the row
 * keeps its own actions.
 *
 * A refusal (a newer version, already approved, no authority) is the daemon's sentence in Board's words. The panel holds it itself, so it
 * is still read when the state is read again and the button has gone (an already approved spec has no gate left to draw).
 */

import type { AppComponent, PanelProps } from '@ferretry/kernel/manifest';
import { type ReactNode, useEffect, useState } from 'react';
import {
  type BoardResult,
  formatTaskRef,
  isDecisionActionSlotProps,
  SPEC_APPROVE,
  type WorkSpecResponse,
} from '../../contract/index.ts';
import type { BoardWriteError } from '../lib/board-client.ts';
import { THIS_MACHINE } from '../lib/machine.ts';
import { ApproveSpec } from './detail/work-sections.tsx';
import type { BoardRuntime } from './runtime.ts';

interface Gate {
  readonly task: string;
  readonly version: number;
}

/** The task whose spec's yes IS this agenda (and waits for this owner), as the daemon says it now; none when no read says so. */
const gateOf = async (runtime: BoardRuntime, agenda: string, tasks: readonly string[]): Promise<Gate | null> => {
  for (const task of tasks) {
    // The store's port answers `null` when the daemon cannot say; it never throws.
    const state = await runtime.store.specState(THIS_MACHINE, task);
    if (
      state !== null &&
      state.state === 'waiting-owner' &&
      state.canApprove &&
      state.version !== null &&
      state.agenda === agenda
    )
      return { task, version: state.version };
  }
  return null;
};

/** `agenda.decision-action` — the version a task's spec waits on, and the owner's Approve, on the agenda that is its yes. */
export const specGate = (runtime: BoardRuntime): AppComponent<PanelProps> =>
  function SpecGate(props: PanelProps): ReactNode {
    const slot = isDecisionActionSlotProps(props) ? props : null;
    const [gate, setGate] = useState<Gate | null>(null);
    const [refusal, setRefusal] = useState<string | null>(null);
    const [turn, setTurn] = useState(0);
    const agenda = slot?.agenda ?? '';
    const tasks = slot?.tasks.join(' ') ?? '';
    const stamp = slot?.stamp ?? '';
    const claim = slot?.claim;
    // biome-ignore lint/correctness/useExhaustiveDependencies: `stamp` and `turn` read the spec again: the topic moved, or a refusal said the version did
    useEffect(() => {
      let live = true;
      gateOf(runtime, agenda, tasks === '' ? [] : tasks.split(' ')).then(found => live && setGate(found));
      return () => {
        live = false;
      };
    }, [agenda, tasks, stamp, turn]);
    const claiming = gate !== null;
    useEffect(() => claim?.(claiming ? [SPEC_APPROVE] : []), [claim, claiming]);
    if (slot === null) return null;
    const approve = async (version: number): Promise<BoardResult<WorkSpecResponse, BoardWriteError>> => {
      const answer = await runtime.store.approveSpec(THIS_MACHINE, gate?.task ?? '', version);
      if (answer.ok) slot.onDone();
      else setTurn(value => value + 1);
      return answer;
    };
    return (
      <>
        {gate === null ? null : (
          <div className="fy-board-spec-gate" data-spec-gate={gate.task}>
            <p className="fy-board-topic__muted">
              Spec version {gate.version} of {formatTaskRef({ id: gate.task })}
            </p>
            <ApproveSpec onApprove={approve} onRefusal={setRefusal} version={gate.version} />
          </div>
        )}
        {refusal === null ? null : (
          <p
            className="fy-work-approve__refusal"
            data-spec-gate-refusal=""
            // A refusal that lands below the fold on a phone is brought into view: the button then reads as refused.
            ref={node => node?.scrollIntoView?.({ block: 'nearest' })}
            role="alert"
          >
            {refusal}
          </p>
        )}
      </>
    );
  };
