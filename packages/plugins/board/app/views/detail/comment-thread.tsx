/**
 * ONE COMMENT AND WHAT WAS SAID ABOUT IT: the marked words, the owner's words, the ferret's answers, and what the owner can do now: write back,
 * say it anew or take it away while it is not sent, or Fine when it is answered. Only the owner settles it.
 */
import { WorkProse } from '@ferretry/app';
import { Button, Textarea } from '@ferretry/app/ui';
import { type FormEvent, type ReactNode, useState } from 'react';
import type { DesignComment, DesignUnsent } from '../../../contract/index.ts';
import type { CommentOutcome } from '../../hooks/use-design-comments.ts';
import { STILL_SAVING, useStillSaving } from '../../hooks/use-still-saving.ts';
import type { CommentAct } from '../../lib/board-client.ts';
import { commentWords, unsentOf } from '../../lib/doc-comments.ts';

/** The box a comment is written in. The words stay in it until they are taken. */
export function CommentBox({
  label,
  first = '',
  done,
  onSay,
  onClose,
}: {
  readonly label: string;
  readonly first?: string;
  /** The word on the button. */
  readonly done: string;
  readonly onSay: (words: string) => Promise<CommentOutcome>;
  readonly onClose: () => void;
}): ReactNode {
  const [words, setWords] = useState(first);
  const [busy, setBusy] = useState(false);
  const still = useStillSaving(busy);
  /** Somebody else's words came to stand there meanwhile, or it could not be kept: why. The box may lie over the foot that says it too. */
  const [other, setOther] = useState<string | null>(null);
  const say = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (words.trim() === '' || busy) return;
    setOther(null);
    setBusy(true);
    const became = await onSay(words.trim());
    setBusy(false);
    if (became.kind === 'done') onClose();
    else
      setOther(
        became.kind === 'other'
          ? `${became.why} Your words are still here: press again to put them in its place.`
          : became.why,
      );
  };
  return (
    <form className="fy-doc-comment__box" onSubmit={event => void say(event)}>
      <Textarea
        aria-label={label}
        autoFocus
        onChange={event => setWords(event.target.value)}
        placeholder="What shall change?"
        rows={3}
        value={words}
      />
      {other === null ? null : (
        <p className="fy-doc-comment__lost" data-comment-other="" role="alert">
          {other}
        </p>
      )}
      {still ? (
        <p className="fy-board-detail__quiet" role="status">
          {STILL_SAVING}
        </p>
      ) : null}
      <div className="fy-doc-comment__acts">
        <Button busy={busy} size="sm" type="submit" variant="primary">
          {done}
        </Button>
        <Button onClick={onClose} size="sm" type="button" variant="ghost">
          Cancel
        </Button>
      </div>
    </form>
  );
}

export function CommentThread({
  comment,
  lost,
  busy,
  onAct,
}: {
  readonly comment: DesignComment;
  /** The marked words are not on the page any more. */
  readonly lost: boolean;
  readonly busy: boolean;
  readonly onAct: (act: CommentAct) => Promise<CommentOutcome>;
}): ReactNode {
  // What waited unsent when the box was opened: that is what its writer saw, whatever came to stand there while they wrote.
  const [writing, setWriting] = useState<{ readonly saw: DesignUnsent | null } | null>(null);
  const { number, quote, says, state } = comment;
  const waits = unsentOf(comment);
  const write = async (words: string): Promise<CommentOutcome> => {
    const became = await onAct({ kind: 'write', number, words, unsent: writing?.saw ?? null });
    // The other text stands above the box now: the next press is about that one.
    if (became.kind === 'other') setWriting({ saw: became.comment === null ? null : unsentOf(became.comment) });
    return became;
  };
  return (
    <article aria-label={`Comment ${number}`} className="fy-doc-comment" data-comment={number} data-state={state}>
      <p className="fy-doc-comment__head">
        <span className="fy-doc-comment__number">{number}</span>
        <span data-comment-state="">{commentWords(comment)}</span>
      </p>
      {quote === undefined ? null : <blockquote className="fy-doc-comment__quote">{quote}</blockquote>}
      {lost ? <p className="fy-doc-comment__lost">These words were changed since version {comment.version}.</p> : null}
      {says.map((say, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: what was said has no name; it is only ever added at the end
        <div className="fy-doc-comment__say" data-by={say.by} key={index}>
          {say.by === 'ferret' ? <span className="fy-doc-comment__who">Its ferret</span> : null}
          <WorkProse
            by={say.by === 'owner' ? 'person' : 'ferret'}
            docKey={`comment:${number}:${index}`}
            text={say.words}
          />
        </div>
      ))}
      {writing !== null ? (
        <CommentBox
          done={waits === null ? 'Write back' : 'Keep'}
          first={waits?.words ?? ''}
          label={`Your words to comment ${number}`}
          onClose={() => setWriting(null)}
          onSay={write}
        />
      ) : (
        <div className="fy-doc-comment__acts">
          <Button onClick={() => setWriting({ saw: waits })} size="sm" type="button" variant="ghost">
            {waits === null ? 'Write back' : 'Change'}
          </Button>
          {waits === null ? null : (
            <Button
              disabled={busy}
              onClick={() => void onAct({ kind: 'drop', number, unsent: waits })}
              size="sm"
              type="button"
              variant="ghost"
            >
              Take away
            </Button>
          )}
          {state === 'answered' && waits === null ? (
            <Button disabled={busy} onClick={() => void onAct({ kind: 'settle', number })} size="sm" type="button">
              Fine
            </Button>
          ) : null}
        </div>
      )}
    </article>
  );
}
