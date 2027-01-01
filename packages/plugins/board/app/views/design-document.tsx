/**
 * THE DESIGN OF A TASK, READ WHOLE: what its Discovery found out, then the pages of one version, in the one view for documents
 * (`detail/work-document.tsx`). A task's page and an item of the Agenda draw this one. A task without a design has none of it.
 *
 *  - THE VERSION ON SCREEN STAYS. A newer one is said at the foot and read when the reader asks for it; until then nothing can be approved,
 *    because the yes is asked for the newer one. The pages of a version are its own list, so two versions never mix on screen.
 *  - THE YES names the version on screen, and is there only when the daemon says it would be taken (`canApprove`): not for a draft, not while
 *    the design is read, and not when it cannot be read, which is said in a sentence and never looks like a task with no design.
 *  - A host that says the yes itself (`approve: 'host'`, an item whose buttons are the approval) gets no button here and is told what is on
 *    screen (`onDesign`).
 */
import { type ChangeReads, ChangesSince } from '@ferretry/app';
import { diffBlocks } from '@ferretry/core-asks/contract/v2';
import { ArrowRight } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  type BoardResult,
  type DesignState,
  type DesignView,
  type DesignWriteAnswer,
  formatTaskRef,
  letterForLetter,
  type TaskView,
} from '../../contract/index.ts';
import { useDesignComments } from '../hooks/use-design-comments.ts';
import { designIn, useDesign, useDesignPages } from '../hooks/use-design.ts';
import { useStill } from '../hooks/use-still.ts';
import { useDocPlace } from '../hooks/use-doc-place.ts';
import { usePagePictures } from '../hooks/use-page-pictures.ts';
import { usePageReads } from '../hooks/use-page-reads.ts';
import type { BoardWriteError } from '../lib/board-client.ts';
import type { DaemonBoardStore } from '../lib/board-store.ts';
import type { DaemonConnection } from '../lib/machine.ts';
import { designPagePath } from '../lib/paths.ts';
import { discoveryText } from '../lib/task-documents.ts';
import { OlderDesign } from './detail/older-design.tsx';
import { PagesComing, PagesMissing, PicturesBroken, ReadCount } from './detail/read-count.tsx';
import { useCommentLayer } from './detail/use-comment-layer.tsx';
import { type PageShown, WorkDocument, type WorkDocumentPage } from './detail/work-document.tsx';
import { ApproveSpec } from './detail/work-sections.tsx';
import { YesStartsLine } from './detail/yes-starts-line.tsx';
import { APPROVE_SETTLE_MS, type SpecSeen } from './spec-document.tsx';

/** The page that holds what the Discovery found. No page of a design can be called this: their names have no `_`. */
export const FOUND_PAGE = '_found';

const STATE_WORDS: Readonly<Record<DesignState, string>> = {
  draft: 'is a draft. Its ferret has not asked for your yes yet.',
  waits: 'waits for your yes',
  approved: 'is approved',
  changes: 'goes back: you asked for a change',
  older: 'is older: a later version took its place',
  withdrawn: 'was taken back by its ferret',
};

/** How the sentence that begins with the version goes on: where its yes is, and what was written about it. */
export const designWords = (design: Pick<DesignView, 'state' | 'approver' | 'words'>): string =>
  [
    design.state !== 'waits' || design.approver === 'owner'
      ? STATE_WORDS[design.state]
      : design.approver === 'none'
        ? 'needs no yes'
        : 'waits for a yes: its ferret decides, and you can say it too',
    ...(design.words === undefined ? [] : [`“${design.words}”`]),
  ].join(': ');

/** The version a reader is offered instead of the one on screen: the one that counts now, or where that one is read, a draft newer still. */
export const otherVersion = (shown: DesignView, now: DesignView): number | null =>
  now.version !== shown.version ? now.version : now.newest > shown.version ? now.newest : null;

/** What is said beside the offer. */
const otherWords = (other: number, shown: number, now: number): string => {
  if (other !== now) return `Version ${other} is a draft.`;
  return other > shown
    ? `Version ${other} came while you read version ${shown}.`
    : `Version ${other} is the one that counts.`;
};

export interface DesignDocumentProps {
  readonly store: DaemonBoardStore;
  readonly machine: DaemonConnection;
  readonly task: TaskView;
  /** Moves when the host did: the design is read again. */
  readonly stamp?: string;
  /** Who says the yes: this view's own button (`here`), or the host's (`host`). */
  readonly approve?: 'here' | 'host';
  /** Told what is on screen whenever it moves; `null`: there is no design to say yes to (none, or it cannot be read). */
  readonly onDesign?: ((seen: SpecSeen | null) => void) | undefined;
  /**
   * The host stands its own buttons at the foot of the pages: it is given the empty place for them while the version waits for a yes, and `null`
   * when the place goes. Nothing of this view is put in it.
   */
  readonly answers?: boolean | undefined;
  /** The document has the screen to itself: the open page stands in the address. */
  readonly inAddress?: boolean;
  /** The host has the task's title right above: it is not said twice. */
  readonly titled?: boolean;
  /** Drawn when the task has no design. */
  readonly none: ReactNode;
}

/** The design of a task. Give it the task's id as its `key`: what is held on screen belongs to one task. */
export function DesignDocument({
  store,
  machine,
  task,
  stamp = '',
  approve = 'here',
  onDesign,
  answers,
  inAddress = false,
  titled = false,
  none,
}: DesignDocumentProps): ReactNode {
  // Moves after a refused yes and on Try again: the daemon is asked once more.
  const [turn, setTurn] = useState(0);
  const read = useDesign(store, machine, task, `${stamp}:${turn}`);
  // What the reader is reading: the first version this view drew, kept until THEY ask for another.
  const [held, setHeld] = useState<DesignView | null>(null);
  const now = designIn(read);
  const early = read.kind === 'here' && read.early === true;
  useEffect(() => {
    if (held === null && now !== null && !early) setHeld(now);
  }, [held, now, early]);
  const absent = read.kind === 'none' || (read.kind === 'failed' && now === null);
  const tell = useRef(onDesign);
  tell.current = onDesign;
  useEffect(() => {
    if (absent) tell.current?.(null);
  }, [absent]);
  if (read.kind === 'none') return none;
  const askAgain = (): void => setTurn(value => value + 1);
  if (read.kind === 'failed' && now === null)
    return (
      <div className="fy-board-detail__quiet" data-design="failed" role="alert">
        <p>
          The design of {formatTaskRef({ id: task.id })} could not be read: {read.why}
        </p>
        <button className="kt-btn" onClick={askAgain} type="button">
          Try again
        </button>
      </div>
    );
  const shown = held ?? now;
  if (shown === null || now === null)
    return (
      <p className="fy-board-detail__quiet" role="status">
        Reading the design…
      </p>
    );
  return (
    <DesignReading
      approve={approve}
      // The same version moves too (a yes from another window): its state is the newest one read.
      design={now.version === shown.version ? now : shown}
      inAddress={inAddress}
      machine={machine}
      other={otherVersion(shown, now)}
      now={now}
      answers={answers}
      onDesign={onDesign}
      onRead={setHeld}
      unsure={read.kind === 'failed' ? { why: read.why, onRetry: askAgain } : null}
      early={early}
      onRefused={() => {
        askAgain();
        void store.reconcile(machine.daemonId, [task.id]);
      }}
      store={store}
      task={task}
      title={titled ? null : task.title}
    />
  );
}

const marked = (mark: WorkDocumentPage['mark']): Pick<WorkDocumentPage, 'mark'> => (mark === undefined ? {} : { mark });

/** One version on screen. */
function DesignReading({
  store,
  machine,
  task,
  design,
  now,
  other,
  approve,
  inAddress,
  title,
  onDesign,
  answers,
  onRead,
  onRefused,
  unsure,
  early,
}: {
  readonly store: DaemonBoardStore;
  readonly machine: DaemonConnection;
  readonly task: TaskView;
  readonly design: DesignView;
  /** The version the daemon names now. */
  readonly now: DesignView;
  /** The number of the version offered instead of the one on screen, or `null`. */
  readonly other: number | null;
  readonly approve: 'here' | 'host';
  readonly inAddress: boolean;
  readonly title: string | null;
  readonly onDesign: ((seen: SpecSeen | null) => void) | undefined;
  readonly answers: boolean | undefined;
  readonly onRead: (design: DesignView) => void;
  readonly onRefused: () => void;
  /** The design could not be read again: what stands here is the last one, so nobody knows whether it still waits. */
  readonly unsure: { readonly why: string; readonly onRetry: () => void } | null;
  /** The machine has not answered yet: this is what was read before, for reading and for no yes. */
  readonly early: boolean;
}): ReactNode {
  const place = useDocPlace(inAddress);
  const { pages, retry } = useDesignPages(store, machine, design, place.page);
  const pictures = usePagePictures(store, machine, design);
  const found = useMemo(() => discoveryText(task), [task]);
  // It opens on the first page of the design: what was found stands before it in the list. An address that names no page of it opens there too.
  const first = pages[0]?.id ?? FOUND_PAGE;
  const asked = place.page === FOUND_PAGE ? found !== null : pages.some(page => page.id === place.page);
  const open = asked && place.page !== undefined ? place.page : first;
  const { markOf, was, unread, onEnd } = usePageReads(store, machine, design, open, early);
  const words = useMemo(() => pages.find(page => page.id === open), [pages, open]);
  const changes = useMemo<ChangeReads | null>(() => {
    if (was === undefined || words?.markdown === undefined) return null;
    const { at } = was;
    const after = letterForLetter(words.markdown);
    const change = { key: words.id, label: words.title, before: letterForLetter(was.text), after };
    return { previous: () => Promise.resolve({ at }), changes: () => Promise.resolve({ at, changes: [change] }) };
  }, [was, words]);
  const all = useMemo<readonly WorkDocumentPage[]>(
    () => [
      ...(found === null
        ? []
        : [{ id: FOUND_PAGE, title: 'What was found', aside: true, markdown: found, approved: true }]),
      ...pages.map(({ failed, ...page }) =>
        failed === undefined
          ? {
              ...page,
              approved: true,
              ...marked(markOf(page.id)),
              ...(page.id === open && was !== undefined ? { was: was.text } : {}),
            }
          : {
              ...page,
              body: (
                <div role="alert">
                  <p className="fy-board-detail__quiet">This page could not be read: {failed}</p>
                  <button className="kt-btn" onClick={retry} type="button">
                    Try again
                  </button>
                </div>
              ),
            },
      ),
    ],
    [found, pages, retry, markOf, open, was],
  );
  // After a newer version was opened its Approve waits a moment, so a second tap meant for Read never lands on it.
  const [settled, setSettled] = useState(true);
  const [failed, setFailed] = useState<string | null>(null);
  const line = useRef<HTMLParagraphElement>(null);
  const focus = useRef(false);
  useEffect(() => {
    if (settled) return;
    const timer = setTimeout(() => setSettled(true), APPROVE_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [settled]);
  const { version } = design;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new version on screen is what the focus follows
  useEffect(() => {
    if (!focus.current) return;
    focus.current = false;
    line.current?.focus();
  }, [version]);
  // A version that waits is newer than the one on screen: a yes would say something about pages nobody opened.
  // And a page nobody could read is no part of a yes: its own sentence and Try again stand in its place.
  const missing = pages.filter(page => page.failed !== undefined);
  const coming = pages.filter(page => page.failed === undefined && page.markdown === undefined).length;
  const canApprove = design.canApprove && !early && settled && now.version === version && missing.length === 0;
  // The yes waits for the look at the page on screen, and the look is for that page in this version: none is left over from the page before.
  const [looked, setLooked] = useState<PageShown | null>(null);
  const atHand = looked !== null && looked.page === open && looked.version === version ? looked : null;
  const stands = atHand?.whole === true;
  const lost = atHand?.missing ?? [];
  const broken = atHand?.broken ?? [];
  // The one rule for this view's own yes and for an item's: the page on screen stands there whole, every page is here and could be read, and the
  // design itself could be read just now.
  const known = unsure === null && !early;
  const comments = useDesignComments(store, machine, task);
  const layer = useCommentLayer(
    comments,
    design.pages.find(page => page.id === open),
  );
  // A second tap meant for "Next page" or "Try again" never says the yes, here or in an item, whose buttons move when a short page follows a long
  // one or the last picture makes the page longer: it takes a press only once this view has stood still for a moment.
  const still = useStill(
    `${open} ${String(version)} ${String(missing.length)} ${String(lost.length)} ${String(known)} ${String(stands)} ${String(layer.foot === null)}`,
    APPROVE_SETTLE_MS,
  );
  const whole = known && stands && still && missing.length === 0 && coming === 0;
  const asks = now.agenda;
  const tell = useRef(onDesign);
  tell.current = onDesign;
  useEffect(() => {
    // After a read that failed the host is told anew once one works: `known` moves with it, though the version is the same.
    tell.current?.(known ? { task: task.id, version, newest: now.version, canApprove, whole, asks } : null);
  }, [task.id, version, now.version, canApprove, whole, known, asks]);
  const readOther = (next: DesignView): void => {
    setFailed(null);
    setSettled(false);
    focus.current = true;
    onRead(next);
  };
  const openOther = (wanted: number): void => {
    if (wanted === now.version) {
      readOther(now);
      return;
    }
    store.designOf(machine, task.id, wanted).then(
      next => {
        if (next === null) setFailed('it is not there any more.');
        else readOther(next);
      },
      reason => setFailed(reason instanceof Error ? reason.message : String(reason)),
    );
  };
  const say = async (wanted: number): Promise<BoardResult<DesignWriteAnswer, BoardWriteError>> => {
    const answer = await store.approveDesign(machine, task.id, wanted);
    // A yes is taken by the feed as well; a refusal means the daemon knows more than this screen, so it is asked again.
    onRefused();
    return answer;
  };
  const href = useCallback((page: string): string => designPagePath(task.id, page), [task.id]);
  const mine = approve === 'here';
  const button =
    !mine || !design.canApprove || now.version !== version || missing.length > 0 ? null : settled && !early ? (
      <ApproveSpec onApprove={say} version={version} waits={!whole} />
    ) : (
      <div aria-hidden="true" className="fy-item-work__approve-wait" data-approve-waits="" />
    );
  // Said beside the yes, whoever draws its button. How much was read never holds the yes back; a page that could not be read does.
  const counted =
    design.state === 'waits' && (missing.length > 0 || lost.length > 0 || broken.length > 0 || pages.length > 1);
  const count = (go: (page: string) => void): ReactNode =>
    !counted ? null : missing.length > 0 ? (
      <PagesMissing onRetry={retry} pages={missing} />
    ) : lost.length > 0 ? (
      <PagesMissing onRetry={pictures.retry} pages={lost.map(path => ({ id: path, title: path }))} what="picture" />
    ) : broken.length > 0 ? (
      <PicturesBroken paths={broken} />
    ) : (
      <>
        <ReadCount onOpen={go} total={pages.length} unread={unread} />
        {coming === 0 && stands ? null : <PagesComing here={coming === 0} key={coming === 0 ? open : ''} />}
      </>
    );
  // The host's own buttons stand under this view: here only what their yes starts, for as long as the version waits.
  const hosts = !mine && answers === true && design.state === 'waits';
  // The yes, or what holds it, stays in sight while this view's reader reads. Where a later version counts, the line that says so stays there instead.
  const foot =
    mine && now.version === version && (button !== null || counted || unsure !== null || layer.foot !== null);
  return (
    <div className="fy-item-work" data-design={design.state} data-foot={foot ? '' : undefined} data-task={task.id}>
      <WorkDocument
        actions={
          button === null && !counted && unsure === null && !hosts && layer.foot === null
            ? undefined
            : (go, next) => (
                <div className="fy-work-doc__yes">
                  {unsure === null ? (
                    count(go)
                  ) : (
                    <p className="fy-board-detail__quiet" data-design-unsure="" role="alert">
                      The design could not be read again: {unsure.why}{' '}
                      <button className="kt-btn" onClick={unsure.onRetry} type="button">
                        Try again
                      </button>
                    </p>
                  )}
                  {layer.foot}
                  {!foot || all.length < 2 ? null : (
                    // Its place stays on the last page: the yes never moves to where this was just pressed.
                    <button
                      aria-label={next === undefined ? undefined : `Next page: ${next.title}`}
                      className="kt-btn fy-work-doc__next"
                      disabled={next === undefined}
                      onClick={next === undefined ? undefined : () => go(next.id)}
                      type="button"
                    >
                      {next === undefined ? (
                        'Last page'
                      ) : (
                        <>
                          Next page <ArrowRight aria-hidden="true" size={14} />
                        </>
                      )}
                    </button>
                  )}
                  {button}
                  {hosts ? <YesStartsLine machine={machine} store={store} task={task} /> : null}
                </div>
              )
        }
        before={place.before}
        beside={layer.beside}
        foot={foot}
        headRef={line}
        note={now.specOnOlder === undefined ? undefined : <OlderDesign design={now} />}
        onPage={place.open}
        first={first}
        over={layer.over}
        page={place.page}
        // Until the machine has said which version counts, no page is read: what was read of an older one would take the place of what was read since.
        {...(known ? { onEnd } : {})}
        onShown={setLooked}
        pageHref={href}
        pictures={pictures}
        pages={all}
        state={design.state === 'approved' ? 'approved' : design.state === 'waits' ? 'waits' : 'draft'}
        stateText={mine || design.state !== 'waits' ? designWords(design) : undefined}
        task={task.id}
        terms={task.terms}
        title={title}
        tools={layer.tools}
        version={version}
      >
        {changes === null || open === undefined ? null : (
          <ChangesSince
            by="ferret"
            compare={diffBlocks}
            id={`${task.id}-${open}`}
            reads={changes}
            subject={`design:${task.id}:${open}`}
            version={String(version)}
          />
        )}
      </WorkDocument>
      {other === null ? null : (
        <p className="fy-item-work__newer" data-newer={other} role="status">
          {otherWords(other, version, now.version)} {failed === null ? null : `It could not be read: ${failed} `}
          <button className="kt-btn" onClick={() => openOther(other)} type="button">
            Read version {other}
          </button>
        </p>
      )}
    </div>
  );
}
