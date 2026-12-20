/**
 * THE SPEC GATE OF A DECISIONS ROW (Work E16), the panel Board puts in the Agenda's `agenda.decision-action` slot: when the agenda is
 * about a task whose spec waits for THIS owner's yes, the row shows "Spec version N" and an Approve that makes the same call the task's
 * own page makes (`approveSpec`), so the yes has one owner. The Agenda hands the row's tasks and a way to say "this option is mine";
 * it hears back only that the yes was taken (`onDone`), then reads the topic again, and the agenda the spec raised has closed.
 *
 * What it asks the daemon, not guesses: `GET .../spec` says whether the yes is awaited (`waiting-owner`) and whether THIS caller's would be
 * taken (`canApprove`). Anything else (no board answer, another state, no authority) draws nothing and gives the agenda's own buttons back.
 * A refusal (a newer version, already superseded, no authority) is the daemon's sentence in the button's own words, and the state is read
 * again, so a stale version shows the new one.
 */

import type { AppComponent, PanelProps } from '@ferretry/kernel/manifest';
import { type ReactNode, useEffect, useState } from 'react';
import {
  formatTaskRef,
  isDecisionActionSlotProps,
  SPEC_APPROVE,
  type WorkSpecResponse,
  type BoardResult,
} from '../../contract/index.ts';
import { type BoardWriteError } from '../lib/board-client.ts';
import { THIS_MACHINE } from '../lib/machine.ts';
import { ApproveSpec } from './detail/work-sections.tsx';
import type { BoardRuntime } from './runtime.ts';

interface Gate {
  readonly task: string;
  readonly version: number;
}

/** The first of the tasks whose spec waits for this owner's yes, as the daemon says it now; none when no read says so. */
const waitingGate = async (runtime: BoardRuntime, tasks: readonly string[]): Promise<Gate | null> => {
  for (const task of tasks) {
    // The store's port answers `null` when the daemon cannot say; it never throws.
    const state = await runtime.store.specState(THIS_MACHINE, task);
    if (state !== null && state.state === 'waiting-owner' && state.canApprove && state.version !== null)
      return { task, version: state.version };
  }
  return null;
};

/** `agenda.decision-action` — the version a task's spec waits on, and the owner's Approve. */
export const specGate = (runtime: BoardRuntime): AppComponent<PanelProps> =>
  function SpecGate(props: PanelProps): ReactNode {
    const slot = isDecisionActionSlotProps(props) ? props : null;
    const [gate, setGate] = useState<Gate | null>(null);
    const [turn, setTurn] = useState(0);
    const tasks = slot?.tasks.join(' ') ?? '';
    const stamp = slot?.stamp ?? '';
    const claim = slot?.claim;
    // biome-ignore lint/correctness/useExhaustiveDependencies: `stamp` and `turn` read the spec again: the topic moved, or a refusal said the version did
    useEffect(() => {
      let live = true;
      waitingGate(runtime, tasks === '' ? [] : tasks.split(' ')).then(found => live && setGate(found));
      return () => {
        live = false;
      };
    }, [tasks, stamp, turn]);
    const claiming = gate !== null;
    useEffect(() => claim?.(claiming ? [SPEC_APPROVE] : []), [claim, claiming]);
    if (slot === null || gate === null) return null;
    const approve = async (version: number): Promise<BoardResult<WorkSpecResponse, BoardWriteError>> => {
      const answer = await runtime.store.approveSpec(THIS_MACHINE, gate.task, version);
      if (answer.ok) slot.onDone();
      else setTurn(value => value + 1);
      return answer;
    };
    return (
      <div className="fy-board-spec-gate" data-spec-gate={gate.task}>
        <p className="fy-board-topic__muted">
          Spec version {gate.version} of {formatTaskRef({ id: gate.task })}
        </p>
        <ApproveSpec onApprove={approve} version={gate.version} />
      </div>
    );
  };
