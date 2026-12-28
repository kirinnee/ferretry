/**
 * ONE COMMENT AND WHAT WAS SAID ABOUT IT: the marked words, the owner's words, the ferret's answers, and what the owner can do now: write back,
 * say it anew or take it away while it is not sent, or Fine when it is answered. Only the owner settles it.
 */
import { WorkProse } from '@ferretry/app';
import { Button, Textarea } from '@ferretry/app/ui';
import { type FormEvent, type ReactNode, useState } from 'react';
import type { DesignComment } from '../../../contract/index.ts';
import type { CommentAct } from '../../lib/board-client.ts';
import { commentWords } from '../../lib/doc-comments.ts';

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
  readonly onSay: (words: string) => Promise<boolean>;
  readonly onClose: () => void;
}): ReactNode {
  const [words, setWords] = useState(first);
  const [busy, setBusy] = useState(false);
  const say = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (words.trim() === '' || busy) return;
    setBusy(true);
    const taken = await onSay(words.trim());
    setBusy(false);
    if (taken) onClose();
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
  readonly onAct: (act: CommentAct) => Promise<boolean>;
}): ReactNode {
  const [writing, setWriting] = useState(false);
  const { number, quote, says, state } = comment;
  const waits = says.at(-1)?.sent === false ? says.at(-1) : undefined;
  return (
    <article aria-label={`Comment ${number}`} className="fy-doc-comment" data-comment={number} data-state={state}>
      <p className="fy-doc-comment__head">
        <span className="fy-doc-comment__number">{number}</span>
        <span data-comment-state="">{commentWords(comment)}</span>
      </p>
      {quote === undefined ? null : (
        <blockquote className="fy-doc-comment__quote">
          {quote}
          {lost ? (
            <span className="fy-doc-comment__lost"> These words were changed since version {comment.version}.</span>
          ) : null}
        </blockquote>
      )}
      {says.map((say, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: what was said has no name; it is only ever added at the end
        <div className="fy-doc-comment__say" data-by={say.by} key={index}>
          {say.by === 'ferret' ? <span className="fy-doc-comment__who">Its ferret</span> : null}
          <WorkProse docKey={`comment:${number}:${index}`} text={say.words} />
        </div>
      ))}
      {writing ? (
        <CommentBox
          done={waits === undefined ? 'Write back' : 'Keep'}
          first={waits?.words ?? ''}
          label={`Your words to comment ${number}`}
          onClose={() => setWriting(false)}
          onSay={words => onAct({ kind: 'write', number, words })}
        />
      ) : (
        <div className="fy-doc-comment__acts">
          <Button onClick={() => setWriting(true)} size="sm" type="button" variant="ghost">
            {waits === undefined ? 'Write back' : 'Change'}
          </Button>
          {waits === undefined ? null : (
            <Button
              disabled={busy}
              onClick={() => void onAct({ kind: 'drop', number })}
              size="sm"
              type="button"
              variant="ghost"
            >
              Take away
            </Button>
          )}
          {state === 'answered' && waits === undefined ? (
            <Button disabled={busy} onClick={() => void onAct({ kind: 'settle', number })} size="sm" type="button">
              Fine
            </Button>
          ) : null}
        </div>
      )}
    </article>
  );
}
