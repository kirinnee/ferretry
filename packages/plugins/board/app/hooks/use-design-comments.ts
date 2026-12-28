/**
 * THE COMMENTS OF A TASK'S DESIGN ON THIS SCREEN. Read again whenever the task moves (an answer of its ferret moves it) and after each thing the
 * owner does; the last answer stays while it is read. `null`: this machine keeps no comments, and nothing about them is drawn. What could not be
 * done is a sentence, and the words that were written are never lost for it (they stay in the box that wrote them).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { DesignComment, TaskView } from '../../contract/index.ts';
import { BOARD_UNSURE_MESSAGE } from '../../contract/unsure.ts';
import type { BoardWriteError, CommentAct, CommentDone } from '../lib/board-client.ts';
import type { DaemonBoardStore } from '../lib/board-store.ts';
import type { DaemonConnection } from '../lib/machine.ts';
import { STILL_SAVING, useStillSaving } from './use-still-saving.ts';

export interface DesignComments {
  readonly comments: readonly DesignComment[] | null;
  /** Said once for the last thing that was refused, or that nobody could be told yet. */
  readonly said: string | null;
  readonly busy: boolean;
  readonly act: (act: CommentAct) => Promise<CommentOutcome>;
}

/**
 * What became of it. `other`: something else waited there than this window showed, so nothing was changed; the comment is shown as it is now.
 * `failed`: it could not be done, and why; `said` holds the sentence too.
 */
export type CommentOutcome =
  | { readonly kind: 'done' }
  | { readonly kind: 'failed'; readonly why: string }
  | { readonly kind: 'other'; readonly why: string; readonly comment: DesignComment | null };

export const useDesignComments = (
  store: DaemonBoardStore,
  machine: DaemonConnection,
  task: Pick<TaskView, 'id' | 'history' | 'lastTouchedAt'>,
): DesignComments => {
  const [comments, setComments] = useState<readonly DesignComment[] | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const still = useStillSaving(busy);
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
    async (wanted: CommentAct): Promise<CommentOutcome> => {
      setBusy(true);
      setSaid(null);
      const answer = await store.commentDesign(machine, task.id, wanted);
      setBusy(false);
      if (!answer.ok) {
        const why = refusalWords(answer.error, wanted.kind);
        setSaid(why);
        return { kind: 'failed', why };
      }
      const done = answer.value;
      // What the machine holds now is on the screen before anybody is told: the reader sees both texts, or what became of the other one.
      await read();
      if (done.kind === 'comment' && done.refused !== undefined) {
        // The box that wrote the words says it beside them; a press that has no box says it at the foot.
        if (wanted.kind !== 'write') setSaid(done.refused);
        return { kind: 'other', why: done.refused, comment: done.comment };
      }
      setSaid(sentWords(done));
      return { kind: 'done' };
    },
    [store, machine, task.id, read],
  );
  return { comments, said: still ? STILL_SAVING : said, busy, act };
};

/**
 * What is said when the machine did not take a comment. A write that got no answer is "not sure" and says so (it may be saved). For a new comment, a
 * write-back and a take-away, which are ONE write after reads, a refusal means nothing was written: the person is told that nothing was saved and that
 * the words are kept in their box. A settle and a send do something before the step that can fail (the comment is settled before its line is written on
 * the task; the ferret is told before the comment is marked sent), so after a refusal nobody can say that nothing was done: they keep the machine's
 * word that it is not sure.
 */
export const refusalWords = (error: BoardWriteError, act: CommentAct['kind'] = 'say'): string => {
  if (error.message === BOARD_UNSURE_MESSAGE || error.status !== 503) return error.message;
  if (act === 'settle' || act === 'send') return 'It is not sure whether this was done. Look before you press again.';
  // A take-away has no box: nothing of the person's is kept anywhere to be told about.
  return act === 'drop'
    ? `Nothing was saved: ${error.message}`
    : `Nothing was saved, and your words are kept here: ${error.message}`;
};

const sentWords = (done: CommentDone): string | null => (done.kind === 'sent' ? (done.next ?? null) : null);
