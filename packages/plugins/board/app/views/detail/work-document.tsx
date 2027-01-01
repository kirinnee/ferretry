/**
 * ONE DOCUMENT OF THE WORK, DRAWN WHOLE: a spec, plans, what discovery found, a result. It is the one view for all of them, on a task's page
 * and inside an item of the Agenda, so a document looks and reads the same wherever it stands.
 *
 * It decides nothing and reads nothing: the text, the version and where it stands come from outside, and so do its buttons (`actions`: beside
 * the version where the view is wide, at the foot where it is narrow). A document of one page is just its text. One of several gets the list of
 * its pages (`page-list.tsx`), a column at the left where the text keeps its full width next to it; where it does not, a row that stays in sight with a menu button,
 * the page's name and "4 of 9", and the list as a panel from the left. Previous and Next stand at the end of each page. Wide and narrow are the
 * VIEW's own width, never the screen's. The root says which task, page and version is drawn (`data-doc-*`), so words taken from it can say
 * where they stand.
 *
 * WHERE THE READER STANDS. A page opened from the list, by Next or by a link begins at its top or at the heading asked for; the way back
 * (`before`) leads to the place that was left. Where the address carries the page, the shell puts the scroll back itself. Only the open page
 * is drawn: a page that arrives behind it changes nothing on screen.
 */
import {
  type HeadingRequest,
  type ProseTerm,
  ReferenceSurfaceProvider,
  useHeadingLanding,
  useReferenceSurface,
  WorkProse,
} from '@ferretry/app';
import { Dialog, scrollerOf } from '@ferretry/app/ui';
import { plainWords } from '@ferretry/std';
import { ArrowLeft, ArrowRight, Menu } from 'lucide-react';
import {
  type ReactNode,
  type Ref,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { formatTaskRef, letterForLetter } from '../../../contract/index.ts';
import type { DocPlace } from '../../hooks/use-doc-place.ts';
import { useEndSeen } from '../../hooks/use-end-seen.ts';
import { useFootOver } from '../../hooks/use-foot-over.ts';
import { knownLink, pageOfLink, readingOrder } from '../../lib/doc-pages.ts';
import type { PagePictures } from '../../hooks/use-page-pictures.ts';
import { Prose } from './board-detail-sections.tsx';
import { PageBody } from './page-body.tsx';
import { ChangedLines } from './changed-lines.tsx';
import { PageList } from './page-list.tsx';
import { WholeText } from '../whole-text.tsx';
import { RunningTitle } from './running-title.tsx';

export interface WorkDocumentPage {
  readonly id: string;
  readonly title: string;
  /** Pages with the same group stand together under its name in the list. */
  readonly group?: string;
  /** Stands beside the document's own pages (what was found, before a design): it is in the list, and "4 of 9" does not count it. */
  readonly aside?: boolean;
  /** Said beside the page's name in the list. */
  readonly mark?: 'new' | 'changed';
  /** The page's text; absent while it is still being read. */
  readonly markdown?: string;
  /**
   * The text is one a person says yes to: it is drawn whole, letter for letter (`letterForLetter`), and the only thing that stays live in it is a
   * link to another of these pages (`knownLink`).
   */
  readonly approved?: boolean;
  /** The text the reader read last, when it was another one: a line stands beside each part that changed. */
  readonly was?: string;
  /** Drawn in place of the plain text, by a host that marks something in it (what changed since the last version read). */
  readonly body?: ReactNode;
}

/** What stands on the screen of one version, and whether it is all of that page. */
export interface PageShown {
  readonly page: string;
  readonly version: number | null;
  readonly whole: boolean;
  /** Pictures of this page that could not be read, by their paths. */
  readonly missing?: readonly string[];
  /** Pictures of this page that were read and cannot be drawn, by their paths. */
  readonly broken?: readonly string[];
}

export interface WorkDocumentProps {
  readonly task: string;
  /** `null` for a document that has no versions (a result). */
  readonly version: number | null;
  /** Where its yes stands; `null` when it needs none or nothing is said about it. */
  readonly state: 'draft' | 'waits' | 'approved' | null;
  /** The words after the version ("waiting for your yes"); absent: the version and the task alone. */
  readonly stateText?: string | undefined;
  /**
   * The document's own title, on the line of the version ("version 3, Water the garden"); `stateText` then stands under them.
   * `null`: the host has the title above it already. Absent: the version names the task ("version 3 of &C12: waiting for your yes").
   */
  readonly title?: string | null;
  readonly pages: readonly WorkDocumentPage[];
  /** The page on show; absent: the first. */
  readonly page?: string;
  /** The page it opens on, and that Back ends at; not said: the first in the list. */
  readonly first?: string;
  readonly onPage?: (id: string) => void;
  /** The way back to the page before, for a host whose address does not remember it (`useDocPlace`). */
  readonly before?: DocPlace['before'];
  /** The address of a page. Given, a link written in one page to another (`rain.md#why`) opens that page here; absent, it is its words. */
  readonly pageHref?: (id: string) => string;
  /** The pages of a design show drawings and pictures (`page-body.tsx`): the pictures of this version. Absent: such lines stay text. */
  readonly pictures?: PagePictures;
  /** Told when the end of a page's text was on the screen. */
  readonly onEnd?: (page: string) => void;
  /** Told whether every sign of the open page stands there: `false` while it is read or drawn. A yes waits for it. */
  readonly onShown?: (shown: PageShown) => void;
  readonly terms?: readonly ProseTerm[];
  /** The host's own buttons. A function is given the way to a page, and the page that follows the open one. */
  readonly actions?: ReactNode | ((open: (page: string) => void, next: WorkDocumentPage | undefined) => ReactNode);
  /** Where the view is narrow, the host's buttons stay in sight at the foot while the page is read. */
  readonly foot?: boolean;
  /** They stay in sight where the view is wide too: the host has no other place where its reader would find them. */
  readonly footAlways?: boolean;
  /** Drawn at the head of the open page. */
  readonly tools?: ReactNode;
  /** Drawn in the box of the page's text, placed by itself (numbers at the words). */
  readonly over?: ((text: RefObject<HTMLElement | null>) => ReactNode) | undefined;
  /** Drawn at the right of the page where the view is wide, not at all where it is narrow. */
  readonly beside?: ReactNode;
  /** The version line, for a host that moves the focus to it. */
  readonly headRef?: Ref<HTMLParagraphElement>;
  /** Drawn between the head and the text. */
  readonly note?: ReactNode;
  /** Drawn after the text. */
  readonly children?: ReactNode;
}

const TONE = { draft: undefined, waits: 'accent', approved: 'ok' } as const;

/** Room left above what a page is opened at. */
const AIR = 12;

type PicturesLost = Required<Pick<PageShown, 'missing' | 'broken'>>;
/** Where to stand once a page is on show: at its top, at a heading, or where the reader left it. */
interface Landing {
  readonly page: string;
  readonly heading?: HeadingRequest | undefined;
  readonly top?: number | undefined;
}

export function WorkDocument({
  task,
  version,
  state,
  stateText,
  title,
  pages,
  page,
  onPage,
  before,
  pageHref,
  pictures,
  onEnd,
  onShown,
  terms,
  actions,
  foot = false,
  footAlways = false,
  tools,
  over,
  beside,
  headRef,
  note,
  first,
  children,
}: WorkDocumentProps): ReactNode {
  const start = pages.find(each => each.id === first) ?? pages[0];
  const shown = pages.find(each => each.id === page) ?? start;
  const ordered = useMemo(() => readingOrder(pages), [pages]);
  const at = ordered.findIndex(each => each.id === shown?.id);
  const counted = ordered.filter(each => each.aside !== true);
  const several = pages.length > 1;
  const [listed, setListed] = useState(false);
  const [landing, setLanding] = useState<Landing | null>(null);
  const bar = useRef<HTMLDivElement>(null);
  const text = useRef<HTMLDivElement>(null);
  /** Where each page of this document was left. */
  const places = useRef(new Map<string, number>());
  const open = shown?.id;
  const go = (id: string, heading?: HeadingRequest): void => {
    const top = scrollerOf(text.current)?.scrollTop;
    if (open !== undefined && top !== undefined) places.current.set(open, top);
    setListed(false);
    setLanding({ page: id, heading });
    if (id !== open) onPage?.(id);
  };
  const goBack = (): void => {
    const id = before?.page ?? start?.id;
    if (id === undefined) return;
    setLanding({ page: id, top: places.current.get(id) ?? 0 });
    before?.back();
  };
  /** Puts `target` under what stays in sight: the head of the page around it, if it has one, and this document's own row. */
  const bring = useCallback((target: Element, onlyUp: boolean): void => {
    const scroller = scrollerOf(target);
    if (scroller === null) return;
    const head = Number.parseFloat(getComputedStyle(scroller).getPropertyValue('--fy-head-over')) || 0;
    const room = head + (bar.current?.offsetHeight ?? 0) + AIR;
    const by = target.getBoundingClientRect().top - scroller.getBoundingClientRect().top - room;
    if (by < 0 || !onlyUp) scroller.scrollTop += by;
  }, []);
  useLayoutEffect(() => {
    if (landing === null || landing.page !== open || landing.heading !== undefined || text.current === null) return;
    const scroller = scrollerOf(text.current);
    // A top already in sight stays where it is: opening a page never pushes the page down.
    if (landing.top === undefined) bring(text.current, true);
    else if (scroller !== null) scroller.scrollTop = landing.top;
    // The link that was pressed is gone with its page: the reader goes on from the new one, never from the top of the app.
    if (document.activeElement === document.body) text.current.focus({ preventScroll: true });
    setLanding(null);
  }, [landing, open, bring]);
  useHeadingLanding({
    paneRef: text,
    request: landing?.page === open ? landing?.heading : undefined,
    ready: shown?.markdown !== undefined,
    onSettled: () => setLanding(null),
    scroll: (_pane, target) => bring(target, false),
  });
  /** What stays in sight is placed from INSIDE the padding of the box that scrolls: it is paid back, or the text would show above and below it. */
  const frame = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = frame.current;
    const scroller = scrollerOf(box);
    if (box === null || scroller === null) return;
    const { paddingTop, paddingBottom } = getComputedStyle(scroller);
    box.style.setProperty('--fy-doc-over', paddingTop === '' ? '0px' : paddingTop);
    box.style.setProperty('--fy-doc-under', paddingBottom === '' ? '0px' : paddingBottom);
  }, []);
  const end = useRef<HTMLSpanElement>(null);
  const buttons = useRef<HTMLDivElement>(null);
  useFootOver(buttons, actions !== undefined);
  const surface = useReferenceSurface();
  const opening = useRef(go);
  opening.current = go;
  // Moves with the names of the pages, never with their texts: a page that arrives behind the open one draws nothing of it anew.
  const names = pages.map(each => `${each.id} ${each.title}`).join('\n');
  // biome-ignore lint/correctness/useExhaustiveDependencies: `names` stands for `pages`
  const linked = useMemo(
    () =>
      pageHref === undefined
        ? surface
        : {
            ...surface,
            pageLink: (href: string) => {
              const target = pageOfLink(href, pages);
              const named = pages.find(each => each.id === target?.page);
              if (target === null || named === undefined) return null;
              return {
                title: named.title,
                href: pageHref(target.page),
                open: () =>
                  opening.current(target.page, target.heading === undefined ? undefined : { id: target.heading }),
              };
            },
          },
    [surface, names, pageHref],
  );
  /** What stays live: a link to one of these pages, by our own address on the page and as the text writes it (`knownLink` has read all of that one). */
  const live = useMemo(
    () => ({
      link: (address: string) => pageHref !== undefined && pages.some(each => pageHref(each.id) === address),
      written: (address: string) => pageHref !== undefined && knownLink(address, pages),
    }),
    [pages, pageHref],
  );
  // The one place where a page's text goes to the prose, so it is said once: a second pass would show its own signs.
  const written = useMemo(
    () =>
      shown?.markdown === undefined || shown.approved !== true
        ? shown?.markdown
        : letterForLetter(shown.markdown, { link: live.written, beside: true }),
    [shown?.markdown, shown?.approved, live],
  );
  const docKey = `task:${task}:${open ?? ''}:${String(version ?? 0)}`;
  // An approved text is looked at once it stands there. The answer belongs to one page of one version: after a step to another it is asked anew.
  const [stands, setStands] = useState<string | null>(null);
  const whole = written !== undefined && (shown?.approved !== true || stands === docKey);
  const [lost, setLost] = useState<{ readonly of: string; readonly pictures: PicturesLost } | null>(null);
  const pictureFaults = lost?.of === docKey ? lost.pictures : undefined;
  const tellShown = useRef(onShown);
  tellShown.current = onShown;
  useEffect(() => {
    if (open !== undefined) tellShown.current?.({ page: open, version, whole, ...pictureFaults });
  }, [open, version, whole, pictureFaults]);
  /** Drawn part by part (`page-body.tsx`): a page of a design, and a text letter for letter that stands alone (plans, what was found), whose sources never fold. */
  const inParts = shown?.approved === true && (pictures !== undefined || pageHref === undefined);
  const looked = (prose: ReactNode): ReactNode =>
    shown?.approved !== true || shown.markdown === undefined || written === undefined ? (
      prose
    ) : (
      <WholeText
        docKey={docKey}
        live={live}
        onShown={now => setStands(now ? docKey : null)}
        plain={shown.markdown}
        terms={terms}
        written={written}
      >
        {prose}
      </WholeText>
    );
  useEndSeen(
    end,
    // A page counts as read only when all of it stood there.
    whole ? docKey : undefined,
    onEnd === undefined || open === undefined ? undefined : () => onEnd(open),
    // Words under the foot are not in sight yet.
    foot ? buttons : undefined,
  );
  const step = (to: WorkDocumentPage | undefined, words: string, Arrow: typeof ArrowLeft): ReactNode =>
    to === undefined ? (
      <span />
    ) : (
      <button className="fy-work-doc__step" data-step={words} onClick={() => go(to.id)} type="button">
        <span className="fy-work-doc__step-word">
          <Arrow aria-hidden="true" size={14} /> {words}
        </span>
        <span className="fy-work-doc__step-name">{plainWords(to.title)}</span>
      </button>
    );
  return (
    <div
      className="fy-work-doc"
      data-comments={beside === undefined || beside === null ? undefined : ''}
      data-doc-page={shown?.id}
      data-doc-task={task}
      data-doc-version={version ?? undefined}
      data-foot={foot ? (footAlways ? 'always' : '') : undefined}
      data-pages={several ? '' : undefined}
      ref={frame}
    >
      <div className="fy-work-doc__grid">
        {version === null ? null : (
          <div className="fy-work-doc__head">
            <p className="fy-work-state" data-state={state ?? 'none'} ref={headRef} tabIndex={-1}>
              <span className="kt-badge" data-tone={state === null ? undefined : TONE[state]}>
                version {version}
              </span>
              {title === undefined
                ? ` of ${formatTaskRef({ id: task })}${stateText === undefined ? '' : `: ${stateText}`}`
                : stateText === undefined || title !== null
                  ? null
                  : ` ${stateText}`}
            </p>
            {typeof title === 'string' ? <RunningTitle title={plainWords(title)} /> : null}
            {typeof title !== 'string' || stateText === undefined ? null : (
              <p className="fy-work-state fy-work-doc__said">{stateText}</p>
            )}
          </div>
        )}
        {note === undefined || note === null ? null : <div className="fy-work-doc__note">{note}</div>}
        {several ? (
          <>
            <div className="fy-work-doc__bar" ref={bar}>
              <button
                aria-expanded={listed}
                aria-haspopup="dialog"
                aria-label="All pages"
                className="fy-work-doc__menu"
                onClick={() => setListed(true)}
                type="button"
              >
                <Menu aria-hidden="true" size={20} />
              </button>
              <span className="fy-work-doc__here">
                {plainWords(shown?.title ?? '')}
                {shown?.mark === undefined ? null : <span className="fy-work-doc__mark">{shown.mark}</span>}
              </span>
              {shown?.aside === true ? null : (
                <span className="fy-work-doc__count">
                  {counted.findIndex(each => each.id === open) + 1} of {counted.length}
                </span>
              )}
            </div>
            <nav aria-label="Pages" className="fy-work-doc__pages">
              <PageList onOpen={go} open={open} pages={pages} />
            </nav>
            <Dialog
              closeLabel="Close"
              onClose={() => setListed(false)}
              open={listed}
              title="Pages"
              variant="left"
              within={bar}
            >
              <PageList onOpen={go} open={open} pages={pages} />
            </Dialog>
          </>
        ) : null}
        <div className="fy-work-doc__main" data-beside={beside === undefined || beside === null ? undefined : ''}>
          {before === undefined && (tools === undefined || tools === null) ? null : (
            <div className="fy-work-doc__line">
              {before === undefined ? null : (
                <button className="fy-work-doc__back" onClick={goBack} type="button">
                  <ArrowLeft aria-hidden="true" size={14} /> Back to{' '}
                  {plainWords((pages.find(each => each.id === before.page) ?? start)?.title ?? '')}
                </button>
              )}
              {tools}
            </div>
          )}
          <div className="fy-work-doc__text" key={open} ref={text} tabIndex={several ? -1 : undefined}>
            {shown === undefined
              ? null
              : (shown.body ??
                (written === undefined ? (
                  <p className="fy-board-detail__quiet" role="status">
                    Reading {plainWords(shown.title)}…
                  </p>
                ) : pageHref === undefined && !inParts ? (
                  <Prose by="ferret" docKey={docKey} text={written} {...(terms === undefined ? {} : { terms })} />
                ) : (
                  // A page is a document of its own, not a message: read like a file (no limits of a chat message, its relative links kept).
                  <ReferenceSurfaceProvider surface={linked}>
                    <div className="fy-board-detail__prose">
                      {inParts && shown.markdown !== undefined ? (
                        <PageBody
                          docKey={docKey}
                          key={docKey}
                          live={live}
                          markdown={shown.markdown}
                          onStands={now => {
                            setStands(now.whole ? docKey : null);
                            setLost({ of: docKey, pictures: { missing: now.missing, broken: now.broken } });
                          }}
                          pictures={pictures}
                          terms={terms}
                          waits={state === 'waits' || pictures === undefined}
                        />
                      ) : (
                        looked(
                          <WorkProse
                            by="ferret"
                            className="fy-seg"
                            docKey={docKey}
                            fileKey={`page:${docKey}`}
                            text={written}
                            {...(terms === undefined ? {} : { terms })}
                          />,
                        )
                      )}
                    </div>
                  </ReferenceSurfaceProvider>
                )))}
            {onEnd === undefined ? null : <span aria-hidden="true" className="fy-work-doc__end" ref={end} />}
            {shown?.was === undefined || shown.markdown === undefined ? null : (
              <ChangedLines before={shown.was} end={end} now={shown.markdown} text={text} />
            )}
            {over?.(text)}
            {children}
          </div>
          {beside === undefined || beside === null ? null : <aside className="fy-work-doc__beside">{beside}</aside>}
          {several ? (
            <div className="fy-work-doc__steps">
              {step(ordered[at - 1], 'Previous', ArrowLeft)}
              {step(ordered[at + 1], 'Next', ArrowRight)}
            </div>
          ) : null}
        </div>
        {actions === undefined ? null : (
          <div className="fy-work-doc__actions" ref={buttons}>
            {typeof actions === 'function' ? actions(go, ordered[at + 1]) : actions}
          </div>
        )}
      </div>
    </div>
  );
}
