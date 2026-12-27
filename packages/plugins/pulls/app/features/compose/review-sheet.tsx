import { ActionButton, BottomSheet, Button } from '@ferretry/app/ui';
import { Send, TriangleAlert } from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  MAX_POST_BODY,
  OWN_PULL_SENTENCE,
  REVIEW_EVENTS,
  type ReviewEvent,
  SECRET_SHAPED_SENTENCE,
} from '../../../contract/index.ts';
import { safeGithubUrl } from '../threads/place.ts';
import type { PostPayload } from './api.ts';
import { useCompose } from './context.tsx';
import { staleEntries } from './pending.ts';
import { whereText } from './quote.ts';
import { usePost } from './use-post.ts';

const CHOICES: Readonly<Record<ReviewEvent, { readonly label: string; readonly hint: string }>> = {
  COMMENT: { label: 'Comment', hint: 'Notes only. No verdict.' },
  APPROVE: { label: 'Approve', hint: 'This is good to merge.' },
  REQUEST_CHANGES: { label: 'Request changes', hint: 'This needs work first.' },
};

/** What a held line comment says in the list: where it is, and its first words. */
const preview = (text: string): string => {
  const line = text.trim().split('\n')[0] ?? '';
  return line.length > 120 ? `${line.slice(0, 120)}…` : line;
};

/**
 * Review sheet: the verdict (Comment, Approve or Request changes), the summary, and the line comments held for it,
 * sent together as ONE review as the connected account. The words on the button name the account. An author cannot
 * approve their own pull request (GitHub refuses it), so those two are off for them, with the reason said. The review is
 * made against the commit the page shows: a line comment written on an older commit has to go first.
 */
export function ReviewSheet({
  open,
  onClose,
  headSha,
  onSubmitted,
  onSending,
  onFailed,
  onUnknown,
  held,
  words,
  kept,
}: {
  /** The doubt or the reason of an earlier send, said inside the sheet (kept-words.ts). */
  readonly kept?:
    | { readonly unsure: boolean; readonly failure: string | undefined; readonly onClear: () => void }
    | undefined;
  readonly onUnknown?: (() => void) | undefined;
  /** The summary and verdict, kept by their owner (kept-words.ts) so they outlive this sheet; without it the sheet keeps its own. */
  readonly words?:
    | {
        readonly body: string;
        readonly event: ReviewEvent;
        readonly set: (next: { body?: string; event?: ReviewEvent }) => void;
      }
    | undefined;
  /** The send starts / was refused: the dock keeps the words by this (kept-words.ts). */
  readonly onSending?: (() => void) | undefined;
  readonly onFailed?: ((message: string) => void) | undefined;
  /** A review of this PR is on its way (sent before the page was left): no second Send, and it says so. */
  readonly held?: string | undefined;
  readonly open: boolean;
  readonly onClose: () => void;
  readonly headSha: string;
  /** The review is on GitHub: the held comments are spent. */
  readonly onSubmitted: () => void;
}) {
  const { client, address, poster, recheckPoster, changed, reloadThreads, author, pending, removePending } =
    useCompose();
  const [ownEvent, setOwnEvent] = useState<ReviewEvent>('COMMENT');
  const [ownBody, setOwnBody] = useState('');
  const event = words?.event ?? ownEvent;
  const body = words?.body ?? ownBody;
  const setEvent = (next: ReviewEvent): void => (words === undefined ? setOwnEvent(next) : words.set({ event: next }));
  const setBody = (next: string): void => (words === undefined ? setOwnBody(next) : words.set({ body: next }));
  const login = poster === undefined || poster === null ? poster : poster.login;
  const own = typeof login === 'string' && author !== '' && author.toLowerCase() === login.toLowerCase();
  const stale = staleEntries(pending, headSha);
  const payload = useMemo<PostPayload>(
    () => ({
      kind: 'review',
      event: own ? 'COMMENT' : event,
      commitId: headSha,
      comments: pending.map(e => e.comment),
    }),
    [event, own, headSha, pending],
  );
  const { phase, post, postAgain, check, clear } = usePost(client, address, payload, poster, {
    onChanged: changed,
    onThreadsChanged: reloadThreads,
    onAccountChanged: recheckPoster,
    ...(onSending === undefined ? {} : { onSending }),
    ...(onFailed === undefined ? {} : { onFailed }),
    ...(onUnknown === undefined ? {} : { onUnknown }),
    onPosted: () => {
      // With kept words their owner spends what was sent; a sheet that keeps its own empties it.
      if (words === undefined) {
        setOwnBody('');
        setOwnEvent('COMMENT');
      }
      onSubmitted();
    },
  });
  const verdict = own ? 'COMMENT' : event;
  const busy = phase.status === 'posting';
  const over = body.length > MAX_POST_BODY;
  // GitHub requires a summary for a comment and a change request; only an approval may go without one.
  const hasWords = body.trim() !== '';
  const ready =
    login !== undefined &&
    login !== null &&
    !busy &&
    held === undefined &&
    !over &&
    stale.length === 0 &&
    (verdict === 'APPROVE' || hasWords);
  const link = phase.status === 'posted' ? safeGithubUrl(phase.answer.url ?? '') : undefined;

  const change = (next: string): void => {
    if (phase.status === 'failed' || phase.status === 'secret') clear();
    setBody(next);
  };

  return (
    <BottomSheet
      ariaLabel="Review this pull request"
      closeLabel="Close the review"
      id="pull-review"
      onClose={onClose}
      open={open}
    >
      <section className="grid gap-sm p-panel font-ui" data-review-sheet="">
        <h2 className="m-0 text-ui font-semibold text-fg">Review this pull request</h2>
        {held === undefined ? null : (
          <p className="m-0 text-meta text-warn" data-review-held="" role="status">
            {held}
          </p>
        )}

        <fieldset className="m-0 grid gap-xs border-0 p-0">
          <legend className="sr-only">Your verdict</legend>
          {REVIEW_EVENTS.map(each => {
            const off = own && each !== 'COMMENT';
            return (
              <label
                className={`flex min-h-control items-center gap-xs rounded-panel border border-border-soft p-xs ${off ? 'opacity-60' : ''}`}
                key={each}
              >
                <input
                  checked={verdict === each}
                  data-review-event={each}
                  disabled={off}
                  name="review-event"
                  onChange={() => setEvent(each)}
                  type="radio"
                />
                <span>
                  <span className="font-semibold text-fg">{CHOICES[each].label}</span>{' '}
                  <span className="text-meta text-muted">{CHOICES[each].hint}</span>
                </span>
              </label>
            );
          })}
        </fieldset>
        {own && (
          <p className="m-0 text-meta text-warn" data-review-own="" role="status">
            {OWN_PULL_SENTENCE}
          </p>
        )}

        <label className="grid gap-xs text-meta text-muted">
          Summary{verdict === 'APPROVE' ? ' (optional)' : ' (needed)'}
          <textarea
            className="kt-input min-h-[6rem] resize-y"
            data-review-body=""
            dir="auto"
            onChange={event => change(event.target.value)}
            rows={4}
            value={body}
          />
        </label>
        <p className={`m-0 text-meta ${over ? 'text-err' : 'text-faint'}`} data-review-count={body.length}>
          {body.length.toLocaleString('en-US')} / {MAX_POST_BODY.toLocaleString('en-US')}
        </p>

        <div className="grid gap-xs" data-review-pending={pending.length}>
          <h3 className="m-0 text-meta font-semibold text-muted">
            Line comments held for this review ({pending.length})
          </h3>
          {pending.length === 0 ? (
            <p className="m-0 text-meta text-faint">
              None. Select lines in a file, then choose Comment on these lines, then Add to review.
            </p>
          ) : (
            <ul className="m-0 grid list-none gap-xs p-0">
              {pending.map(entry => (
                <li
                  className="flex items-start justify-between gap-sm rounded-panel border border-border-soft p-xs"
                  data-review-held={entry.key}
                  key={entry.key}
                >
                  <span className="min-w-0 break-words text-meta">
                    <code>
                      {whereText({
                        path: entry.comment.path,
                        side: entry.comment.side,
                        startLine: entry.comment.startLine ?? entry.comment.line,
                        line: entry.comment.line,
                      })}
                    </code>
                    <br />
                    <bdi className="text-fg">{preview(entry.comment.body)}</bdi>
                    {entry.commitId !== headSha && <span className="text-warn"> (older commit)</span>}
                  </span>
                  <Button onClick={() => removePending(entry.key)} size="sm" type="button" variant="ghost">
                    Remove
                  </Button>
                </li>
              ))}
            </ul>
          )}
          {stale.length > 0 && (
            <p
              className="m-0 flex flex-wrap items-center gap-xs text-meta text-warn"
              data-review-stale=""
              role="status"
            >
              <span>
                This pull request has new commits since{' '}
                {stale.length === 1 ? 'one comment was' : `${String(stale.length)} comments were`} written, so the lines
                may have moved. Remove {stale.length === 1 ? 'it' : 'them'} and write again.
              </span>
              <Button
                onClick={() => {
                  for (const entry of stale) removePending(entry.key);
                }}
                size="sm"
                type="button"
              >
                Remove old comments
              </Button>
            </p>
          )}
        </div>

        {phase.status === 'secret' && (
          <div
            className="grid gap-xs rounded-panel border-2 border-warn bg-warn/10 p-panel text-ui text-fg"
            data-review-secret=""
            role="alert"
          >
            <p className="m-0 flex items-start gap-xs font-semibold">
              <TriangleAlert aria-hidden="true" className="mt-0.5 shrink-0 text-warn" size={16} />
              <span>{phase.message === '' ? SECRET_SHAPED_SENTENCE : phase.message}</span>
            </p>
            <span className="flex flex-wrap gap-xs">
              <Button onClick={() => clear()} size="sm" type="button">
                Edit the text
              </Button>
              <Button
                busy={busy}
                disabled={stale.length > 0}
                onClick={() => void post(body, true)}
                size="sm"
                type="button"
                variant="danger"
              >
                Post anyway
              </Button>
            </span>
          </div>
        )}
        {phase.status === 'unknown' && (
          <div
            className="grid gap-xs rounded-panel border-2 border-warn bg-warn/10 p-panel text-ui text-fg"
            data-review-unknown=""
            role="status"
          >
            <p className="m-0 flex items-start gap-xs font-semibold">
              <TriangleAlert aria-hidden="true" className="mt-0.5 shrink-0 text-warn" size={16} />
              <span>
                {phase.check === 'reading'
                  ? 'Not sure this was sent: GitHub did not answer. Reading the pull request again to see…'
                  : phase.check === 'read'
                    ? 'Not sure this was sent: GitHub did not answer. The pull request has been read again; if your review is not there, send it again.'
                    : 'Not sure this was sent: GitHub did not answer, and the pull request could not be read again. Look on GitHub, or read it again.'}
              </span>
            </p>
            <span className="flex flex-wrap gap-xs">
              {phase.check === 'read' && (
                <Button onClick={postAgain} size="sm" type="button">
                  It is not there: send again
                </Button>
              )}
              {phase.check === 'unread' && (
                <ActionButton onAction={check} size="sm" type="button">
                  Read it again
                </ActionButton>
              )}
            </span>
          </div>
        )}
        {kept?.unsure === true && phase.status !== 'unknown' && phase.status !== 'posting' && (
          <div
            className="grid gap-xs rounded-panel border-2 border-warn bg-warn/10 p-panel text-ui text-fg"
            data-review-unknown="kept"
            role="status"
          >
            <p className="m-0 flex items-start gap-xs font-semibold">
              <TriangleAlert aria-hidden="true" className="mt-0.5 shrink-0 text-warn" size={16} />
              <span>
                Not sure this was sent: GitHub did not answer. If your review is not on the pull request, send it again.
              </span>
            </p>
            <span className="flex flex-wrap gap-xs">
              <Button onClick={kept.onClear} size="sm" type="button">
                It is not there: send again
              </Button>
            </span>
          </div>
        )}
        <div aria-live="polite" className="min-h-5 text-meta">
          {kept?.failure !== undefined && phase.status === 'idle' && (
            <p className="m-0 text-err" data-review-failed="kept" role="alert">
              {kept.failure}
            </p>
          )}
          {phase.status === 'failed' && (
            <p className="m-0 text-err" data-review-failed="" role="alert">
              {phase.message}
            </p>
          )}
          {phase.status === 'posted' && link !== undefined && (
            <p className="m-0 font-semibold text-ok" data-review-sent="">
              Review sent.
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-sm">
          <span className="min-w-0 text-meta text-muted" data-review-as="">
            {login === null ? (
              'No GitHub account is linked to this project.'
            ) : login === undefined ? (
              'Checking which account this posts as…'
            ) : (
              <>
                Sent as @<bdi>{login}</bdi>
              </>
            )}
          </span>
          <Button
            busy={busy}
            data-review-submit=""
            disabled={!ready}
            icon={<Send aria-hidden="true" size={16} />}
            onClick={() => void post(body)}
            type="button"
            variant="primary"
          >
            {login === undefined || login === null ? (
              'Submit review'
            ) : (
              <span>
                Submit review as @<bdi>{login}</bdi>
              </span>
            )}
          </Button>
        </div>
      </section>
    </BottomSheet>
  );
}
