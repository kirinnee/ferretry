/**
 * WHAT THE OWNER HAS NOT READ YET, first on the task's page: the result of a job no ferret told, or words of the owner's that reached none (`contract/work-blocks.ts`).
 * It counts as read when its end stood on the screen with the app in front for a moment, and only on a device that may act on the board: one that
 * may only look, or whose write fails, leaves it as it is and says nothing. What was read stays on this page until the reader goes,
 * but for the line that a plan or a design waits for a yes: that one goes when it waits no longer.
 */
import { controlState, useViewPlace } from '@ferretry/app';
import { SegmentCard } from '@ferretry/app/ui';
import { type ReactNode, useCallback, useRef, useState } from 'react';
import { isNonCardOpen, type TaskView, toReadOf, UNREAD_KIND, unreadOf } from '../../../contract/index.ts';
import { useEndSeen } from '../../hooks/use-end-seen.ts';
import type { DaemonBoardStore } from '../../lib/board-store.ts';
import type { DaemonConnection } from '../../lib/machine.ts';
import { taskProse } from '../prose.tsx';

const ACT_ROUTE = 'POST /v1/board/tasks/:taskId';

/** The words come a moment after the entry. One this old without any will get none: they are too far up in the story, or could not be written. */
const NO_WORDS_MS = 60_000;

interface Shown {
  readonly since: string;
  readonly line: string;
  readonly texts: readonly string[];
}

const shownOf = (task: TaskView): Shown | undefined => {
  const unread = unreadOf(task);
  return unread === undefined ? undefined : { since: unread.since, line: unread.note, texts: toReadOf(task) };
};

/** What the Board frees when a yes to a plan or a design is no longer awaited: each asking is an entry of its own, with its own time. */
const YES_ENTRIES: ReadonlySet<string> = new Set(['spec-approval', 'design-approval']);

/** What waits for a yes on this task now, '' when nothing does: another version, a change, a "not now" and the yes each make it another one. */
const waitsForYes = (task: TaskView): string =>
  [
    ...(task.worldBlocks ?? [])
      .filter(block => YES_ENTRIES.has(block.freedBy) && isNonCardOpen(block))
      .map(block => `${block.freedBy}@${block.since}`),
    // A plan whose yes is its lead's to give has no such entry.
    ...(task.work.stage === 'spec' && task.work.spec !== undefined && task.work.spec.approved === undefined
      ? [`spec v${String(task.work.spec.version)}`]
      : []),
  ].join(' ');

/** What the page keeps once it was read, and what waited for a yes when it came. */
interface Held {
  readonly shown: Shown;
  readonly waits: string;
}

const heldOf = (shown: Shown | undefined, task: TaskView): Held | undefined =>
  // More than one text is more than the line that something waits: a result, or the owner's own words, and those stay.
  shown === undefined ? undefined : { shown, waits: shown.texts.length > 1 ? '' : waitsForYes(task) };

interface UnreadProps {
  readonly store: Pick<DaemonBoardStore, 'act'>;
  readonly machine: DaemonConnection;
  readonly task: TaskView;
  /** The time the page goes by. */
  readonly now: number;
}

export function UnreadResult(props: UnreadProps): ReactNode {
  const open = shownOf(props.task);
  const [held, setHeld] = useState(() => heldOf(open, props.task));
  if (open !== undefined) {
    // Another one came while the page stood open: that one is shown, and is read anew.
    if (open.since !== held?.shown.since || open.texts.length !== held.shown.texts.length)
      setHeld(heldOf(open, props.task));
  } else if (held !== undefined && held.waits !== '' && held.waits !== waitsForYes(props.task)) setHeld(undefined);
  const shown = open ?? held?.shown;
  return shown === undefined ? null : <Unread {...props} open={open} shown={shown} />;
}

function Unread({
  store,
  machine,
  task,
  now,
  open,
  shown,
}: UnreadProps & { readonly open: Shown | undefined; readonly shown: Shown }): ReactNode {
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
  const isWhole = open !== undefined && (open.texts.length > 0 || now - Date.parse(open.since) > NO_WORDS_MS);
  const waits = isWhole && mayAct;
  useEndSeen(
    end,
    waits ? `${task.id}:${open.since}:${String(open.texts.length)}` : undefined,
    waits ? read : undefined,
  );
  return (
    <div data-section="unread">
      <SegmentCard label="For you to read" segment="need">
        <p>{shown.line}</p>
        {shown.texts.map((text, at) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: they only ever grow at the end
          <div key={at}>{taskProse(text, 'ferret')}</div>
        ))}
        <span aria-hidden="true" data-unread-end="" ref={end} />
      </SegmentCard>
    </div>
  );
}
