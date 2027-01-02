/**
 * ONE OPEN ASK (owner, 2026-12-23: "agenda is just a smaller view of a convo"): what is asked, over the ferret's REAL composer.
 *
 * One column, always in this order (`ask-view.ts` decides the words, this file only places them):
 *
 *   head    the topic (short; two lines at most), a clock (Later), "…" (Skip, Later at…, Copy link, Not needed) and an X; under it only a state that matters (snoozed until, answered), never who or when; its number stands beside the topic, on a phone under it
 *   about   one short part (its first lines, with "More"), so the need stands in the first screen
 *   need    WHAT I NEED FROM YOU: the ask, then the options BELOW it, all the same size, my pick marked (Skip, Later and Not needed are the clock and "…" on top)
 *   look up where we are · background (closed when long) · links · tasks, then the ferret's further tabs. The first two have no heading on screen: where they stand says what they are
 *   reply   that ferret's own composer (Conversation's panel in the `agenda.conversation` slot), always on screen, never scrolled away
 *
 * A REPLY IS AN ORDINARY MESSAGE in that ferret's conversation, which names the ask. There is no second text box: words typed below
 * travel with whichever answer is pressed, and an ask that wants words (a question) is answered by Send itself. Only where no
 * composer can be drawn (a machine's own ask, a machine without Conversation) does an answer that needs words get a box of its own.
 *
 * An answer shows at once (the ask leaves every list the moment it is given); once the machine has it the page leaves by itself, back to where it was opened, which says "With your ferret: <answer>". A
 * refusal says the machine's own words and the ask is back where it was. An ask another plugin owns draws that plugin's card
 * by its RAISER (`ask-renderers.tsx`), in the place of the options.
 */

import {
  INPUT_LIST_SUBJECT,
  isRightQuestionRow,
  NEED_CARD,
  PLAIN_INPUT_SUBJECT,
} from '@ferretry/core-asks/contract/v2';
import {
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useRequestComing, useRequestHeld, useRequestInFront, useRequestOnScreenTitle } from '@ferretry/app';
import { useLayoutMode, useNow } from '@ferretry/app/ui';
import {
  AGENDA_CONVERSATION_SLOT,
  AGENDA_ITEM_NOTES_SLOT,
  AGENDA_ITEM_WORK_SLOT,
  type AgendaConversationSlotProps,
  type AskRow,
} from '../../../contract/index.ts';
import { useAgendaReferenceFacts } from '../../hooks/use-agenda-reference-facts.ts';
import { TOPICS_OFF_LINE, useTopicsOff } from '../../hooks/use-topics-off.ts';
import { useAsk } from '../../hooks/use-ask.ts';
import { useOpenInChat } from '../../hooks/use-open-in-chat.ts';
import { useReplyOn } from '../../hooks/use-with-ferret.ts';
import { asReadHere } from '../../lib/reply-item.ts';
import { ferretReads, inDialog, repliedWords, staysWords } from '../../lib/with-ferret.ts';
import { useSuccessor } from '../../hooks/use-successor.ts';
import { useAskTabs } from '../../hooks/use-ask-tabs.ts';
import { ASKED_ANEW, useAskedAnew } from '../../hooks/use-asked-anew.ts';
import { useItemCloses } from '../../hooks/use-item-closes.ts';
import { failureWords, useGiveAnswer } from '../../hooks/use-give-answer.ts';
import type { Onward } from '../../hooks/use-next-item.ts';
import { forgetKept, peekKept, useKept } from '../../hooks/use-kept.ts';
import { agendaReferenceSurface } from '../../lib/agenda-references.ts';
import { afterLine } from '../../lib/after-line.ts';
import { type AgendaRound, type AgendaRoundReply, goesWithWords, takesWords } from '../../lib/agenda-round.ts';
import { boxHolds, boxWords, emptyBoxOf, tooLong, withWords } from '../../lib/box-words.ts';
import { asksForWords, CHANGE_LABEL, changeOpenKey, changeWordsKey, WITHOUT_WORDS } from '../../lib/change-words.ts';
import type { AgendaRuntime } from '../../lib/agenda-runtime.ts';
import { useAgendaLinks } from '../../lib/agenda-links.ts';
import { answerWordsKey, inLines, type PostedAnswer } from '../../lib/ask-answers.ts';
import { ledHere, PressedBefore } from '../../components/answered-line.tsx';
import { laterAct } from '../../lib/later-act.ts';
import { lastTime, putWait } from '../../lib/item-waits.ts';
import { noteApproved, noteLater } from '../../lib/answered-notice.ts';
import { closedLine, closedWord } from '../../lib/closed-words.ts';
import { choiceSent, NOT_SURE, type Sent } from '../../lib/answer-words.ts';
import {
  type AskAnswer,
  askAnswers,
  boardOf,
  choicePressed,
  descriptionTextTarget,
  formAnswer,
  isMachineAsk,
  notNeededBody,
} from '../../lib/ask-answer.ts';
import { openNumberFacts } from '../../lib/number-facts.ts';
import {
  answerEnd,
  answerTone,
  askReference,
  MORE_LIMIT,
  saysHeavy,
  topicReference,
} from '@ferretry/core-asks/contract/v2';
import { isHeldChange, OPEN_HELD_LABEL } from '../../lib/held-change.ts';
import { backAt } from '../../lib/later-times.ts';
import { yesWords } from '../../lib/yes-end.ts';
import { laterUntil, useSortPreferences } from '../../lib/sort-preferences.ts';
import {
  backgroundOf,
  isLinksTab,
  isWhereTab,
  needOf,
  plainTitle,
  quotesPart,
  recommendedOf,
  repeats,
  saidOnce,
  sectionQuote,
} from '../../lib/ask-view.ts';
import { ferretLabel } from '../../lib/ferret-names.ts';
import { oneQuestion } from '../../lib/one-question.ts';
import { allowsSomething, answeredInParts, bottomAnswers, ownTabsDraw } from '../../lib/plain-answers.ts';
import { itemOnScreen } from '../../lib/reply-item.ts';
import { beginsWithName } from '../../lib/title-names-ferret.ts';
import {
  Button,
  composeQuotedDraft,
  composerQuoteTarget,
  daemonFerretScope,
  AddressesStay,
  ItemNumber,
  openRequest,
  PageStripPlace,
  PanelSlot,
  LinkPlaceProvider,
  ReferenceSurfaceProvider,
  useEnterPause,
  useFerretWorkspace,
  useOverlayOwnChat,
  useReferenceProofs,
  useOpenBeside,
  requestSidePanel,
  STOOD_STILL,
  useLiveAfter,
  composeAttachmentReferences,
  useAttachmentReferences,
  useReferenceSurface,
  useRouter,
  useSlotHasUsablePanels,
  type ShownText,
  RequestAlongProvider,
  type RequestAlong,
  ShownTextProvider,
  WorkProse,
} from '../../shell.ts';
import { usePageWidth } from '../../hooks/use-page-width.ts';
import { WhatChanged } from '../changes/what-changed.tsx';
import { DeckHeadContext } from '../deck/deck-head.ts';
import { DeckReporter } from '../deck/deck-reporter.tsx';
import type { AskDeckSeam, LaterAct } from '../deck/deck-seam.ts';
import {
  AgendaRoundForm,
  AgendaRoundRest,
  roundChoices,
  roundIsOpen,
  roundWords,
  useAgendaRound,
} from './agenda-round.tsx';
import { usePlanAsk } from '../../hooks/use-plan-ask.ts';
import { useItemActs } from '../../hooks/use-item-acts.ts';
import { tookWords } from '../../lib/item-acts.ts';
import { useWordsStood } from '../../hooks/use-words-stood.ts';
import { bottomAct } from './item/item-acts.tsx';
import {
  type AnsweredHere,
  answeredHere,
  footOfTab,
  itemRequestsOf,
  NOTHING_HERE,
  pressedHere,
  readWithRequest,
  yesWaits,
} from '../../lib/item-requests.ts';
import { ReadWithIt, RequestOnItem, useReadWhenOver } from './item/item-requests.tsx';
import { isPlanCopy, PLAN_YES } from '../../lib/plan-ask.ts';
import { AskHead } from './ask-head.tsx';
import { AlsoHere } from './also-here.tsx';
import { AnswersBelow } from './answers-below.tsx';
import { DockAct, DockAnswers } from './dock-answers.tsx';
import { type AskChoice, AskNeed } from './ask-need.tsx';
import {
  askFormFor,
  askFromOf,
  contextStandsFirst,
  drawnWithoutFerret,
  staysAfterYes,
  waysOf,
} from './ask-renderers.tsx';
import { itemTop, needPlace } from '../../lib/item-cards.ts';
import { NowPart } from './item/now-part.tsx';
import { askedOf, currentRound, doneCount, itemDraftKey, itemPageOf, tasksOfItem } from '../../lib/item-page.ts';
import { ItemBelow } from './item/item-below.tsx';
import { NoticeWays } from './item/notice-ways.tsx';
import { ItemOverview } from './item/item-overview.tsx';
import { NOW_TAB, TODO_TAB } from './item/item-parts.tsx';
import { ItemRound, ItemRoundAsk } from './item/item-round.tsx';
import { OpenInChat } from './item/open-in-chat.tsx';
import { AskSection } from './ask-section.tsx';
import { MergeCardsHere } from './merge-cards-here.tsx';
import { yesSays } from '../../lib/yes-says.ts';
import { isMoreTab, NO_LABELS, OfferedNames, TEXT_UNREAD_WORDS, useAllowedText } from '../requests/allowed-text.tsx';
import { mergeWordsBeside, useMergeQuestion } from './merge-question.tsx';
import { answeredByLead, answeredLead } from './answered-by.ts';
import { YourAnswer } from './your-answer.tsx';
import { PlanNewer, PlanUnseen } from './plan-newer.tsx';
import { UnsentWords } from './unsent-words.tsx';
import { AskJoined } from './ask-joined.tsx';
import { AskSleeps } from './ask-sleeps.tsx';
import { AskLaterBar, AskTools, OwnTime } from './ask-top.tsx';
import { AskForm } from './ask-form.tsx';
import type { FormReply } from '../../lib/form-values.ts';
import { wordsOf as sectionWords } from './item/item-sections.tsx';
import { bringForward, setAside, useWordsBack } from '../../hooks/use-words-back.ts';
import { useFresh } from '../../hooks/use-fresh.ts';
import { openedByItself } from '../../lib/first-item.ts';
import { MAY_NOT_ANSWER, useMayAnswer } from '../../hooks/use-may-answer.ts';
import type { WaitOffer } from '../../../contract/index.ts';
import { useCanWait, useItemWaits } from '../../hooks/use-item-waits.ts';
import { useOlderForm } from '../../hooks/use-older-form.ts';
import { useSeenPage } from '../../hooks/use-seen-notices.ts';

export interface AskPageProps {
  readonly runtime: AgendaRuntime;
  readonly ask: string;
  /** Where the X goes. */
  readonly onBack: () => void;
  /**
   * Called AT the press of an answer or a Later, while the item still stands in its list, and answers where the page goes: called once the
   * act is on this device. Without it an answer goes back (`onBack`) and a Later stays, with its Change and Undo.
   */
  readonly onAnswering?: (() => Onward) | undefined;
  /** Sort quickly: the deck this page is a card of (`features/deck`). Without it the page is exactly the page. */
  readonly deck?: AskDeckSeam | undefined;
  /** Skip goes on to the next item and sends nothing: in Answer quickly, and in the chat of one ferret. Without it the page's Skip is the way back. */
  readonly onSkip?: (() => void) | undefined;
  /** What the X is called: where it goes ("Back to the chat"). */
  readonly closeLabel?: string;
  /** Opened from the chat of its own ferret. */
  readonly fromItsChat?: boolean;
  /**
   * Where the page of a REQUEST goes, after its answer and by its X, and what that X is called. A Request is no agenda item (Kirin, 2026-12-25:
   * "make sure requests and agendas are two different things"), so its page never goes on to an item of the Agenda or to its list.
   */
  readonly ofRequest?: { readonly leave: () => void; readonly label: string } | undefined;
  /** Goes to another item in place of this one: the one for the newer version of a plan that was rewritten. */
  readonly onItem?: ((row: AskRow) => void) | undefined;
  /** An old link, or the search, named a TOPIC: it is no item, so the page goes to where topics are read. Without it the topic's words stand here. */
  readonly onTopic?: ((topic: { readonly id: string; readonly from?: string | undefined }) => void) | undefined;
}

/** What the ask's words may link to: the ferrets this machine names, the projects it holds and, for an ask from a ferret, that ferret's files. */
function AskReferences({
  runtime,
  ferret,
  shown,
  along,
  children,
}: {
  readonly runtime: AgendaRuntime;
  readonly ferret: string | undefined;
  /** What the words below show, for the words that explain them (read once for the page). */
  readonly shown: ShownText;
  /** What stands in the message box goes with a press on a Request here (its message, once the answer counted). */
  readonly along: RequestAlong | null;
  readonly children: ReactNode;
}) {
  const { navigate } = useRouter();
  const workspace = useFerretWorkspace();
  const daemon = runtime.connection.daemonId;
  // A file (no address) is shown by its ferret's workspace, which is the page UNDER an item laid over a chat: `useOpenBeside` takes the item away.
  const beside = useOpenBeside(daemon, ferret);
  const subject = useMemo(
    () =>
      ferret === undefined
        ? undefined
        : {
            id: ferret,
            showFiles: () =>
              beside(() => {
                if (workspace?.ferret === ferret) workspace.showPanel('files');
                else requestSidePanel({ daemon, ferret, panelId: 'files' });
              }),
          },
    [ferret, workspace, beside, daemon],
  );
  const facts = useAgendaReferenceFacts(runtime, navigate, subject);
  const outer = useReferenceSurface();
  // The chat's own readers, once: task, item, topic, project, skill, terminal and page are proved by their owners on THIS machine, and a
  // surface the ask sits in that already proves a kind keeps its own (it comes last).
  const proofs = useReferenceProofs(daemon, ferret, navigate);
  // `%attachment:`: a file of the ferret the ITEM is from, proved by Conversation's own list, over the chat of another ferret too.
  const files = useAttachmentReferences(daemon, ferret);
  const surface = useMemo(() => {
    const base = { ...proofs.props, referenceAnswers: proofs.answers, ...agendaReferenceSurface(outer, facts) };
    // Last, or `outer`'s own resolver would win: the item's own ferret decides for its files. Every other kind goes to `base`, never
    // to `outer` alone: on the Agenda page there is no surface around the item, and a terminal or a page would be asked of nobody.
    return { ...base, ...composeAttachmentReferences(files, base) };
  }, [outer, facts, proofs, files]);
  return (
    <ReferenceSurfaceProvider surface={surface}>
      <LinkPlaceProvider ferret={ferret}>
        <ShownTextProvider shown={shown}>
          <RequestAlongProvider along={along}>{children}</RequestAlongProvider>
        </ShownTextProvider>
      </LinkPlaceProvider>
    </ReferenceSurfaceProvider>
  );
}

/** How long the message box may take to say whether it takes words, before an answer gets a box of its own. */
const COMPOSER_WAIT_MS = 4_000;

/** An answer that needs words, pressed over an empty message box: until it is given or taken back, the box's own Send gives it. */
interface Wanted {
  /** The version of what is asked it was pressed on; another version asks anew. */
  readonly at: string;
  readonly key: string;
  readonly label: string;
  /** What the empty box asks in grey. */
  readonly ask: string;
  /** It may go without a word. */
  readonly empty?: true;
}

const labelOf = (round: AgendaRound, choice: string): string =>
  (round.action.type === 'choice' && round.action.options.find(option => option.id === choice)?.label) || 'this';

/** What the box says while it is empty: how many answers its Send takes. */
const sendsAnswers = (count: number): string =>
  count === 1 ? 'Sends your answer' : `Sends your ${String(count)} answers`;

/** Escape belongs to a field or an editor that has the focus (it may leave a mode there); on a button or a link it closes the page. */
const ownsKeys = (target: EventTarget): boolean =>
  target instanceof HTMLElement && target.closest('input, textarea, select, [contenteditable]') !== null;

/** One empty list, so a page of an item that names no task reads what it can wait for once. */
const NO_TASKS: readonly string[] = [];

/** What a Later left: when the item comes back (the machine has it), and whether another act on it is on its way. */
interface LaterState {
  readonly at: Date;
  /** What it waits for until then, if anything. */
  readonly on?: WaitOffer | undefined;
  readonly busy: boolean;
}

export function AskPage({
  runtime,
  ask: id,
  onBack: backToList,
  onAnswering: goOn,
  onSkip,
  closeLabel: listLabel = 'Back to the agenda',
  fromItsChat = false,
  ofRequest,
  onItem,
  onTopic,
  deck,
}: AskPageProps) {
  const { row, read, reload } = useAsk(runtime, id);
  const links = useAgendaLinks();
  const overOwnChat = useOverlayOwnChat();
  const openInChat = useOpenInChat(runtime.connection.daemonId);
  // The Enter that opened this item, or answered the one before it, sends nothing here.
  const pauseEnter = useEnterPause(id, true);
  const names = useSyncExternalStore(runtime.names.subscribe, runtime.names.getSnapshot, runtime.names.getSnapshot);
  useEffect(() => {
    void runtime.names.read(runtime.client);
  }, [runtime]);
  /** The words typed where no composer can take them (see the header). */
  // On the device too (a reload keeps what he typed): it is emptied below when the machine has taken the answer.
  // An item that opened by itself comes under a thumb that was on its way to something else.
  const [fresh] = useFresh(() => deck === undefined && (ledHere() || openedByItself(id)));
  const wordsKey = answerWordsKey(runtime.connection.daemonId, id);
  /** The place "3 questions below" jumps to: the answers, under the last top card. */
  const answersId = useId();
  const [text, setText] = useKept<string>(runtime.store, wordsKey, { persist: true });
  /** Words an earlier version of this page kept under Change: they move into the message box, the only one there is now. */
  const changeKey = changeWordsKey(runtime.connection.daemonId, id);
  const [changeWords, setChangeWords] = useKept<string>(runtime.store, changeKey, { persist: true });
  /** The answer that waits for its words: the message box gives it ({@link Wanted}). */
  const [wanted, setWanted] = useState<Wanted | null>(null);
  /** This page saw the item open: a block that shows later was brought about by the item closing under the owner. */
  const sawItOpen = useRef(false);
  /** A line about the composer: what to type first, or that a reply went. */
  const [hint, setHint] = useState<string | null>(null);
  /** The round whose earlier words were brought forward by this page. */
  const brought = useRef<string | undefined>(undefined);
  /** The Later this page sent, for "Back at … · Change · Undo". */
  const [later, setLater] = useState<LaterState | null>(null);
  /** A Later's own refusal or doubt, in words. */
  const [laterNote, setLaterNote] = useState<string | null>(null);
  /** The item has an earlier version, and whether the owner asked to see what changed since ("…" on top). */
  const [hasChanges, setHasChanges] = useState(false);
  const [changesOpen, setChangesOpen] = useState(false);
  const closeChanges = useCallback(() => {
    // The keyboard goes back to where the comparison was asked for, unless it left it by itself.
    const at = document.activeElement?.closest('[data-what-changed]');
    at?.closest('[data-ask-page]')?.querySelector<HTMLElement>('[data-ask-more]')?.focus();
    setChangesOpen(false);
  }, []);
  /** The field for a time of the owner's own is open. */
  const [own, setOwn] = useState(false);
  const daemon = runtime.connection.daemonId;
  const topicsOff = useTopicsOff(daemon);
  const now = useNow();
  /** A phone's head is one line with a "…" menu: a closed item keeps it too. */
  const phone = useLayoutMode() === 'drawer';
  const shown = read.kind === 'ready' ? read.ask : undefined;
  useSeenPage(runtime, shown);
  const subject = shown ?? row;
  const replyOn = useReplyOn(runtime, subject);
  /** A waiting `gh pr merge`: Merge is pressed on its card, and a Yes beside it would be asked twice. */
  const mayAnswer = useMayAnswer();
  const mergeQuestion = useMergeQuestion(daemon, shown, subject?.state === 'open' && mayAnswer);
  // An item the program closed for a new one (a watch whose command changed) offers a press to the new item.
  const successor = useSuccessor(runtime, subject);
  // THE ONE CARD: when the ask's own card stands on this page (Vault's host holds the ask on screen), its words are the title and
  // the list's fixed sentences around it ("A secure entry is waiting…", "What it is for…", "Answer it in its input form") are not drawn.
  const onPage = useRequestHeld(daemon, id);
  /** A question whose yes lets something through that cannot be taken back: its whole text is seen first, as on the card of the request. */
  const isRight =
    shown?.state === 'open' &&
    (shown.type === 'permission' ||
      isRightQuestionRow({ type: shown.type, raiser: shown.raiser, raiseKey: shown.raiseKey }));
  // From its first frame the page knows (by its address) which ask it will draw: until it learns the item is neither an input nor such a question, it says
  // its card is coming, so the Requests window never stands over it for a frame while the card reads. It ends by itself (see `useRequestComing`).
  const mayCome = shown === undefined ? row === undefined || row.request !== undefined : isRight;
  useRequestComing(daemon, id, mayCome || (shown ?? row)?.type === undefined || (shown ?? row)?.type === 'input');
  // Such a question has no card here: the page itself is the card, and the window would only show the same buttons over it.
  const sheet = useRef<HTMLElement | null>(null);
  useRequestInFront(daemon, isRight ? id : undefined, sheet);
  const cardTitle = useRequestOnScreenTitle(daemon, id);
  const cardHere = onPage && shown?.type === 'input';
  const topicAt = onTopic !== undefined && !topicsOff && subject?.type === 'topic' ? subject : undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: told once per topic; the callback is a new one on each draw
  useEffect(() => {
    if (topicAt !== undefined) onTopic?.(topicAt);
  }, [topicAt?.id]);
  const request = subject?.request === undefined ? undefined : ofRequest;
  const onBack = request?.leave ?? backToList;
  const onAnswering = useMemo(() => (request === undefined ? goOn : () => request.leave), [request, goOn]);
  const closeLabel = request?.label ?? listLabel;
  const tabs = useAskTabs(runtime, id, shown === undefined || shown.type === 'input' ? undefined : shown.version);
  /** What more there is to know stands folded in its own part of the page. */
  const allowedTabs = useMemo(() => (isRight ? tabs.tabs.filter(tab => !isMoreTab(tab)) : []), [isRight, tabs.tabs]);
  const allowed = useAllowedText(
    isRight ? shown : undefined,
    allowedTabs,
    tabs.state === 'ready' || tabs.state === 'none',
    true,
  );
  /** An agenda ask (an E7a object, whoever raised it) is answered in its own round, never with the generic Done row. */
  const agenda = subject?.type === 'agenda';
  const [roundTurn, setRoundTurn] = useState(0);
  // Read again after a reply, and when the ask itself was rewritten.
  const round = useAgendaRound(runtime, id, agenda, `${roundTurn}:${shown?.version ?? 0}`);
  // The connection is back: the round is read once more, beside the ask (use-ask.ts), without touching a form being filled or an answer on its way.
  useEffect(() => runtime.onBack?.(() => setRoundTurn(turn => turn + 1)), [runtime]);
  /** "Try again": the ask AND its round are read once more. */
  const readAgain = (): void => {
    reload();
    setRoundTurn(turn => turn + 1);
  };
  /** An older form (a form ask that is no agenda object): its fields stand on the page, read from the ferret's own item. */
  const olderForm = useOlderForm(
    runtime,
    subject?.state === 'open' && shown !== undefined && shown.type === 'form' && !agenda && !isMachineAsk(shown)
      ? { ferret: boardOf(shown), id, version: shown.version }
      : undefined,
  );
  /** THE ANSWER'S OWN WAY OUT, the same one the chat's answers take (`use-give-answer.ts`); the words of the box are this page's. */
  /** What came back into the message box last: a line that comes back after it stands behind it. */
  const returned = useRef('');
  const {
    phase,
    pressed,
    sending,
    away,
    refusal,
    giving,
    here,
    act: giveAct,
    reply: giveReply,
    write: giveWrite,
    stayed,
    more: giveMore,
  } = useGiveAnswer({
    runtime,
    id,
    subject,
    roundEtag: round.kind === 'ready' && round.round.state === 'open' ? round.round.etag : undefined,
    leaving: () => onAnswering?.() ?? onBack,
    readAgain,
    deck,
    to: subject === undefined ? undefined : ferretLabel(names, askFromOf(subject, names)?.ferret),
    words: {
      went: said => emptyBox(said),
      landed: said => setText(typed => (typed.trim() === said ? '' : typed)),
      back: () => {
        const kept = peekKept(runtime.store, wordsKey);
        const box = canType && kept !== '' ? composer() : null;
        if (box === null) return setText(() => kept);
        // In front of what was typed since, and behind a line that came back a moment before it: the order they were written in.
        const now = box.draft().trim();
        const first = returned.current !== '' && now.startsWith(returned.current) ? returned.current : '';
        returned.current = inLines(first, kept);
        box.replaceDraft(inLines(returned.current, now.slice(first.length).trim()));
        setText(() => '');
      },
    },
  });

  const roundRead = round.kind === 'ready' ? round.round : undefined;
  /** Whether it asks something else since he opened it. What lets something through has its own way: rewritten words bring new buttons. */
  const anew = useAskedAnew({
    id,
    asked:
      shown === undefined || isRight || (agenda && roundRead === undefined)
        ? undefined
        : roundRead === undefined
          ? `${shown.title} ${shown.version}`
          : askedOf(shown.title, roundRead),
    over:
      (shown !== undefined && shown.state !== 'open') ||
      phase.kind === 'sent' ||
      (roundRead !== undefined && !roundIsOpen(roundRead)),
    sending: phase.kind === 'sending',
  });

  // ---- THE COMPOSER BELOW: that ferret's own, drawn by Conversation ------------------------------------------------
  const from = subject === undefined ? undefined : askFromOf(subject, names);
  const ferret = from?.ferret;
  // Never beside a secret: a password typed into a chat box would go to the ferret as a message (guarantee I109).
  const hasConversation = useSlotHasUsablePanels(daemon, AGENDA_CONVERSATION_SLOT);
  const drawsComposer = hasConversation && ferret !== undefined && subject?.type !== 'input';
  /** Whether that composer can take words, as Conversation says it (a stopped, unread or moved ferret takes none); unknown until it does. */
  const [usable, setUsable] = useState<boolean | undefined>(undefined);
  const canType = drawsComposer && usable === true;
  // Conversation's half can fail to load, or its first read can hang: then nothing ever says so, and the answer must not wait for it.
  const [waited, setWaited] = useState(false);
  const unsaid = drawsComposer && usable === undefined;
  useEffect(() => {
    if (!unsaid) return undefined;
    const timer = setTimeout(() => setWaited(true), COMPOSER_WAIT_MS);
    return () => clearTimeout(timer);
  }, [unsaid]);
  /** A box of its own only where no composer can take the words, and never taken away with words in it. */
  const ownBox = !drawsComposer || usable === false || (unsaid && waited) || text !== '';
  const composer = useCallback(
    () => (ferret === undefined ? null : composerQuoteTarget(daemonFerretScope({ daemonId: daemon }, ferret, id))),
    [daemon, ferret, id],
  );
  /** Whether what the box holds beside its words goes as words of an answer: a ferret opens the files it names. Never for a part of the program. */
  const takesFiles = subject?.raisedBy === 'agent' && ferret !== undefined;
  /** Why what stands in the box beside the words cannot go with an answer now, in one sentence; nothing when it can. */
  const heldBack = (): string | undefined => {
    const changed = anew.holds();
    if (changed !== undefined) return changed;
    return boxHolds(composer());
  };
  const words = (): string => (text.trim() !== '' ? text.trim() : boxWords(composer(), takesFiles));
  /**
   * WHAT STANDS IN THE BOX GOES WITH THE PRESS, always (the owner, 2026-12-29: "pressing any options should include the composer text"): in the
   * answer itself where whoever asks takes it (`inAnswer`) and it has room for them, else as his message about this item, which follows the
   * answer once the machine has that (`counted`); one that is refused leaves them in the box. Words are never a yes, so they never hold one.
   */
  const goingAlong = (
    inAnswer: boolean,
    choice?: string,
  ): { readonly said: string; readonly counted?: (() => void) | undefined } => {
    const box = composer();
    const more = box?.holdsMore?.() === true;
    const said = words();
    if (inAnswer && (takesFiles || !more) && (tooLong(said) === undefined || box?.messageWith === undefined))
      return { said };
    return more || (box?.draft().trim() ?? '') !== ''
      ? { said: '', counted: box?.messageWith?.({ choice }) }
      : { said: '' };
  };
  /** The words that went with an answer on its way while this page was opened again: once it arrived they are no draft any more. */
  const wentAlong = useRef<string | undefined>(undefined);
  if (away) wentAlong.current = runtime.answers.wordsOnTheirWay(daemon, id, wordsKey);
  // The ferret runs again: what was typed in the box of our own goes into its composer, so only one box ever holds the answer.
  useEffect(() => {
    // Words of an answer that is on its way are not typed anew: they come back into the box only when it is refused.
    if (!canType || sending || away || text === '') return;
    // They arrived this moment: the effect below lets them go.
    if (wentAlong.current === text && refusal === undefined) return;
    const box = composer();
    if (box === null) return;
    box.replaceDraft([box.draft().trim(), text.trim()].filter(part => part !== '').join('\n\n'));
    setText(() => '');
  }, [canType, composer, sending, away, setText, text, refusal]);
  /** Whether words stand in the message box. */
  const [typedWords, setTypedWords] = useState(false);
  /** The words in the box, as it last said them. */
  const [heard, setHeard] = useState('');
  /** What stands in the item's own fields or ticks now: the arrow of the message box sends it, with the words and the files. */
  const [filled, setFilled] = useState<Extract<AgendaRoundReply, { readonly type: 'form' | 'got-it' }> | undefined>(
    undefined,
  );
  const tellFilled = useCallback((reply: AgendaRoundReply | undefined): void => {
    setFilled(reply?.type === 'form' || reply?.type === 'got-it' ? reply : undefined);
  }, []);
  useEffect(() => {
    setTypedWords((composer()?.draft().trim() ?? '') !== '');
  }, [composer]);
  const onDraft = useCallback((typed: string): void => {
    setTypedWords(typed.trim() !== '');
    setHeard(typed);
  }, []);
  const askAbout = useCallback(
    (label: string, part: string): void => {
      const box = composer();
      box?.replaceDraft(composeQuotedDraft(box.draft(), sectionQuote(label, part)));
      setWanted(null);
    },
    [composer],
  );

  /** When a Later with no other word comes back: this device's own choice (Settings), the same as in the deck. */
  const sorting = useSortPreferences();
  const usualLater = (now: Date): Date => laterUntil(sorting.later, now);
  /** In a deck the page's clock and "…" put the item off through the deck: its lock, its line, Change and Undo. */
  const byDeck = deck?.laterAt !== undefined;
  /** In Sort quickly nothing but the X can be pressed while an answer is on its way or the item is new. */
  const deckHead = useContext(DeckHeadContext);
  const still = deckHead?.still;
  /** This page has put the round off once: its etag has moved, so the next Later reads it again. */
  const parked = useRef(false);
  // An ask this page saw OPEN that its writer then closes with the owner's yes (a repository's commands approved on the page): at THAT
  // moment, and only if nothing is unsent, the page leaves by itself and the place it goes back to says "Approved: <title>". With words
  // or a file unsent, or a send on its way, it stays, says so on itself, keeps every word usable, and never leaves later by itself.
  // A closed ask opened from the Log never leaves.
  const sawOpen = useRef(false);
  const wordsNow = useRef(words);
  wordsNow.current = words;
  // Words kept on this device for this item (under Change, or a half-filled form) are unsent too; read when the ask closes, so a late render never misses them.
  const keptNow = useRef((): boolean => false);
  keptNow.current = (): boolean =>
    changeWords.trim() !== '' ||
    (readyRound === undefined
      ? false
      : [
          `${daemon}/${readyRound.id}/form/${readyRound.agenda.rounds.length}`,
          itemDraftKey(daemon, id, currentRound(readyRound)),
        ].some(key => peekKept(runtime.store, key).trim() !== ''));
  const [approvedStays, setApprovedStays] = useState<string | null>(null);
  useEffect(() => {
    if (shown === undefined) return;
    if (shown.state === 'open') {
      sawOpen.current = true;
      return;
    }
    // A value that was given is no yes to a document: its own card says "Sent", and the page stays. So does a card that says what the yes has begun.
    if (
      !sawOpen.current ||
      shown.closeReason !== 'approved' ||
      shown.type === 'input' ||
      staysAfterYes(shown) ||
      deck !== undefined ||
      !here.current
    )
      return;
    sawOpen.current = false;
    // The page cannot know the draft when the message box belongs on it but is not mounted, or has not said yet whether it is usable.
    const cannotKnow = drawsComposer && usable !== false && (composer() === null || usable === undefined);
    const unsent =
      cannotKnow ||
      wordsNow.current() !== '' ||
      keptNow.current() ||
      composer()?.holdsMore?.() === true ||
      giving.current;
    if (unsent) {
      setApprovedStays(shown.title);
      return;
    }
    noteApproved(shown.title);
    // A card another plugin draws answers by its own route and waits for it; from then on it goes the way of every answer.
    (onAnswering?.() ?? onBack)();
  }, [shown, deck, onBack, onAnswering, composer, drawsComposer, usable, giving, here]);
  /** The item is the yes to a plan: its text stands in the first tab, and Approve is that yes. */
  const planPage = round.kind === 'ready' ? itemPageOf(round.round) : undefined;
  const planOn = usePlanAsk(
    runtime,
    id,
    // An item with no page of its own has no tabs: it says the plan in its own words, as it always did.
    planPage === undefined ? undefined : shown,
    planPage?.tabs.some(isPlanCopy) === true,
    useSlotHasUsablePanels(daemon, AGENDA_ITEM_WORK_SLOT),
  );
  /** The tab of the item that stands open, and the one a press in the page asks for. */
  const [itemTab, setItemTab] = useState('');
  const [goTab, setGoTab] = useState<
    { readonly item: string; readonly tab: string; readonly turn: number; readonly atTop?: boolean } | undefined
  >(undefined);
  const goTo = (tab: string, atTop = false): void =>
    setGoTab(held => ({ item: id, tab, turn: (held?.turn ?? 0) + 1, atTop }));
  /**
   * The yes to a document stands on the item that shows it: whoever comes by its own address (a buzz, an old link) is led to that item. Only as the page opens:
   * nobody is taken off a page they read or type on.
   */
  const led = useRef<string | undefined>(undefined);
  const standsOn = round.kind === 'ready' && round.round.state === 'open' ? round.round.on : undefined;
  const opened = round.kind === 'ready' && subject !== undefined;
  useEffect(() => {
    if (!opened || led.current === id) return;
    led.current = id;
    if (standsOn !== undefined && deck === undefined) onItem?.({ ...subject, id: standsOn });
  }, [opened, id, standsOn, deck, onItem, subject]);
  /** What is approved on this item: one thing at the bottom, several each in its own tab (`item/item-acts.tsx`). */
  const acts = useItemActs(runtime, round.kind === 'ready' ? round.round : undefined, readAgain, {
    holds: () => boxHolds(composer()) ?? (composer()?.messageWith === undefined ? tooLong(words()) : undefined),
    // The program keeps the words of a yes and opens no file: with a file in the box all of it follows as a message.
    take: inAnswer => goingAlong(inAnswer && composer()?.holdsMore?.() !== true),
    taken: said => {
      // What stood there was true of an item that still waited.
      setHint(null);
      if (said !== '' && text.trim() === said) setText(() => '');
      else emptyBoxOf(composer(), true, said);
    },
  });
  const act = round.kind !== 'ready' ? undefined : bottomAct(acts);
  useItemCloses({
    daemon,
    subject: deck === undefined ? subject : undefined,
    given: sending || away || (phase.kind === 'sent' && !phase.maybe),
    shown,
    round: roundRead,
    ferret,
    chat: ferret !== undefined && overOwnChat === `${daemon}/${ferret}` ? links.chat(daemon, ferret) : undefined,
    box: composer,
    answering: () => sending || giving.current || away || acts.busy || (phase.kind === 'sent' && phase.maybe),
  });
  /**
   * A page that was left right at the press never emptied its box. The words that an answered act took are no draft any more: they leave the box as the item is
   * opened again. Words begun on this page are new ones, also when they read the same.
   */
  useEffect(() => {
    const box = composer();
    const draft = box?.draft().trim() ?? '';
    if (box === null || draft === '' || heard === '' || box.holdsMore?.() === true || box.begunAt?.() !== undefined)
      return;
    const hung = round.kind === 'ready' ? round.round.hung : undefined;
    if (tookWords(hung, draft)) box.replaceDraft('', { focus: false });
  }, [composer, heard, round]);
  /** The Requests it shows. One alone: its card stands under "Now" and its own buttons at the bottom, whatever tab is open. */
  const requests = itemRequestsOf(round.kind === 'ready' ? round.round : undefined, acts);
  useReadWhenOver(daemon, requests.each, readAgain);
  const [requestPlace, setRequestPlace] = useState<HTMLElement | null>(null);
  /** A Request was answered on this very item, so its words were in front of him: when nothing waits here any more, the item is read as well (one press, not two). */
  const [pressedOn, setPressedOn] = useState<AnsweredHere>(NOTHING_HERE);
  const wordsStood = useWordsStood(id, round.kind === 'ready' ? round.round.etag : undefined);
  const requestPressed = (request: string): void => {
    // Words that have only just come under his finger are not read: nothing is noted, so the item's Got it stays his own press, unless he presses again later.
    if (round.kind === 'ready' && wordsStood()) setPressedOn(before => pressedHere(before, round.round.etag, request));
  };
  const requestAnswered = (request: string, only?: 'yes'): void =>
    setPressedOn(before => answeredHere(before, request, only));
  /** The last Request is over: Got it comes to the place where its buttons were, and takes no press of the same double tap. */
  const gotItLive = useLiveAfter(requests.waits ? undefined : id, STOOD_STILL.ms);
  /** The open tab holds something with buttons of its own. While that waits nothing else of the item stands at the foot: no two rows over each other. */
  const ownFoot = footOfTab(round.kind === 'ready' ? round.round : undefined, itemTab, acts, requests);
  const overLive = useLiveAfter(ownFoot === 'over' ? `${id}:${itemTab}` : undefined, STOOD_STILL.ms);
  /** What the item still waits for comes back where those buttons were a moment ago, and takes no press of the same double tap. */
  const footLive = ownFoot !== 'over' || overLive;
  const [answersBelow, setAnswersBelow] = useState<number>();
  /** The keys an open round keeps its half-filled answers under. */
  const roundKeys = (held: AgendaRound): readonly string[] => [
    itemDraftKey(daemon, id, currentRound(held)),
    `${daemon}/${held.id}/form/${held.agenda.rounds.length}`,
  ];
  /** The words went with the answer: they leave the message box, unless something else was typed meanwhile. */
  const emptyBox = (said: string): void => {
    // Words that go with the item to its ferret take the files too, also where an answer does not (`writeOn`).
    if (text.trim() === '') emptyBoxOf(composer(), takesFiles || boxWords(composer(), true) === said, said);
  };
  // It arrived while this page was open on it: what the item says now is read at once.
  const wasAway = useRef(away);
  useEffect(() => {
    if (wasAway.current && !away) {
      const went = wentAlong.current;
      // Taken back before it was sent: its words are a draft again, and stand in the box.
      if (runtime.answers.wasUndone(daemon, id)) setText(typed => typed || peekKept(runtime.store, wordsKey));
      else if (refusal === undefined && went !== undefined) setText(typed => (typed === went ? '' : typed));
      readAgain();
    }
    if (!away) wentAlong.current = undefined;
    wasAway.current = away;
  });
  const give = async (
    key: string,
    body: ReturnType<AskAnswer['body']>,
    said = '',
    sent?: Sent,
    counted?: () => void,
  ): Promise<void> => {
    // An older form's picks (its key is the form's own), and what an open round keeps: Not needed, Skip and every other act end it for good.
    const keys = [`${daemon}/${id}/form`, ...(readyRound === undefined ? [] : roundKeys(readyRound))];
    await giveAct(key, body, { said, keys, taken: () => setHint(null), counted }, sent);
  };
  /** The version of what is asked that stands on the screen: an answer the box gives is for this one and no other. */
  const askedAt = roundRead?.etag ?? (shown === undefined ? undefined : `v${String(shown.version)}`);
  /** An answer that needs words was pressed and the box is empty: the box asks for them, and its own Send gives that answer. */
  const askInBox = (wanted: Omit<Wanted, 'at'>): void => {
    if (askedAt === undefined) return;
    setHint(canType ? null : `Write it in the box below, then press ${wanted.label}.`);
    setWanted({ ...wanted, at: askedAt });
    const box = canType ? composer() : null;
    box?.replaceDraft(box.draft());
  };
  /** Presses one answer with the words that are typed; an answer that needs words asks for them first, in the composer. */
  const press = (answer: AskAnswer): void => {
    const held = heldBack();
    if (held !== undefined) {
      setHint(held);
      return;
    }
    if (answer.needsText && words() === '') {
      askInBox({ key: answer.key, label: answer.label, ask: 'What is not good?' });
      return;
    }
    const { said, counted } = answer.needsText
      ? { said: words(), counted: undefined }
      : goingAlong(true, choicePressed(answer));
    void give(answer.key, answer.body(said), said, choiceSent(answer.label), counted);
  };
  /** The deck's lock was taken when "Mark all as done" was pressed, before the answer itself. */
  const deckHeld = useRef(false);
  /** The press of "Mark all as done": the deck locks now, not after the ticks (a swipe in between could otherwise lose the answer). */
  const working = (on: boolean): boolean => {
    if (deck === undefined) return true;
    if (on) {
      if (deckHeld.current) return true;
      if (deck.onSending(id) === false) return false;
      deckHeld.current = true;
      return true;
    }
    // The ticks did not all come back: nothing is sent, and the deck opens again.
    if (deckHeld.current) {
      deckHeld.current = false;
      deck.onRefused(id);
    }
    return true;
  };
  /**
   * ONE SEND TAKES EVERYTHING (Kirin, 2026-12-26): what a ferret asked is answered with the pick or the fields AND the typed words AND the files,
   * whichever of them he pressed (`goingAlong`). A Later is no answer: the words stay.
   */
  const choose = async (held: AgendaRound, picked: AgendaRoundReply): Promise<void> => {
    if (giving.current) {
      working(false);
      return;
    }
    const stays = heldBack();
    if (stays !== undefined) {
      working(false);
      setHint(stays);
      return;
    }
    const inAnswer =
      takesWords(subject?.raisedBy, held) ||
      goesWithWords(held, picked) ||
      (picked.type === 'choice' && asksForWords({ raiser: subject?.raiser }, picked.choice));
    // Only a box of the page's own has no other way for them; and a form with nothing in it is answered by its words alone.
    const alone = picked.type === 'form' && Object.keys(picked.values).length === 0;
    const over =
      inAnswer && picked.type !== 'later' && (alone || composer()?.messageWith === undefined)
        ? tooLong(words())
        : undefined;
    if (over !== undefined) {
      working(false);
      setHint(over);
      return;
    }
    const { said: along, counted } =
      picked.type === 'later'
        ? { said: '', counted: undefined }
        : goingAlong(inAnswer, picked.type === 'choice' ? picked.choice : undefined);
    const reply = withWords(picked, along);
    const said = reply.type === 'words' ? reply.text : along !== '' && reply !== picked ? along : undefined;
    // Words alone leave what is kept for the round where it is: nothing stood in a field, but words of a question that went may still wait there.
    const keys = reply.type === 'words' ? [] : roundKeys(held);
    await giveReply(
      held,
      reply,
      {
        said,
        keys,
        taken: () => {
          deckHeld.current = false;
          setHint(null);
          // Words of an earlier question that the box has not taken yet do not go with this answer, so they are not forgotten with it either.
          if (reply.type !== 'words')
            setAside({ owner: runtime.store, daemon, read: held, page: itemPageOf(held), sent: along });
        },
        counted,
      },
      // A to-do's "Mark all as done" took the deck's lock when it was pressed (it waits for its ticks first): that lock is this send's.
      deckHeld.current,
    );
  };
  /** Change on the Board's question: it goes with the words in the box; with none the box asks what should change. */
  const pressChange = (held: AgendaRound, choice: string, label: string): void => {
    const stays = heldBack();
    if (stays !== undefined) setHint(stays);
    else if (words() === '') askInBox({ key: choice, label, ask: CHANGE_LABEL, empty: true });
    else void choose(held, { type: 'choice', choice });
  };
  /** An older form's answer, with the words and the files; the sentence why nothing was sent, when nothing was. */
  const sendOlderForm = (reply: FormReply): string | undefined => {
    if (shown === undefined || olderForm.state !== 'ready') return undefined;
    const held = heldBack();
    if (held !== undefined) return held;
    const said = words();
    // A stale "words" flag must never send every field skipped: nothing picked and nothing written is nothing.
    if (Object.keys(reply.values).length === 0 && said === '') return undefined;
    const made = formAnswer(shown, olderForm.fields, reply, said);
    if ('over' in made) return `Too long by ${made.over} characters: shorten your words, nothing was sent.`;
    void give('form', made.body, said, { sent: 'form' });
    return undefined;
  };
  // What he typed for an earlier round and never sent stands in this one again, before its form is first drawn; on a closed item it is among the
  // words that were not sent (`UnsentWords`). NEVER AT A CHOICE that is open (its yes may allow something): there every earlier entry stays where
  // it is, untouched by the press, until a round that is none.
  const readyNow = round.kind === 'ready' && agenda ? round.round : undefined;
  const roundKey = readyNow === undefined ? undefined : `${readyNow.id}#${currentRound(readyNow)}`;
  const takesBack =
    readyNow !== undefined &&
    takesWords(subject?.raisedBy, readyNow) &&
    readyNow.action.type !== 'choice' &&
    readyNow.action.type !== 'later';
  const closedNow = readyNow !== undefined && !roundIsOpen(readyNow);
  if (readyNow !== undefined && (takesBack || closedNow) && brought.current !== `${roundKey} ${closedNow}`) {
    brought.current = `${roundKey} ${closedNow}`;
    bringForward({ owner: runtime.store, daemon, read: readyNow, page: itemPageOf(readyNow), wordsOf: sectionWords });
  }
  useWordsBack({
    owner: runtime.store,
    daemon,
    read: readyNow,
    page: readyNow === undefined ? undefined : itemPageOf(readyNow),
    may: canType && !sending && !away && takesBack,
    composer,
    heard,
  });
  // Once, and only where a box can hold them; on a closed item they are among the words that were not sent (`UnsentWords`).
  useEffect(() => {
    if (changeWords.trim() === '' || readyNow === undefined || closedNow || !mayAnswer || sending || away) return;
    const box = canType ? composer() : null;
    if (box !== null) box.replaceDraft(inLines(box.draft().trim(), changeWords.trim()), { focus: false });
    else if (ownBox) setText(typed => inLines(typed.trim(), changeWords.trim()));
    else return;
    setChangeWords(() => '');
    forgetKept(runtime.store, changeKey);
    forgetKept(runtime.store, changeOpenKey(daemon, id));
  });
  /** The tasks this item names: with its ferret, what a Later can wait for beside its last time (`lib/item-waits.ts`). */
  const itemTasks = readyNow?.agenda.links?.tasks ?? NO_TASKS;
  const mayWait = mayAnswer && shown?.state === 'open' && shown.request === undefined;
  const canWait = useCanWait(
    runtime.client,
    mayWait && (!agenda || readyNow !== undefined) ? id : undefined,
    itemTasks,
    `${String(shown?.version ?? 0)}:${shown?.waiting ?? ''}`,
  );
  const { waits, again: readWaitsAgain } = useItemWaits(runtime);
  const whyBack = waits.backs.find(each => each.ask === id)?.said;
  const width = usePageWidth();
  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    // A menu drawn over the page still bubbles its keys here (a portal): they are the menu's.
    if (event.key !== 'Escape' || event.defaultPrevented || !(event.target instanceof Node)) return;
    if (!event.currentTarget.contains(event.target) || ownsKeys(event.target)) return;
    // An open menu (Later) closes first; its own listener hears the key after this one.
    if (event.currentTarget.querySelector('[aria-haspopup][aria-expanded="true"]') !== null) return;
    event.preventDefault();
    onBack();
  };

  if (subject === undefined) {
    return (
      <section
        aria-label="Open ask"
        className="fy-page-fill fy-ask-page"
        data-ask-page=""
        {...width}
        onKeyDown={onKeyDown}
      >
        <article className="fy-ask-sheet">
          <AskHead
            closeLabel={closeLabel}
            onClose={onBack}
            title={read.kind === 'reading' ? 'Opening…' : read.kind === 'gone' ? 'Not here any more' : 'Not read'}
          />
          <p className="fy-ask-page__line" role={read.kind === 'reading' ? 'status' : 'alert'}>
            {read.kind === 'reading'
              ? 'Reading…'
              : read.kind === 'gone'
                ? 'That ask isn’t on this machine any more.'
                : 'Couldn’t read that ask.'}
          </p>
        </article>
      </section>
    );
  }

  if (topicAt !== undefined) return null;

  // A topic opens here from an old link or the search: while topics are off it says that, and shows nothing of the topic.
  if (topicsOff && subject.type === 'topic')
    return (
      <section
        aria-label="Open ask"
        className="fy-page-fill fy-ask-page"
        data-ask-page=""
        {...width}
        onKeyDown={onKeyDown}
      >
        <article className="fy-ask-sheet">
          <AskHead closeLabel={closeLabel} onClose={onBack} title="Topics are off" />
          <p className="fy-ask-page__line" data-topics-off="" role="status">
            {TOPICS_OFF_LINE}
          </p>
        </article>
      </section>
    );

  const open = subject.state === 'open';
  if (open) sawItOpen.current = true;
  // Facts still on their way hold the answers back: a rewritten ask is never approved beside what the last version said.
  const sendable =
    mayAnswer &&
    !away &&
    phase.kind !== 'sending' &&
    phase.kind !== 'sent' &&
    tabs.state !== 'reading' &&
    later?.busy !== true;
  const who = ferretLabel(names, ferret);
  /** He came back to an item he answered: where his answer is. A refusal and a doubt say it in their own words. */
  const stayedSays =
    stayed === null || phase.kind === 'refused' || (phase.kind === 'sent' && phase.maybe)
      ? undefined
      : phase.kind === 'sending'
        ? 'Sending…'
        : `Sent${subject.raisedBy === 'agent' && who !== undefined ? ` to ${who}` : ''}.`;
  // In a sheet that is not over THIS ferret's own chat (another ferret's chat, another page, a cold link) the head names the ferret.
  // Where the message box is drawn it says so itself ("Reply to <name>..."): said once.
  /** Opened from that very chat, the X leads there and no press more is needed. */
  const toChat =
    fromItsChat || ferret === undefined || shown === undefined || subject.type === 'topic'
      ? undefined
      : (): void => openInChat(shown, ferret);
  const namesFerret =
    !(drawsComposer && usable !== false) &&
    overOwnChat !== undefined &&
    overOwnChat !== `${daemon}/${ferret ?? ''}` &&
    who !== undefined;
  const drawn =
    shown === undefined || (from === undefined && !drawnWithoutFerret(shown.raiser))
      ? {}
      : askFormFor(daemon, shown, from ?? { ferret: '', ferretName: '' });
  // A closed approval of repository files (or of a Loops watch or stopped loop) is a record: what was asked about, never the live card, which could approve what is there now.
  const forms: ReturnType<typeof askFormFor> =
    !open && (shown?.raiser === 'mcp' || shown?.raiser === 'loops') && drawn.planForm !== undefined ? {} : drawn;
  /** Another plugin draws this ask's own part: it says the background itself. */
  const owned = forms.planForm !== undefined || forms.inputForm !== undefined || forms.details !== undefined;
  /** The plugin that owns the answer draws its own controls: a generic button or box beside them would answer past it. */
  const answersItself = forms.planForm !== undefined || forms.inputForm !== undefined;
  const card = owned ? (
    <>
      {forms.details}
      {forms.planForm}
      {forms.inputForm}
    </>
  ) : undefined;
  const answers = shown === undefined || !open || answersItself || olderForm.state !== 'none' ? [] : askAnswers(shown);
  /** An ask that is answered in words has one answer, and the composer's own Send is it. */
  const inWords = answers.length === 1 && answers[0]?.needsText === true ? answers[0] : undefined;
  /** A part of the program takes the words as they are, so a question about a part of its item is no answer: it goes to the ferret as a message. */
  const questionOnly = inWords !== undefined && quotesPart(heard);
  const recommended = recommendedOf(
    // Our own "Check the pull request first." is what the card is for.
    mergeQuestion.holdsYes ? undefined : shown?.recommendation,
    answers.map(answer => answer.label),
  );
  const right = { raiser: subject.raiser, raiseKey: shown?.raiseKey };
  /** A yes to a push, a command, a tool, a permission, or a merge past its box: it is off only while its text is not loaded; a no never is. What another plugin draws says itself what it allows. */
  const allowsHere = isRight && !agenda && !owned && !mergeQuestion.holdsYes && answers.length > 0;
  /** Rewritten words bring NEW buttons: a finger that was down on the old one, however long, lifts on nothing. */
  const answersKey = isRight ? `answers-${shown?.version}` : 'answers';
  const isHeldBack = (label: string): boolean =>
    (mergeQuestion.yesWaits && label === 'Yes') || (allowsHere && !allowed.allowed && !NO_LABELS.includes(label));
  const details = new Map((shown?.options ?? []).map(option => [option.label, yesWords(right, option, now)]));
  /** A question whose yes can last: its two short answers, the plain yes and the no, share one line, so that all are seen at once on a phone. */
  const lasting = answers.some(answer => answerEnd(right, answer.label, now) !== undefined);
  const readyRound = agenda && round.kind === 'ready' ? round.round : undefined;
  /**
   * Typed words answer this item (the owner, 2026-12-25: a reply lets it sleep); they are its answer, not a message about it. While a yes waits on it they
   * are a message: the item stays awake, and its Approve with it.
   */
  const wordsAnswer =
    open && readyRound !== undefined && !yesWaits(acts, requests) && takesWords(subject.raisedBy, readyRound);
  /** The arrow of the message box sends the item's fields and ticks too; where no box stands (or none can take words) they need a button. */
  const byArrow = canType && open && text === '';
  /** A ferret's item whose round is not read yet: nobody knows whether Send answers it, so Send waits. */
  const roundUnread = open && agenda && subject.raisedBy === 'agent' && readyRound === undefined;
  // An item page decides who draws the answers by its TYPE, never by the round's action: a to-do and a long form are answered by their own
  // parts (ticks and Mark all as done, sections and Send), so this page draws no choice and no round form for them.
  const itemPage = readyRound === undefined ? undefined : itemPageOf(readyRound);
  const itemAnswers = answeredInParts(readyRound);
  /** A form that asks ONE question with options is answered by the press on one, like every other question (`lib/one-question.ts`). */
  const one = open && !itemAnswers ? oneQuestion(readyRound) : undefined;
  /**
   * Words here press nothing (a yes waits, or only a press counts) and the ferret can read them: they go to it with the item, by the item's own door, and the
   * item is with the ferret from then on (`lib/with-ferret.ts`). Its buttons stay.
   */
  const writes =
    open &&
    mayAnswer &&
    shown !== undefined &&
    ferret !== undefined &&
    ferretReads(shown) &&
    (!agenda || readyRound !== undefined) &&
    !wordsAnswer &&
    (inWords === undefined || questionOnly) &&
    olderForm.state !== 'ready';
  /** The answer the message box gives now, for the words that answer needs. */
  const wantedNow = open && mayAnswer && wanted !== null && wanted.at === askedAt ? wanted : undefined;
  /** What the owner ALLOWS with a press (a permission, a Request's yes) is never behind "More" while the press is in sight. */
  const allows = allowsSomething(shown?.type, readyRound);
  /** A PROGRAM asks (not a ferret's own item): a permission, a merge or push question, a sign-in, a Request, a program's item. */
  const program = shown !== undefined && (subject.raisedBy !== 'agent' || allows || readyRound?.request !== undefined);
  /** "What you wanted" / "The ferret's own idea" are true only of a ferret's own item WITH a page and no Request; anywhere else the card is "What this is about", words as written. */
  const notWanted =
    shown !== undefined &&
    !(itemPage !== undefined && subject.raisedBy === 'agent' && readyRound?.request === undefined);
  /** An item a FERRET raised for itself: only there does a merge card stand among the words, and may a link show its words alone. */
  const ferretsOwn = shown !== undefined && ownTabsDraw(shown, readyRound?.request);
  const whose = ferretsOwn ? { by: 'ferret' as const } : {};
  /** A held configuration change is opened, never answered here: one button, which opens its Request over the page. */
  const heldChange =
    open && subject !== undefined && isHeldChange({ raiser: subject.raiser, raiseKey: shown?.raiseKey });
  // A "Got it" is no answer to something that waits for a yes: while one does, the item has no button of its own.
  const actFirst = readyRound?.action.type === 'got-it' && yesWaits(acts, requests);
  const requestFoot =
    requests.bottom === undefined ? null : (
      <div className="fy-dock-request" data-dock-request="">
        <div ref={setRequestPlace} />
      </div>
    );
  const readHere =
    open &&
    readWithRequest(pressedOn, readyRound, requests) &&
    readyRound?.action.type === 'got-it' &&
    itemPage?.type === 'got-it' &&
    !actFirst;
  const readWithIt = (): void => {
    setPressedOn(NOTHING_HERE);
    // Words or files wait in the box: he is not done with the item, so its Got it stays his own press.
    if (readyRound !== undefined && words() === '' && !anew.changed && heldBack() === undefined)
      void choose(readyRound, { type: 'got-it' });
  };
  // The card below shows the pull request, so beside it stands who asks and how far a yes goes; Git accounts' own words stay whole under Details.
  const besideCard = mergeQuestion.tells ? mergeWordsBeside(subject.title, shown?.why, mergeQuestion.stand) : undefined;
  /** What this question can be answered with, by a device that may. */
  const offered: readonly AskChoice[] = heldChange
    ? [{ key: 'open-held', label: OPEN_HELD_LABEL, onPress: () => openRequest({ daemon, ask: subject.id }) }]
    : readyRound !== undefined && open
      ? itemAnswers || actFirst
        ? []
        : (
            one?.choices(reply => void choose(readyRound, reply)) ??
            roundChoices(readyRound, reply => {
              // In a deck a round's own Later carries a time too (the deck's default), never the daemon's 14 days.
              if (reply.type === 'choice' && asksForWords(subject, reply.choice))
                pressChange(readyRound, reply.choice, labelOf(readyRound, reply.choice));
              else if (reply.type !== 'later') void choose(readyRound, reply);
              else void choose(readyRound, { type: 'later', until: usualLater(new Date()).toISOString() });
            })
          ).map(choice =>
            (planOn?.canApprove === false && choice.key === PLAN_YES) || (requests.each.length > 0 && !gotItLive)
              ? { ...choice, held: true }
              : choice,
          )
      : inWords !== undefined && !ownBox
        ? []
        : answers
            .filter(answer => !mergeQuestion.holdsYes || answer.label !== 'Yes')
            .map(answer => ({
              key: answer.key,
              label: yesSays(shown ?? {}, answer.label, besideCard?.yes),
              detail: details.get(answer.label),
              recommended: answer.label === recommended.label,
              // Merge on the card is the main button; No beside it is never the bright one.
              tone: mergeQuestion.holdsYes ? 'calm' : answerTone(right, answer.label),
              held: isHeldBack(answer.label),
              allows: allowsHere && !NO_LABELS.includes(answer.label),
              half: lasting && details.get(answer.label) === undefined,
              onPress: () => press(answer),
            }));
  const choices = heldChange || mayAnswer ? offered : [];
  const need = shown === undefined ? undefined : needOf(shown);
  const contextFirst = open && owned && shown !== undefined && contextStandsFirst(shown);
  const background =
    shown === undefined || (owned && !contextFirst) || agenda ? undefined : backgroundOf(shown.context);
  const where = tabs.tabs.filter(isWhereTab);
  /** Every part once: words that stand in the title or in a part above are not drawn again (`saidOnce`). */
  // A CLOSED secure entry says only what is true: it is closed. The list's fixed sentence ("A secure entry is waiting: open it to
  // fill it in") and the two cards under it ask for something that can no longer be done; no ferret's own text is shown for it.
  const closedPlain = subject.title === PLAIN_INPUT_SUBJECT;
  const closedEntry =
    subject.type === 'input' && subject.state !== 'open' && (closedPlain || subject.title === INPUT_LIST_SUBJECT);
  const title = closedEntry
    ? closedPlain
      ? 'Answer for a ferret'
      : 'Secure entry'
    : plainTitle(cardHere && cardTitle !== undefined ? cardTitle : subject.title);
  /** What it is about stands in the box of what is asked, over its buttons: a press there ALLOWS something and rests on those words. */
  const boxed = readyRound !== undefined && itemPage === undefined && allows;
  // The cards over the tabs, and what is left for "Now". A card that only says the title again is not drawn: the title is then shown whole.
  const top =
    readyRound === undefined ? undefined : itemTop({ round: readyRound, page: itemPage, title, notWanted, boxed });
  const askWords = owned || closedEntry ? undefined : need;
  /**
   * Whether the item has a "What I need from you" card at all: every item that asks something does (its words, else its title); a notice asks nothing and a
   * topic only stands there. A CLOSED item keeps its question until "Your answer" says it (a later piece): without it nothing would say what was asked.
   */
  const readWhole = shown !== undefined && (!agenda || readyRound !== undefined);
  // Until the item is read whole (a read still running, a read that failed, an agenda whose round is not read) nothing is known of what it asks: the title must
  // never pose as the need of a permission or a merge. The type comes from the subject (the row this device holds), not from the whole read.
  // A notice asks nothing, unless it carries words of what to do ("Sign in again on Settings, then press Got it"): then those words are its ask.
  const asks = readWhole && subject.type !== 'topic' && (subject.type !== 'notice' || need !== undefined);
  const once = saidOnce(
    title,
    readyRound !== undefined && top !== undefined
      ? { ...roundWords(readyRound, askWords, top, boxed), asks }
      : {
          // The merge card says all of it, read from GitHub now: the ferret's name stands in the title.
          about: cardHere || closedEntry || mergeQuestion.holdsYes ? undefined : (besideCard?.line ?? shown?.why),
          need: askWords,
          where: where[0]?.body,
          background,
          asks,
        },
  );
  /** A NOTICE (a program's item whose only answer is Got it, no round and no tabs): its boxes are never folded, and its Got it stays at the foot of the window. */
  const wholeNotice = shown?.type === 'notice' && readyRound === undefined;
  const more = tabs.tabs.filter(tab => !isWhereTab(tab) && !isLinksTab(tab) && !(allowsHere && !isMoreTab(tab)));
  const given = tabs.tabs.filter(isLinksTab);
  /** A notice is read and a topic only stands there, so neither is put off; a plugin that takes the answer itself offers its own No (MCP's cards have none). */
  const putOff =
    open &&
    shown !== undefined &&
    shown.type !== 'notice' &&
    shown.type !== 'topic' &&
    (forms.planForm === undefined || ['mcp', 'ferrets', 'loops'].includes(shown.raiser ?? ''));
  /** The card of a watch has its own Not needed, which stops the watch; the page's would close the question and leave the watch waiting. */
  const ownNo = forms.planForm !== undefined && shown?.raiser === 'loops';
  /**
   * LATER from the clock or "…": an answer like any other, never held back by the words in the box: the page goes on to the next item, and
   * the line over that one says when this one is back. A frame with no next item (and a device that keeps nothing) keeps the page, which
   * then offers Change and Undo; a refusal or a doubt says so in words.
   */
  /** Puts the item off until `until` (an instant), or brings it back (`null`): an agenda round by its own reply, the rest by the owner's snooze. */
  const laterWith = async (until: string | null): Promise<PostedAnswer> => {
    if (!agenda) return await laterAct(runtime, daemon, subject, undefined, until);
    if (readyRound === undefined) throw new Error('The item could not be read.');
    const seen = { round: readyRound, again: parked.current };
    // Set before it goes: a Later nobody knows about may have moved the etag too.
    if (until !== null) parked.current = true;
    const posted = await laterAct(runtime, daemon, subject, seen, until);
    posted.outcome.then(() => here.current && setRoundTurn(turn => turn + 1)).catch(() => undefined);
    return posted;
  };
  const snooze = async (until: Date | null, keep: LaterState | null, on?: WaitOffer): Promise<void> => {
    // ONE ACT AT A TIME: an answer and a Later never travel together.
    if (subject === undefined || giving.current) return;
    giving.current = true;
    const go = until === null || deck !== undefined ? undefined : onAnswering?.();
    setLaterNote(null);
    setLater(held => (held === null ? { at: until ?? new Date(), busy: true } : { ...held, busy: true }));
    try {
      // What it waits for goes first: were it refused, nothing would be put off.
      if (until !== null && on !== undefined) {
        await putWait(runtime.client, id, on, until.toISOString(), itemTasks);
        readWaitsAgain();
      }
      const posted = await laterWith(until?.toISOString() ?? null);
      if (until !== null && go !== undefined && posted.kept) {
        // The Undo goes after the Later, never before it: only one that arrived can be undone.
        noteLater(plainTitle(subject.title), backAt(until, new Date()), () =>
          posted.outcome
            .catch(() => undefined)
            .then(() => laterWith(null))
            .then(undone => undone.outcome),
        );
        if (here.current) go();
        return;
      }
      const outcome = await posted.outcome;
      if (outcome === 'maybe') {
        // Nobody knows it arrived: only a Later the machine confirmed says "Back at"; this one says it is not sure.
        setLaterNote(NOT_SURE);
        setLater(keep === null ? null : { ...keep, busy: false });
      } else setLater(until === null ? null : { at: until, busy: false, on });
    } catch (failure) {
      setLater(keep === null ? null : { ...keep, busy: false });
      setLaterNote(failureWords(failure));
      runtime.answers.seen(daemon, id);
      reload();
    } finally {
      giving.current = false;
    }
  };
  /** Only a notice has no clock; an agenda round is put off by its own reply, which needs the round read and open. */
  const takesLater = putOff && (!agenda || (readyRound !== undefined && roundIsOpen(readyRound)));
  const canLater = takesLater && sendable;
  /**
   * Sort quickly: the one thing a swipe can do for this item, a Later the machine takes; `null` where it cannot. The deck holds its own
   * lock, so an act on its way does not take it away: the Undo and the Change of that very Later go through it.
   */
  const deckLater: LaterAct | null =
    deck === undefined || !open || !takesLater || tabs.state === 'reading' ? null : laterWith;
  /** Not needed closes at this press; the line that says so holds the Undo (`not-needed.ts`). */
  const closeAsNotNeeded = (): void => {
    if (shown === undefined) return;
    const held = heldBack();
    if (held !== undefined) {
      setHint(held);
      return;
    }
    const said = shown.type === 'input' ? '' : words();
    void give('not-needed', notNeededBody(shown, said), said, { sent: 'closed' });
  };
  const copyLink = (): void => {
    // The item's own address: in a deck the page's is the list's.
    const own = new URL(links.ask(daemon, boardOf(subject), subject.id), window.location.origin);
    void navigator.clipboard?.writeText(own.href).then(
      () => setHint('Link copied.'),
      () => setHint('Could not copy the link.'),
    );
  };
  /** What is on screen, in one word: the item's version and its round's. The deck puts off only what was seen. */
  const seenVersion = `${shown?.version ?? 0}:${readyRound?.etag ?? ''}`;
  const tools =
    open && shown !== undefined ? (
      <AskTools
        disabled={!sendable}
        laterAt={usualLater}
        laterTitle={deckHead?.laterTitle}
        onChanges={hasChanges ? () => setChangesOpen(true) : undefined}
        onAskAbout={canType ? () => askAbout('About', plainTitle(subject.title)) : undefined}
        onCopyLink={copyLink}
        onWait={on => {
          const until = lastTime(new Date());
          if (deck === undefined) void snooze(until, later, on);
          else
            void putWait(runtime.client, id, on, until.toISOString(), itemTasks).then(
              () => deck.laterAt?.({ id, version: seenVersion }, until),
              failure => setLaterNote(failureWords(failure)),
            );
        }}
        waits={canWait}
        onLater={
          canLater && deck === undefined
            ? at => void snooze(at, later)
            : canLater && byDeck
              ? at => deck?.laterAt?.({ id, version: seenVersion }, at)
              : undefined
        }
        onNotNeeded={
          putOff && !ownNo && (!agenda || readyRound !== undefined) && sendable ? closeAsNotNeeded : undefined
        }
        onOwnTime={() => setOwn(true)}
        // A notice on its own page has no Skip (the X does the same); in a deck Skip stays, or the menu mode would have no way on.
        onSkip={
          shown.type === 'notice' && deck === undefined
            ? undefined
            : ((request === undefined ? onSkip : undefined) ?? onBack)
        }
      />
    ) : hasChanges || phone ? (
      // A closed item is only read: what changed before it closed, and its link. On a phone the "…" is always there, so a closed item
      // (Inbox, Done) keeps its Menu, its place and the way to the next and the previous one, and the ferret's rules.
      <AskTools
        disabled
        laterAt={usualLater}
        laterTitle={deckHead?.laterTitle}
        onChanges={hasChanges ? () => setChangesOpen(true) : undefined}
        onCopyLink={copyLink}
        onOwnTime={() => undefined}
      />
    ) : undefined;
  // What the answer brings, right under the buttons. Nothing is replied to a held change, so it has no such line.
  const after = heldChange || !open ? undefined : afterLine(readyRound?.agenda.rounds.at(-1)?.after);
  /**
   * An empty box "What I need from you" is never drawn (owner, 25 Dec 2026): a topic asks for nothing, and an item whose round is not read yet
   * (or offers nothing here) has nothing to put in it. An item page's box has no heading of its own, and stands.
   */
  const asksSomething =
    shown !== undefined &&
    shown.type !== 'topic' &&
    (itemPage !== undefined ||
      owned ||
      choices.length > 0 ||
      // What it would let through is read on every device, also on one that may not answer.
      allowsHere ||
      need !== undefined ||
      // The title is the need of an older item answered in words (`once.need` knows only once the item is read whole).
      once.need !== undefined ||
      after !== undefined ||
      recommended.why !== undefined ||
      shown.type === 'input' ||
      olderForm.state !== 'none' ||
      readyRound?.action.type === 'form');
  /** What a program wrote about what it asks (the command, the folder, the repository and number) is read INSIDE the need's card, over the buttons it explains. */
  /** A closed item opens with the card "Your answer": its question, a program's facts, then what he answered. */
  const yoursRound =
    !open &&
    !owned &&
    subject.type !== 'input' &&
    readyRound !== undefined &&
    readyRound.state !== 'open' &&
    itemPageOf(readyRound)?.type !== 'long-form';
  /** A plain item (a permission, a merge question, a yes-no) carries its answer on the whole ask: the same card is drawn from it. */
  const yoursPlain =
    !open &&
    !owned &&
    !agenda &&
    readyRound === undefined &&
    subject.type !== 'input' &&
    subject.type !== 'notice' &&
    subject.type !== 'topic' &&
    shown !== undefined &&
    read.kind === 'ready' &&
    (shown.answer !== undefined || shown.closeReason !== undefined);
  const yours = yoursRound || yoursPlain;
  /** A notice and a Got it ask nothing: they draw no need box, only "For you to know" over the button. */
  // A notice that carries words of what to do ("Sign in again on Settings, then press Got it") asks something: its words stand in the need's box and its Got it under the cards.
  const asksNothingNow =
    shown !== undefined && ((shown.type === 'notice' && once.need === undefined) || itemPage?.type === 'got-it');
  // A program's words about what it asks stand inside the need's box, so ONLY when that box is drawn: never for a notice or a Got it.
  const factsInside =
    allowsHere ||
    (program &&
      open &&
      shown !== undefined &&
      asksSomething &&
      !itemAnswers &&
      once.about !== undefined &&
      !asksNothingNow);
  // DECIDED ONCE: is the need's box drawn? Its facts and its program's "Then" line stand inside it only then; otherwise the about box and the outer "Then" line draw them.
  const hasAskWords = once.need !== undefined || factsInside;
  const needTitled = itemPage === undefined || (!itemAnswers && once.need !== undefined) || factsInside;
  /** What is needed stands on a card over the tabs while there is room, else as the first words of "Now"; a program's question keeps its box, which holds all it rests on. */
  const needAt =
    top === undefined || factsInside || itemPage?.type === 'got-it' ? undefined : needPlace(top.cards, once.need);
  // A closed form shows its fields with the answers and no "Your answer", so what was needed is said here as well.
  const saysNeed = open ? asksSomething : itemAnswers && !yours;
  const needName = open ? NEED_CARD : 'What I needed from you';
  const cards =
    top === undefined
      ? []
      : needAt === 'card' && saysNeed
        ? [...top.cards, { label: needName, text: once.need as string }]
        : top.cards;
  /**
   * ONE TO THREE ANSWERS STAND AT THE VERY BOTTOM, right on the message box, with their names alone; "Now" says what each one does. Only answers that one press
   * gives, or that open a field right over them (a change of a spec): never a form's or a secret's. One that ALLOWS something stands there too, and is off only
   * while the text it is about is not loaded (`allowsHere`), with the line that says so.
   */
  const inDock =
    // A plain question of the program with no message box keeps its buttons beside its words.
    (readyRound !== undefined || (drawsComposer && !ownBox)) &&
    open &&
    asksSomething &&
    !heldChange &&
    card === undefined &&
    olderForm.state === 'none' &&
    bottomAnswers({
      subject,
      type: shown?.type,
      round: readyRound,
      choices,
      wordy: answers.some(answer => answer.needsText),
      waits: allowsHere,
    });
  const asWords = inDock;
  /**
   * WHAT A YES DOES, ABOVE THE BUTTONS where it matters (owner, 2026-12-28): an item whose answers delete, cost money or go public says it in one line on
   * the first tab, whole and not to be read past. The same rule (`saysHeavy`) that keeps such a question out of the chat decides.
   */
  const heavy = after !== undefined && saysHeavy([after]);
  const note = (
    <>
      {open && !mayAnswer && !heldChange ? (
        <p className="fy-ask-page__line" data-ask-may-not="" role="status">
          {MAY_NOT_ANSWER}
        </p>
      ) : null}
      {open && !mayAnswer && !heldChange ? <OfferedNames names={offered.map(choice => choice.label)} /> : null}
      {/* That words are an answer too is said by the message box itself: no line repeats it. */}
      {questionOnly && !ownBox && sendable ? (
        <p className="fy-ask-page__line" data-ask-asking="" role="status">
          Send asks your question. It is no answer yet.
        </p>
      ) : null}
      {wantedNow === undefined || !canType ? null : (
        <p className="fy-ask-page__line" data-ask-wanted={wantedNow.key} role="status">
          The message box answers “{wantedNow.label}” now.
          {wantedNow.empty === true && !typedWords ? ` ${WITHOUT_WORDS}` : null}{' '}
          <Button
            data-ask-wanted-cancel=""
            onClick={() => {
              setWanted(null);
              setHint(null);
            }}
            size="sm"
            type="button"
            variant="quiet"
          >
            Cancel
          </Button>
        </p>
      )}
      {ownBox &&
      (olderForm.state !== 'none' ||
        answers.some(answer => answer.needsText) ||
        wantedNow !== undefined ||
        text !== '') ? (
        <textarea
          aria-label="Your answer"
          className="fy-ask-page__note"
          onChange={event => {
            const typed = event.target.value;
            setText(() => typed);
          }}
          placeholder="Your answer"
          value={text}
        />
      ) : null}
      {own ? (
        <OwnTime
          onCancel={() => setOwn(false)}
          onPick={at => {
            setOwn(false);
            // A card is put off only through its deck, also when the setting changed while this was open.
            if (deck !== undefined) deck.laterAt?.({ id, version: seenVersion }, at);
            else void snooze(at, later);
          }}
        />
      ) : null}
      {later === null ? null : (
        <AskLaterBar
          back={later.at}
          busy={later.busy}
          onChange={at => void snooze(at, later, later.on)}
          onUndo={() => void snooze(null, later)}
          waitsFor={later.on?.words}
        />
      )}
      {laterNote === null ? null : (
        <p className="fy-ask-page__line" data-ask-later-note="" role="status">
          {laterNote}
        </p>
      )}
      {open && mayAnswer && anew.changed ? (
        <p className="fy-ask-page__line" data-ask-anew="" role="status">
          {ASKED_ANEW}
        </p>
      ) : null}
      {hint === null ? null : (
        <p className="fy-ask-page__line" data-ask-hint="" role="status">
          {hint}
        </p>
      )}
      {stayedSays !== undefined ? null : phase.kind === 'sending' ? (
        <p className="fy-ask-page__line" role="status">
          Sending…
        </p>
      ) : away && open ? (
        <p className="fy-ask-page__line" data-ask-away="" role="status">
          Your answer is on its way.
        </p>
      ) : null}
      {phase.kind === 'sent' && stayedSays === undefined ? (
        <p className="fy-ask-page__sent" data-ask-sent="" role="status">
          {phase.maybe
            ? 'Sent — the machine may already have had it.'
            : pressed === 'not-needed'
              ? 'Closed as not needed.'
              : 'Sent'}
        </p>
      ) : null}
      {phase.kind === 'refused' ? (
        <p className="fy-ask-page__error" data-ask-refused="" role="alert">
          {phase.message}
        </p>
      ) : null}
    </>
  );
  /** Something here answers the item: a held change is only opened, and Later is no answer. */
  const answerable =
    open &&
    !heldChange &&
    readyRound?.action.type !== 'later' &&
    (choices.length > 0 ||
      answersItself ||
      itemAnswers ||
      olderForm.state === 'ready' ||
      readyRound?.action.type === 'form');
  /** Asks sends an answer to the ferret only for an item the ferret raised itself; every other item answers its plugin. */
  const answersGoTo = subject.raisedBy === 'agent' && subject.from !== undefined ? 'ferret' : 'plugin';
  /** Send on an item whose answer in words went a moment ago: one more line about it, after the answer. */
  const sendMore = (): void => {
    const held = heldBack();
    if (held !== undefined) throw new Error(held);
    const said = words();
    if (said === '') throw new Error('Write something first.');
    const over = tooLong(said, MORE_LIMIT);
    if (over !== undefined) throw new Error(over);
    giveMore(said);
  };
  /** Send on an open item that words do not answer ({@link writes}), and words that are too long to be its answer. */
  const writeOn = (): void => {
    if (shown === undefined || ferret === undefined) return;
    if (giving.current || !sendable) throw new Error('Your answer is on its way.');
    const held = heldBack();
    if (held !== undefined) throw new Error(held);
    const said = text.trim() !== '' ? text.trim() : boxWords(composer(), true);
    if (said === '') throw new Error('Write something first.');
    const over = tooLong(said, MORE_LIMIT);
    if (over !== undefined) throw new Error(over);
    void giveWrite(asReadHere(ferret, shown, readyRound), { said, taken: () => setHint(null) });
  };
  /** Send of the message box while it answers what was pressed ({@link askInBox}). */
  const giveWanted = (now: Wanted): void => {
    if (tabs.state === 'reading') throw new Error('Still reading the ferret’s notes. Try again in a moment.');
    if (giving.current || !sendable) throw new Error('Your answer is on its way.');
    const held = heldBack();
    if (held !== undefined) throw new Error(held);
    const said = words();
    if (said === '' && now.empty !== true) throw new Error('Write your answer first.');
    const over = tooLong(said);
    if (over !== undefined) throw new Error(over);
    const answer = answers.find(each => each.key === now.key);
    if (readyRound !== undefined) void choose(readyRound, { type: 'choice', choice: now.key });
    else if (answer !== undefined) void give(answer.key, answer.body(said), said, choiceSent(answer.label));
  };
  /** A form of the program that holds only what an earlier round left: words typed now are a message, and never send those old answers. */
  const asksInWordsBeside =
    wantedNow === undefined &&
    stayed === null &&
    !wordsAnswer &&
    filled?.type === 'form' &&
    filled.fromBefore?.length === Object.keys(filled.values).length;
  const slot: AgendaConversationSlotProps | undefined =
    ferret === undefined
      ? undefined
      : {
          ferret,
          ask: subject.id,
          onUsable: setUsable,
          onDraft,
          ...(shown === undefined || roundUnread
            ? {}
            : {
                about: {
                  item: itemOnScreen(shown, readyRound),
                  ...(open && !wordsAnswer && inWords === undefined ? { needsPress: true } : {}),
                },
              }),
          ...(answerable ? { answersGoTo } : {}),
          ...(wantedNow === undefined &&
          (stayed !== null || ((wordsAnswer || writes) && (filled === undefined || asksInWordsBeside)))
            ? { most: MORE_LIMIT }
            : asksInWordsBeside
              ? { most: 0 }
              : {}),
          ...(open ? {} : { closed: true as const }),
          topic: plainTitle(subject.title),
          tasks: tasksOfItem(readyRound ?? shown, planOn?.plan.task),
          ...(open && planOn !== undefined ? { yes: true as const } : {}),
          onReplied: () => {
            // Longer than an item holds, so they went as a plain message: for him it is a reply like any other, and the page goes on.
            if (writes && deck === undefined) (onAnswering?.() ?? onBack)();
            // Only a press frees a ferret that stands in a dialog, and a device that may not answer moves nothing: there the page stays.
            else
              setHint(
                !open
                  ? 'Your words are in the chat.'
                  : shown !== undefined && mayAnswer && inDialog(shown)
                    ? staysWords(who)
                    : 'Your words are in the chat. This stays open until you answer it.',
              );
          },
          // Send is the answer until the ask is closed: while one is on its way, or sent, another press is never a second message.
          // Before the whole ask is read nobody knows whether Send answers it: it waits, rather than go out as the wrong one.
          ...(wantedNow === undefined ? {} : { says: wantedNow.ask }),
          // Change may be sent without a word, by a press on the arrow and never by Enter in an empty box.
          ...(wantedNow?.empty === true ? { fields: 'before' as const } : {}),
          ...(wantedNow === undefined &&
          stayed === null &&
          byArrow &&
          (olderForm.state === 'ready' || itemAnswers || (readyRound?.action.type === 'form' && one === undefined))
            ? {
                ...(filled?.type === 'form' ? { says: sendsAnswers(Object.keys(filled.values).length) } : {}),
                fields:
                  filled === undefined
                    ? ('empty' as const)
                    : filled.type === 'form' && filled.fromBefore?.length === Object.keys(filled.values).length
                      ? ('before' as const)
                      : ('filled' as const),
              }
            : {}),
          ...(fresh
            ? // The press that led here is a moment old: what stands in this box is not sent by the same double tap.
              { answerForm: () => undefined }
            : wantedNow !== undefined
              ? { answerForm: () => giveWanted(wantedNow) }
              : stayed !== null && answersGoTo === 'ferret'
                ? { answerForm: sendMore }
                : writes && (filled === undefined || (asksInWordsBeside && words() !== ''))
                  ? { answerForm: writeOn }
                  : (inWords !== undefined ||
                        wordsAnswer ||
                        roundUnread ||
                        olderForm.state === 'ready' ||
                        filled !== undefined ||
                        (open && shown === undefined)) &&
                      !questionOnly
                    ? {
                        answerForm: () => {
                          if (
                            inWords === undefined &&
                            !wordsAnswer &&
                            olderForm.state !== 'ready' &&
                            filled === undefined
                          )
                            throw new Error(
                              read.kind === 'failed' || round.kind === 'failed'
                                ? 'What is asked could not be read. Press Try again above first.'
                                : 'Still reading what is asked. Try again in a moment.',
                            );
                          if (tabs.state === 'reading')
                            throw new Error('Still reading the ferret’s notes. Try again in a moment.');
                          if (!mayAnswer) throw new Error(MAY_NOT_ANSWER);
                          if (giving.current || !sendable) throw new Error('Your answer is on its way.');
                          const held = heldBack();
                          if (held !== undefined) throw new Error(held);
                          const said = words();
                          if (olderForm.state === 'ready') {
                            if (filled === undefined && said === '')
                              throw new Error('Fill in a field or write something first.');
                            const refused = sendOlderForm(
                              filled?.type === 'form' ? filled : { type: 'form', values: {} },
                            );
                            if (refused !== undefined) throw new Error(refused);
                            return;
                          }
                          if (said === '' && filled === undefined) throw new Error('Write your answer first.');
                          const over = tooLong(said);
                          if (over !== undefined && filled === undefined && shown !== undefined && ferretReads(shown)) {
                            writeOn();
                            return;
                          }
                          if (over !== undefined) throw new Error(over);
                          if (inWords !== undefined)
                            void give(inWords.key, inWords.body(said), said, { sent: 'words', to: who });
                          else if (readyRound !== undefined)
                            void choose(readyRound, filled ?? { type: 'words', text: said });
                        },
                      }
                    : {}),
        };

  /**
   * The need is drawn in TWO places: its CARD (the ask in words,
   * one short line with "3 questions below" where a form follows) stands with the top cards, and its ANSWERS (the form, the options, the buttons) stand under the last
   * card, in the whole width. `both` is the one frame of a notice or a Got it, which has nothing to separate.
   */
  const questionsBelow =
    olderForm.state === 'ready'
      ? olderForm.fields.length
      : readyRound !== undefined && !itemAnswers && readyRound.action.type === 'form'
        ? ((readyRound.action as { readonly fields?: readonly unknown[] }).fields?.length ?? 0)
        : 0;
  const needNodeOf = (part: 'card' | 'answers' | 'both') =>
    shown === undefined ? null : (
      <AskNeed
        key={answersKey}
        part={part}
        answersId={answersId}
        below={questionsBelow > 0 ? `${questionsBelow} question${questionsBelow === 1 ? '' : 's'} below` : undefined}
        after={itemAnswers ? undefined : after}
        heavy={heavy}
        allows={allows}
        // A notice and a Got it ask nothing: no card, one small line "For you to know" over the button.
        asksNothing={asksNothingNow}
        // A Got it's own words (the need that says more than the title) stand once, over its button.
        knowWords={
          asksNothingNow && once.need !== undefined ? (
            <WorkProse docKey={`agenda:${id}:need`} text={once.need} {...whose} />
          ) : undefined
        }
        // No words of an ask (never the title again, never made up): no card; the answers stand by themselves.
        hasAsk={hasAskWords}
        becausePrefix={!program}
        onBelow={setAnswersBelow}
        // ONE Later per item, with a time, Change and Undo: the clock's on the page, the deck's own in a deck. A round's own Later button is not drawn beside it.
        choices={readyRound?.action.type === 'later' && (deck !== undefined || canLater) ? [] : choices}
        asWords={asWords}
        disabled={!sendable || (readyRound !== undefined && !roundIsOpen(readyRound))}
        titled={needTitled}
        note={asWords ? undefined : note}
        owned={card ?? mergeQuestion.card}
        pressed={phase.kind === 'sending' ? pressed : null}
        whyLabel={readyRound === undefined && recommended.label === undefined ? 'My pick:' : 'Why:'}
        why={readyRound?.action.type === 'choice' ? readyRound.action.why : recommended.why}
      >
        {part === 'answers' ? null : (
          <>
            {once.need === undefined || itemAnswers || cardHere ? null : (
              <div className="fy-ask-need__words">
                <WorkProse
                  docKey={`agenda:${id}:need`}
                  text={once.need}
                  {...(ferretsOwn ? { mergeCards: true, by: 'ferret' as const } : {})}
                />
              </div>
            )}
            {/* What the program wrote about what it asks stands right after the need's words, before any form and before every button. */}
            {factsInside ? (
              <div className="fy-ask-need__facts" data-ask-part="about">
                {allowsHere ? (
                  <>
                    {besideCard === undefined ? null : <p className="m-0 mb-2">{besideCard.line}</p>}
                    {allowed.words}
                  </>
                ) : (
                  <WorkProse
                    docKey={`agenda:${id}:${agenda ? 'premise' : 'why'}`}
                    text={once.about as string}
                    {...whose}
                    {...(descriptionTextTarget(shown.type) === undefined
                      ? {}
                      : { postProcessing: descriptionTextTarget(shown.type) })}
                  />
                )}
              </div>
            ) : null}
          </>
        )}
        {part === 'card' ? null : (
          <>
            {shown.type === 'input' && !cardHere ? <p data-ask-input-note="">Answer it in its input form.</p> : null}
            {olderForm.state === 'reading' ? (
              <p className="fy-ask-page__line" data-ask-form-reading="" role="status">
                Reading the questions…
              </p>
            ) : null}
            {olderForm.state === 'failed' ? (
              <p className="fy-ask-page__error" data-ask-form-failed="" role="alert">
                Couldn’t read the questions.{' '}
                <Button
                  onClick={() => {
                    olderForm.again();
                    reload();
                  }}
                  size="sm"
                  type="button"
                  variant="quiet"
                >
                  Try again
                </Button>
              </p>
            ) : null}
            {olderForm.state === 'ready' ? (
              <AskForm
                disabled={!sendable}
                fields={olderForm.fields}
                key={`${id}@${shown.version}`}
                keptKey={`${daemon}/${id}/form`}
                onSend={reply => {
                  const refused = sendOlderForm(reply);
                  if (refused !== undefined) setHint(refused);
                }}
                byArrow={byArrow}
                onReply={tellFilled}
                owner={runtime.store}
                sending={phase.kind === 'sending'}
                // Only a yes lets the kept picks go: an answer nobody knows arrived keeps them.
                taken={phase.kind === 'sent' && !phase.maybe}
                typed={(typedWords || text.trim() !== '') && words() !== ''}
              />
            ) : null}
            {one === undefined ? null : (
              <p className="fy-ask-one" data-one-question="">
                {one.label}
              </p>
            )}
            {readyRound === undefined || itemAnswers || one !== undefined ? null : (
              <AgendaRoundForm
                daemon={daemon}
                disabled={!sendable || !roundIsOpen(readyRound)}
                onSend={reply => void choose(readyRound, reply)}
                byArrow={byArrow}
                onReply={tellFilled}
                owner={runtime.store}
                round={readyRound}
                sending={phase.kind === 'sending'}
                taken={phase.kind === 'sent' && !phase.maybe}
              />
            )}
          </>
        )}
      </AskNeed>
    );
  /** The way to a page of Settings the item is about, standing right over its answers ("Got it"), whichever way the item draws. */
  const ways = (
    <NoticeWays
      daemon={daemon}
      pages={waysOf({
        raiser: shown?.raiser,
        raisedBy: shown?.raisedBy,
        raiseKey: shown?.raiseKey,
        problemKey: readyRound?.request?.problemKey,
      })}
    />
  );
  /** The answers stand under the last top card, before links and tabs: in an item's round they stand inside its rest. */
  /** A to-do and a long form are answered in their own parts: the need card stands with the top cards, the steps or sections under the last one. */
  const itemAskOf = (part: 'need' | 'answers') =>
    readyRound === undefined ? null : (
      <ItemRoundAsk
        part={part}
        // A to-do and a long form are answered in their own parts; every other ask stands in one box with its answers.
        need={null}
        disabled={phase.kind === 'sending' || phase.kind === 'sent' || !roundIsOpen(readyRound)}
        sendDisabled={!sendable || !roundIsOpen(readyRound)}
        onAnswer={(held, reply) => void choose(held, reply)}
        byArrow={byArrow ? { typed: heard.trim() !== '' || composer()?.holdsMore?.() === true } : undefined}
        onReply={tellFilled}
        after={itemAnswers ? after : undefined}
        answeredLead={answeredLead(readyRound, names)}
        onRefresh={() => setRoundTurn(turn => turn + 1)}
        onWorking={working}
        pressed={phase.kind === 'sending' ? pressed : null}
        read={readyRound}
        runtime={runtime}
      />
    );
  const answersNode = open && shown !== undefined && asksSomething ? needNodeOf('answers') : null;
  /** The steps of a to-do have a tab of their own; "Now" says how many are done and leads there. */
  const steps = readyRound !== undefined && itemPage?.type === 'todo' ? itemPage.steps : undefined;
  /** What I need from you, over its answers; what a yes that allows something rests on stands right before it. */
  const needCards = (
    <>
      {contextFirst && once.background !== undefined ? (
        <AskSection docKey={`agenda:${id}:context`} label="Background" part="background" text={once.background} whole />
      ) : null}
      {readyRound === undefined || factsInside ? needNodeOf('card') : null}
    </>
  );
  /** What is asked, where no card over the tabs holds it. */
  const needNow =
    needAt !== 'now' || !saysNeed ? null : (
      <NowPart name={needName} part="need">
        <WorkProse
          docKey={`agenda:${id}:need`}
          text={once.need as string}
          {...(ferretsOwn ? { mergeCards: true, by: 'ferret' as const } : {})}
        />
      </NowPart>
    );
  const whyCards =
    once.about === undefined || factsInside || (yours && program) ? null : (
      <div data-ask-why="">
        {
          <AskSection
            allows={allows}
            brief={once.needStands && !allows}
            docKey={`agenda:${id}:${agenda ? 'premise' : 'why'}`}
            label="What this is about"
            part="about"
            whole={wholeNotice}
            program={notWanted}
            // A plugin may change how a NOTICE's description is drawn, open or closed, and no other kind of ask's (a question,
            // an option, an answer or the record of what was approved is drawn exactly as written).
            postProcessing={shown === undefined ? undefined : descriptionTextTarget(shown.type)}
            text={once.about}
          />
        }
      </div>
    );
  /** What another ferret brought, over the answers: at the message box where they stand there, else right before them in the item. */
  const alsoHere =
    !open || readyRound === undefined ? null : <AlsoHere onOpen={tab => goTo(tab, true)} round={readyRound} />;
  const alsoAtFoot = inDock || act !== undefined || requestFoot !== null;
  const belowLine =
    answersBelow === undefined || (itemTab !== '' && itemTab !== NOW_TAB) ? null : (
      <AnswersBelow below={answersBelow} />
    );
  /** He came back to an item he answered: where the answer is, and the one way on. */
  const stayedLine =
    stayed === null ? null : (
      <div className="fy-dock-stays" data-dock-stays="">
        <p data-ask-stays="" role="status">
          {stayedSays}
        </p>
        <Button data-ask-onward="" onClick={stayed.onward} size="sm" type="button" variant="quiet">
          <span className="fy-dock-stays__way">
            {stayed.title !== undefined ? `Next: ${stayed.title}` : deck === undefined ? closeLabel : 'Next'}
          </span>
        </Button>
      </div>
    );
  /** THE BOTTOM OF THE PAGE, the same with a message box and without: what a press did or still needs, why the yes is off, and the answers. */
  const bottom = !inDock ? null : (
    <>
      <div className="fy-dock-note">{note}</div>
      {ownFoot === 'waits' ? null : (
        <DockAnswers
          key={answersKey}
          choices={choices}
          disabled={!sendable || (readyRound !== undefined && !roundIsOpen(readyRound)) || !footLive}
          onSoon={() => setHint('Too soon, not sent. Press again.')}
          pressed={phase.kind === 'sending' ? pressed : null}
          still={allowsHere ? `${id}:${shown?.version}` : undefined}
        />
      )}
    </>
  );
  /** Why the yes is off, wherever it stands: the text it is about could not be read. A device that may not answer has none to wait for. */
  const textUnread =
    allowsHere && mayAnswer && tabs.state === 'failed' ? (
      <button className="fy-ask-need__below fy-ask-note-line" data-text-unread="" onClick={tabs.again} type="button">
        {TEXT_UNREAD_WORDS}
      </button>
    ) : null;

  const number =
    subject.type === 'topic'
      ? ({ kind: 'topic', text: topicReference(subject.id) } as const)
      : ({ kind: 'ask', text: askReference(subject.id), facts: openNumberFacts(subject) } as const);
  const shownText: ShownText =
    subject.type === 'topic'
      ? { topic: subject.id }
      : { item: subject.id, ...(shown === undefined ? {} : { stamp: String(shown.version) }) };
  return (
    // Escape closes the page, unless a field in it has the focus.
    <section
      aria-label="Open ask"
      className="fy-page-fill fy-ask-page"
      data-ask={subject.id}
      data-ask-page=""
      {...width}
      inert={fresh}
      onKeyDown={onKeyDown}
    >
      <ReadWithIt read={readWithIt} when={readHere} />
      {/* Flat, from edge to edge, and the same in Sort quickly. */}
      <article
        className="fy-ask-sheet"
        data-ask-notice={wholeNotice ? '' : undefined}
        data-lasting={lasting ? '' : undefined}
        ref={sheet}
      >
        <AskHead
          closeLabel={closeLabel}
          number={number}
          onClose={onBack}
          asWritten={subject.type === 'permission' || subject.type === 'input'}
          title={title}
          tools={tools}
          whole={once.inTitle || top?.inTitle === true}
        />
        {/* Whose it is and how it stands: small, and it scrolls away with the text. */}
        <div className="fy-ask-state">
          {/* On a phone the number stands here when the line says something else too; else beside the title (ask-page.css). */}
          <ItemNumber className="fy-ask-state__number" kind={number.kind} text={number.text} />
          {(namesFerret || toChat !== undefined) && who !== undefined && !beginsWithName(title, who) ? (
            <p className="fy-ask-page__meta" data-ask-ferret="">
              {who}
            </p>
          ) : null}
          {toChat === undefined ? null : <OpenInChat onOpen={toChat} />}
          {/* An answer that waits for a stopped ferret has its own line below, which says how it arrives. */}
          {replyOn === undefined || (replyOn.waits === true && shown?.delivery !== undefined) ? null : (
            <p className="fy-ask-page__meta" data-ask-replied={replyOn.state} role="status">
              {repliedWords(replyOn, ferretLabel(names, replyOn.ferret))}
            </p>
          )}
          {/* An item that gave way to a new one says why even where the owner's card above already says "Closed" (a card with its own part). */}
          {!open && (!yours || approvedStays !== null || closedLine(subject) !== closedWord(subject)) ? (
            <p className="fy-ask-page__meta" data-ask-closed="">
              {approvedStays === null ? closedLine(subject) : `Approved: ${approvedStays}`}
            </p>
          ) : null}
          {!open && successor !== undefined && onItem !== undefined ? (
            <button className="kt-btn" data-ask-successor="" onClick={() => onItem(successor)} type="button">
              Open the new item
            </button>
          ) : null}
          {readyRound === undefined ? null : (
            <AskJoined
              disabled={!sendable}
              id={id}
              key={`joined:${id}`}
              onBack={readAgain}
              onOpen={
                deck === undefined && onItem !== undefined ? other => onItem({ ...subject, id: other }) : undefined
              }
              round={readyRound}
              runtime={runtime}
            />
          )}
          {/* What the item says about its answer's delivery ("<name> is stopped, so your answer waits ..."): the daemon derives it, the page only draws it. */}
          {shown?.delivery !== undefined ? (
            <p className="fy-ask-page__meta" data-ask-delivery="">
              {shown.delivery}
            </p>
          ) : null}
          {open && later === null && subject.waiting === 'snoozed' && subject.snoozedUntil !== undefined ? (
            <AskSleeps
              disabled={!sendable}
              item={subject}
              onBack={readAgain}
              runtime={runtime}
              until={subject.snoozedUntil}
              waitsFor={waits.waits.find(each => each.ask === id)?.on.words}
            />
          ) : null}
          {/* Its ferret asks anew after words of the owner: what they wrote stands here, for a question of the program's holds no talk of its own. */}
          {open && shown?.wrote !== undefined ? (
            <p className="fy-ask-page__meta" data-ask-wrote="">
              {`You wrote: “${shown.wrote}” It is asked again.`}
            </p>
          ) : null}
          {open && later === null && subject.waiting !== 'snoozed' && whyBack !== undefined ? (
            <p className="fy-ask-page__meta" data-ask-why-back="">
              {whyBack}
            </p>
          ) : null}
        </div>
        {/* Short notes from any plugin, on a ferret's own item alone: a note may hold a ferret's words, and none stand above a yes Ferretry asks for. */}
        {ferretsOwn ? (
          <PanelSlot
            daemon={daemon}
            props={{ stamp: String(shown?.version ?? 0), ferret: subject.from }}
            quietWhenOff
            slot={AGENDA_ITEM_NOTES_SLOT}
            subject={subject.id}
          />
        ) : null}
        <AskReferences
          along={() => composer()?.messageWith?.({})}
          ferret={subject.from}
          runtime={runtime}
          shown={shownText}
        >
          {/* What a person says yes to names every link by its address: a title is written by whoever opened the page behind it. */}
          <MergeCardsHere when={ferretsOwn}>
            <AddressesStay when={shown !== undefined && !ferretsOwn}>
              <div className="fy-ask-parts" inert={still}>
                <ItemOverview allows={allows} cards={cards} id={id} />
                {readyRound !== undefined && factsInside ? needCards : null}
                {planOn?.newer === undefined ? null : (
                  <PlanNewer newer={planOn.newer} onOpen={deck === undefined ? onItem : undefined} plan={planOn.plan} />
                )}
                {open && planOn?.unseen === true && planOn.newer === undefined ? (
                  <PlanUnseen plan={planOn.plan} />
                ) : null}
                {/* Asked for in "…" on top, and shown right under it: nothing stands below the answer, and its arrival moves nothing. */}
                {subject.type === 'topic' || subject.type === 'agenda' ? (
                  <WhatChanged
                    door={{ wanted: changesOpen, onKnown: setHasChanges, onClose: closeChanges }}
                    id={subject.id}
                    key={`${subject.type}:${subject.id}`}
                    kind={subject.type}
                    runtime={runtime}
                    version={shown === undefined ? '' : String(shown.version)}
                  />
                ) : null}
                {deck === undefined ? <PressedBefore /> : null}
                {open ? null : (
                  <UnsentWords
                    daemon={daemon}
                    hidden={
                      owned ||
                      subject.type === 'input' ||
                      phase.kind === 'sending' ||
                      phase.kind === 'sent' ||
                      // An agenda is shown only once its round is read as closed too (a closed ask over a still-open round is a moment, not an end).
                      (agenda && (readyRound === undefined || readyRound.state === 'open'))
                    }
                    id={id}
                    owner={runtime.store}
                    round={readyRound}
                    closedHere={sawItOpen.current}
                    typing={typedWords || text.trim() !== ''}
                  />
                )}
                {yours ? (
                  <YourAnswer
                    ask={yoursPlain ? shown : undefined}
                    closeReason={shown?.closeReason}
                    facts={program ? once.about : undefined}
                    lead={readyRound === undefined ? answeredByLead(shown, names) : answeredLead(readyRound, names)}
                    question={once.need ?? (asks ? title : undefined)}
                    round={yoursRound ? readyRound : undefined}
                  />
                ) : null}
                {read.kind === 'ready' && read.lost === true ? (
                  <div className="fy-ask-page__error" data-ask-lost="" role="alert">
                    Couldn’t read this ask again, so this may be out of date.{' '}
                    <Button data-ask-read-again="" onClick={readAgain} size="sm" type="button" variant="quiet">
                      Try again
                    </Button>
                  </div>
                ) : null}
                {read.kind === 'failed' ? (
                  <div className="fy-ask-page__error" role="alert">
                    Couldn’t read the whole ask: showing its summary.{' '}
                    <Button data-ask-read-again="" onClick={readAgain} size="sm" type="button" variant="quiet">
                      Try again
                    </Button>
                  </div>
                ) : null}
                {agenda && round.kind === 'ready' && round.lost === true ? (
                  <p className="fy-ask-page__error" data-round-lost="" role="alert">
                    Couldn’t read this agenda again, so this may be out of date.{' '}
                    <Button onClick={readAgain} size="sm" type="button" variant="quiet">
                      Try again
                    </Button>
                  </p>
                ) : null}
                {agenda && round.kind === 'reading' ? <p role="status">Reading…</p> : null}
                {agenda && round.kind === 'failed' ? (
                  <p className="fy-ask-page__error" data-round-failed="">
                    Couldn’t read this agenda’s round.{' '}
                    {round.retry === undefined ? null : (
                      <Button onClick={readAgain} size="sm" type="button" variant="quiet">
                        Try again
                      </Button>
                    )}
                  </p>
                ) : null}
                {!open || shown === undefined || !asksSomething ? (
                  <>
                    {/* What another plugin drew for it stays readable: what was approved, or how it ended. */}
                    {card}
                    {once.need === undefined || open || itemAnswers || yours ? null : (
                      <AskSection
                        docKey={`agenda:${id}:need`}
                        label={needName}
                        ownName
                        part="needed"
                        text={once.need}
                      />
                    )}
                    <div className="fy-ask-page__after">{note}</div>
                  </>
                ) : (
                  readyRound === undefined && needCards
                )}
                {readyRound === undefined ? whyCards : null}
                {readyRound === undefined ? null : (
                  <ItemRound
                    go={goTab?.item === id ? goTab : undefined}
                    ferret={subject.from}
                    onOpen={setItemTab}
                    acts={acts}
                    onRequestAnswered={requestAnswered}
                    onRequestPressed={requestPressed}
                    requests={requests}
                    onGo={goTo}
                    onRefresh={() => setRoundTurn(turn => turn + 1)}
                    todo={steps === undefined ? undefined : itemAskOf('answers')}
                    onItem={deck === undefined ? onItem : undefined}
                    plan={planOn}
                    read={readyRound}
                    runtime={runtime}
                  >
                    <AgendaRoundRest
                      whereWhole={(planOn !== undefined && open) || yesWaits(acts, requests)}
                      answers={
                        <>
                          {itemAskOf('need')}
                          {needNow}
                          {requests.bottom === undefined ? null : (
                            <RequestOnItem
                              buttonsAt={requestPlace}
                              daemon={daemon}
                              onOpen={onItem === undefined ? undefined : asked => onItem({ ...subject, id: asked })}
                              onAnswered={requestAnswered}
                              onPressed={requestPressed}
                              request={requests.bottom}
                            />
                          )}
                          {alsoAtFoot ? null : alsoHere}
                          {steps === undefined ? null : (
                            <button
                              className="fy-ask-need__below"
                              data-item-to-list=""
                              onClick={() => goTo(TODO_TAB)}
                              type="button"
                            >
                              {`To do: ${doneCount(steps, step => itemPage?.done.has(step) === true)}`} →
                            </button>
                          )}
                          {open && asksSomething && !factsInside ? needCards : null}
                          {ways}
                          {answersNode}
                          {steps === undefined ? itemAskOf('answers') : null}
                        </>
                      }
                      id={id}
                      round={readyRound}
                      words={once}
                    />
                  </ItemRound>
                )}
                {readyRound === undefined ? null : (
                  <ItemBelow daemon={daemon} names={names} round={readyRound} runtime={runtime} />
                )}
                {readyRound !== undefined || contextFirst || once.background === undefined ? null : (
                  <AskSection
                    allows={allows}
                    docKey={`agenda:${id}:context`}
                    label="Background"
                    part="background"
                    whole={wholeNotice}
                    text={once.background}
                  />
                )}
                {(readyRound === undefined
                  ? where.filter(tab => !repeats(tab.body, [title, once.about, once.need]))
                  : where
                ).map(tab => (
                  <AskSection
                    allows={allows}
                    docKey={`agenda:${id}:tab:${tab.name}`}
                    key={tab.name}
                    label="Where we are"
                    part="where"
                    whole={wholeNotice}
                    text={tab.body}
                  />
                ))}
                {readyRound === undefined ? (
                  <>
                    {ways}
                    {answersNode}
                  </>
                ) : null}
                {given.map(tab => (
                  <AskSection
                    docKey={`agenda:${id}:tab:${tab.name}`}
                    key={tab.name}
                    label="Links"
                    part="links"
                    text={tab.body}
                  />
                ))}
                {tabs.state === 'reading' ? (
                  <p className="fy-ask-page__line" role="status">
                    Reading the ferret’s notes…
                  </p>
                ) : null}
                {tabs.state === 'failed' ? (
                  <div className="fy-ask-page__error" data-ask-tabs-failed="" role="alert">
                    Couldn’t read the ferret’s notes on this. They may say where things stand.{' '}
                    <Button onClick={tabs.again} size="sm" type="button" variant="quiet">
                      Try again
                    </Button>
                  </div>
                ) : null}
                {more.map(tab => (
                  <AskSection
                    docKey={`agenda:${id}:tab:${tab.name}`}
                    key={tab.name}
                    label={tab.name}
                    part="tab"
                    program={program}
                    shut
                    text={tab.body}
                  />
                ))}
              </div>
            </AddressesStay>
          </MergeCardsHere>
        </AskReferences>
      </article>
      {deck === undefined ? null : <DeckReporter deck={deck} id={id} later={deckLater} version={seenVersion} />}
      {drawsComposer && slot !== undefined ? (
        <div className="fy-ask-reply" data-ask-reply="" inert={still} onKeyDownCapture={pauseEnter}>
          {/* A dictation of the chat under this item goes on: its strip stands here, over the item's words. */}
          <PageStripPlace />
          {stayedLine}
          {belowLine}
          {alsoAtFoot ? alsoHere : null}
          {act === undefined || ownFoot === 'waits' ? null : <DockAct act={act} busy={acts.busy || !footLive} />}
          {requestFoot}
          {textUnread}
          {bottom}
          <PanelSlot daemon={daemon} props={{ ...slot }} slot={AGENDA_CONVERSATION_SLOT} subject={ferret} />
        </div>
      ) : (
        // No message box here: what the page says at its foot stands at the foot of the item.
        <div className="fy-ask-foot">
          <PageStripPlace />
          {stayedLine}
          {belowLine}
          {alsoAtFoot ? alsoHere : null}
          {act === undefined || ownFoot === 'waits' ? null : <DockAct act={act} busy={acts.busy || !footLive} />}
          {requestFoot}
          {textUnread}
          {bottom}
        </div>
      )}
    </section>
  );
}
