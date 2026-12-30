/**
 * THE CHAT SCREEN (`screens.chat`, `/ferrets/:ferret/chat`): one ferret's conversation, kept fresh. Today's
 * `SessionRoute` in `App.tsx`, cut down to what is Conversation's: the refresh that reads the ferret's view, its
 * conversation log, its send ledger and its queue (`chat-companions.ts`); the ledger rows placed into the transcript;
 * Retry, Cancel and Press Enter on a row; the queue's Edit and Cancel; the question it is asking; and the device
 * outbox every composer below saves into first.
 *
 * Everything else today's route read — the agenda, the board's tasks, the terminal deck, Warden, Learning, the
 * Hypermedia, Pack and Agenda switches, the browser sign-in, the account picker — is another plugin's panel in the
 * slots the page mounts, and is not read here.
 *
 * What it reads live, and the one GAP it has:
 *   - The LIVE EVENT STREAM (`GET /v1/events`, `live=1&transcript=1`) is open for the ferret on screen
 *     (`live-ferret-stream.ts`): its `live` frames reach the page (the working line's counts, the compaction chip, the
 *     toolbar's "Compacting") and its `transcript` frames nudge the refresh. The half's own wake-ups and Ferrets'
 *     (`client.subscribe`) still nudge it too, and the reads stay the truth.
 *   - A lost carrier is told apart from a refusal (`isCarrierOutage`): the refresh says nothing for it and keeps the last
 *     good view, because the connection model already reports an outage once and retries on its own.
 *   - GAP(app-shell): no device copy of the transcript. Today's chat drew the last copy this device saw first and said
 *     "Updating…" over it; the shell has no session cache, so the chat opens on "Opening…" until the first read.
 */

import {
  isCarrierOutage,
  TERMINAL_STATUSES,
  useChatScrollSlot,
  useDaemonControls,
  useDeviceSync,
  useLockedDaemons,
  useNothingHere,
  useOptionalRouter,
} from '@ferretry/app';
import { Button, cn, StaleMark, useLayoutMode } from '@ferretry/app/ui';
import { FerretsChanged } from '@ferretry/core-ferrets/contract';
import type { PluginClient, ScreenProps } from '@ferretry/kernel/manifest';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { QueueChanged, type QueuedMessage } from '@ferretry/core-mailbox/contract';
import { MessageSent, QuestionAnswered, QuestionAsked } from '../../contract/index.ts';
import { useConversationClient, useConversationDaemon } from '../client.ts';
import { ConversationOutbox } from '../composer/conversation-outbox.tsx';
import {
  clearForegroundPinScope,
  daemonConnection,
  daemonFerretKey,
  daemonFerretScope,
  setForegroundPinScope,
} from '../composer/seam.ts';
import { useSendOutbox } from '../composer/send-outbox-wiring.ts';
import { QueueActionsContext } from '../queue/queue-actions-context.tsx';
import { joinOutbox, joinQueue, queueActions } from '../queue/send-queue.ts';
import { documentDraftStore } from '../composer/drafts.ts';
import { giveWordsBack } from '../composer/instant-send.ts';
import { takenBackIds } from '../queue/taken-back.ts';
import { isNotSent, sendNotSentAgain, withoutSentAgain } from '../queue/not-sent.ts';
import { useSendView } from '../queue/use-send-view.ts';
import { pendingQuestionOf, type PendingQuestion } from '../questions/question-form.tsx';
import { conversationSearchOf, type ChatSearchPort } from '../search/chat-search.tsx';
import { browserChatCompanionEnvironment } from './browser-refresh-environment.ts';
import { chatCompanionApi, readQuestion } from './chat-reads.ts';
import { ChatTurnContext } from './chat-turn-context.ts';
import { useDeviceReplies } from './device-replies.ts';
import { useLiveFerretStream } from './live-ferret-stream.ts';
import { DRAFT_LINGER_MS, type HeldDraft } from './reply-draft.ts';
import { type ConversationDrawMemory, drawConversation, emptyDrawMemory } from './conversation-draw.ts';
import { readSendAnchors, writeSendAnchors } from './send-anchors.ts';
import { type ChatSession, unreadChatSession } from './chat-session.ts';
import { queueWatcher, sendCanceller, sendRetrier, sendSubmitter } from './chat-send-actions.ts';
import type { SendCancel, SendRetry, SendSubmit } from './ledger-message.tsx';
import { landedIdsShown, machineLandedIds, machineShownIds } from './waiting-fold.ts';
import { type LedgerSendRecord, ledgerFeed, markLedgerUnread, parseLedgerSendsResponse } from './send-ledger.ts';
import { itemBoxKey, useItemBox } from './item-box.ts';
import { type AskReply, SessionChatPage } from './session-chat-page.tsx';
import type { SendDismiss, SendExpand } from './settled-send-note.tsx';
import { startChatCompanions, type ChatCompanionControl } from './chat-companions.ts';
import { useConversationLog } from './use-conversation-log.ts';
import { FIRST_WORDS_MS, useFreshFerret } from './use-fresh-ferret.ts';
import { ConversationBodyContext } from './conversation-rest.tsx';
import type { TranscriptHistoryControl } from './transcript-history-row.tsx';

type ChatState = 'opening' | 'locked' | 'connected' | 'failed';

/**
 * Said by the two live regions that outlive every loading, error and content swap — so a reader hears the chat
 * open, and hears it fail, exactly once.
 */
const CHAT_STATE_MESSAGE: Readonly<Record<ChatState, string>> = {
  opening: 'Opening this ferret’s conversation…',
  locked: 'This machine is locked. Unlock it to open this ferret’s conversation.',
  connected: 'This ferret’s conversation is open.',
  failed: 'This ferret’s conversation could not be opened.',
};

export function ChatScreen({
  params,
  embedded = false,
  ask,
}: ScreenProps & { readonly embedded?: boolean; readonly ask?: AskReply | undefined }): ReactNode {
  const client = useConversationClient();
  const daemonId = useConversationDaemon();
  const ferretId = params['ferret'];
  if (ferretId === undefined || ferretId.trim() === '' || daemonId === undefined)
    return (
      <p className="fy-shell-line fy-shell-line--info" role="status">
        This link names no ferret on this machine.
      </p>
    );
  return (
    // Every composer below saves a send on this device first and hands it to the daemon second.
    <ConversationOutbox>
      {/* Keyed on the daemon and the ferret: another ferret is another chat, with nothing carried over. */}
      <ChatRoute
        client={client}
        daemonId={daemonId}
        embedded={embedded}
        ferretId={ferretId}
        key={`${daemonId}\u0000${ferretId}`}
        {...(ask === undefined ? {} : { ask })}
      />
    </ConversationOutbox>
  );
}

interface ChatRouteProps {
  readonly client: PluginClient;
  readonly daemonId: string;
  readonly ferretId: string;
  /** Drawn under an agenda item: the conversation alone (`SessionChatPageProps.embedded`). */
  readonly embedded: boolean;
  /** Drawn under an agenda item's ask: the composer is that item's reply box. */
  readonly ask?: AskReply;
}

function ChatRoute({ ask, client, daemonId, embedded, ferretId }: ChatRouteProps) {
  const router = useOptionalRouter();
  const navigate = router?.navigate;
  const { controls } = useDaemonControls(daemonId);
  // A phone gets the compact composer (its status line, its dock layout, its sheet) — the shell's own phone width.
  const compact = useLayoutMode() === 'drawer';
  const scope = useMemo(() => daemonFerretScope(daemonConnection(daemonId), ferretId), [daemonId, ferretId]);
  // Per ferret, not per history entry: coming back to a conversation by any route finds the reading position.
  const readingPosition = useChatScrollSlot(daemonFerretKey(scope));
  const [view, setView] = useState<ChatSession | null>(null);
  const ferretStatus = view?.state.status;
  const deviceSync = useDeviceSync(daemonId);
  /** The ferret's send ledger — where each message the reader (or a teammate) sent actually went. */
  const [sends, setSends] = useState<readonly LedgerSendRecord[]>([]);
  /** The ferret's durable queue — the first ticks of a message, before the ledger has it (`queue/send-queue.ts`). */
  const [queue, setQueue] = useState<readonly QueuedMessage[]>([]);
  // A new ferret has no log until its first message, and a quick answer is over before its status is ever read as another one.
  const news = useMemo(
    () => [ferretStatus, ...sends.map(row => row.sendId + row.fate), ...queue.map(row => row.id + row.state)].join(),
    [ferretStatus, sends, queue],
  );
  const log = useConversationLog(deviceSync, client, ferretId, news);
  useEffect(() => {
    if (ferretStatus !== 'stopped' && ferretStatus !== 'completed') return;
    if (log.missing) void log.control.replaceKept();
    else if (log.status === 'gone' && log.history === 'unavailable') void log.control.loadOlder();
  }, [ferretStatus, log.missing, log.status, log.history, log.control]);
  const entries = log.entries;
  const [error, setError] = useState<string | null>(null);
  const [noFerret, setNoFerret] = useState(false);
  const [deleted, setDeleted] = useState(false);
  useNothingHere(noFerret && view === null && !embedded);
  const refreshControl = useRef<ChatCompanionControl | null>(null);
  /** Bumped to read the question again (a wake-up, or a refresh after a failed read). */
  const [questionTick, setQuestionTick] = useState(0);
  /** Whether the last question read FAILED: the summary's status cannot say it changed, so a refresh retries it. */
  const questionFailed = useRef(false);
  const history = useMemo<TranscriptHistoryControl>(
    () => ({
      // Older messages of a deleted ferret can not be loaded: nothing is offered, and no failure is said that no try can cure.
      status: deleted && log.history !== 'start' ? 'unavailable' : log.history,
      loadOlder: press => void log.control.loadOlder(press),
    }),
    [deleted, log.history, log.control],
  );

  useEffect(() => {
    const ledger = ledgerFeed(setSends);
    const control = startChatCompanions({
      api: chatCompanionApi(client),
      ferretId,
      environment: browserChatCompanionEnvironment,
      // DISPLAY ONLY: the held tail, ledger and queue are drawn and nothing is sent for them. The held ledger's open
      // rows are marked unread from the moment the store saw them, so none claims the daemon's current word.
      onHeld: copy => {
        if (copy.sends !== undefined)
          setSends(
            markLedgerUnread(parseLedgerSendsResponse(copy.sends), {
              reason: 'this is the copy held on this device',
              lastReadAt: copy.savedAt,
              nowMs: Date.now(),
            }),
          );
        if (copy.queue !== undefined) setQueue(copy.queue);
      },
      // A grant refusal: the chat stops drawing the copy it held, and the ledger and queue rows drawn from it go too.
      onHeldDropped: drawn => {
        if (drawn.sends) setSends([]);
        if (drawn.queue) setQueue([]);
      },
      onSends: rows => ledger.onSends(parseLedgerSendsResponse(rows)),
      onSendsFailed: ledger.onSendsFailed,
      onQueue: setQueue,
      onSession: session => {
        setView(session);
        // Working and idle are one status here, so a failed question read is retried on the next read of the ferret.
        if (questionFailed.current) setQuestionTick(tick => tick + 1);
      },
      onError: setError,
      onNoSuchFerret: () => setNoFerret(true),
      onDeleted: () => setDeleted(true),
      // A lost carrier is said once by the connection model: the last good view stays, and this says nothing.
      // A device refusal (`4403`) is said out loud (not quiet); the shell wipes what this device held, the outbox stays.
      quiet: isCarrierOutage,
    });
    refreshControl.current = control;
    return () => {
      control.stop();
      if (refreshControl.current === control) refreshControl.current = null;
    };
  }, [client, ferretId]);

  /** The ferret's live stream: `live` frames feed the page, `transcript` frames nudge the refresh like any wake-up. */
  const [draft, setDraft] = useState<HeldDraft | null>(null);
  // An ended draft that nothing covered (an interrupted turn) leaves after its linger, counted in time the machine was heard:
  // the frame that passes it draws the page again.
  const heard = useRef(0);
  const endedAt = draft?.endedAt;
  const [lingered, setLingered] = useState<number | null>(null);
  const liveActivity = useLiveFerretStream(
    client,
    ferretId,
    () => refreshControl.current?.nudge(),
    setDraft,
    ms => {
      heard.current = ms;
      if (endedAt !== undefined && ms - endedAt >= DRAFT_LINGER_MS) setLingered(endedAt);
    },
  );

  /**
   * THE WAKE-UPS. A send landing, the queue moving, a question asked or answered, the ferret changing state: each
   * nudges the poll at once rather than waiting for its next tick. None is relied on — the reads are the truth.
   */
  useEffect(() => {
    const mine = (payload: { readonly ferret: string }): boolean => payload.ferret === ferretId;
    const nudge = (payload: { readonly ferret: string }): void => {
      if (mine(payload)) refreshControl.current?.nudge();
    };
    const asked = (payload: { readonly ferret: string }): void => {
      if (!mine(payload)) return;
      setQuestionTick(tick => tick + 1);
      refreshControl.current?.nudge();
    };
    const cancels = [
      client.subscribe(QueueChanged, nudge),
      client.subscribe(MessageSent, nudge),
      client.subscribe(QuestionAsked, asked),
      client.subscribe(QuestionAnswered, asked),
      client.subscribe(FerretsChanged, nudge),
    ];
    return () => {
      for (const cancel of cancels) cancel();
    };
  }, [client, ferretId]);

  /**
   * THE QUESTION, read from Conversation's own route — proved against the transcript — whenever the ferret's status
   * moves or a question wake-up arrives, and again on the next refresh of the ferret after a read that failed (the
   * summary's status does not move between working and idle, so it cannot be the only trigger). A failed read leaves the
   * last answer: the status alone still says a question is waiting, and the page says it cannot be answered safely
   * rather than inventing one.
   */
  const status = view?.state.status;
  const [question, setQuestion] = useState<PendingQuestion | null | undefined>(undefined);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the status and the tick are re-read triggers, by design.
  useEffect(() => {
    if (status === undefined) return;
    let current = true;
    readQuestion(client, ferretId)
      .then(asked => {
        questionFailed.current = false;
        if (current) setQuestion(asked === null ? null : pendingQuestionOf(asked));
      })
      .catch(() => {
        if (current) questionFailed.current = true;
      });
    return () => {
      current = false;
    };
  }, [client, ferretId, status, questionTick]);

  /** Search the whole conversation, and load the chat back to a match (`search/chat-search.tsx`). */
  const conversationSearch = useMemo<ChatSearchPort>(
    () => ({
      search: conversationSearchOf(client, ferretId),
      reach: async recordId => await log.control.reach({ recordId }),
    }),
    [client, ferretId, log.control],
  );

  /**
   * The transcript with the send ledger IN it: delivered sends chip the message they became, and every send not yet
   * in the conversation sits after it with a chip saying where it is.
   */
  const outbox = useSendOutbox();
  const noOutbox = useCallback(() => () => undefined, []);
  const outboxAll = useSyncOutbox(outbox, noOutbox);
  const outboxEntries = useMemo(
    () => outboxAll.filter(entry => entry.daemonId === daemonId && entry.ferretId === ferretId),
    [outboxAll, daemonId, ferretId],
  );
  const ferretStopped = status !== undefined && TERMINAL_STATUSES.has(status);
  const machineSends = useMemo(
    () => joinQueue(sends, queue, takenBackIds(), ferretStopped),
    [sends, queue, ferretStopped],
  );
  // What the machine's rows alone would show: this device's row stays, under the send id, until then.
  const machineShown = useMemo(() => machineShownIds(entries, machineSends, Date.now()), [entries, machineSends]);
  const machineLanded = useMemo(() => machineLandedIds(entries, machineSends, Date.now()), [entries, machineSends]);
  const boxSends = useMemo(
    () => withoutSentAgain(joinOutbox(machineSends, outboxEntries, machineShown)),
    [machineSends, outboxEntries, machineShown],
  );
  // An answer the owner gave on an agenda item stands here from the press, as the message it will be.
  const joinedSends = useDeviceReplies(daemonId, ferretId, boxSends, machineShown, machineLanded);
  useEffect(() => {
    const landed = landedIdsShown(machineLanded, outboxEntries);
    if (landed.length > 0) outbox?.confirm(landed);
  }, [machineLanded, outboxEntries, outbox]);
  const {
    view: sendViewState,
    tick: settledTick,
    dismiss: dismissSends,
    setExpanded: expandSend,
  } = useSendView(joinedSends, undefined, entries);
  /**
   * THE GROWING REPLY: the transcript's rows with the reply draft as the last assistant row while the transcript does not
   * cover it, and the message that covered it stamped with the draft's row id (`reply-draft.ts`). One call decides both, so the
   * draft is gone in the very render its message appears. What covered which draft is remembered per ferret, so the stamp
   * survives every re-read.
   */
  const drawMemory = useRef<{ readonly scope: string; readonly memory: ConversationDrawMemory } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: ticks only fold settled notes and expire ended drafts.
  const conversationRows = useMemo(() => {
    const scope = `${daemonId}:${ferretId}`;
    const known =
      drawMemory.current?.scope === scope ? drawMemory.current.memory : emptyDrawMemory(readSendAnchors(scope));
    const drawn = drawConversation(entries, joinedSends, draft, known, Date.now(), sendViewState, heard.current);
    drawMemory.current = { scope, memory: drawn.memory };
    return drawn;
  }, [entries, joinedSends, sendViewState, settledTick, draft, lingered, daemonId, ferretId]);
  useEffect(() => {
    writeSendAnchors(`${daemonId}:${ferretId}`, conversationRows.memory.anchors);
  }, [daemonId, ferretId, conversationRows.memory.anchors]);
  const drawnEntries = conversationRows.entries;
  /** A row's × — puts one undelivered send away on this device; the daemon's ledger is never told. */
  const dismissSend = useCallback<SendDismiss>(record => dismissSends([record.sendId]), [dismissSends]);
  const toggleSend = useCallback<SendExpand>((record, open) => expandSend(record.sendId, open), [expandSend]);
  /** Asks for fresh evidence at once. Stable, so what is built over it is not rebuilt for nothing. */
  const refreshSends = useCallback(() => void refreshControl.current?.refresh(true), []);
  /** A row's Retry, under the send's ORIGINAL id — see `sendRetrier`. */
  const retrySend = useMemo<SendRetry>(() => {
    const retry = sendRetrier(client, ferretId, refreshSends);
    return async (record, force) => {
      if (!isNotSent(record)) return await retry(record, force);
      return await sendNotSentAgain({ outbox, daemonId, ferretId }, record).finally(refreshSends);
    };
  }, [client, daemonId, ferretId, outbox, refreshSends]);
  /** A row's Cancel — takes the send back; the daemon says what that did on the agent's screen. */
  const cancelSend = useMemo<SendCancel>(
    () => sendCanceller(client, ferretId, refreshSends),
    [client, ferretId, refreshSends],
  );
  /** A row's Press Enter — for a message typed into the agent's composer and never submitted. */
  const submitSend = useMemo<SendSubmit>(
    () => sendSubmitter(client, ferretId, refreshSends),
    [client, ferretId, refreshSends],
  );
  // The pane a pinned composer talks to is this ferret while its chat is on screen. Under an agenda item it is the ITEM's own box:
  // words quoted there must never land in the chat the item covers.
  const itemId = ask?.id;
  /** Edit and Cancel for a message still in the queue; the bubble reaches them through a context, not props. */
  const queueActionsValue = useMemo(
    () => ({
      ...queueActions(client, ferretId, refreshSends, outbox ?? undefined, queueWatcher(refreshControl)),
      wordsBack: (words: string): void =>
        void giveWordsBack(documentDraftStore, itemId === undefined ? scope : { ...scope, item: itemId }, words),
    }),
    [client, ferretId, refreshSends, outbox, scope, itemId],
  );
  const lent = useItemBox(itemBoxKey(daemonId, ferretId));
  const chatBehind = itemId === undefined && !embedded && lent.item !== undefined;
  useEffect(() => {
    if (chatBehind) return undefined;
    const front = itemId === undefined ? scope : { ...scope, item: itemId };
    setForegroundPinScope(front);
    return () => clearForegroundPinScope(front);
  }, [scope, itemId, chatBehind]);

  const refresh = useCallback(() => {
    if (questionFailed.current) setQuestionTick(tick => tick + 1);
    refreshControl.current?.acted();
    void refreshControl.current?.refresh(true);
  }, []);

  const asked = [...sends.map(row => row.acceptedAt), ...queue.map(row => row.enqueuedAt)].sort().at(0);
  const young = useFreshFerret(view?.createdAt);
  const awaited = useFreshFerret(asked);
  const justAsked = useFreshFerret(asked, FIRST_WORDS_MS);
  // There is no log before a ferret has written anything, and then nothing is wrong: it is starting, the first message went out moments ago,
  // or nobody is known to have sent it one. A ferret another one started always got a message, so its missing log is said as what it is.
  const unwritten =
    log.available &&
    log.error === null &&
    log.status === 'gone' &&
    log.rows.length === 0 &&
    (ferretStatus === 'starting' || ferretStatus === 'running');
  const calm = ((): string | null => {
    if (!unwritten) return null;
    if (ferretStatus === 'starting' || young) return 'Starting. The first answer will stand here.';
    if (awaited && !justAsked) return 'The first answer will stand here.';
    const untold = asked === undefined && view?.helper !== true && view?.state.turnState !== 'working';
    // One short row on a phone, and the same one until there is more to say: nothing moves under a thumb.
    return justAsked || untold ? 'Nothing to read here yet.' : null;
  })();
  // Its reads wait for the unlock and never fail, so nothing else would say why nothing comes.
  const locked = useLockedDaemons().includes(daemonId) && view === null;
  const chatState: ChatState =
    view !== null || deleted ? 'connected' : locked ? 'locked' : error !== null ? 'failed' : 'opening';
  // A deleted ferret is over and nothing will bring more of it: the page says that in its own words, and no failure of the log beside it.
  const logError = deleted
    ? null
    : (log.error ??
      (!log.available
        ? 'Transcript: conversation sync is unavailable.'
        : log.status === 'gone' && calm === null
          ? 'Transcript: no replies can be read for this ferret right now. This chat keeps checking by itself; the Console tab shows its screen.'
          : null));
  const issue =
    error === null && logError === null ? null : `Conversation issue: ${[logError, error].filter(Boolean).join(' · ')}`;
  /**
   * DEGRADE, NEVER BLANK. A ferret whose read failed — refused, unreachable, or answered in a shape this build cannot
   * read — still gets its page from the id alone: the toolbar and side panels (theirs to read), the transcript (read on
   * its own route) and the composer, with the issue line naming what failed. Only the very first read is waited on.
   */
  const unread = useMemo(() => unreadChatSession(ferretId), [ferretId]);
  const drawn = view ?? (issue === null && !deleted && log.status === 'loading' ? null : unread);
  // What this chat last read of the ferret's turn, for the toolbar's turn word (`toolbar/turn-panel.tsx`): one reading,
  // the refresh's own, so the word follows every turn change the conversation does and never draws an older read.
  const drawnTurn = drawn?.state.turnState;
  const chatTurn = useMemo(() => ({ ferret: ferretId, turnState: drawnTurn }), [ferretId, drawnTurn]);

  return (
    <ConversationBodyContext.Provider value={log.bodies}>
      <div
        className={cn('min-h-0 w-full', ask === undefined && 'h-full')}
        data-daemon={daemonId}
        data-session={ferretId}
      >
        {/* These live regions outlive every loading/error/content swap. */}
        <p aria-live="polite" className="sr-only" data-session-state={chatState} role="status">
          {CHAT_STATE_MESSAGE[chatState]}
        </p>
        <p className="sr-only" data-session-error="" role="alert">
          {issue ?? ''}
        </p>
        {locked ? (
          <p className="fy-shell-line fy-shell-line--info" data-session-locked="">
            {CHAT_STATE_MESSAGE.locked}{' '}
            {deviceSync === undefined ? null : (
              <Button onClick={() => void deviceSync.unlock()} size="sm" type="button">
                Unlock
              </Button>
            )}
          </p>
        ) : null}
        {log.heldAt === undefined ? null : (
          <StaleMark
            className="px-3 py-1"
            missing="Newer messages are not here yet; connecting."
            now={Date.now()}
            refreshed={log.status === 'live'}
            savedAt={log.heldAt}
          />
        )}
        {drawn !== null ? (
          <QueueActionsContext.Provider value={queueActionsValue}>
            <ChatTurnContext.Provider value={chatTurn}>
              <SessionChatPage
                chatWidth={controls.chatWidth}
                compact={compact}
                client={client}
                conversationSearch={conversationSearch}
                daemonId={daemonId}
                embedded={embedded}
                {...(ask === undefined ? {} : { ask })}
                entries={drawnEntries}
                history={history}
                liveActivity={liveActivity}
                onCancel={cancelSend}
                onDismiss={dismissSend}
                onExpand={toggleSend}
                {...(navigate === undefined ? {} : { onNavigate: (to: string) => navigate(to) })}
                onRefresh={refresh}
                onRetry={retrySend}
                onSubmit={submitSend}
                {...(question === undefined ? {} : { question })}
                {...(readingPosition === undefined ? {} : { readingPosition })}
                // The log arrives on its own line, often before the first read of the ferret: until that read answers or fails, nothing failed.
                opening={view === null && error === null && !deleted}
                deleted={deleted}
                refreshError={issue}
                calm={calm}
                // The machine's sends as the chat draws them: the ledger JOINED with the queue, so a message only the queue holds (a dialog is open,
                // the ferret is busy) is handed to the slot by id too, and a panel that waits for a send to land (Voice's grey line) sees it.
                sends={machineSends}
                session={drawn}
              />
            </ChatTurnContext.Provider>
          </QueueActionsContext.Provider>
        ) : locked ? null : (
          <p className="fy-shell-line fy-shell-line--info" data-session-opening="">
            Opening…
          </p>
        )}
      </div>
    </ConversationBodyContext.Provider>
  );
}

/** The device outbox's entries, live; none without an outbox (a client the shell recorded no daemon for). */
function useSyncOutbox(
  outbox: ReturnType<typeof useSendOutbox>,
  none: (listener: () => void) => () => void,
): ReturnType<NonNullable<ReturnType<typeof useSendOutbox>>['shown']> {
  return useSyncExternalStore(outbox?.subscribe ?? none, outbox?.shown ?? emptyOutbox, outbox?.shown ?? emptyOutbox);
}

const NO_ENTRIES: readonly never[] = [];
const emptyOutbox = () => NO_ENTRIES;
