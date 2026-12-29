import { composerQuoteTarget, type DaemonFerretScope, requestSidePanel } from '@ferretry/app';
import { type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import type { PendingComment } from '../../../contract/index.ts';
import type { ConversationEnqueueSend } from '@ferretry/plugin-conversation/contract';
import type { PostPayload } from './api.ts';
import type { PullAddress, PullsClient } from '../../lib/client.ts';
import { usePoster } from './use-poster.ts';
import { Composer } from './composer.tsx';
import { ComposeFrame, type ComposeValue } from './context.tsx';
import { FerretComposer } from './ferret-composer.tsx';
import { ferretMessage } from './ferret-message.ts';
import type { PendingEntry } from './pending.ts';
import { type DiffRange, ferretQuoteOf, quoteOf, whereText, withQuote } from './quote.ts';
import {
  clearSent,
  type Draft,
  clearDoubt,
  dropKept,
  keptWordsOf,
  markFailed,
  markSending,
  markUnknown,
  type Part,
  setDraftWords,
  setPendingWords,
  setReviewWords,
  subscribeKept,
} from './kept-words.ts';
import { ReviewSheet } from './review-sheet.tsx';
import { mintRequestId } from './use-post.ts';

const EMPTY_PENDING: readonly PendingEntry[] = [];

/** What a line comment says when the PR moved under it. */
const STALE_LINES_SENTENCE =
  'This pull request has new commits since you picked these lines, so they may have moved. Close this and select the lines again.';

/**
 * Everything composing hangs off the PR page through this: it reads who a post goes out as, keeps the ONE open comment
 * draft (a PR comment, or a comment on diff lines) at the foot of the page, and hands the three ways text reaches it
 * (a quote, a diff range, a blank comment) to the parts that sit under it.
 */
export function ComposeDock({
  on = 'pull',
  client,
  address,
  pullUrl,
  headSha,
  author = '',
  enqueueSend,
  chat,
  keepKey,
  foot,
  onChanged,
  children,
}: {
  /** What the page is of. An issue takes a comment and nothing else: it has no lines and no review. */
  readonly on?: 'pull' | 'issue';
  readonly client: PullsClient;
  readonly address: PullAddress;
  readonly pullUrl: string;
  readonly headSha: string;
  /** Who wrote the pull request: they cannot approve it. Empty when unknown. */
  readonly author?: string | undefined;
  /** The machine's door to a ferret's message box, when it has one; without it a quote cannot be sent to a ferret. */
  readonly enqueueSend?: ConversationEnqueueSend['enqueueSend'] | undefined;
  /**
   * Beside a ferret's chat (the Project panel): "Quote" puts the text in THAT chat's message box instead of a PR comment, and
   * "Send to ferret" is not offered (the box is right there). Read at the moment of the press, so a ferret that changed
   * meanwhile is the new one.
   */
  readonly chat?: DaemonFerretScope | undefined;
  /** Where unsent words are kept (`kept-words.ts`): a comment half written and the line comments waiting for a review survive the page going away. */
  readonly keepKey?: string | undefined;
  /** The foot of the sheet beside the chat: the "In the message box" line stands there, over the full width, under the content. */
  readonly foot?: HTMLElement | null | undefined;
  readonly onChanged: () => void;
  readonly children: ReactNode;
}) {
  const { poster, recheck } = usePoster(client, address);
  const [threadsReload, setThreadsReload] = useState(0);
  const reloadThreads = useCallback(() => setThreadsReload(count => count + 1), []);
  // THE STORE IS THE ONE OWNER of the draft, the waiting line comments, the review's words and the state of a send
  // (kept-words.ts); this dock reads it and writes to it and holds no copy. A dock given no key keeps its words under a key of its own.
  const ownKey = useId();
  const key = keepKey ?? ownKey;
  useEffect(
    () => () => {
      if (keepKey === undefined) dropKept(ownKey);
    },
    [keepKey, ownKey],
  );
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      // An empty box is not words: it is not kept to open itself again (on a phone, with the keyboard).
      setDraftWords(key, draft => (draft !== undefined && draft.text.trim() === '' ? undefined : draft));
    };
  }, [key]);
  const store = useSyncExternalStore(
    subscribeKept,
    () => keptWordsOf(key),
    () => undefined,
  );
  const draft: Draft | undefined = store?.draft;
  const pending: readonly PendingEntry[] = store?.pending ?? EMPTY_PENDING;
  const setDraft = useCallback(
    (next: Draft | undefined | ((current: Draft | undefined) => Draft | undefined)) =>
      setDraftWords(key, current => (typeof next === 'function' ? next(current) : next)),
    [key],
  );
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const [done, setDone] = useState<string | undefined>(undefined);
  const sendHooks = (part: Part) => ({
    onSending: () => markSending(key, part),
    onFailed: (message: string) => markFailed(key, part, message),
    onUnknown: () => markUnknown(key, part),
  });
  const sentHeld = (part: Part): string | undefined =>
    store?.sending.includes(part) === true
      ? 'Sending… it is on its way to GitHub, so it cannot be sent again yet.'
      : undefined;
  const notSure = (part: Part): boolean => store?.unknown.includes(part) === true;
  /** What an open box or sheet says INSIDE itself of an earlier send of its words (the page's line is not drawn then). */
  const keptOf = (part: Part) => ({
    unsure: notSure(part),
    failure: store?.failure?.part === part ? store.failure.message : undefined,
    onClear: () => clearDoubt(key, part),
  });
  // Opened again with an answer not known: the thread is read again, so the person can see whether it is there.
  const unsure = store?.unknown.length ?? 0;
  const firstLook = useRef(true);
  useEffect(() => {
    if (!firstLook.current) return;
    firstLook.current = false;
    if (unsure > 0) reloadThreads();
  }, [unsure, reloadThreads]);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [ferretDraft, setFerretDraft] = useState<
    { readonly text: string; readonly kept: Range | undefined } | undefined
  >(undefined);
  const addPending = useCallback(
    (comment: PendingComment) =>
      setPendingWords(key, current => [...current, { key: mintRequestId(), commitId: headSha, comment }]),
    [headSha, key],
  );
  const removePending = useCallback(
    (entryKey: string) => setPendingWords(key, current => current.filter(entry => entry.key !== entryKey)),
    [key],
  );
  const openReview = useCallback(() => {
    setDone(undefined);
    setReviewOpen(true);
  }, []);
  const repoName = `${address.owner}/${address.name}`;
  const sendToFerret = useMemo(
    () =>
      enqueueSend === undefined
        ? undefined
        : (selected: string, range?: DiffRange, kept?: Range) => {
            const start = ferretMessage({
              repo: repoName,
              number: address.number,
              pullUrl,
              selected,
              ...(range === undefined ? {} : { range }),
            });
            if (start === '') return;
            setFerretDraft(current => ({
              // A second selection joins the message already being written, under it.
              text:
                current === undefined
                  ? start
                  : withQuote(current.text, ferretQuoteOf(selected, { repo: repoName, number: address.number }, range)),
              kept: kept ?? current?.kept,
            }));
          },
    [enqueueSend, repoName, address.number, pullUrl],
  );

  const [chatNote, setChatNote] = useState<{ readonly kind: 'in-box' | 'no-box'; readonly text: string } | undefined>(
    undefined,
  );
  useEffect(() => {
    if (chatNote?.kind !== 'in-box' || chat === undefined) return undefined;
    const quoted = chatNote.text;
    const check = (): void => {
      const target = composerQuoteTarget(chat);
      if (target === null || !target.draft().includes(quoted)) setChatNote(undefined);
    };
    const events = ['focusin', 'pointerup', 'keyup'] as const;
    for (const name of events) document.addEventListener(name, check);
    return () => {
      for (const name of events) document.removeEventListener(name, check);
    };
  }, [chatNote, chat]);
  const quoteToChat = useCallback(
    (selected: string, range?: DiffRange) => {
      if (chat === undefined) return;
      const text = ferretQuoteOf(selected, { repo: repoName, number: address.number }, range);
      if (text === '') return;
      const target = composerQuoteTarget(chat);
      if (target === null) {
        setChatNote({ kind: 'no-box', text });
        return;
      }
      // After what is there already; nothing is sent, and the draft is never replaced by the quote alone.
      target.replaceDraft(withQuote(target.draft(), text));
      setChatNote({ kind: 'in-box', text });
    },
    [chat, repoName, address.number],
  );
  const quote = useCallback(
    (selected: string, range?: DiffRange) => {
      const text = quoteOf(selected, range);
      if (text === '') return;
      setNotice(undefined);
      setDraft(
        current =>
          ({
            ...(current ?? { kind: 'comment' as const }),
            text: withQuote(current?.text ?? '', text),
          }) as Draft,
      );
    },
    [setDraft],
  );
  const commentOnLines = useCallback(
    (range: DiffRange): boolean => {
      if (draft !== undefined && draft.text.trim() !== '') {
        setNotice('Finish or close the comment that is open first.');
        return false;
      }
      setNotice(undefined);
      setDraft({ kind: 'line', range, commitId: headSha, text: '' });
      return true;
    },
    [draft, headSha, setDraft],
  );
  const stale = draft?.kind === 'line' && draft.commitId !== headSha;
  const openComment = useCallback(() => {
    setNotice(undefined);
    setDraft(current => current ?? { kind: 'comment', text: '' });
  }, [setDraft]);

  const value = useMemo<ComposeValue>(
    () => ({
      client,
      address,
      pullUrl,
      headSha,
      poster,
      recheckPoster: recheck,
      changed: onChanged,
      reloadThreads,
      threadsReload,
      quote: chat === undefined ? quote : quoteToChat,
      commentOnLines,
      openComment,
      author,
      pending,
      addPending,
      removePending,
      openReview,
      sendToFerret: chat === undefined ? sendToFerret : undefined,
      enqueueSend,
    }),
    [
      client,
      address,
      pullUrl,
      headSha,
      poster,
      recheck,
      onChanged,
      reloadThreads,
      threadsReload,
      quote,
      quoteToChat,
      chat,
      commentOnLines,
      openComment,
      author,
      pending,
      addPending,
      removePending,
      openReview,
      sendToFerret,
      enqueueSend,
    ],
  );
  const payload = useMemo<PostPayload | undefined>(
    () =>
      draft === undefined
        ? undefined
        : draft.kind === 'comment'
          ? { kind: on === 'issue' ? 'issue' : 'comment' }
          : {
              kind: 'line',
              commitId: draft.commitId,
              path: draft.range.path,
              side: draft.range.side,
              line: draft.range.line,
              ...(draft.range.startLine < draft.range.line ? { startLine: draft.range.startLine } : {}),
            },
    [draft, on],
  );

  const chatNoteNode =
    chatNote === undefined ? null : (
      <p
        className="m-0 flex flex-wrap items-center gap-xs bg-bg py-xs text-meta text-muted"
        data-quote-chat={chatNote.kind}
        role="status"
      >
        {chatNote.kind === 'in-box' ? (
          <>
            In the message box
            <button
              className="kt-btn kt-btn--sm"
              data-quote-chat-go=""
              onClick={() => {
                if (chat === undefined) return;
                setChatNote(undefined);
                // The chat first (a phone shows it behind a tab, wide may have the column widened), then the focus once it is on
                // screen: a hidden box takes none. Taken at the press: the box of the ferret this panel stands beside NOW.
                requestSidePanel({ daemon: chat.daemonId, ferret: chat.ferretId, panelId: 'chat' });
                requestAnimationFrame(() =>
                  requestAnimationFrame(() => {
                    const target = composerQuoteTarget(chat);
                    target?.replaceDraft(target.draft());
                  }),
                );
              }}
              type="button"
            >
              Go there
            </button>
          </>
        ) : (
          <>
            This ferret has no message box open right now. Nothing was lost.
            <button
              className="kt-btn kt-btn--sm"
              onClick={() => void navigator.clipboard?.writeText(chatNote.text)}
              type="button"
            >
              Copy
            </button>
          </>
        )}
      </p>
    );

  return (
    <ComposeFrame value={value}>
      {children}
      {done !== undefined && (
        <p className="m-0 text-meta font-semibold text-ok" data-review-done="" role="status">
          {done}
        </p>
      )}
      {chatNoteNode !== null && (foot === undefined || foot === null ? chatNoteNode : createPortal(chatNoteNode, foot))}
      {/* ONE VOICE: a line on the page only for a part whose box or sheet is closed (an open one says it inside itself). */}
      {(['comment', 'review'] as const).map(part => {
        const boxOpen = part === 'comment' ? draft !== undefined : reviewOpen;
        const doubt = notSure(part);
        const reason = store?.failure?.part === part ? store.failure.message : undefined;
        if (boxOpen || (!doubt && reason === undefined)) return null;
        const what = part === 'comment' ? 'comment' : 'review';
        return (
          <p
            className="m-0 flex flex-wrap items-center gap-xs text-meta text-warn"
            data-send-line={part}
            key={part}
            role="status"
          >
            {doubt
              ? `Not sure your ${what} ${part === 'comment' ? 'was posted' : 'was sent'}.`
              : `Your ${what} was not sent: ${reason ?? ''}`}
            <button className="kt-btn kt-btn--sm" onClick={part === 'comment' ? openComment : openReview} type="button">
              Look
            </button>
          </p>
        );
      })}
      {notice !== undefined && (
        <p className="m-0 text-meta text-warn" data-compose-notice="" role="status">
          {notice}
        </p>
      )}
      <ReviewSheet
        held={sentHeld('review')}
        kept={keptOf('review')}
        {...sendHooks('review')}
        words={{
          body: store?.review.body ?? '',
          event: store?.review.event ?? 'COMMENT',
          set: next => setReviewWords(key, current => ({ ...current, ...next })),
        }}
        headSha={headSha}
        onClose={() => setReviewOpen(false)}
        open={reviewOpen}
        onSubmitted={() => {
          clearSent(key, 'review');
          setReviewOpen(false);
          setDone('Review sent.');
        }}
      />
      {ferretDraft !== undefined && enqueueSend !== undefined && (
        <div className="sticky bottom-0 z-10 bg-bg pt-xs" data-compose-dock="ferret">
          <FerretComposer
            kept={ferretDraft.kept}
            onChange={text => setFerretDraft(current => (current === undefined ? current : { ...current, text }))}
            onClose={() => setFerretDraft(undefined)}
            value={ferretDraft.text}
          />
        </div>
      )}
      {draft !== undefined && payload !== undefined && (
        <div className="sticky bottom-0 z-10 bg-bg pt-xs" data-compose-dock={draft.kind}>
          <Composer
            {...sendHooks('comment')}
            clearsItself
            kept={keptOf('comment')}
            onPosted={() => clearSent(key, 'comment', mounted.current)}
            onAddToReview={
              draft.kind === 'line' && !stale
                ? text => {
                    addPending({
                      body: text,
                      path: draft.range.path,
                      side: draft.range.side,
                      line: draft.range.line,
                      ...(draft.range.startLine < draft.range.line ? { startLine: draft.range.startLine } : {}),
                    });
                    setDraft(undefined);
                  }
                : undefined
            }
            autoFocus
            blocked={stale ? STALE_LINES_SENTENCE : sentHeld('comment')}
            closeLabel={draft.text.trim() === '' ? 'Close' : 'Discard'}
            onChange={text => setDraft(current => (current === undefined ? current : { ...current, text }))}
            onClose={() => setDraft(undefined)}
            payload={payload}
            title={
              draft.kind === 'line'
                ? `Comment on ${whereText(draft.range)}`
                : on === 'issue'
                  ? 'Comment on this issue'
                  : 'Comment on this pull request'
            }
            value={draft.text}
          />
        </div>
      )}
    </ComposeFrame>
  );
}
