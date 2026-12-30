/**
 * THE WAY BACK FROM A DROP, on the dropped task's page: one press, and the task stands again where it was. It takes nothing away, so it
 * asks nothing more; what still needed a yes is asked again on the Agenda. The machine's refusal stands here in its own words.
 */
import { controlState, useViewPlace } from '@ferretry/app';
import { Undo2 } from 'lucide-react';
import { type ReactNode, useRef, useState } from 'react';
import type { TaskView } from '../../../contract/index.ts';
import type { DaemonBoardStore } from '../../lib/board-store.ts';
import type { DaemonConnection } from '../../lib/machine.ts';

const ACT_ROUTE = 'POST /v1/board/tasks/:taskId';

export interface TaskBringBackProps {
  readonly store: Pick<DaemonBoardStore, 'act'>;
  readonly machine: DaemonConnection;
  readonly task: Pick<TaskView, 'id'>;
  /** Told once it is done: the page of another task shows it too. */
  readonly after?: () => void;
  /** What the press is called where it takes back a join (`task-joined.tsx`); absent: the way back from a drop. */
  readonly words?: { readonly press: string; readonly going: string; readonly note: string };
}

const BACK = { press: 'Bring back', going: 'Bringing it back…', note: 'It stands again where it was.' };

export function TaskBringBack({ store, machine, task, after, words = BACK }: TaskBringBackProps): ReactNode {
  const place = useViewPlace();
  const [going, setGoing] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const running = useRef(false);
  const control = place === null ? null : controlState(place.authorityOf(ACT_ROUTE));
  if (place === null || control === null || !control.shown) return null;
  const press = async (): Promise<void> => {
    if (running.current) return;
    running.current = true;
    setGoing(true);
    setRefused(null);
    const answer = await place
      .press(async () => await store.act(machine, task.id, { action: 'bring-back' }))
      .catch((error: unknown) => ({
        ok: false as const,
        error: { message: error instanceof Error ? error.message : String(error) },
      }));
    running.current = false;
    setGoing(false);
    // The unlock was dismissed: nothing was sent.
    if (answer === undefined) return;
    if (answer.ok) after?.();
    else setRefused(answer.error.message);
  };
  return (
    <div className="fy-board-start" data-bring-back="">
      <button
        aria-busy={going}
        className="kt-btn fy-board-start__press"
        disabled={going || !control.enabled}
        onClick={() => void press()}
        type="button"
      >
        <Undo2 aria-hidden="true" size={16} /> {going ? words.going : words.press}
      </button>
      <p className="fy-board-start__with">{control.note ?? words.note}</p>
      {refused === null ? null : (
        <div className="fy-board-start__refused">
          <p role="alert">{refused}</p>
        </div>
      )}
    </div>
  );
}
