/**
 * THE COMMENTS OF A TASK'S DESIGN ON THIS SCREEN. Read again whenever the task moves (an answer of its ferret moves it) and after each thing the
 * owner does; the last answer stays while it is read. `null`: this machine keeps no comments, and nothing about them is drawn. What could not be
 * done is a sentence, and the words that were written are never lost for it (they stay in the box that wrote them).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { DesignComment, TaskView } from '../../contract/index.ts';
import type { CommentAct, CommentDone } from '../lib/board-client.ts';
import type { DaemonBoardStore } from '../lib/board-store.ts';
import type { DaemonConnection } from '../lib/machine.ts';

export interface DesignComments {
  readonly comments: readonly DesignComment[] | null;
  /** Said once for the last thing that was refused, or that nobody could be told yet. */
  readonly said: string | null;
  readonly busy: boolean;
  /** `false` when it was refused. */
  readonly act: (act: CommentAct) => Promise<boolean>;
}

export const useDesignComments = (
  store: DaemonBoardStore,
  machine: DaemonConnection,
  task: Pick<TaskView, 'id' | 'history' | 'lastTouchedAt'>,
): DesignComments => {
  const [comments, setComments] = useState<readonly DesignComment[] | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** Only the newest question is answered on screen. */
  const asked = useRef(0);
  const read = useCallback(async (): Promise<void> => {
    asked.current += 1;
    const mine = asked.current;
    try {
      const answer = await store.designComments(machine, task.id);
      if (mine === asked.current) setComments(answer);
    } catch (reason) {
      if (mine === asked.current)
        setSaid(`The comments could not be read: ${reason instanceof Error ? reason.message : String(reason)}`);
    }
  }, [store, machine, task.id]);
  const stamp = `${task.history.length}:${task.lastTouchedAt ?? ''}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `stamp` is what moves when the task does
  useEffect(() => {
    void read();
    return () => {
      asked.current += 1;
    };
  }, [read, stamp]);
  const act = useCallback(
    async (wanted: CommentAct): Promise<boolean> => {
      setBusy(true);
      setSaid(null);
      const answer = await store.commentDesign(machine, task.id, wanted);
      setBusy(false);
      if (!answer.ok) {
        setSaid(answer.error.message);
        return false;
      }
      setSaid(sentWords(answer.value));
      await read();
      return true;
    },
    [store, machine, task.id, read],
  );
  return { comments, said, busy, act };
};

const sentWords = (done: CommentDone): string | null => (done.kind === 'sent' ? (done.next ?? null) : null);
