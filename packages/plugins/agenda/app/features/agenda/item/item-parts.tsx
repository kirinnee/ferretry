/**
 * THE PARTS OF THE NEW ITEM (plan 5). Given the read of an agenda that carries an item `page`, this draws what the page adds to the round, in two
 * places of the one column: {@link ItemAsk} is what he acts in ("What I need from you", a to-do's steps, a long form's sections with their fields), and
 * {@link ItemParts} is the row of tabs: "Now" (what the ferret says and the answers, which the page hands it), "To do", and what he looks up. A page that is
 * shown from elsewhere (a topic's, a task's document) has the mark of that thing in its tab and the way to it on its first line. It draws by `page.type`, never by the
 * round's action (a one-step to-do's action is got-it). A part named in `leftOut` draws nothing: no heading, no gap (`partShown` decides, here
 * and in every other place that draws an item).
 *
 * "What this is about", "Where we are" and the tasks are the round words' own (`AgendaRoundWords`); the answers of a choice, a got-it and a
 * form are the round view's own (`ask-need.tsx`, `ask-form.tsx`). A to-do ("Mark all as done") and a long form ("Send") are answered from
 * here, through `onAnswer`, and for those two types the round view draws no choices and no round form.
 *
 * An old agenda with no page of its own comes here only for the pages of its topic: they stand as tabs beside what the page hands in.
 */

import {
  groupMembers,
  groupOf,
  groupSpoken,
  groupTabLabel,
  groupTabs,
  pageToOpen,
  saysHeavy,
} from '@ferretry/core-asks/contract/v2';
import { Maximize2, Minimize2 } from 'lucide-react';
import {
  Fragment,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { pushFullEntry, standsOnFullEntry } from './full-entry.ts';
import {
  AGENDA_ITEM_WORK_SLOT,
  type AgendaItemWorkSlotProps,
  type SpecSeen,
  type TaskDocumentNamed,
} from '../../../../contract/slots.ts';
import type { PlanOnPage } from '../../../hooks/use-plan-ask.ts';
import type { AgendaRound, AgendaRoundReply } from '../../../lib/agenda-round.ts';
import { isPlanCopy, type PlanAsk } from '../../../lib/plan-ask.ts';
import {
  currentRound,
  documentTabs,
  type ItemTab,
  itemPageOf,
  partShown,
  type Tick,
  type WorkShown,
} from '../../../lib/item-page.ts';
import {
  Button,
  GroupArrow,
  PageGroupList,
  PageTabs,
  PanelSlot,
  ShownWhole,
  pagePanelId,
  pageTabId,
  TopicMark,
  useSlotHasUsablePanels,
  WorkProse,
} from '../../../shell.ts';
import { AskSection } from '../ask-section.tsx';
import { useMergeCardsHere } from '../merge-cards-here.tsx';
import { PlanPages } from '../plan-pages.tsx';
import { ItemSections } from './item-sections.tsx';
import { ItemTodo } from './item-todo.tsx';
import { AfterPart } from './now-part.tsx';
import { OpenTask, TaskMark } from './open-task.tsx';
import { useItemTicks } from './use-item-ticks.ts';
import './item-parts.css';

export interface ItemAskProps {
  /**
   * Which part this draws: the NEED card with its "Then" line (stands with the top cards), the ANSWERS (a to-do's steps, a long form's sections: under the last top card, in the whole
   * width), or both in one place (the default).
   */
  readonly part?: 'need' | 'answers' | 'both';
  readonly read: AgendaRound;
  /** The ask in words, as far as it is not said already (`saidOnce`); absent: the page's own. `null`: said already. */
  readonly need?: string | null | undefined;
  /** Said over everything he acts in: what he is asked about that cannot be shown here. */
  readonly notice?: ReactNode;
  /** "You answered", or who else did (see `answeredLead`): said before the answer of a closed long form. */
  readonly answeredLead?: string | undefined;
  /** "Then: …", what the answer brings, over a to-do's or a long form's own buttons (`afterLine`); every other type has it over its answers. */
  readonly after?: string | undefined;
  /** "Mark all as done" is pressed (`true`; `false` back: do not start) or came to nothing (`false`). */
  readonly onWorking?: ((on: boolean) => boolean) | undefined;
  /** The machine the page is drawn for (the work slot is looked up on it, and a long form's picks are kept under it). */
  readonly daemon: string;
  /** Where this device keeps a long form's picks (the page's own owner object, as `AskForm`'s). */
  readonly owner: object;
  /** The round cannot be acted on now (read afresh, answered, or an answer is on its way). It also stops ticks. */
  /** The ticks and the fields are off (an answer is on its way, or the round is not open). */
  readonly disabled: boolean;
  /** The buttons that answer are off: also while the topic is read again, which must not close his keyboard by locking the fields. Default: `disabled`. */
  readonly sendDisabled?: boolean | undefined;
  /** The key whose answer is in flight (`form`, `got-it`), or null. */
  readonly pressed: string | null;
  readonly onAnswer: (round: AgendaRound, reply: AgendaRoundReply) => void;
  /** Sends one tick (`tickItem`); rejects with the machine's sentence when it is refused. */
  readonly onTick: (tick: Tick) => Promise<void>;
  /** The round is read again (after a refused tick, or when a step's words changed under one). */
  readonly onRefresh?: (() => void) | undefined;
  /** The arrow of the message box sends the fields and the ticks (`typed`: with what stands in the box); absent: they need a button here. */
  readonly byArrow?: { readonly typed: boolean } | undefined;
  /** Told what stands in the fields or the ticks, at first and on every change. */
  readonly onReply?: ((reply: AgendaRoundReply | undefined) => void) | undefined;
}

export interface ItemPartsProps {
  readonly read: AgendaRound;
  readonly daemon: string;
  /** The first tab, "Now": what the ferret says, the question last with its answers. Absent: the row holds the pages alone. */
  readonly children?: ReactNode;
  /** The first line of "Now". It makes no "Now" by itself, and may come and go: what is typed under it stays. */
  readonly overNow?: ReactNode;
  /** The steps of a to-do: the tab "To do", right after the first. */
  readonly todo?: ReactNode;
  /** Whose item it is: where a task's document leads to its task. */
  readonly ferret?: string | undefined;
  /** A tab the page asks for (a press on "2 of 5 done"): opened once for each `turn`. */
  readonly go?:
    | {
        readonly tab: string;
        readonly turn: number;
        /** It was asked for from below the tabs: their row comes to the top, else a phone would show nothing of it. */
        readonly atTop?: boolean;
      }
    | undefined;
  /** Told which tab stands open, at first and on every change. */
  readonly onOpen?: ((tab: string) => void) | undefined;
  /** One page of the topic, drawn whole (`TopicTabBody`). */
  readonly renderTopicTab: (topicTab: string) => ReactNode;
  /** The title of a topic page, for the tab; absent: the page's id. */
  readonly topicTabTitle?: ((topicTab: string) => string | undefined) | undefined;
  /** Every page of the topic the item is on, by id: the ones the item names no tab for stand after its own tabs, by themselves. */
  readonly topicPages?: readonly string[] | undefined;
  /** The one task the item is about (`taskOfItem`): every document it has stands as a tab, by itself. */
  readonly task?: string | undefined;
  /** Said over a spec or a design that waits for the yes and is only read here: which item asks for it. */
  readonly renderAsked?: ((plan: PlanAsk, asks: string | undefined) => ReactNode) | undefined;
  /** What the tab of a task's document is called where the item knows its name; absent, or without an answer: "Spec of F12". */
  readonly workName?: ((tab: Extract<ItemTab, { kind: 'work' }>) => string | undefined) | undefined;
  /** What stands under a spec or a design that is shown here: the button of the act on it (`item-acts.tsx`). */
  readonly renderAct?:
    | ((tab: { readonly work: string; readonly task: string }, seen: SpecSeen | null) => ReactNode)
    | undefined;
  /** A Request the item shows in a tab of its own (`item-requests.tsx`), and what that tab is called. Absent: the one Request stands under "Now". */
  readonly renderRequest?: ((request: string) => ReactNode) | undefined;
  readonly requestName?: ((request: string) => string) | undefined;
  /** How many lines of "To do" still wait: its tab says so. */
  readonly todoLeft?: number | undefined;
  /** The item is the yes to a plan: the tab of that plan stands open, drawn by the Board where it can show the very version asked about. */
  readonly plan?: PlanOnPage | undefined;
  /** The topic is being read for the first time: the row's height is kept free, so its tabs move no answer under a thumb. */
  readonly topicComing?: boolean | undefined;
}

/** The tabs every item may have. A colon cannot be in a tab id, so they never take the name of one the ferret wrote. */
export const NOW_TAB = 'item:now';
export const TODO_TAB = 'item:todo';

/** A topic's page the item itself does not name: a colon cannot be in a tab id, so it never takes one of the item's. */
const fromTopic = (page: string): ItemTab => ({ kind: 'topic', id: `topic:${page}`, topicTab: page });

const WORK_NAMES: Readonly<Record<WorkShown, string>> = {
  'from-discovery': 'From discovery',
  discovery: 'Discovery',
  design: 'Design',
  spec: 'Spec',
  plans: 'Plans',
  result: 'Result',
  cards: 'Cards',
};
const workTitle = (tab: Extract<ItemTab, { kind: 'work' }>): string =>
  tab.name ?? `${WORK_NAMES[tab.work]} of ${tab.task}`;

const titleOf = (tab: ItemTab, topicTabTitle: ItemPartsProps['topicTabTitle']): string =>
  tab.kind === 'own'
    ? tab.title
    : tab.kind === 'request'
      ? 'Request'
      : tab.kind === 'work'
        ? workTitle(tab)
        : tab.kind === 'unknown'
          ? (tab.title ?? 'More')
          : (topicTabTitle?.(tab.topicTab) ?? tab.topicTab);

/** The tab of a document whose item holds no copy of it. */
const DOCUMENT = {
  spec: { kind: 'own', id: 'plan', title: 'Spec', body: '' },
  design: { kind: 'own', id: 'design', title: 'Design', body: '' },
} satisfies Record<PlanOnPage['plan']['kind'], ItemTab>;

/** The tab of a task that holds what a tab of an item shows, by the same name; its cards have none, so the task opens as it does by itself. */
const taskTab = (work: WorkShown): string | undefined => (work === 'cards' ? undefined : work);

/** The document the yes is for, drawn by the Board. It draws no button and no word about the yes: the item's own buttons are the approval. */
function PlanTab({
  read,
  daemon,
  plan,
}: {
  readonly read: AgendaRound;
  readonly daemon: string;
  readonly plan: PlanOnPage;
}) {
  return (
    <PanelSlot
      daemon={daemon}
      key={`${read.id}:${plan.plan.task}:${plan.plan.kind}`}
      props={
        {
          item: read.id,
          task: plan.plan.task,
          kind: plan.plan.kind,
          stamp: read.etag,
          approve: 'host',
          answers: true,
          onSpec: plan.onSeen,
        } satisfies AgendaItemWorkSlotProps
      }
      slot={AGENDA_ITEM_WORK_SLOT}
      subject={read.id}
    />
  );
}

/** Asks the Board, drawing nothing, which documents the task has; told again whenever that moves. */
function DocumentsOf({
  read,
  daemon,
  task,
  onDocuments,
}: {
  readonly read: AgendaRound;
  readonly daemon: string;
  readonly task: string;
  readonly onDocuments: (task: string, documents: readonly TaskDocumentNamed[] | null) => void;
}) {
  const tell = useCallback(
    (documents: readonly TaskDocumentNamed[] | null) => onDocuments(task, documents),
    [task, onDocuments],
  );
  return (
    <div data-item-documents={task} hidden key={task}>
      <PanelSlot
        daemon={daemon}
        props={
          {
            item: read.id,
            task,
            kind: 'documents',
            stamp: read.etag,
            onDocuments: tell,
          } satisfies AgendaItemWorkSlotProps
        }
        slot={AGENDA_ITEM_WORK_SLOT}
        subject={read.id}
      />
    </div>
  );
}

function WorkTab({
  read,
  daemon,
  tab,
  bar,
  renderAsked,
  renderAct,
}: {
  readonly read: AgendaRound;
  readonly daemon: string;
  readonly tab: Extract<ItemTab, { kind: 'work' }>;
  /** Stands right over the document, in the row of its version. */
  readonly bar: ReactNode;
  readonly renderAsked: ItemPartsProps['renderAsked'];
  readonly renderAct: ItemPartsProps['renderAct'];
}) {
  const usable = useSlotHasUsablePanels(daemon, AGENDA_ITEM_WORK_SLOT);
  const [seen, setSeen] = useState<SpecSeen | null>(null);
  const { work } = tab;
  if (!usable)
    return (
      <>
        {bar}
        <WorkProse docKey={`agenda:${read.id}:work:${tab.id}`} text={`See the ${tab.work} of &${tab.task}`} />
      </>
    );
  // The slot keeps a panel by its place, not by its props: a key of item, tab, task and kind makes the next tab a new panel.
  return (
    <Fragment key={`${read.id}:${tab.id}:${tab.task}:${tab.work}`}>
      {(work === 'spec' || work === 'design') && seen?.canApprove === true
        ? renderAsked?.({ kind: work, task: tab.task, version: seen.version }, seen.asks)
        : null}
      {bar}
      <PanelSlot
        daemon={daemon}
        props={
          {
            item: read.id,
            task: tab.task,
            kind: work,
            stamp: read.etag,
            // Read here, never approved: the yes has one place, the item that asks for it.
            ...(work === 'spec' || work === 'design' ? { approve: 'host', onSpec: setSeen } : {}),
          } satisfies AgendaItemWorkSlotProps
        }
        slot={AGENDA_ITEM_WORK_SLOT}
        subject={read.id}
      />
      {renderAct?.(tab, seen)}
    </Fragment>
  );
}

export function ItemAsk({
  part = 'both',
  read,
  need: said,
  notice,
  answeredLead,
  after,
  daemon,
  owner,
  disabled,
  sendDisabled,
  pressed,
  onAnswer,
  onTick,
  onRefresh,
  onWorking,
  byArrow,
  onReply,
}: ItemAskProps) {
  const page = itemPageOf(read);
  const open = read.state === 'open' && read.answering !== true;
  const canTick = open && !disabled;
  // Called whether or not there is a page (a hook is never skipped); a page-less read has no steps to tick.
  const ticks = useItemTicks({
    page: page ?? {
      type: 'got-it',
      overview: [],
      written: false,
      now: '',
      told: '',
      leftOut: new Set(),
      tabs: [],
      steps: [],
      sections: [],
      ticksRound: undefined,
      done: new Set(),
    },
    round: page?.ticksRound ?? currentRound(read),
    canTick,
    onTick,
    stamp: read,
    onRefresh,
  });
  if (page === undefined) return null;
  const need = said === undefined ? page.need : said;
  // Answered in its parts: what follows stands under them, but a warning (it deletes, costs money, goes public) before the first of them.
  const warns = after !== undefined && saysHeavy([after]);
  const follows =
    part === 'need' || after === undefined || (page.type !== 'todo' && page.type !== 'long-form') ? null : (
      <AfterPart heavy={warns} words={after} />
    );
  return (
    <div className="fy-item" data-item-type={page.type}>
      {part === 'answers' ? null : notice}
      {part === 'answers' || need === undefined || need === null ? null : (
        <AskSection
          docKey={`agenda:${read.id}:need`}
          label={open ? 'What I need from you' : 'What I needed from you'}
          ownName={!open}
          part="need"
          text={need}
        />
      )}
      {warns ? follows : null}
      {part !== 'need' && page.type === 'todo' ? (
        <ItemTodo
          canTick={canTick}
          disabled={sendDisabled ?? disabled}
          onWorking={onWorking}
          open={open}
          onAnswer={onAnswer}
          page={page}
          pressed={pressed}
          read={read}
          ticks={ticks}
          byArrow={byArrow}
          onReply={onReply}
        />
      ) : null}
      {part !== 'need' && page.type === 'long-form' ? (
        <ItemSections
          answeredLead={answeredLead}
          daemon={daemon}
          disabled={disabled}
          sendDisabled={sendDisabled}
          onAnswer={onAnswer}
          owner={owner}
          page={page}
          pressed={pressed}
          read={read}
          byArrow={byArrow !== undefined}
          onReply={onReply}
        />
      ) : null}
      {warns ? null : follows}
    </div>
  );
}

/**
 * Full screen for a document: on or off, with the three ways back (the bar's button, Esc, the phone's back). Going in pushes one MARKED history entry
 * (`full-entry.ts`; the address does not change), so the phone's back goes out of full screen and not out of the item; the button and Esc go back by it,
 * so Forward and the stack stay as they were. A tab that is no document ends it. The place in the text is kept both ways: the head, cards and tabs that
 * go away above it must not move the line that was on top.
 */
function useFullScreen(
  readable: boolean,
  panel: RefObject<HTMLDivElement | null>,
): { readonly on: boolean; readonly toggle: () => void } {
  const [on, setOn] = useState(false);
  const pushed = useRef(false);
  // The LINE that stands on top of the text (the first block still in sight under the bar) and how far below the sheet's top it stands.
  const kept = useRef<{ readonly scroller: HTMLElement; readonly line: Element; readonly at: number } | null>(null);
  // The same, kept for a moment longer: the router answers the popstate of a way back a little later and may move the sheet once more.
  const lastKept = useRef<{ readonly scroller: HTMLElement; readonly line: Element; readonly at: number } | null>(null);
  // Gone in at the BEGINNING of the text: where its first line stood before. In full screen nothing is above it, so it slides up under the bar; who reads
  // nothing on gets that place back, with the head and the row of tabs in sight, and not the line at the height it had under the bar.
  const wentIn = useRef<{ readonly scroller: HTMLElement; readonly line: Element; readonly at: number } | null>(null);
  const holdLine = useCallback((): void => {
    const was = lastKept.current;
    if (was === null || !was.line.isConnected) return;
    const now = was.line.getBoundingClientRect().top - was.scroller.getBoundingClientRect().top;
    if (Math.abs(now - was.at) > 1) was.scroller.scrollTop += now - was.at;
  }, []);
  const flip = useCallback(
    (next: boolean): void => {
      const box = panel.current;
      const scroller = box === null ? null : box.closest<HTMLElement>('.fy-ask-sheet');
      kept.current = null;
      if (box !== null && scroller !== null) {
        const top = scroller.getBoundingClientRect().top;
        const line = [...box.querySelectorAll('h1, h2, h3, h4, h5, h6, p, li, pre, blockquote, table, img')].find(
          each => each.getBoundingClientRect().bottom > top + 48,
        );
        if (line !== undefined) kept.current = { scroller, line, at: line.getBoundingClientRect().top - top };
      }
      const start = wentIn.current;
      wentIn.current = next ? kept.current : null;
      if (!next && start !== null && start.line.isConnected && start.scroller.scrollTop <= 1) kept.current = start;
      lastKept.current = kept.current;
      // What stood above the text may still arrive in size for a moment (the cards fill in after the switch): the line is held at every change of size
      // until the person touches the sheet, or for 700 ms.
      if (scroller !== null && typeof ResizeObserver !== 'undefined') {
        const parts = scroller.querySelector('.fy-ask-parts') ?? scroller;
        const watch = new ResizeObserver(holdLine);
        watch.observe(parts);
        const stop = (): void => {
          watch.disconnect();
          scroller.removeEventListener('wheel', stop);
          scroller.removeEventListener('touchstart', stop);
        };
        scroller.addEventListener('wheel', stop, { once: true, passive: true });
        scroller.addEventListener('touchstart', stop, { once: true, passive: true });
        window.setTimeout(stop, 700);
      }
      setOn(next);
    },
    [panel, holdLine],
  );
  // The page marks itself while full screen is on (no :has() on a parent: that makes the browser style the whole page again for every row that comes or
  // goes); this stands BEFORE the effect that measures the line, so the measure sees what the mark hides.
  useLayoutEffect(() => {
    const parts = panel.current?.closest('.fy-ask-parts');
    parts?.toggleAttribute('data-full-inside', on);
    return () => parts?.removeAttribute('data-full-inside');
  }, [on, panel]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs after every switch; `on` is the switch itself
  useLayoutEffect(() => {
    const was = kept.current;
    kept.current = null;
    if (was === null || !was.line.isConnected) return;
    // What went away (or came back) above the text moved it: scroll by the difference, so the same line stands where it stood. (Chrome's own scroll
    // anchoring may have done part of it already; the difference is measured after it.)
    const now = was.line.getBoundingClientRect().top - was.scroller.getBoundingClientRect().top;
    was.scroller.scrollTop += now - was.at;
    // Not at the beginning of the text: the line that is read is what counts on the way out.
    if (was.scroller.scrollTop > 1) wentIn.current = null;
  }, [on]);
  const leave = useCallback((): void => {
    flip(false);
    if (pushed.current) {
      pushed.current = false;
      // The line is held again once the router has answered the step back (idempotent: it moves the sheet only by what is still off).
      window.addEventListener(
        'popstate',
        () => {
          requestAnimationFrame(() => requestAnimationFrame(holdLine));
          window.setTimeout(holdLine, 150);
        },
        { once: true },
      );
      window.history.back();
    }
  }, [flip, holdLine]);
  useEffect(() => {
    if (!on) return undefined;
    const onKey = (event: KeyboardEvent): void => {
      // The keyboard's own: a word being composed, or a Escape that leaves a typing mode, is not ours.
      if (event.key !== 'Escape' || event.isComposing) return;
      // A menu, a window or a suggestion list that is open takes the Escape first, unless it is one that HOLDS the item (the sheet of an item over a page is a
      // modal window itself).
      const item = panel.current?.closest('.fy-item') ?? null;
      const above = [...document.querySelectorAll('[role="menu"], [role="listbox"], [aria-modal="true"]')];
      if (above.some(each => item === null || !each.contains(item))) return;
      // First of all (capture): the one layer that is open is full screen, so the sheet under it and the message box stay as they are.
      event.preventDefault();
      event.stopPropagation();
      leave();
    };
    const onPop = (): void => {
      // Our step still stands: another layer's own step was taken (a list of pages that adds an entry where the browser has no close watcher).
      if (standsOnFullEntry()) return;
      // Our own way back (the button, Esc) took its step already and is done; only the phone's back ends it here.
      if (!pushed.current) return;
      pushed.current = false;
      flip(false);
      requestAnimationFrame(() => requestAnimationFrame(holdLine));
      window.setTimeout(holdLine, 150);
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('popstate', onPop);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('popstate', onPop);
    };
  }, [on, leave, flip, holdLine, panel]);
  // The page ends with our step still standing (an answer in Answer quickly, a link): take it back, but only while it is the one the page stands on.
  useEffect(
    () => () => {
      if (pushed.current && standsOnFullEntry()) window.history.back();
    },
    [],
  );
  // The tab changed to something that is no document: full screen has nothing to show.
  useEffect(() => {
    if (on && !readable) leave();
  }, [on, readable, leave]);
  const toggle = useCallback((): void => {
    if (on) {
      leave();
      return;
    }
    // After a reload in full screen our marked step still stands: pressing the button again must not push a second one.
    if (!standsOnFullEntry()) pushFullEntry();
    pushed.current = true;
    flip(true);
  }, [on, leave, flip]);
  return { on, toggle };
}

/**
 * The tabs of an item: Now, To do, its own tabs, the pages of its topic. Now stands open first, but the document a yes is for
 * comes before it: that item opens on what is approved. Now and To do stay mounted behind another tab, so nothing half filled is lost.
 */
export function ItemParts({
  read,
  daemon,
  children,
  overNow,
  todo,
  ferret,
  go,
  onOpen,
  renderTopicTab,
  topicTabTitle,
  topicPages = [],
  topicComing = false,
  task,
  renderAsked,
  renderAct,
  workName,
  renderRequest,
  requestName,
  todoLeft = 0,
  plan,
}: ItemPartsProps) {
  const page = itemPageOf(read);
  const base = useId();
  const cards = useMergeCardsHere();
  /** The tab a press opened, in this very item: the next one opens where it begins. */
  const [opened, setOpened] = useState<{
    readonly item: string;
    readonly id: string;
    /** The document it shows: its ferret may write the item again under the reader and give that tab another name. */
    readonly shows?: { readonly work: string; readonly task: string } | undefined;
  }>({ item: read.id, id: '' });
  const shown = opened.item === read.id ? opened.id : '';
  const setShown = (id: string): void => {
    const tab = tabs.find(each => each.id === id);
    setOpened({ item: read.id, id, shows: tab?.kind === 'work' ? { work: tab.work, task: tab.task } : undefined });
  };
  /** The group whose small list of pages is open, and the page last read in each group. */
  const [listed, setListed] = useState<string | undefined>();
  const [lastRead, setLastRead] = useState<Record<string, string>>({});
  /** The pages of a plan's own copy that stood here whole, by item and tab: the next item's plan has pages of the same names. */
  const [readPages, setReadPages] = useState<ReadonlySet<string>>(new Set());
  const pageKey = (id: string): string => `${read.id}:${id}`;
  const boardHere = useSlotHasUsablePanels(daemon, AGENDA_ITEM_WORK_SLOT);
  const [had, setHad] = useState<{ readonly task: string; readonly documents: readonly TaskDocumentNamed[] }>();
  const onDocuments = useCallback(
    (of: string, documents: readonly TaskDocumentNamed[] | null) => setHad({ task: of, documents: documents ?? [] }),
    [],
  );
  const documents = boardHere && task !== undefined && had?.task === task ? had.documents : [];
  const written =
    page !== undefined && partShown(page, 'tabs')
      ? page.tabs.filter(each => each.kind !== 'request' || renderRequest !== undefined)
      : [];
  // The Board's view shows the whole document in one tab, so only the first page of the item's own copy keeps its place in the row.
  const copies = plan === undefined ? [] : written.filter(isPlanCopy);
  const byPanel =
    plan?.shown.by === 'panel'
      ? { ...DOCUMENT[plan.plan.kind], ...(copies[0] === undefined ? {} : { id: copies[0].id }) }
      : undefined;
  const asked = byPanel === undefined ? copies : [byPanel];
  // The item's list of a design's pages is for the plain version: where the design itself stands, its own list says the same.
  const pageList = (each: ItemTab): boolean =>
    byPanel !== undefined && plan?.plan.kind === 'design' && each.kind === 'own' && each.id === 'pages';
  const others = written.filter(each => !copies.includes(each) && !pageList(each));
  // A tab that stands is never moved by one that is heard of later, for a finger may be on its way to it: the document the yes is for comes first, then
  // what the item itself holds, its topic's pages, and the documents of its task at the end. Those wait for the topic's pages, which stand before them.
  const ofTask =
    task === undefined || topicComing
      ? []
      : documentTabs(task, documents, others).filter(each => each.work !== plan?.plan.kind);
  const named = new Set(others.flatMap(each => (each.kind === 'topic' ? [each.topicTab] : [])));
  const tabs = [...asked, ...others, ...topicPages.filter(each => !named.has(each)).map(fromTopic), ...ofTask];
  const has = (node: ReactNode): boolean => node !== undefined && node !== null && node !== false;
  const now = (
    <>
      {overNow}
      {children}
    </>
  );
  /** The parts the page hands in, which stay mounted and stand before the pages. */
  const parts = [
    { id: NOW_TAB, title: 'Now', node: has(children) ? now : null },
    { id: TODO_TAB, title: todoLeft === 0 ? 'To do' : `To do ${String(todoLeft)}`, node: todo },
  ].filter(each => has(each.node));
  // What stood open first stays open: a document that is heard of a moment later takes nobody off the page they read.
  const [first, setFirst] = useState<{ readonly item: string; readonly id: string }>();
  const opening =
    parts[0]?.id ??
    asked[0]?.id ??
    tabs.find(each => first?.item === read.id && each.id === first.id)?.id ??
    tabs[0]?.id;
  useEffect(() => {
    if (opening !== undefined) setFirst(held => (held?.item === read.id ? held : { item: read.id, id: opening }));
  }, [read.id, opening]);
  const renamed = (): string | undefined =>
    opened.item !== read.id || opened.shows === undefined
      ? undefined
      : tabs.find(each => each.kind === 'work' && each.work === opened.shows?.work && each.task === opened.shows.task)
          ?.id;
  const selected = [...tabs, ...parts].some(each => each.id === shown) ? shown : (renamed() ?? opening ?? '');
  const tab = tabs.find(each => each.id === selected);
  const turn = go?.turn;
  // biome-ignore lint/correctness/useExhaustiveDependencies: asked for once a turn, whatever else is drawn anew
  useEffect(() => {
    if (go !== undefined) setShown(go.tab);
  }, [turn]);
  useEffect(() => onOpen?.(selected), [selected, onOpen]);
  // A document that waits for a yes opens at its TOP: the cards over the tabs scroll away, so on a phone too the text begins right under the head, with
  // what to look at first. All tabs share one box that scrolls, and it would keep the place of the tab before. A mere re-read of the item is no opening.
  const panel = useRef<HTMLDivElement>(null);
  const asksYes = plan !== undefined && read.state === 'open' && asked.some(each => each.id === selected);
  const beginsAt = asksYes
    ? `${read.id}:${selected}:${plan.plan.version}`
    : go?.atTop === true && go.tab === selected
      ? `${read.id}:${selected}:go:${String(turn)}`
      : undefined;
  useLayoutEffect(() => {
    const page = panel.current;
    const sheet = beginsAt === undefined ? null : page?.closest<HTMLElement>('.fy-ask-sheet');
    if (page === null || sheet === null || sheet === undefined) return;
    const row = page.parentElement?.querySelector('[role="tablist"]') ?? page;
    const head = sheet.querySelector('.fy-ask-head')?.getBoundingClientRect().height ?? 0;
    sheet.scrollTop = 0;
    const over = row.getBoundingClientRect().top - sheet.getBoundingClientRect().top - head;
    // The text is still to come: its room is there at once, else there is nothing to scroll.
    page.style.minHeight = `${String(Math.max(0, sheet.clientHeight - head))}px`;
    sheet.scrollTop = Math.max(0, over);
    return () => {
      page.style.minHeight = '';
    };
  }, [beginsAt]);
  // Another item is read from its beginning too, wherever the one before it was left.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once an item
  useLayoutEffect(() => {
    const sheet = panel.current?.closest<HTMLElement>('.fy-ask-sheet');
    if (sheet !== null && sheet !== undefined) sheet.scrollTop = 0;
  }, [read.id]);
  // A topic page titled "Plan / Costs" lies under "Plan", as on the topic's own page: one tab for the group, its pages in a small list.
  const taken = tabs.flatMap(each =>
    each.kind === 'own' && each !== byPanel ? [each.title.trim().toLowerCase()] : [],
  );
  // A ferret may call a tab of its own "Spec": then the real one says whose it is.
  const nameOf = (each: ItemTab): string =>
    (each.kind === 'work' ? workName?.(each) : each.kind === 'request' ? requestName?.(each.request) : undefined) ??
    (each.kind === 'work' && each.name !== undefined && taken.includes(each.name.toLowerCase())
      ? `${each.name} of ${each.task}`
      : titleOf(each, topicTabTitle));
  const allTopicTabs = tabs.flatMap(each =>
    each.kind === 'topic' ? [{ id: each.id, title: titleOf(each, topicTabTitle) }] : [],
  );
  const entriesOf = (topicTabs: readonly { readonly id: string; readonly title: string }[]) => {
    const placed = new Set<string>();
    return tabs.flatMap(each => {
      const plain = {
        key: each.id,
        title: nameOf(each),
        members: [each.id],
        ...(each.kind === 'topic'
          ? { mark: <TopicMark size={14} /> }
          : each.kind === 'work' || each === byPanel
            ? { mark: <TaskMark /> }
            : {}),
      };
      if (each.kind !== 'topic') return [plain];
      const group = groupOf(topicTabs, each.id);
      if (group === undefined) return [plain];
      if (placed.has(group.name.toLowerCase())) return [];
      placed.add(group.name.toLowerCase());
      const inside = groupMembers(group).some(member => member.id === selected);
      const target = pageToOpen(group, inside ? selected : lastRead[group.name.toLowerCase()]);
      return [
        {
          key: target.id,
          title: groupTabLabel(group, inside ? selected : undefined),
          spoken: groupSpoken(group, inside ? selected : undefined),
          members: groupMembers(group).map(member => member.id),
          mark: <TopicMark size={14} />,
          badge: <GroupArrow />,
        },
      ];
    });
  };
  // Grouping must leave a row to press: when every page lies in ONE group there would be a single tab and no row at all, so the pages stand flat.
  const grouped = entriesOf(allTopicTabs);
  const flat = grouped.length + parts.length < 2;
  const topicTabs = flat ? [] : allTopicTabs;
  const entryOf = ({ id, title }: { readonly id: string; readonly title: string }) => ({
    key: id,
    title,
    members: [id],
  });
  const entries: ReturnType<typeof entriesOf> = [...parts.map(entryOf), ...(flat ? entriesOf([]) : grouped)];
  const current = entries.find(entry => entry.members.includes(selected))?.key ?? selected;
  const listedGroup =
    listed === undefined
      ? undefined
      : groupTabs(topicTabs).find(each => each.kind === 'group' && each.name.toLowerCase() === listed);
  const pick = (key: string, how: 'press' | 'key' = 'press'): void => {
    setShown(key);
    const group = groupOf(topicTabs, key);
    if (group !== undefined) {
      setLastRead(held => ({ ...held, [group.name.toLowerCase()]: key }));
      // The list opens on a PRESS only: an arrow key along the tabs opens the page and keeps the focus on the tab.
      setListed(how === 'press' ? group.name.toLowerCase() : undefined);
    } else setListed(undefined);
  };
  const count = tabs.length + parts.length;
  // FULL SCREEN for a document to read (a design, a spec, a plan): the item's head, cards and tabs give way, and what stays is one slim bar, the text,
  // the answers and the message box. Back is the bar's button, Esc and the phone's back; nothing is unmounted, so what was typed and the place read stay.
  const readable =
    tab !== undefined &&
    (tab.kind === 'own' || tab.kind === 'work' || (byPanel !== undefined && tab.id === byPanel.id));
  const full = useFullScreen(readable, panel);
  /** The task whose document is on show: its icon stands beside "Full screen". */
  const original =
    tab === undefined
      ? undefined
      : plan !== undefined && tab === byPanel
        ? { task: plan.plan.task, tab: taskTab(plan.plan.kind) }
        : tab.kind === 'work'
          ? { task: tab.task, tab: taskTab(tab.work) }
          : undefined;
  /** One of the pages has that button in the row of tabs: its room is then kept on every page. Over a document of a task it stands elsewhere. */
  const barInRow = tabs.some(each => each.kind === 'own' && each !== byPanel);
  const bar = readable ? (
    <div className="fy-item__full-bar" data-item-full-bar="" data-over-doc={original === undefined ? undefined : ''}>
      {full.on ? <span className="fy-item__full-name">{tab === undefined ? '' : nameOf(tab)}</span> : null}
      {original === undefined ? null : (
        <OpenTask daemon={daemon} ferret={ferret} tab={original.tab} task={original.task} />
      )}
      <Button
        aria-label={full.on ? 'Back to the item' : 'Full screen'}
        aria-pressed={full.on}
        className="fy-item__full-button"
        data-item-full={full.on ? 'on' : 'off'}
        onClick={full.toggle}
        size="sm"
        title={full.on ? 'Back to the item (Esc)' : 'Read full screen'}
        type="button"
        variant="quiet"
      >
        {full.on ? <Minimize2 aria-hidden="true" size={16} /> : <Maximize2 aria-hidden="true" size={16} />}
        {/* An icon in the row of tabs, and over a document of a task in the row of its version: no row of its own. */}
        {full.on ? <span>Back</span> : null}
      </Button>
    </div>
  ) : null;
  const asksBoard =
    boardHere && task !== undefined ? (
      <DocumentsOf daemon={daemon} onDocuments={onDocuments} read={read} task={task} />
    ) : null;
  /** One tab alone has no strip to be named by. */
  const alone = tab !== undefined && count === 1;
  // One shape, with tabs or without: a tab that comes later moves nothing that stands above it.
  if (count === 0 && !topicComing) return asksBoard;
  return (
    <div
      className="fy-item"
      data-item-looked-up={tabs.length === 0 && !topicComing ? undefined : ''}
      data-reading-full={full.on ? '' : undefined}
    >
      {asksBoard}
      {topicComing && count < 2 ? (
        <div aria-hidden="true" className="fy-item__tabsRoom" data-item-tabs-room="" />
      ) : null}
      {/* The row of tabs, or the name of the one tab, with "Full screen" at its end. In full screen only the bar of it is drawn: the same button, so the focus stays. */}
      {count < 2 && !alone ? null : (
        <div className="fy-item__top">
          <PageTabs
            base={base}
            current={current}
            label="Pages of this item"
            marker="data-item-tab"
            onPick={pick}
            sideways
            tabs={entries.map(({ members: _members, ...entry }) => entry)}
          />
          {alone ? <h2 className="fy-ask-part__label">{nameOf(tab)}</h2> : null}
          {/* Where another page brings that button, its room stays free: a press on a tab moves nothing in this row, and no button comes up under the finger. */}
          {original === undefined && bar !== null ? (
            bar
          ) : alone || !barInRow ? null : (
            <div aria-hidden="true" className="fy-item__full-room" data-item-full-room="" />
          )}
        </div>
      )}
      {listedGroup === undefined || listedGroup.kind !== 'group' ? null : (
        <PageGroupList
          anchorId={pageTabId(base, current)}
          group={listedGroup}
          onChoose={id => {
            const group = groupOf(topicTabs, id);
            if (group !== undefined) setLastRead(held => ({ ...held, [group.name.toLowerCase()]: id }));
            setListed(undefined);
            setShown(id);
          }}
          onClose={() => setListed(undefined)}
          openId={selected}
        />
      )}
      <div
        className="fy-item__panel"
        id={pagePanelId(base)}
        ref={panel}
        {...(count < 2 ? {} : { 'aria-labelledby': pageTabId(base, current), role: 'tabpanel' })}
      >
        {parts.map(each => (
          <div className="fy-item__part" data-item-pane={each.id} hidden={each.id !== selected} key={each.id}>
            {each.node}
          </div>
        ))}
        {tab === undefined ? null : plan !== undefined && tab === byPanel ? (
          <>
            {bar}
            <PlanTab daemon={daemon} plan={plan} read={read} />
          </>
        ) : plan !== undefined && isPlanCopy(tab) && tab.kind === 'own' ? (
          // Written for the page by the machine: what is asked about stands there by its letters.
          <>
            <ShownWhole
              key={pageKey(tab.id)}
              onShown={whole => {
                if (whole)
                  setReadPages(held => (held.has(pageKey(tab.id)) ? held : new Set([...held, pageKey(tab.id)])));
              }}
              written={tab.body}
            >
              <WorkProse by="ferret" docKey={`agenda:${read.id}:tab:${tab.id}`} text={tab.body} />
            </ShownWhole>
            <PlanPages
              onOpen={pick}
              pages={copies.map(each => each.id)}
              read={new Set(copies.map(each => each.id).filter(id => readPages.has(pageKey(id))))}
            />
          </>
        ) : tab.kind === 'own' ? (
          <WorkProse docKey={`agenda:${read.id}:tab:${tab.id}`} text={tab.body} {...cards} />
        ) : tab.kind === 'unknown' ? (
          <p className="fy-item__line" data-item-unknown="" role="status">
            Update the app to see this page.
          </p>
        ) : tab.kind === 'request' ? (
          <Fragment key={`${read.id}:${tab.id}`}>{renderRequest?.(tab.request)}</Fragment>
        ) : tab.kind === 'topic' ? (
          // One key per item and tab: a choice made inside one topic page (a view's Table, say) is never carried to the next.
          <Fragment key={`${read.id}:${tab.id}`}>{renderTopicTab(tab.topicTab)}</Fragment>
        ) : (
          <WorkTab
            bar={bar}
            daemon={daemon}
            key={tab.id}
            read={read}
            renderAct={renderAct}
            renderAsked={renderAsked}
            tab={tab}
          />
        )}
      </div>
    </div>
  );
}
