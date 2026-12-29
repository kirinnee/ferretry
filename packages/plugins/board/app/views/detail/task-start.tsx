/**
 * NOBODY IS ON IT, and the one press that changes that. Drawn under a task's title while the daemon says nobody has the task: "Start a ferret"
 * with the runtime it takes, or the reason there is nothing to press (the task waits on another one, or for the owner's yes; when nobody takes it after that yes, the button is there).
 *
 * A PRESS COSTS MONEY, so it is one start: the button is off from the press to the answer, and a press whose answer was lost goes out again under
 * the SAME key. The daemon answers with the ferret that has the task, a new one or one that was faster; the page then reads who has it. Its
 * refusal stands here in its own words. After a press nobody answered a ferret may be on its way, so the one thing left is the same press again;
 * after a no of the daemon's "Choose another" leads to the New ferret page with the task in it, as the button does by itself on
 * a machine with no default runtime.
 */
import { controlState, useViewPlace } from '@ferretry/app';
import { newFerretHandoff } from '@ferretry/core-ferrets/contract';
import { Play } from 'lucide-react';
import { type ReactNode, useRef, useState } from 'react';
import { formatTaskRef, type TaskStartState, type TaskView } from '../../../contract/index.ts';
import type { DaemonBoardStore } from '../../lib/board-store.ts';
import type { DaemonConnection } from '../../lib/machine.ts';
import { newFerretPath } from '../../lib/paths.ts';
import { yesStartsWords, yesWakesWords } from './yes-starts-line.tsx';

const START_ROUTE = 'POST /v1/board/tasks/:taskId/start';

/** Said before the yes: what it does, and with whom. */
const yesWords = ({ starts, wakes }: Extract<TaskStartState, { state: 'yes' }>): string => {
  if (wakes !== undefined) return `It waits for your yes. ${yesWakesWords(wakes)}`;
  return starts === undefined ? 'It waits for your yes.' : `It waits for your yes. ${yesStartsWords(starts)}`;
};

export interface TaskStartProps {
  readonly store: DaemonBoardStore;
  readonly machine: DaemonConnection;
  readonly task: Pick<TaskView, 'id' | 'title'>;
  /** What the daemon said of the task: nobody has it. */
  readonly state: Exclude<TaskStartState, { state: 'held' | 'over' }>;
  readonly onNavigate: (path: string) => void;
  /** The press was answered: who has the task is read again. */
  readonly onAnswered: () => void;
}

export function TaskStart({ store, machine, task, state, onNavigate, onAnswered }: TaskStartProps): ReactNode {
  const place = useViewPlace();
  const free = state.state === 'free' ? state : null;
  const [going, setGoing] = useState(false);
  const [refused, setRefused] = useState<{ readonly words: string; readonly lost: boolean } | null>(null);
  /** The key of a press nobody answered yet: pressed again it is the same start. */
  const key = useRef<string | undefined>(undefined);
  const running = useRef(false);
  if (free === null)
    return (
      <p className="fy-board-start__why" data-start={state.state}>
        {state.state === 'yes' ? yesWords(state) : state.state === 'waits' ? state.why : null}
      </p>
    );
  const control = place === null ? null : controlState(place.authorityOf(START_ROUTE));
  if (place === null || control === null || !control.shown) return null;

  const choose = (): void => {
    const ref = formatTaskRef(task);
    newFerretHandoff.give(place.daemon, `Take over task ${ref}. Read the task first, then begin.`, {
      id: task.id,
      title: task.title,
    });
    onNavigate(newFerretPath(free.folder));
  };
  const start = async (): Promise<void> => {
    if (running.current) return;
    running.current = true;
    setGoing(true);
    setRefused(null);
    key.current ??= crypto.randomUUID();
    const pressed = key.current;
    const answer = await place
      .press(async () => await store.start(machine, task.id, pressed))
      .catch((error: unknown) => ({
        ok: false as const,
        error: { status: 0, message: error instanceof Error ? error.message : String(error) },
      }));
    running.current = false;
    setGoing(false);
    // The unlock was dismissed: nothing was sent.
    if (answer === undefined) return;
    // Taken or refused by the daemon: the next press is a new one. No answer, or a failure of the daemon's own, leaves open whether one started.
    const lost = !answer.ok && (answer.error.status < 400 || answer.error.status >= 500);
    if (!lost) key.current = undefined;
    if (!answer.ok) setRefused({ words: answer.error.message, lost });
    onAnswered();
  };
  const press = (): void => {
    if (free.runtime === undefined) choose();
    else void start();
  };
  return (
    <div className="fy-board-start" data-start="free">
      <button
        aria-busy={going}
        className="kt-btn fy-board-start__press"
        data-variant="primary"
        disabled={going || !control.enabled}
        onClick={press}
        type="button"
      >
        <Play aria-hidden="true" size={16} />{' '}
        {going ? 'Starting…' : refused?.lost === true ? 'Try again' : 'Start a ferret'}
      </button>
      {control.note === undefined && free.runtime === undefined ? null : (
        <p className="fy-board-start__with">{control.note ?? `With ${free.runtime ?? ''}`}</p>
      )}
      {refused === null ? null : (
        <div className="fy-board-start__refused">
          <p role="alert">{refused.words}</p>
          {refused.lost ? null : (
            <button className="kt-btn" onClick={choose} type="button">
              Choose another
            </button>
          )}
        </div>
      )}
    </div>
  );
}
