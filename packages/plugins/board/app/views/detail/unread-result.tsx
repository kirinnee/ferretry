/**
 * WHAT THE OWNER HAS NOT READ YET, first on the task's page: the result of a job no ferret told, or words of the owner's that reached none (`contract/work-blocks.ts`).
 * It counts as read when its end stood on the screen with the app in front for a moment, and only on a device that may act on the board: one that
 * may only look, or whose write fails, leaves it as it is and says nothing. What was read stays on this page until the reader goes.
 */
import { controlState, useViewPlace } from '@ferretry/app';
import { SegmentCard } from '@ferretry/app/ui';
import { type ReactNode, useCallback, useRef, useState } from 'react';
import { type TaskView, toReadOf, UNREAD_KIND, unreadOf } from '../../../contract/index.ts';
import { useEndSeen } from '../../hooks/use-end-seen.ts';
import type { DaemonBoardStore } from '../../lib/board-store.ts';
import type { DaemonConnection } from '../../lib/machine.ts';
import { taskProse } from '../prose.tsx';

const ACT_ROUTE = 'POST /v1/board/tasks/:taskId';

interface Shown {
  readonly line: string;
  readonly texts: readonly string[];
}

const shownOf = (task: TaskView): Shown | undefined => {
  const unread = unreadOf(task);
  return unread === undefined ? undefined : { line: unread.note, texts: toReadOf(task) };
};

interface UnreadProps {
  readonly store: Pick<DaemonBoardStore, 'act'>;
  readonly machine: DaemonConnection;
  readonly task: TaskView;
}

export function UnreadResult(props: UnreadProps): ReactNode {
  const now = shownOf(props.task);
  const [held, setHeld] = useState(now);
  // Another result came while the page stood open: that one is shown, and is read anew.
  if (now !== undefined && now.texts.length !== held?.texts.length) setHeld(now);
  const shown = now ?? held;
  return shown === undefined ? null : <Unread {...props} now={now} shown={shown} />;
}

function Unread({
  store,
  machine,
  task,
  now,
  shown,
}: UnreadProps & { readonly now: Shown | undefined; readonly shown: Shown }): ReactNode {
  const place = useViewPlace();
  const end = useRef<HTMLSpanElement>(null);
  const control = place === null ? null : controlState(place.authorityOf(ACT_ROUTE));
  const mayAct = control?.shown === true && control.enabled;
  const read = useCallback((): void => {
    void store
      .act(machine, task.id, { action: 'unblock', kind: UNREAD_KIND, reason: 'read on its page' })
      .catch(() => undefined);
  }, [store, machine, task.id]);
  // Not before the words are here: the entry is put a moment before them.
  const waits = now !== undefined && now.texts.length > 0 && mayAct;
  useEndSeen(end, waits ? `${task.id}:${String(now.texts.length)}` : undefined, waits ? read : undefined);
  return (
    <div data-section="unread">
      <SegmentCard label="For you to read" segment="need">
        <p>{shown.line}</p>
        {shown.texts.map((text, at) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: they only ever grow at the end
          <div key={at}>{taskProse(text)}</div>
        ))}
        <span aria-hidden="true" data-unread-end="" ref={end} />
      </SegmentCard>
    </div>
  );
}
