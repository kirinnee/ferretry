/**
 * THE CHAT: one ferret's conversation — the transcript, the question it is asking, and the composer — and the slots
 * where the rest of the ferret's screen is drawn by the plugins that own it (§5.2).
 *
 * Today's session page drew the whole workspace: the top bar, Info, Actions, the terminal deck, the browser, the
 * agenda, the board, approvals, analytics. On 5.0 each of those is another plugin's panel, mounted here and never
 * imported: `ferret.toolbar` above the conversation (Ferrets' name and status) with the ferret's one menu at its end
 * (Info and Actions from `ferrets.menu`, then `conversation.modes`: Agenda mode, Hypermedia, Passive lessons, Compact memory at, the lessons scan), `ferret.side` beside it (the queue, terminals, browser, cards, agenda, skills), and `composer.tools` inside
 * the composer (attachments, dictation, the runtime picker). What stays is the conversation, copied from the page's
 * `chat` column with its order of operations: the issue line, the search, the transcript, the question form or the
 * composer.
 *
 * Masked text stays masked: every word drawn here is the daemon's own redacted text (`guard: 'secrets'` routes), and
 * nothing on this page holds or indexes a transcript beyond the rows on screen.
 */

import {
  type ChatScrollSlot,
  FerretWorkspace,
  LiveStreamIndicator,
  type LiveStreamIndicatorProps,
  PanelReplace,
  PanelSlot,
} from '@ferretry/app';
import {
  LinkPlaceProvider,
  ReferenceSurfaceProvider,
  SidePaneToggle,
  TERMINAL_STATUSES,
  statusMark,
  useAppHook,
  useReferenceProofs,
  useLiveActivity,
  PageCoveredProvider,
  ShownTextProvider,
  useHeadCovered,
  usePageCovered,
} from '@ferretry/app';
import { isCommandWords, type LiveActivityFeed } from '@ferretry/app';
import { cn, useEnterPause } from '@ferretry/app/ui';
import {
  FERRETS_FILE_OPEN_HOOK,
  FERRETS_PLUGIN,
  type FerretLiveActivity,
  isFerretsFileOpen,
} from '@ferretry/core-ferrets/contract';
import { useChatFleet } from './chat-fleet.ts';
import { FilesPanelBridge } from './files-panel-bridge.tsx';
import { type ChatSession, isUnread } from './chat-session.ts';
import {
  CONVERSATION_ABOVE_COMPOSER_SLOT,
  CONVERSATION_RESTING_SLOT,
  type ConversationRestingProps,
  CONVERSATION_COMPOSER_SLOT,
  type ComposerAccount,
  type ConversationItemAtBox,
} from '../../contract/index.ts';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AttachmentGalleryProvider } from '../composer/attachment-gallery.tsx';
import { type ComposerApi, composerApi } from '../composer/composer-api.ts';
import type { FormFields } from '../composer/app-draft-note.tsx';
import { Composer } from '../composer/composer.tsx';
import { useComposerPreferences } from '../composer/use-composer-preferences.ts';
import { type AboutItem, clientAbout, daemonConnection } from '../composer/seam.ts';
import { itemBoxKey, offerItemPlace, useItemBox } from './item-box.ts';
import {
  type PendingQuestion,
  type QuestionAnswerApi,
  QuestionForm,
  questionAnswerApi,
} from '../questions/question-form.tsx';
import { QuestionDrawer, questionTopic } from '../questions/question-drawer.tsx';
import { askedCallsOf } from './asked-calls.ts';
import { pendingCardId } from '../questions/question-pick-model.ts';
import { QuestionPickContext, type QuestionPickRequest, type QuestionPickValue } from '../questions/question-pick.tsx';
import { ChatSearch, type ChatSearchPort } from '../search/chat-search.tsx';
import { displayCallsign, isRecordedHarness } from '@ferretry/core-ferrets/contract';
import { LiveActivityLine, usePaneActivity } from '../transcript/live-activity.tsx';
import { paneFrameReader } from '../transcript/pane-frame-reader.ts';
import { sessionTurn } from '../transcript/session-activity.ts';
import { ChatTurnContext, useChatTurnReading } from './chat-turn-context.ts';
import { aboveComposerProps } from './above-composer-props.ts';
import { agentProcessFacts, isPaneless } from './agent-process.ts';
import { readHandoff } from './chat-reads.ts';
import type { LedgerSendRecord } from './send-ledger.ts';
import type { ChatWidthPreference } from '@ferretry/app';
import { CompactionChip } from './compaction-card.tsx';
import { HandoffSourceProvider } from './handoff-message.tsx';
import type { SendCancel, SendRetry, SendSubmit } from './ledger-message.tsx';
import { chatFileProof, chatReferenceSurface } from './reference-surface.ts';
import { ModesMenu } from '../toolbar/modes-menu.tsx';
import { RowSlotProvider } from './row-slots.tsx';
import type { SendDismiss, SendExpand } from './settled-send-note.tsx';
import { Transcript } from './transcript.tsx';
import { UnsentWords } from './unsent-words.tsx';
import type { TranscriptEntry } from './transcript-entries.ts';
import type { TranscriptHistoryControl } from './transcript-history-row.tsx';
import { TranscriptUnboundNotice } from './transcript-unbound-notice.tsx';
import { useChatScrollbarGutter } from './use-chat-scrollbar-gutter.ts';
import { hideWaiting } from './waiting-fold.ts';
import { McpAppMountScope } from '../render/mcp-app-mount.tsx';
import { useMcpAppScope } from './mcp-app-scope.ts';
import { EndedUnderAsk, type FerretRest } from './ended-under-ask.tsx';
import { NotSentNotice } from './not-sent-notice.tsx';
import { NotStartedNotice } from './not-started-notice.tsx';
import { DockWorkPlace } from './dock-work-place.tsx';
import { LazyNoticeHost } from '../lazy-notice-host.tsx';
import { useChatRequests } from './chat-requests-view.tsx';

/**
 * The ask this conversation is drawn under (Agenda's `agenda.conversation` slot): what the owner types here is a reply
 * to THAT item, so the composer keeps the item's own draft (never the ferret's chat box), the message carries its
 * whole item (`aboutItemText`), and the host hears once a message about it was accepted.
 */
export interface AskReply {
  /** The item the reply is about (`A3`). */
  readonly id: string;
  /** What the item is about: a screen reader hears it with the message box. */
  readonly topic?: string | undefined;
  /** A message typed under the item stands in the chat. */
  readonly onReplied?: (() => void) | undefined;
  /** The words of a reply that was taken back: they go in the box once. */
  readonly restore?: string | undefined;
  readonly onRestored?: (() => void) | undefined;
  /**
   * The item is a form card: Send answers THE FORM (the picks on the card and the words in the box, as one answer through
   * the Agenda's answer route) instead of sending a message. It may throw the one sentence the composer shows.
   */
  readonly answerForm?: (() => void) | undefined;
  /** Bumped when a pick on the open form changes, so the "nothing to send" line goes away with it. */
  readonly formChanges?: number | undefined;
  /** What the item's own fields hold ({@link FormFields}): the arrow sends them with the words, also with an empty box. */
  readonly fields?: FormFields | undefined;
  /** What the empty box says in grey while its Send answers the item, in place of its own line. */
  readonly says?: string | undefined;
  /** Told whether the box can take words now, at first and on every change. */
  readonly onUsable?: ((usable: boolean) => void) | undefined;
  /** Told the words in the box, at first and on every change. */
  readonly onDraft?: ((words: string) => void) | undefined;
  /** The item as it stands on the screen: a message typed under it carries all of it to the ferret. */
  readonly about?: AboutItem | undefined;
  /** The most letters the answer of Send holds: longer words go as a message about the item. */
  readonly most?: number | undefined;
  /**
   * Who gets an answer pressed on the item, for the line over the box of a ferret that has ended: this ferret (which starts it again when it has ended) or the
   * plugin that raised the item. Absent: it has no button to press.
   */
  readonly answersGoTo?: 'ferret' | 'plugin' | undefined;
  /** The item is closed: the box says "Reply to <ferret>", not "Answer this item". */
  readonly closed?: true | undefined;
  /** The tasks the item is about: over the box of a ferret that does not run a plugin says who has them now (`conversation.resting`). */
  readonly tasks?: readonly string[] | undefined;
  /** The item is the yes to the plan of its one task: what starts its ended ferret again is said by the plugin that takes the yes, in that same place. */
  readonly yes?: true | undefined;
}

export interface SessionChatPageProps {
  readonly daemonId: string;
  readonly session: ChatSession;
  readonly entries: readonly TranscriptEntry[];
  readonly client: Pick<PluginClient, 'call'>;
  /**
   * The question the ferret is waiting on, as Conversation's own `GET /v1/ferrets/:ferretId/question` answered it, or
   * null when it asks none. Absent: the chat has not read it yet, and the status alone decides the notice.
   */
  readonly question?: PendingQuestion | null;
  /**
   * The ferret's send ledger as the daemon answered it. Only each send's id and acceptance instant reach the
   * `conversation.above-composer` slot (`ConversationAboveComposerProps.sends`), never its words. Absent: no sends.
   */
  readonly sends?: readonly LedgerSendRecord[];
  readonly canControl?: boolean;
  /**
   * A ready-to-read sentence, or null. Rendered VERBATIM and NOT as a live region: the chat screen owns the one
   * announcement for a refresh failure, and a second `role=status` here made assistive tech say it twice.
   */
  readonly refreshError?: string | null;
  /** The machine said this ferret was deleted: said in place of any failure, and there is no box to write to it. */
  readonly deleted?: boolean;
  /** The ferret's FIRST read is still on its way: an unread ferret is being opened, and nothing says it could not be read. */
  readonly opening?: boolean;
  /** The ferret started moments ago and has written nothing yet. */
  readonly starting?: boolean;
  /**
   * The daemon can prove no transcript is this ferret's own. Shown as its own notice with its remedies in place of the
   * one-line issue, because waiting never fixes it and re-sending makes it worse.
   */
  readonly transcriptUnbound?: boolean;
  /** Where this ferret's reading position is kept, so Back and a reload return to it. */
  readonly readingPosition?: ChatScrollSlot;
  /** What the top of the transcript offers, and how to load older messages (`conversation-history.ts`). */
  readonly history?: TranscriptHistoryControl;
  /** Search within the conversation — the whole transcript — and jump to a match. Absent: no search. */
  readonly conversationSearch?: ChatSearchPort;
  /** The reader's chat measure (this device's `chat-width` setting). */
  readonly chatWidth?: ChatWidthPreference;
  /** A phone's drawer layout: the composer is compact. */
  readonly compact?: boolean;
  /**
   * Drawn UNDER something else (an agenda item's ask): only the conversation — issue line, transcript, question or
   * composer. No `ferret.toolbar` and no `ferret.side` (terminals, browser, files, Warden…): viewing an item must not
   * open a terminal, which would ask for a passkey, and the item is not the ferret's page.
   */
  readonly embedded?: boolean;
  /** Drawn under an agenda item's ask: the composer is that item's reply box ({@link AskReply}). */
  readonly ask?: AskReply | undefined;
  readonly onRefresh?: () => void;
  /** Re-sends a send under its original id from its row in the transcript. */
  readonly onRetry?: SendRetry;
  /** Takes a send back from its row in the transcript. */
  readonly onCancel?: SendCancel;
  /** Presses Enter once for a send typed in the agent's composer, from its row. */
  readonly onSubmit?: SendSubmit;
  /** Puts a send that is not delivered away on this device. */
  readonly onDismiss?: SendDismiss;
  /** Opens or folds a settled send's one-line note. */
  readonly onExpand?: SendExpand;
  /** In-app navigation for a proved agent reference. */
  readonly onNavigate?: (to: string) => void;
  /** This ferret's live-feed state and the reader's manual reconnect. Absent: no feed is measured, nothing is drawn. */
  readonly liveStream?: LiveStreamIndicatorProps;
  /** This ferret's live readout, for the working line's token counts and the compaction card. Absent: none. */
  readonly liveActivity?: LiveActivityFeed<FerretLiveActivity>;
}

/**
 * The account a ferret runs on, as the composer's tools may read it: its name and the usage its monitor stamped. None while
 * the login is not known (a ferret the chat could not read, or one with no login).
 */
const composerAccountOf = (session: ChatSession): ComposerAccount | undefined => {
  const login = session.config.login;
  const { state } = session;
  const usage = {
    ...(state.usageAuthOk === undefined ? {} : { usageAuthOk: state.usageAuthOk }),
    ...(state.usage5hPercent === undefined ? {} : { usage5hPercent: state.usage5hPercent }),
    ...(state.usageWeeklyPercent === undefined ? {} : { usageWeeklyPercent: state.usageWeeklyPercent }),
    ...(state.usageAtLimit === undefined ? {} : { usageAtLimit: state.usageAtLimit }),
    ...(state.usage5hResetAt === undefined ? {} : { usage5hResetAt: state.usage5hResetAt }),
    ...(state.usageWeeklyResetAt === undefined ? {} : { usageWeeklyResetAt: state.usageWeeklyResetAt }),
  };
  if (login === undefined && Object.keys(usage).length === 0) return undefined;
  return { ...(login === undefined ? {} : { agent: login }), ...(Object.keys(usage).length === 0 ? {} : { usage }) };
};

/** A ferret as its words name it: the callsign, else the task's name, else the id (today's `sessionDisplayName`). */
const ferretDisplayName = (session: ChatSession): string =>
  displayCallsign(session.config.teammate) || session.config.name || session.config.id;

/**
 * A refresh failure that is NOT an outage, said in one line. The whole sentence is one tap away, because a clipped
 * error with no way to read the rest is worse than a long one.
 */
function CompactIssue({ sentence }: { readonly sentence: string }) {
  return (
    <details className="group min-w-0 px-3 py-1 text-meta text-warn" data-session-issue="">
      <summary className="cursor-pointer truncate group-open:whitespace-normal">{sentence}</summary>
    </details>
  );
}

/** What the chat of a deleted ferret says in place of its messages and its box. The talk itself is the harness's file, which the harness cleans up by its own rule. */
const DELETED_WORDS =
  "This ferret was deleted and cannot be brought back. Ferretry did not touch the agent's own files, where the talk may still be.";

/** One shared empty ledger, so a page given none does not rebuild the slot's props on every render. */
const NO_SENDS: readonly LedgerSendRecord[] = [];

/** Where the chat's words stand: a link to GitHub opens our own page for this ferret's project, and the words that explain its messages are the project's (read once for the chat). */
function ChatPlace({ ferret, children }: { readonly ferret: string; readonly children: ReactNode }) {
  return (
    <LinkPlaceProvider ferret={ferret}>
      <ShownTextProvider shown={{ ferret }}>{children}</ShownTextProvider>
    </LinkPlaceProvider>
  );
}

export function SessionChatPage({
  daemonId,
  session,
  entries,
  client,
  question: asked,
  sends = NO_SENDS,
  canControl = true,
  refreshError = null,
  deleted = false,
  opening = false,
  starting = false,
  transcriptUnbound = false,
  readingPosition,
  history,
  conversationSearch,
  chatWidth = 'full',
  compact = false,
  embedded = false,
  ask,
  onRefresh,
  onRetry,
  onCancel,
  onSubmit,
  onDismiss,
  onExpand,
  onNavigate,
  liveStream,
  liveActivity,
}: SessionChatPageProps) {
  canControl = canControl && session.movedTo === undefined;
  const ferretId = session.config.id;
  const agentName = ferretDisplayName(session);
  // What an MCP App under a tool row needs from the ferret's own store (its run, its grants, the switch); see `mcp-app-scope.ts`.
  const mcpApps = useMcpAppScope({ client, daemonId, ferretId, status: session.state.status });
  const account = composerAccountOf(session);
  // This device's Enter-key choices, Vim mode and suggestion families, from the one device-controls store.
  const composerPreferences = useComposerPreferences(daemonId);
  // The ONE reference surface for every Markdown reader in this conversation, rebuilt only with the daemon, the ferret
  // or the navigator — never with a status tick, which would re-parse every rendered block.
  // `:agent` is proved from this daemon's fleet; `@file` only where Ferrets offers an opener AND a workspace shows Files.
  const fleet = useChatFleet(client);
  // A chat that lies under an open item (a page opened by its address has the ferret's chat under it) is not in front of the person: it does not say its card is coming.
  const pageCovered = usePageCovered();
  const chatRequests = useChatRequests(client, daemonId, ferretId, !embedded && !pageCovered);
  const fileOpenHook = useAppHook(daemonId, FERRETS_FILE_OPEN_HOOK, FERRETS_PLUGIN);
  const fileOpen = !embedded && isFerretsFileOpen(fileOpenHook) ? fileOpenHook : undefined;
  const showFiles = useRef<(() => void) | undefined>(undefined);
  // The `@file` proof reads this ferret's folder only, so it is built apart from the surface: a fleet change that leaves
  // the folder alone (another ferret came or went) rebuilds the surface but keeps this value, and no folder is re-listed.
  const cwd = fleet?.folders.get(ferretId);
  const files = useMemo(
    () => chatFileProof({ ferretId, client, fileOpen, cwd, showFiles: () => showFiles.current?.() }),
    [ferretId, client, fileOpen, cwd],
  );
  const proofs = useReferenceProofs(daemonId, ferretId, onNavigate);
  const references = useMemo(
    () =>
      chatReferenceSurface({
        daemonId,
        ferretId,
        client,
        fleet,
        files,
        proofs,
        ...(onNavigate === undefined ? {} : { onNavigate }),
      }),
    // `fleet` keeps its identity until a fact the proof reads changes (an id, a callsign, a ferret going live or
    // dormant, a folder), so a working <-> idle tick keeps the surface.
    [daemonId, ferretId, client, fleet, files, proofs, onNavigate],
  );
  // A message handed to the agent through a file is read back through the same client, so the transcript shows what
  // the person sent rather than the pointer the agent was typed.
  const handoffs = useMemo(
    () => ({
      daemon: daemonConnection(daemonId),
      sessionId: ferretId,
      read: async (name: string) => await readHandoff(client, ferretId, name),
    }),
    [client, daemonId, ferretId],
  );
  // A message still waiting to go into the ferret is on the queue panel, not in the chat (`waiting-fold.ts`).
  const shownEntries = useMemo(() => hideWaiting(entries), [entries]);
  // Bumped when the reader sends: they want to watch the reply arrive, so the transcript returns to the tail and
  // follows again even if they had scrolled up to re-read while composing.
  const [pinSignal, setPinSignal] = useState(0);
  const askId = ask?.id;
  // Under an overlay (an agenda item over this chat) the chat's own box goes on living, but out of reach: no focus, no Tab, no shortcut.
  // Never taken out of the tree, which would end its call and drop its uploads. What runs in it is shown over the item (usePageStripPlace).
  // An item of THIS ferret has its box in the same place (`item-box.ts`): while one stands there, this one is out of reach with what waits in it.
  const lends = askId === undefined && !embedded && session.movedTo === undefined;
  const boxKey = itemBoxKey(daemonId, ferretId);
  const itemBox = useItemBox(boxKey);
  const overItem = lends && itemBox.item !== undefined;
  const itemPlace = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const place = itemPlace.current;
    return lends && place !== null ? offerItemPlace(boxKey, place) : undefined;
  }, [lends, boxKey]);
  const covered = usePageCovered();
  const headCovered = useHeadCovered();
  const pauseEnter = useEnterPause(covered ? 'under' : 'front', false);
  const answerForm = ask?.answerForm;
  // ONE BOX, ONE ARROW (the owner, 2026-12-29): with an item in sight, over the chat or as its answers right above this box, what is typed is a
  // reply to it; with none it is a plain message. Closing the item is the way to write about something else.
  // TWO THINGS MAY TELL THE BOX WHAT IT ANSWERS: an item standing above it (a panel's line) and the program's question (its open form). Each
  // keeps its own and clears only its own; the box shows ONE, by one rule: an open question form counts first (it is what the ferret waits on and
  // hears nothing else), else the item. A folded form takes nothing off the item.
  const [panelBox, setPanelBox] = useState<ConversationItemAtBox>();
  const [questionBox, setQuestionBox] = useState<ConversationItemAtBox>();
  const atBox = questionBox ?? panelBox;
  const besideBox = askId === undefined ? atBox : undefined;
  const [formOpen, setFormOpen] = useState(false);
  // As it stands at the press: read then, so the box keeps one way of sending while the item is read anew.
  const aboutItem = useRef(ask?.about);
  aboutItem.current = ask?.about;
  const sendForm = answerForm ?? besideBox?.answer?.send;
  const onDraft = askId === undefined ? besideBox?.onWords : ask?.onDraft;
  const plainApi = useMemo(() => composerApi(client), [client]);
  const onSent = useCallback(() => {
    setPinSignal(signal => signal + 1);
    onRefresh?.();
  }, [onRefresh]);
  // A reply that is no answer is a message that carries the whole item; a plain message keeps the composer's default calls.
  const askApi = useMemo(
    () =>
      askId === undefined
        ? undefined
        : clientAbout(
            plainApi,
            () => [askId],
            () => aboutItem.current,
          ),
    [plainApi, askId],
  );
  /**
   * What goes as a message although an item waits: a command, to the agent itself (from the chat's own box); what is not taken for an
   * answer (see `ConversationItemAtBox.answer`) or goes with an interrupt, with the items it may be for.
   */
  const formLeaves = (words: string, interrupt = false): ComposerApi | undefined => {
    const typed = words.trim();
    if (besideBox === undefined) return ask?.most !== undefined && typed.length > ask.most ? askApi : undefined;
    if (isCommandWords(typed)) return plainApi;
    const { answer, about } = besideBox;
    if (answer !== undefined && !interrupt && answer.takes(typed)) return undefined;
    // The program's own question names no item: words that are no answer are a plain message.
    if (about === undefined) return plainApi;
    const [first, ...others] = about;
    return clientAbout(
      plainApi,
      () => about.map(({ item }) => item.id),
      () => ({ ...first, others }),
    );
  };
  // LIVE is not WORKING. `running` means the agent's terminal is up; whose turn it is comes from the daemon's turn
  // watcher (`state.turnState`, read through `session-activity.ts`). The pane is Terminals' to read, and the line says
  // what the harness itself says on it, so the page reads one visible frame through Terminals' snapshot route while the
  // ferret works. A page drawn under an agenda item reads none: viewing an item must not open a terminal.
  const working = session.state.turnState === 'working';
  // A ferret with no pane (dsh, on the ACP runner) has no screen to read: its line comes from the live feed alone.
  const paneless = isPaneless(session);
  const readPane = useMemo(
    () => (embedded || paneless ? undefined : paneFrameReader(client, ferretId)),
    [client, ferretId, embedded, paneless],
  );
  const pane = usePaneActivity(readPane, working, undefined, session.config.harness);
  // A ferret the chat could not read claims nothing: no spinner over a turn nobody saw start.
  const statusLive =
    !isUnread(session) && session.state.turnState === undefined && statusMark(session).klass === 'active';
  const liveSample = useLiveActivity(liveActivity);
  const agentProcess = agentProcessFacts(session, liveSample);
  const turn = sessionTurn(session, pane);
  const compacting = liveSample?.compaction?.phase === 'running';
  const outerTurn = useChatTurnReading();
  const toolbarTurn = useMemo(
    () => (outerTurn === null ? null : { ...outerTurn, compacting }),
    [outerTurn, compacting],
  );
  const busy = turn === 'working' || (turn === null && statusLive);
  const question = TERMINAL_STATUSES.has(session.state.status) ? null : (asked ?? null);
  const awaitingAnswer = question !== null || session.state.status === 'awaiting_question';
  // A press on a choice in the transcript's open card: PICKED in the form below, never sent. Only the pending question
  // (the same tool-use id) on a ferret this device may answer is pressable; anything else gets no value, so no card button.
  const [pickRequest, setPickRequest] = useState<QuestionPickRequest | null>(null);
  const pickSeq = useRef(0);
  // The press names the PENDING question's own id (the card's call id only says which card may be pressed).
  const pickChoice = useCallback(
    (index: number, label: string, answers = false) => {
      if (question === null || !canControl) return;
      pickSeq.current += 1;
      setPickRequest({ seq: pickSeq.current, toolUseId: question.toolUseId, index, label, answers });
    },
    [question, canControl],
  );
  const cardId = useMemo(
    () => (question === null ? undefined : pendingCardId(question, askedCallsOf(shownEntries))),
    [question, shownEntries],
  );
  const onPickTaken = useCallback(
    (seq: number) => setPickRequest(current => (current?.seq === seq ? null : current)),
    [],
  );
  const lentPick = useMemo<QuestionPickValue | undefined>(
    () =>
      question !== null && canControl
        ? {
            question,
            cardId,
            answerBelow: askId === undefined,
            answersAtOnce:
              askId === undefined && question.questions.length === 1 && question.questions[0]?.multiSelect !== true,
            pick: pickChoice,
          }
        : undefined,
    [question, cardId, canControl, askId, pickChoice],
  );
  // What the slot above the composer is handed. `live`: this page's ferret was read from the daemon and the latest
  // refresh did not fail, so a contributor never acts on an unread or stale turn.
  const ended = TERMINAL_STATUSES.has(session.state.status);
  const aboveComposer = useMemo(
    () =>
      aboveComposerProps({
        session,
        entries: shownEntries,
        sends,
        question,
        ended,
        live: !isUnread(session) && refreshError === null && !deleted,
      }),
    [session, shownEntries, sends, question, ended, refreshError, deleted],
  );
  // The ferret's own chat box gives way to the question's form (a typed message would not answer it). An agenda item's
  // reply box is not that box: it answers THE ITEM, through the Agenda's answer route, so a question the ferret is
  // waiting on never takes it away (the item is a card of that very question as often as not).
  // On the ferret's own page the box STAYS under a question the form shows: its arrow answers (the form lends it through `itemAtBox`).
  // While the question is only one line, nothing lends the box what it answers: it stays shut as it was, and opens with the form.
  const showComposer =
    session.movedTo === undefined &&
    (askId !== undefined || (question !== null && canControl && !deleted && formOpen) || !(awaitingAnswer || deleted));
  // Under an item the box stays open when the ferret has ended: the person's own words start it again, once (see `ended-under-ask.tsx`), so nobody
  // has to leave the item for Resume. On the ferret's own page Resume stands in the header, and its box is shut as before.
  const endedUnderAsk = askId !== undefined && ended && canControl;
  const composerShut = (ended && !endedUnderAsk) || !canControl || isUnread(session) || deleted;
  const restUnderAsk: FerretRest | undefined =
    askId === undefined || !canControl || deleted
      ? undefined
      : ended
        ? session.notStarted !== undefined
          ? 'not-started'
          : session.state.status === 'completed'
            ? 'finished'
            : 'stopped'
        : session.state.status === 'starting'
          ? 'starting'
          : undefined;
  const askTasks = ask?.tasks ?? [];
  const yesSaysIt = ask?.yes === true && askTasks.length > 0 && ended;
  const onUsable = ask?.onUsable;
  const usable = showComposer && !composerShut;
  // While the first read is on its way nobody knows yet: "no" would make the item page draw a second box for a moment.
  const undecided = opening && isUnread(session);
  useEffect(() => {
    if (!undecided) onUsable?.(usable);
  }, [onUsable, undecided, usable]);
  // The answer goes through the question form's own route reader; the chat re-reads once it lands.
  const questionApi = useMemo<QuestionAnswerApi>(() => {
    const api = questionAnswerApi(client);
    return {
      ...api,
      answer: async (...args) => {
        const answer = await api.answer(...args);
        onRefresh?.();
        return answer;
      },
    };
  }, [client, onRefresh]);

  // ---- SEARCH WITHIN THE CONVERSATION (`search/chat-search.tsx`) ---------------------------------------------------
  const [searchOpen, setSearchOpen] = useState(false);
  /** Bumped to put the caret back in the search box. */
  const [searchFocus, setSearchFocus] = useState(0);
  const messagesRef = useRef<HTMLDivElement | null>(null);
  const openSearch = useCallback(() => {
    setSearchOpen(true);
    setSearchFocus(count => count + 1);
  }, []);
  // Ctrl/Cmd-F in this chat searches the conversation instead of the page — which holds only what is loaded. Only
  // while focus is in the chat or nowhere, so the browser's own find still serves other panes.
  useEffect(() => {
    if (conversationSearch === undefined) return;
    const find = (event: KeyboardEvent): void => {
      if (event.key.toLowerCase() !== 'f' || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey)
        return;
      const surface = messagesRef.current?.closest('.kt-chat-surface') ?? messagesRef.current?.parentElement;
      const focus = document.activeElement;
      if (focus !== null && focus !== document.body && surface?.contains(focus) !== true) return;
      event.preventDefault();
      openSearch();
    };
    window.addEventListener('keydown', find);
    return () => window.removeEventListener('keydown', find);
  }, [conversationSearch, openSearch]);
  const chatSurface = useRef<HTMLDivElement | null>(null);
  useChatScrollbarGutter(chatSurface, ferretId);

  // The composer, or whatever stands in front of it (`conversation.composer`: Voice's voice mode). Never under an agenda item's
  // reply box: that box answers the item, not the ferret, so voice mode (which sends to the ferret) has no place there.
  const composerSlot = (composer: ReactNode) =>
    askId !== undefined ? (
      composer
    ) : (
      <PanelReplace
        daemon={daemonId}
        fallback={composer}
        props={{ turn: aboveComposer.turn }}
        slot={CONVERSATION_COMPOSER_SLOT}
        subject={ferretId}
      />
    );

  const header = (
    <>
      {embedded ? null : (
        // The toolbar's turn word is told of a compaction the page's live sample says is running.
        // The main line is the name and the status; Info, Actions and every mode are one click behind the one menu button at its end.
        <div className="flex min-w-0 items-center" data-ferret-header="">
          <div className="min-w-0 flex-1">
            <ChatTurnContext.Provider value={toolbarTurn}>
              {/* A ferret deleted under the open page: the head is drawn anew, so it reads again and offers no Resume. */}
              <PanelSlot
                daemon={daemonId}
                key={deleted ? 'deleted' : 'ferret'}
                quietWhenOff
                slot="ferret.toolbar"
                subject={ferretId}
              />
            </ChatTurnContext.Provider>
          </div>
          <ModesMenu daemon={daemonId} ferret={ferretId} moved={session.movedTo !== undefined} />
          {/* The side column's open/close button lives here, in the top bar, so a closed column takes no room of its own. */}
          {session.movedTo === undefined ? (
            <div className="flex shrink-0 items-center pr-2">
              <SidePaneToggle daemon={daemonId} paneless={paneless} subject={ferretId} />
            </div>
          ) : null}
        </div>
      )}
      {liveSample?.compaction?.phase === 'running' || liveStream !== undefined ? (
        <div className="flex items-center gap-2 px-3" data-chat-status="">
          {liveSample?.compaction?.phase === 'running' ? <CompactionChip compaction={liveSample.compaction} /> : null}
          {/* THE LIVE FEED'S OWN STATE: nothing visible while it is healthy, a word and Reconnect once it is not. */}
          {liveStream === undefined ? null : <LiveStreamIndicator {...liveStream} compact={compact} quiet />}
        </div>
      ) : null}
      {/* Independent failures, ONE line: an unprovable transcript never hides that the session itself could not be read, because
          the notice carries the read's own sentence behind its ⓘ. A read failure alone is its own one line. */}
      {deleted ? (
        <>
          <p className="m-0 px-3 py-1 text-ui text-fg" data-session-deleted="" role="status">
            {DELETED_WORDS}
          </p>
          {askId === undefined ? <UnsentWords daemonId={daemonId} ferretId={ferretId} /> : null}
        </>
      ) : transcriptUnbound ? (
        <TranscriptUnboundNotice issue={refreshError} onCheckAgain={() => onRefresh?.()} />
      ) : refreshError !== null ? (
        <CompactIssue sentence={refreshError} />
      ) : starting ? (
        <p className="m-0 px-3 py-1 text-meta text-muted" data-session-starting="" role="status">
          Starting. The first answer will stand here.
        </p>
      ) : null}
      {session.notStarted === undefined || session.movedTo !== undefined ? null : (
        <NotStartedNotice why={session.notStarted.why} />
      )}
      {deleted || isUnread(session) || session.movedTo !== undefined || askId !== undefined ? null : (
        <NotSentNotice
          canControl={canControl}
          client={client}
          daemon={daemonId}
          ferret={ferretId}
          helper={session.helper === true}
          moves={`${session.state.status} ${session.state.turnState ?? ''}`}
        />
      )}
    </>
  );

  const chat = (
    <div
      className="kt-chat-surface flex min-h-0 min-w-0 flex-1 flex-col"
      data-chat-width={chatWidth}
      // The shell's overlay reads this rectangle when an item of THIS ferret opens over it (it then covers only the messages and box).
      {...(ask === undefined && !embedded ? { 'data-chat-of': `${daemonId}/${ferretId}` } : {})}
      ref={chatSurface}
    >
      {conversationSearch !== undefined && searchOpen ? (
        <ChatSearch
          agentName={agentName}
          focusSignal={searchFocus}
          onClose={() => setSearchOpen(false)}
          port={conversationSearch}
          transcript={messagesRef}
        />
      ) : null}
      {/* Under an open ask only the composer is drawn: the ask IS the reader's view of the conversation, and its X leads to the whole one. */}
      {askId !== undefined ? null : (
        // Behind an open item the messages are not in reach either: Tab goes from the item to the box below it.
        <div className="fy-chat-log" inert={overItem}>
          <div className="fy-chat-log__messages" data-chat-messages="" ref={messagesRef}>
            <McpAppMountScope.Provider value={mcpApps}>
              <QuestionPickContext.Provider value={lentPick}>
                <Transcript
                  live={liveSample}
                  agentName={agentName}
                  busy={busy}
                  daemonId={daemonId}
                  entries={shownEntries}
                  {...(onRetry === undefined ? {} : { onRetry })}
                  {...(onCancel === undefined ? {} : { onCancel })}
                  {...(onSubmit === undefined ? {} : { onSubmit })}
                  {...(onDismiss === undefined ? {} : { onDismiss })}
                  {...(onExpand === undefined ? {} : { onExpand })}
                  pinSignal={pinSignal}
                  {...(readingPosition === undefined ? {} : { readingPosition })}
                  {...(history === undefined ? {} : { history })}
                  requests={chatRequests}
                  sessionId={ferretId}
                />
              </QuestionPickContext.Provider>
            </McpAppMountScope.Provider>
          </div>
        </div>
      )}
      <PageCoveredProvider value={covered}>
        <div
          className="fy-chat-input"
          {...(lends ? { 'data-chat-foot': overItem ? 'away' : 'here' } : {})}
          data-safe-bottom=""
          data-session-input=""
          inert={covered}
          onKeyDownCapture={pauseEnter}
        >
          <div className="fy-chat-input__column">
            {/* Where a dialog that could not load says so (the fork form): a row in the flow, so it covers no control. */}
            <LazyNoticeHost ferret={ferretId} />
            {/* What the ferret is stopped on (Claude Code's permission and dialog cards): drawn by their plugin, above the composer. */}
            <PanelSlot
              daemon={daemonId}
              props={
                askId === undefined
                  ? // While the program's own question has the box, no item is lent it: what is typed meanwhile is for the question.
                    questionBox === undefined
                    ? { ...aboveComposer, itemAtBox: setPanelBox }
                    : { ...aboveComposer }
                  : { ...aboveComposer, item: askId }
              }
              slot={CONVERSATION_ABOVE_COMPOSER_SLOT}
              quietWhenOff
              subject={ferretId}
            />
            {question !== null && canControl ? (
              askId === undefined ? (
                /* On the ferret's own page the question is ONE LINE above the composer; the form opens on a click. */
                <QuestionDrawer
                  agentName={agentName}
                  key={`${daemonId}:${ferretId}:${question.toolUseId}`}
                  label="Answer the ferret's questions"
                  onOpenChange={setFormOpen}
                  openSignal={pickRequest?.seq}
                  topic={questionTopic(question)}
                >
                  <QuestionForm
                    api={questionApi}
                    daemon={daemonId}
                    ferretId={ferretId}
                    onAnswered={onSent}
                    itemAtBox={setQuestionBox}
                    onPickTaken={onPickTaken}
                    pick={pickRequest}
                    question={question}
                  />
                </QuestionDrawer>
              ) : /* Under ANY item no form is drawn: the program's question has its own card (the same choices, its answer typed into the
                   question), and its form stands in the ferret's chat. A second form here was a second Submit beside the item's box. */ null
            ) : awaitingAnswer ? (
              /* Status without a validated payload is damaged or incomplete evidence, never an empty question. Keep the
               recovery action visible, but do not invent options or send an unbound answer. */
              <QuestionDrawer
                action="Details"
                agentName={agentName}
                label="Structured question"
                topic=""
                variant="unavailable"
              >
                <section
                  aria-label="Structured question"
                  className="fy-question-form"
                  data-question-unavailable=""
                  role="status"
                >
                  <p className="m-0">
                    This session reports a structured question, but its complete validated prompt is unavailable. No
                    answer can be sent safely; refresh the session or interrupt the turn to abandon it.
                  </p>
                </section>
              </QuestionDrawer>
            ) : null}
            {showComposer ? (
              <>
                {deleted || (isUnread(session) && !opening) ? (
                  <p className="m-0 px-3 py-1 text-meta text-warn" data-composer-unread="" role="status">
                    {deleted
                      ? 'This ferret was deleted, so nothing can be sent to it.'
                      : 'This ferret could not be read, so nothing can be sent to it until it can.'}
                  </p>
                ) : null}
                {deleted && askId !== undefined ? (
                  <UnsentWords daemonId={daemonId} ferretId={ferretId} item={askId} />
                ) : null}
                {restUnderAsk === undefined ? null : (
                  <EndedUnderAsk
                    name={agentName}
                    rest={restUnderAsk}
                    sendStarts={!(answerForm !== undefined && ask?.answersGoTo === 'plugin') && !yesSaysIt}
                    why={session.notStarted?.why}
                  />
                )}
                {restUnderAsk === undefined || askTasks.length === 0 ? null : (
                  <PanelSlot
                    daemon={daemonId}
                    props={{ tasks: askTasks, ...(yesSaysIt ? { yes: true } : {}) } satisfies ConversationRestingProps}
                    quietWhenOff
                    slot={CONVERSATION_RESTING_SLOT}
                    subject={ferretId}
                  />
                )}
                {/* THE DOCK'S WORK PLACE: over the box, under every notice; an item's box draws none (the item's page owns what stands over it). */}
                {askId === undefined ? (
                  // The answers of the item that stands open over the chat are the item's own, right above this box.
                  <DockWorkPlace answers={!overItem}>
                    {busy && !compacting ? (
                      <LiveActivityLine
                        activity={pane.activity}
                        fallback={session.state.activity ?? null}
                        live={liveSample}
                        turnStartedAt={working ? (session.state.turnStateAt ?? null) : null}
                      />
                    ) : null}
                  </DockWorkPlace>
                ) : null}
                {composerSlot(
                  <Composer
                    busy={busy}
                    compact={compact}
                    compacting={liveSample?.compaction?.phase === 'running'}
                    {...(session.context === undefined ? {} : { context: session.context })}
                    daemon={daemonConnection(daemonId)}
                    {...composerPreferences}
                    disabled={composerShut}
                    ferretId={ferretId}
                    {...(account === undefined ? {} : { account })}
                    {...(askApi === undefined ? {} : { api: askApi })}
                    {...(session.config.harness === undefined
                      ? {}
                      : isRecordedHarness(session.config.harness)
                        ? { harness: session.config.harness }
                        : { harness: { unreadable: session.config.harness } })}
                    {...(askId === undefined ? {} : { draftSlot: askId })}
                    {...(sendForm === undefined && besideBox === undefined ? {} : { formLeaves })}
                    {...(sendForm !== undefined
                      ? {
                          // An item's Send answers IT, from the press itself: never a chat message, never the outbox.
                          onFormSend: sendForm,
                          ...((ask?.fields ?? besideBox?.fields) === undefined
                            ? {}
                            : { formFields: ask?.fields ?? besideBox?.fields }),
                          ...(ask?.formChanges === undefined ? {} : { clearErrorOn: ask.formChanges }),
                        }
                      : {})}
                    {...(ask?.restore === undefined ? {} : { restore: ask.restore })}
                    {...(ask?.onRestored === undefined ? {} : { onRestored: ask.onRestored })}
                    // Said in the shut box itself, so nothing moves when the first read answers.
                    {...(undecided ? { placeholder: 'Opening this ferret…' } : {})}
                    // Under an item the box says what its words are: a reply to this item, or, once it is closed, to the ferret.
                    {...(askId !== undefined && !undecided
                      ? {
                          placeholder:
                            ask?.closed === true
                              ? `Reply to ${agentName}…`
                              : ask?.says !== undefined && answerForm !== undefined
                                ? ask.says
                                : // Only where Send is awake with an empty box: with nothing ticked or filled in it asks for words.
                                  ask?.fields !== undefined && ask.fields !== 'empty' && answerForm !== undefined
                                  ? 'Add words, or just send'
                                  : ask?.answersGoTo === undefined
                                    ? 'Answer this item'
                                    : 'Or say what you want instead',
                          answering: ask?.topic ?? 'this item',
                        }
                      : besideBox === undefined || undecided
                        ? {}
                        : {
                            placeholder: besideBox.says ?? 'Or say what you want instead',
                            answering: besideBox.title,
                          })}
                    {...(onDraft === undefined ? {} : { onDraftChange: onDraft })}
                    onSent={onSent}
                    // Only a message gets here: an answer goes through `onFormSend`, and the Inbox is told nothing of it.
                    {...(ask?.onReplied === undefined ? {} : { onInChat: ask.onReplied })}
                  />,
                )}
              </>
            ) : null}
          </div>
        </div>
      </PageCoveredProvider>
      {lends ? (
        <div
          className="fy-item-box"
          data-chat-foot={overItem ? 'here' : 'away'}
          {...(overItem ? { 'data-ask-reply': '' } : {})}
          inert={!overItem}
          ref={itemPlace}
        />
      ) : null}
    </div>
  );

  return (
    // Every Markdown reader inside the conversation reads references through this one surface.
    <ReferenceSurfaceProvider surface={references}>
      {/* A link to GitHub in this chat's words opens our own page, for a repository of this ferret's project. */}
      <ChatPlace ferret={ferretId}>
        <HandoffSourceProvider source={handoffs}>
          {/* One blob cache for every picture on the page, so the full-screen viewer reuses what the thumbnails hold. */}
          <AttachmentGalleryProvider>
            <RowSlotProvider daemon={daemonId} ferret={ferretId}>
              {/* `overflow-clip`, not `-hidden`: a hidden box is still a scroll container. Under an ask the box is the composer alone, and its
                menus open above it, so nothing is clipped. */}
              <main
                className={cn('flex min-h-0 min-w-0 flex-col', askId === undefined && 'h-full overflow-clip')}
                data-daemon={daemonId}
                {...(embedded ? { 'data-embedded': '' } : {})}
                data-session={ferretId}
              >
                {/* What the header and its notices say is about the transcript, which an open ask does not draw. */}
                {askId === undefined ? (
                  <div className="contents" inert={headCovered}>
                    {header}
                  </div>
                ) : null}
                {/* The chat and the `ferret.side` panels: side by side wide; on a phone one at a time behind chips and "+". */}
                {embedded || session.movedTo !== undefined ? (
                  chat
                ) : (
                  <FerretWorkspace
                    {...(paneless ? { paneless: true } : {})}
                    {...(agentProcess === undefined ? {} : { agentProcess })}
                    canControl={canControl}
                    chat={
                      <>
                        <FilesPanelBridge ferretId={ferretId} target={showFiles} />
                        {chat}
                      </>
                    }
                    daemon={daemonId}
                    subject={ferretId}
                  />
                )}
              </main>
            </RowSlotProvider>
          </AttachmentGalleryProvider>
        </HandoffSourceProvider>
      </ChatPlace>
    </ReferenceSurfaceProvider>
  );
}
