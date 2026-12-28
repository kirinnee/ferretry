/**
 * THE COMMENTS AROUND THE OPEN PAGE OF A DESIGN: a number at the words, the threads beside the page where the view is wide and behind their number
 * where it is narrow, a Comment button at the page's head, and "Send 3 comments" beside the yes. It hands `WorkDocument` the pieces for its places.
 *
 * A comment is on the words that are marked when Comment is pressed, else on the whole page. The marks are read when the press BEGINS: a phone
 * takes them away before the press is over.
 */
import { Button, Dialog } from '@ferretry/app/ui';
import { MessageSquarePlus } from 'lucide-react';
import { type ReactNode, type RefObject, useCallback, useMemo, useRef, useState } from 'react';
import type { DesignCommentRequest, DesignPage } from '../../../contract/index.ts';
import type { DesignComments } from '../../hooks/use-design-comments.ts';
import { commentsOn, waitingToGo } from '../../lib/doc-comments.ts';
import { headingOver, wordsAt } from '../../lib/find-words.ts';
import { CommentMarks } from './comment-marks.tsx';
import { CommentBox, CommentThread } from './comment-thread.tsx';

export interface CommentLayer {
  /** Drawn in the box of the page's text. */
  readonly over: ((text: RefObject<HTMLElement | null>) => ReactNode) | undefined;
  readonly tools: ReactNode;
  readonly beside: ReactNode;
  /** Beside the yes: what waits to be sent, and what became of it. */
  readonly foot: ReactNode;
}

type Place = Omit<DesignCommentRequest, 'words'>;
const NONE: CommentLayer = { over: undefined, tools: null, beside: null, foot: null };
const NO_NUMBERS: readonly number[] = [];
const LONGEST_QUOTE = 2_000;
const LONGEST_HEADING = 200;

export const useCommentLayer = (
  { comments, said, busy, act }: DesignComments,
  /** The open page; undefined for one that takes no comments (what the Discovery found). */
  page: DesignPage | undefined,
): CommentLayer => {
  const [opened, setOpened] = useState<number | null>(null);
  const [writing, setWriting] = useState<Place | null>(null);
  const [lost, setLost] = useState<readonly number[]>(NO_NUMBERS);
  // The document's own box, asked for its element at the press: every page has an element of its own.
  const text = useRef<RefObject<HTMLElement | null> | null>(null);
  const aside = useRef<HTMLElement>(null);
  const marked = useRef<Pick<Place, 'quote' | 'nth' | 'heading'>>({});
  const id = page?.id;
  const here = useMemo(() => (comments === null || id === undefined ? [] : commentsOn(comments, id)), [comments, id]);
  const live = useMemo(() => here.filter(comment => comment.state !== 'settled'), [here]);
  const onLost = useCallback(
    (numbers: readonly number[]): void => setLost(old => (old.join() === numbers.join() ? old : numbers)),
    [],
  );
  if (comments === null) return NONE;

  const open = (number: number): void => {
    const card = aside.current?.querySelector<HTMLElement>(`[data-comment="${number}"]`);
    // Beside the page where the view is wide; there the box is drawn, so it has a place on the screen.
    if (card != null && card.getClientRects().length > 0) {
      card.scrollIntoView({ block: 'nearest' });
      card.querySelector<HTMLElement>('button')?.focus();
      return;
    }
    setOpened(number);
  };
  const remember = (): void => {
    marked.current = {};
    const selection = window.getSelection();
    const box = text.current?.current ?? null;
    if (box === null || selection === null || selection.rangeCount === 0 || selection.isCollapsed) return;
    const range = selection.getRangeAt(0);
    const words = wordsAt(box, range);
    if (words === null) return;
    const heading = headingOver(box, range);
    marked.current = {
      ...(words.quote.length > LONGEST_QUOTE ? {} : words),
      ...(heading === null ? {} : { heading: heading.slice(0, LONGEST_HEADING) }),
    };
  };
  const waits = waitingToGo(comments);
  const shown = here.find(comment => comment.number === opened);
  const thread = (number: number): ReactNode => {
    const comment = here.find(each => each.number === number);
    return comment === undefined ? null : (
      <CommentThread busy={busy} comment={comment} key={number} lost={lost.includes(number)} onAct={act} />
    );
  };
  return {
    over: box => {
      text.current = box;
      return live.length === 0 ? null : <CommentMarks comments={live} onLost={onLost} onOpen={open} text={box} />;
    },
    tools:
      page === undefined ? null : (
        <>
          <Button
            data-comment-add=""
            icon={<MessageSquarePlus aria-hidden="true" size={14} />}
            onClick={() => setWriting({ page: page.id, sha: page.sha, ...marked.current })}
            onPointerDown={remember}
            size="sm"
            type="button"
            variant="ghost"
          >
            Comment
          </Button>
          <Dialog closeLabel="Close" onClose={() => setWriting(null)} open={writing !== null} title="Comment">
            {writing === null ? null : (
              <div className="fy-doc-comment">
                {writing.quote === undefined ? (
                  <p className="fy-board-detail__quiet">About the whole page “{page.title}”.</p>
                ) : (
                  <blockquote className="fy-doc-comment__quote">{writing.quote}</blockquote>
                )}
                <CommentBox
                  done="Keep"
                  label="Your comment"
                  onClose={() => setWriting(null)}
                  onSay={words => act({ kind: 'say', comment: { ...writing, words } })}
                />
                <p className="fy-board-detail__quiet">It waits until you send your comments together.</p>
              </div>
            )}
          </Dialog>
          <Dialog
            closeLabel="Close"
            onClose={() => setOpened(null)}
            open={shown !== undefined}
            title={`Comment ${opened ?? ''}`}
          >
            {opened === null ? null : thread(opened)}
          </Dialog>
        </>
      ),
    beside:
      here.length === 0 ? null : (
        <section aria-label="Comments" className="fy-doc-comments" ref={aside}>
          {here.map(comment => thread(comment.number))}
        </section>
      ),
    foot:
      waits === 0 && said === null ? null : (
        <>
          {said === null ? null : (
            <p className="fy-board-detail__quiet" data-comments-said="" role="status">
              {said}
            </p>
          )}
          {waits === 0 ? null : (
            <Button busy={busy} data-comments-send="" onClick={() => void act({ kind: 'send' })} type="button">
              Send {waits === 1 ? '1 comment' : `${waits} comments`}
            </Button>
          )}
        </>
      ),
  };
};
