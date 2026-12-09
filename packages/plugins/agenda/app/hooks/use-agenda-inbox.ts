/**
 * THE AGENDA INBOX, wired: the machine's ferrets with their agenda summaries (`lib/ferret-store.ts`), the
 * boards of exactly the conversations it names, and the answers held for their undo window.
 *
 * Built over the half's one runtime (`lib/agenda-runtime.ts`) by every view that draws it, and handed down through
 * `AgendaInboxContext`, so the Agenda page, the ask page and a ferret's panel count and deal the same tasks.
 *
 * A BOARD IS READ WHEN ITS SUMMARY MOVES, and only then. The daemon rewrites `state.agenda` on every
 * board change and the fleet feed re-reads the list, so a changed summary is the signal; an unchanged
 * one reads nothing. A conversation that stops being unread is not read again. A read that settles without
 * the board is the exception: it is asked again on a backoff (`inbox-board-reads.ts`), and until one lands
 * the board is said to be unavailable on its machine — never "Updating", which is only a first read in flight.
 */

import {
  type AgendaId,
  type AgendaItem,
  type AgendaListRecord,
  isMachineAgendaId,
  MACHINE_AGENDA_ID,
} from '@ferretry/core-asks/contract';
import type { SessionView } from '../shell.ts';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { DaemonAgendaClient } from '../lib/agenda-client.ts';
import { useAgendaOutboxStanding } from '../features/outbox/use-agenda-outbox.ts';
import {
  type BoardItems,
  agendaSummaryKey,
  browserDeferredTimers,
  DeferredAgendaActions,
  type DeferredAgendaState,
  type DeferredTimers,
  type InboxAction,
  type InboxCard,
  type InboxResolved,
  type InboxUnavailable,
  inboxCardKey,
  inboxParked,
  inboxResolved,
  inboxUnavailable,
  sessionsToReadForResolved,
  type UnreadSession,
  UNSNOOZE_ACTION,
  withFerretTasks,
  withFerretSessions,
} from '../lib/agenda-inbox.ts';
import {
  type BoardItemRead,
  RepliedAgenda,
  type RepliedPorts,
  type RepliedState,
  withRepliedParked,
} from '../lib/agenda-replied.ts';
import { type AnswerReceipts, answerReceipts } from '../lib/answer-receipts.ts';
import { watchAnswerPage } from '../lib/answer-page-lifecycle.ts';
import { type AgendaSender, sendAgendaAction } from '../lib/agenda-send.ts';
import { answeredSuggestions } from '../lib/answered-suggestions.ts';
import { ruleClientOf } from '../lib/rule-client.ts';
import { useAnsweredSuggestionSweep } from './use-answered-suggestion-sweep.ts';
import type { DaemonConnection, DaemonId } from '../shell.ts';
import { withMachineAgendas } from '../lib/machine-agenda.ts';
import { boardWants, deriveInbox } from '../lib/inbox-count.ts';
import { inboxLocal } from '../lib/inbox-local.ts';
import { daemonSessionKey, daemonSessionScope } from '../shell.ts';
import type { DaemonFleetStore } from '../lib/ferret-store.ts';
import type { AgendaRuntime } from '../lib/agenda-runtime.ts';
import { type AgendaFleet, mergedFleet } from '../lib/agenda-fleet.ts';
import { daemonConnection, daemonId as toDaemonId } from '../lib/machine.ts';
import { type DaemonReach, useEveryDaemon } from '@ferretry/app';
import type { AgendaLaneEditor as LaneEditor } from '../../contract/app-hooks.ts';
import { type BoardReadFailure, InboxBoardReads, retryDelay } from '../lib/inbox-board-reads.ts';
import { boardWithRollup, useSaverMode } from '../lib/saver-mode.ts';
import { type HeldMachineRows, heldMachines } from '../features/held-inbox/held-rows.ts';

/** Board's lane editor for the machine a task is on: the inbox is every machine's, and each has its own Board. */
export type InboxLaneEditor = (daemonId: DaemonId, ...ask: Parameters<LaneEditor>) => ReturnType<LaneEditor>;

/** One paired machine, as the inbox reads it: its pairing, its name, its last session list. */
export interface AgendaInboxMachine {
  readonly connection: DaemonConnection;
  readonly name: string;
  readonly sessions: readonly SessionView[] | null;
  /** The ferret list could not be read (and never has been): what `sessions` holds is not the whole machine. */
  readonly listFailed?: boolean;
}

export interface AgendaInbox {
  /** Conversations with something waiting on the owner, newest first. */
  readonly unread: readonly UnreadSession[];
  /** The Inbox count (`inboxCount`): the one number every Inbox badge and the Inbox page's heading show. */
  readonly total: number;
  /** The deck: every read open item, newest first, minus the answers still undoable or in flight. */
  readonly cards: readonly InboxCard[];
  /** Items on the ferret's turn: not in the deck and not in `total` — the "With ferrets" section. */
  readonly withFerret: readonly InboxCard[];
  /** True while an unread conversation's board is on its first read: what "Updating" says. */
  readonly reading: boolean;
  /** Machines with an unread conversation whose board could not be read: counted in `total`, said on the page. */
  readonly unavailable: readonly InboxUnavailable[];
  /**
   * A machine's list of what needs the owner has not answered yet (its roll-up or its ferrets are still being read): the
   * Inbox is loading, and never says "Nothing needs you" while this holds. Absent: nothing is pending.
   */
  readonly pending?: boolean;
  /** Machines whose list could not be read at all (their last roll-up read failed): "can't reach <machine>", never "nothing". */
  readonly unreachable?: readonly UnreachableMachine[];
  /**
   * Snoozed and replied items, newest parked first: of EVERY conversation on a machine once its roll-up is read, until
   * then of the conversations whose board is held.
   */
  readonly parked: readonly InboxCard[];
  /** True once every machine has been read to the end, so `parked` is all of it and not the recent conversations'. */
  readonly parkedWhole: boolean;
  /** Resolved items of every conversation whose board is held, newest first: the Resolved filter's list. */
  readonly resolved: readonly InboxResolved[];
  /** True while `loadResolved` is reading boards. */
  readonly resolvedReading: boolean;
  /** Reads every machine's roll-up and the recent conversations' boards that are not held yet, once per call that finds any. */
  readonly loadResolved: () => void;
  readonly deferred: DeferredAgendaActions;
  readonly deferredState: DeferredAgendaState;
  /**
   * Replies the owner just sent from an Inbox card: the item is already out of `tasks` and in `parked` while the boards
   * catch up, and Undo takes the reply back (`lib/agenda-replied.ts`).
   */
  readonly replied: RepliedAgenda;
  readonly repliedState: RepliedState;
  readonly connectionFor: (daemonId: DaemonId) => DaemonConnection | undefined;
  /**
   * A task's How to test, from the board this device already reads (any lane the task is in a verify lane for the
   * owner's try, snoozed or not): what a task ask inside an agenda item shows. `null` when the board holds no steps.
   */
  readonly howToTestFor?: (daemonId: DaemonId, cardId: string) => string | null;
  /** The agenda client: what an open task's merge is sent through. Absent: no merge from the Inbox. */
  readonly agendaClient?: DaemonAgendaClient;
  /** The items one conversation's board holds (or its roll-up): what a merge can join. */
  readonly boardOf?: (daemonId: DaemonId, sessionId: string) => readonly AgendaItem[];
  /** The resolved records one conversation's board holds: where the title of an agenda merged away is read. */
  readonly recordsOf?: (daemonId: DaemonId, sessionId: string) => readonly AgendaListRecord[];
  /** Where Edit on a lane-proposal task goes: its machine's Board lane editor (`agenda.lane-proposal`). Absent: Edit only answers. */
  readonly laneEditor?: InboxLaneEditor;
  /** Every machine's ferrets have been read and no board is on its first read: a task not listed now is not open. */
  readonly settled?: boolean;
  /** Paired machines this device has not unlocked: their items are not read, and each says so with an Unlock. */
  readonly locked?: readonly LockedInboxMachine[];
  /**
   * The open items this device holds of a machine the Inbox has no live read of yet (the page just opened, or the machine
   * cannot be reached), drawn at once and read only, under "As of …" when old; the machine's own rows replace them.
   */
  readonly held?: readonly HeldMachineRows[];
  /** In the high performance mode: reads the board of the ferret a card is on, once, when the card is opened. */
  readonly loadBoard?: (card: InboxCard) => void;
}

/** A machine the Inbox could not read a list from: what it counts there is unknown, not zero. */
interface UnreachableMachine {
  readonly daemonId: DaemonId;
  readonly machineName: string;
}

/** Where one read stands: it landed, it has not answered yet, or its last try failed. */
type ReadStanding = 'ok' | 'pending' | 'failed';

/**
 * Where each machine stands, over EVERY read "Nothing needs you" depends on: the roll-up of its ferrets' boards, the
 * ferret list that names them, and the machine's own agenda (which the roll-up leaves out). A machine is read to the end
 * only when all three landed (`ok`); one that has not answered is `pending`; one whose read failed is `unreachable`, and
 * stays so through its quiet retries until every read lands.
 */
const inboxReach = (
  machines: readonly AgendaInboxMachine[],
  rollup: { readonly complete: ReadonlySet<DaemonId>; readonly failed: ReadonlySet<DaemonId> },
  machineAgenda: (daemonId: DaemonId) => ReadStanding,
): { readonly pending: boolean; readonly unreachable: readonly UnreachableMachine[] } => {
  const unreachable: UnreachableMachine[] = [];
  let pending = false;
  for (const machine of machines) {
    const id = machine.connection.daemonId;
    const own = machineAgenda(id);
    if (rollup.failed.has(id) || machine.listFailed === true || own === 'failed')
      unreachable.push({ daemonId: id, machineName: machine.name });
    else if (!rollup.complete.has(id) || machine.sessions === null || own === 'pending') pending = true;
  }
  return { pending, unreachable };
};

/** A paired machine whose items this device cannot read until it unlocks it. */
interface LockedInboxMachine {
  readonly daemonId: DaemonId;
  readonly name: string;
  readonly unlock: () => void;
}

const NO_LOCKED: readonly LockedInboxMachine[] = [];
const NO_LOCKED_ROWS: readonly DaemonReach[] = [];

/**
 * What this device holds of the machines it has not unlocked, drawn READ-ONLY (owner ruling: a locked machine hides
 * nothing the device already holds; what is risky is acting, and every act still needs the passkey). It looks at the
 * device's own store and asks the machine nothing: a read would only wait for the unlock. Unlocking makes the machine an
 * ordinary one, and its live read replaces these rows.
 */
const useLockedHeld = (agenda: DaemonAgendaClient, locked: readonly DaemonReach[]): readonly HeldMachineRows[] => {
  const rollup = useSyncExternalStore(agenda.rollup.subscribe, agenda.rollup.getSnapshot, agenda.rollup.getSnapshot);
  useEffect(() => {
    for (const row of locked) agenda.rollup.peek(daemonConnection({ daemonId: toDaemonId(row.daemon) }), row.client);
  }, [agenda, locked]);
  return useMemo(
    () =>
      locked.length === 0
        ? []
        : heldMachines(
            locked.map(row => ({ daemonId: toDaemonId(row.daemon), name: row.machine })),
            rollup,
            new Set(),
          ),
    [locked, rollup],
  );
};

/** One paired machine to count Attention on: its pairing and the name the reader knows it by. */
export interface InboxMachinePairing {
  readonly connection: DaemonConnection;
  readonly name: string;
}

/**
 * Every paired machine with its last session list, from the fleet cache — identity-stable while no
 * machine's list or pairing moved, so the inbox above it recomputes only when something did.
 */
export const useInboxMachines = (
  fleet: DaemonFleetStore,
  machines: readonly InboxMachinePairing[],
): readonly AgendaInboxMachine[] => {
  const snapshot = useSyncExternalStore(
    useCallback(listener => fleet.subscribe(listener), [fleet]),
    useCallback(() => fleet.getSnapshot(), [fleet]),
  );
  return useMemo(
    () =>
      machines.map(machine => ({
        connection: machine.connection,
        name: machine.name,
        sessions: snapshot.daemons.get(machine.connection.daemonId)?.sessions ?? null,
        ...(snapshot.daemons.get(machine.connection.daemonId)?.listFailed === true ? { listFailed: true } : {}),
      })),
    [machines, snapshot],
  );
};

/** Sends one inbox answer through the ONE agenda client, to the machine the task came from. */
const runInboxAction = (
  client: AgendaSender,
  connection: DaemonConnection,
  card: InboxCard,
  action: InboxAction,
): Promise<void> =>
  sendAgendaAction(client, connection, daemonSessionScope(connection, card.view.config.id), card.item.id, action);

/**
 * The previous value while `key` holds still. The fleet is re-read every few seconds and every read is
 * a new array of new views; the inbox's consumers (every badge, the sidebar entry, the decks) must not
 * re-render for a read that changed nothing about the Inbox.
 */
const useStable = <T>(value: T, key: string): T => {
  const held = useRef<{ readonly key: string; readonly value: T } | null>(null);
  if (held.current === null || held.current.key !== key) held.current = { key, value };
  return held.current.value;
};

/** What a task or row of the inbox draws from a session: its identity, names and open summary. */
const unreadKey = (entries: readonly UnreadSession[]): string =>
  entries
    .map(entry =>
      [
        entry.daemonId,
        entry.machineName,
        entry.view.config.id,
        entry.view.config.teammate ?? '',
        entry.view.config.label ?? '',
        entry.view.config.name ?? '',
        agendaSummaryKey(entry.attention),
      ].join('\u0000'),
    )
    .join('\u0001');

const cardsKey = (cards: readonly InboxCard[]): string =>
  cards.map(card => `${card.key}\u0000${JSON.stringify(card.item)}`).join('\u0001');

const NO_RECORDS: readonly AgendaListRecord[] = [];

export function useAgendaInboxModel(
  client: DaemonAgendaClient,
  machines: readonly AgendaInboxMachine[],
  timers?: DeferredTimers,
  withdraw?: RepliedPorts['withdraw'],
  receipts: AnswerReceipts = answerReceipts,
): AgendaInbox {
  const latest = useRef(machines);
  latest.current = machines;
  // The machines on screen, as a key: a roll-up is read again when the set changes.
  const machineKey = machines.map(({ connection }) => connection.daemonId).join(',');
  const rollup = useSyncExternalStore(client.rollup.subscribe, client.rollup.getSnapshot, client.rollup.getSnapshot);
  const connectionFor = useMemo(
    () =>
      (daemonId: DaemonId): DaemonConnection | undefined =>
        latest.current.find(machine => machine.connection.daemonId === daemonId)?.connection,
    [],
  );
  const deferred = useMemo(
    () =>
      new DeferredAgendaActions(
        async (card, action) => {
          const connection = connectionFor(card.daemonId);
          if (connection === undefined) throw new Error('That machine is no longer paired with this browser.');
          await runInboxAction(client, connection, card, action);
        },
        timers,
        undefined,
        receipts,
      ),
    [client, connectionFor, timers, receipts],
  );
  // An answer the reader gave is sent, not dropped, when the page goes away. A phone does not always fire
  // `pagehide` when the reader swipes to another app — it hides the page and may kill it later — so the page
  // going hidden flushes too: otherwise an answer still inside its undo window dies with the process.
  useEffect(() => watchAnswerPage(deferred), [deferred]);
  const deferredState = useSyncExternalStore(deferred.subscribe, deferred.getSnapshot, deferred.getSnapshot);
  const withdrawRef = useRef(withdraw);
  withdrawRef.current = withdraw;
  const replied = useMemo(
    () =>
      new RepliedAgenda(
        {
          withdraw: async (card, sendId) => {
            const take = withdrawRef.current;
            if (take === undefined) throw new Error('This browser cannot take a message back from that machine.');
            return await take(card, sendId);
          },
          unsnooze: async card => {
            const connection = connectionFor(card.daemonId);
            if (connection === undefined) throw new Error('That machine is no longer paired with this browser.');
            await runInboxAction(client, connection, card, UNSNOOZE_ACTION);
          },
        },
        timers,
      ),
    [client, connectionFor, timers],
  );
  const repliedState = useSyncExternalStore(replied.subscribe, replied.getSnapshot, replied.getSnapshot);

  const subscribeBoards = useCallback((listener: () => void) => client.store.subscribe(listener), [client]);
  const readBoards = useCallback(() => client.store.getSnapshot(), [client]);
  const boards = useSyncExternalStore(subscribeBoards, readBoards, readBoards);
  // The machine's own agenda is read like a conversation's board and listed first among the machine's conversations.
  useEffect(() => {
    for (const { connection } of machines) {
      client.hydrate(connection, daemonSessionScope(connection, MACHINE_AGENDA_ID)).catch(() => undefined);
    }
  }, [client, machines]);
  // THE HIGH PERFORMANCE MODE (D5b): text first. A ferret's board is read when an item is opened, not for the list: until
  // then its items come from the roll-up, which every machine's Inbox reads anyway (`lib/saver-mode.ts`).
  const saver = useSaverMode();
  const boardFor = useMemo(
    () =>
      boardWithRollup(
        (daemonId, sessionId) => boards.snapshots.get(daemonSessionKey({ daemonId, sessionId })),
        rollup,
        saver,
      ),
    [boards, saver, rollup],
  );
  const withMachine = useMemo(() => withMachineAgendas(machines, boardFor), [machines, boardFor]);

  // THE INBOX, derived once (`lib/inbox-count.ts`): the Agenda nav count derives it the same way, from the same rules.
  const answered = useSyncExternalStore(
    answeredSuggestions.subscribe,
    answeredSuggestions.getSnapshot,
    answeredSuggestions.getSnapshot,
  );
  // An answer the outbox still holds (queued, or restored after a reload) is out of the deck like one inside its undo window:
  // the card would otherwise be answerable again under a NEW request id. Orphaned failures says it is queued.
  const outboxStanding = useAgendaOutboxStanding(client.outbox);
  const hidden = useMemo(
    () =>
      new Set([
        ...deferredState.pending.map(entry => entry.key),
        ...deferredState.sending.map(entry => entry.key),
        ...outboxStanding.flatMap(entry =>
          entry.itemId === undefined
            ? []
            : [inboxCardKey(entry.daemonId as DaemonId, entry.ferretId, entry.itemId as AgendaId)],
        ),
      ]),
    [deferredState, outboxStanding],
  );
  const derived = useMemo(
    () =>
      deriveInbox(machines, boardFor, {
        hidden,
        answered,
        replied: repliedState,
      }),
    [machines, boardFor, hidden, answered, repliedState],
  );
  const unread = useStable(derived.unread, unreadKey(derived.unread));
  // What this Inbox has done locally is published, so the nav count (built where no page is) counts the same deck.
  const localOwner = useRef({}).current;
  useEffect(() => {
    inboxLocal.publish(localOwner, { hidden, replied: repliedState });
  }, [localOwner, hidden, repliedState]);
  useEffect(() => () => inboxLocal.publish(localOwner, null), [localOwner]);
  const freshWithFerret = useMemo(
    () =>
      withFerretSessions(
        withMachine.map(machine => ({
          daemonId: machine.connection.daemonId,
          name: machine.name,
          sessions: machine.sessions,
        })),
      ),
    [withMachine],
  );
  const withFerretEntries = useStable(freshWithFerret, unreadKey(freshWithFerret));

  // Read each conversation's board — one that needs the owner, or one with an item on the ferret's turn — when its
  // summary moved since the last read, and again on a backoff while a read settles without it.
  const boardReads = useMemo(() => new InboxBoardReads(timers ?? browserDeferredTimers), [timers]);
  useEffect(() => () => boardReads.dispose(), [boardReads]);
  useEffect(() => {
    // In the mode only the machine's own ledger is read for the list: a ferret's board waits for a tap.
    const listed = [...unread, ...withFerretEntries].filter(entry => !saver || isMachineAgendaId(entry.view.config.id));
    boardReads.sync(boardWants(listed, connectionFor, client));
  }, [boardReads, client, connectionFor, unread, withFerretEntries, saver]);
  const failedBoards = useSyncExternalStore(boardReads.subscribe, boardReads.getSnapshot, boardReads.getSnapshot);

  // A ferret's rule suggestion the owner already answered stays open on the ferret's agenda until it expires (C2): it
  // leaves the owner's Inbox through the owner's own "answered" set, never by closing the task. A reply just sent leaves
  // the deck at once, and an Undo's task is back at once, before any board says so.
  const boardTasks = derived.boardCards;
  const cards = useStable(derived.cards, cardsKey(derived.cards));
  // The overlay goes the moment the boards agree with it: parked or gone (or asked again), or listed open once Undo landed.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `repliedState` is the trigger -- a new entry (or Undo settling) must be checked against the boards at once
  useEffect(() => {
    const listed = new Set(boardTasks.map(card => card.key));
    replied.reconcile((card): BoardItemRead => {
      const board = boardFor(card.daemonId, card.view.config.id);
      return board === undefined ? undefined : (board.items.find(item => item.id === card.item.id) ?? null);
    }, listed);
  }, [replied, repliedState, boardFor, boardTasks]);
  // The conversations whose items the agenda lists, with the machine each belongs to.
  const sources = useMemo(
    () =>
      withMachine.map(machine => ({
        daemonId: machine.connection.daemonId,
        name: machine.name,
        sessions: machine.sessions,
      })),
    [withMachine],
  );
  // A conversation's items: its board when this device holds one (it is the newer), else the machine's roll-up.
  const itemsOf = useCallback(
    (daemonId: DaemonId, sessionId: string): BoardItems | undefined =>
      boards.snapshots.get(daemonSessionKey({ daemonId, sessionId })) ?? {
        items: rollup.boards.get(daemonId)?.get(sessionId) ?? [],
      },
    [boards, rollup],
  );
  const boardOf = useCallback(
    (daemonId: DaemonId, sessionId: string): readonly AgendaItem[] => itemsOf(daemonId, sessionId)?.items ?? [],
    [itemsOf],
  );
  const recordsOf = useCallback(
    (daemonId: DaemonId, sessionId: string): readonly AgendaListRecord[] =>
      boards.snapshots.get(daemonSessionKey({ daemonId, sessionId }))?.resolved ?? NO_RECORDS,
    [boards],
  );
  const freshWithFerretTasks = useMemo(
    () => withFerretTasks(withFerretEntries, boardFor),
    [withFerretEntries, boardFor],
  );
  const withFerret = useStable(freshWithFerretTasks, cardsKey(freshWithFerretTasks));
  const boardKey = (entry: UnreadSession): string =>
    daemonSessionKey({ daemonId: entry.daemonId, sessionId: entry.view.config.id });
  const held = (entry: UnreadSession): boolean => boardFor(entry.daemonId, entry.view.config.id) !== undefined;
  const failed = (entry: UnreadSession): BoardReadFailure | undefined =>
    held(entry) ? undefined : failedBoards.get(boardKey(entry));
  // In the mode a ferret's items wait on the roll-up; a roll-up that failed is the machine's "Can't reach" line, not "Updating".
  const reading = unread.some(
    entry => !held(entry) && failed(entry) === undefined && !(saver && rollup.failed.has(entry.daemonId)),
  );
  const total = derived.total;
  const freshUnavailable = inboxUnavailable(unread, failed);
  const unavailable = useStable(
    freshUnavailable,
    freshUnavailable
      .map(entry => `${entry.daemonId}\u0000${entry.machineName}\u0000${entry.items}\u0000${entry.why ?? ''}`)
      .join('\u0001'),
  );
  const resolved = useMemo(
    () =>
      inboxResolved(sources, (daemonId, sessionId) => boards.snapshots.get(daemonSessionKey({ daemonId, sessionId }))),
    [sources, boards],
  );
  const freshParked = useMemo(
    () => withRepliedParked(inboxParked(sources, itemsOf, hidden), repliedState),
    [sources, itemsOf, hidden, repliedState],
  );
  const parked = useStable(freshParked, cardsKey(freshParked));
  // Every machine's roll-up of its conversations' items is read to the end on mount and whenever the owner opens
  // a filter beyond Open.
  const readRollups = useCallback(
    (): readonly Promise<void>[] => latest.current.map(({ connection }) => client.rollup.read(connection)),
    [client],
  );
  useEffect(() => {
    void machineKey;
    void readRollups();
  }, [machineKey, readRollups]);
  // Whether "Nothing needs you" may be said at all: only once every machine's list was read (A1).
  const machineAgendaStanding = useCallback(
    (daemonId: DaemonId): ReadStanding => {
      const key = daemonSessionKey({ daemonId, sessionId: MACHINE_AGENDA_ID });
      // The last re-read failing wins over an older snapshot: its rows stay shown, but "Nothing needs you" is not said.
      if (boards.statuses.get(key) === 'error') return 'failed';
      return boards.snapshots.has(key) ? 'ok' : 'pending';
    },
    [boards],
  );
  const reach = useMemo(
    () => inboxReach(machines, rollup, machineAgendaStanding),
    [machines, rollup, machineAgendaStanding],
  );
  const unreachable = useStable(
    reach.unreachable,
    reach.unreachable.map(entry => `${entry.daemonId}\u0000${entry.machineName}`).join('\u0001'),
  );
  // A list that could not be read is asked again, a little later each time (the first retry waits as a board's does).
  const unreachableKey = unreachable.map(entry => entry.daemonId).join(',');
  useEffect(() => {
    if (unreachableKey === '') return undefined;
    const clock = timers ?? browserDeferredTimers;
    let failures = 1;
    let handle: unknown;
    const retry = (): void => {
      const again = latest.current.map(({ connection }) =>
        client.revalidate(connection, daemonSessionScope(connection, MACHINE_AGENDA_ID)).catch(() => undefined),
      );
      void Promise.all([...readRollups(), ...again]).then(() => {
        failures += 1;
        handle = clock.setTimeout(retry, retryDelay(failures));
      });
    };
    handle = clock.setTimeout(retry, retryDelay(failures));
    return () => clock.clearTimeout(handle);
  }, [unreachableKey, readRollups, timers, client]);
  const parkedWhole = useMemo(
    () => machines.length > 0 && machines.every(({ connection }) => rollup.complete.has(connection.daemonId)),
    [machines, rollup],
  );
  // A task that says "Merged in from !A5" names it from the resolved records of its conversation, which only a held
  // board carries (a roll-up has the open items alone): read that one board, once, instead of showing the bare id.
  const mergedRead = useRef(new Set<string>());
  useEffect(() => {
    // In the mode that board waits for a tap; the bare id stands until then.
    if (saver) return;
    for (const card of [...cards, ...parked, ...withFerret]) {
      if (card.item.mergedFrom === undefined) continue;
      const key = daemonSessionKey({ daemonId: card.daemonId, sessionId: card.view.config.id });
      const connection = connectionFor(card.daemonId);
      if (connection === undefined || boards.snapshots.has(key) || mergedRead.current.has(key)) continue;
      mergedRead.current.add(key);
      client.revalidate(connection, daemonSessionScope(connection, card.view.config.id)).catch(() => {
        mergedRead.current.delete(key);
      });
    }
  }, [cards, parked, withFerret, boards, client, connectionFor, saver]);
  // The board of a card the reader opened, in the mode: its history, versions and conversation load now, once.
  const tapped = useRef(new Set<string>());
  const loadBoard = useCallback(
    (card: InboxCard): void => {
      if (!saver) return;
      const key = daemonSessionKey({ daemonId: card.daemonId, sessionId: card.view.config.id });
      const connection = connectionFor(card.daemonId);
      // A board already held (read in the normal mode) is still read once on the tap and marked opened: only an opened
      // board is kept fresh in the mode, and the held copy may be older than the roll-up.
      if (connection === undefined || tapped.current.has(key)) return;
      tapped.current.add(key);
      client.openBoard(connection, daemonSessionScope(connection, card.view.config.id)).catch(() => {
        tapped.current.delete(key);
      });
    },
    [saver, client, connectionFor],
  );
  // The open items this device holds of a machine it has no live read of yet (`features/held-inbox`).
  const copyMachines = useMemo(
    () => machines.map(machine => ({ daemonId: machine.connection.daemonId, name: machine.name })),
    [machines],
  );
  // A machine with a live row on screen (read from a board) never shows its copy beside it, whatever its roll-up says.
  const liveKey = [...new Set([...cards, ...withFerret, ...parked].map(card => card.daemonId))].sort().join(',');
  const liveRows = useMemo(
    () => new Set<DaemonId>(liveKey === '' ? [] : (liveKey.split(',') as DaemonId[])),
    [liveKey],
  );
  const heldRowsDrawn = useMemo(() => heldMachines(copyMachines, rollup, liveRows), [copyMachines, rollup, liveRows]);
  const [resolvedReading, setResolvedReading] = useState(false);
  const resolvedBusy = useRef(false);
  const loadResolved = useCallback((): void => {
    if (resolvedBusy.current) return;
    // In the mode only the roll-ups are read: a ferret's board waits for the tap that opens one of its tasks.
    const wanted = saver
      ? []
      : sessionsToReadForResolved(sources, (daemonId, sessionId) =>
          boards.snapshots.has(daemonSessionKey({ daemonId, sessionId })),
        );
    const reads = [
      ...readRollups(),
      ...wanted.flatMap(({ daemonId, sessionId }) => {
        const connection = connectionFor(daemonId);
        return connection === undefined
          ? []
          : [client.revalidate(connection, daemonSessionScope(connection, sessionId)).catch(() => undefined)];
      }),
    ];
    if (reads.length === 0) return;
    resolvedBusy.current = true;
    setResolvedReading(true);
    void Promise.all(reads).finally(() => {
      resolvedBusy.current = false;
      setResolvedReading(false);
    });
  }, [client, connectionFor, sources, boards, readRollups, saver]);

  return useMemo(
    () => ({
      unread,
      total,
      cards,
      withFerret,
      reading,
      unavailable,
      pending: reach.pending,
      unreachable,
      parked,
      parkedWhole,
      resolved,
      resolvedReading,
      loadResolved,
      deferred,
      deferredState,
      replied,
      repliedState,
      connectionFor,
      agendaClient: client,
      boardOf,
      recordsOf,
      loadBoard,
      ...(heldRowsDrawn.length === 0 ? {} : { held: heldRowsDrawn }),
    }),
    [
      unread,
      total,
      unavailable,
      reach.pending,
      unreachable,
      cards,
      withFerret,
      reading,
      parked,
      parkedWhole,
      resolved,
      resolvedReading,
      loadResolved,
      deferred,
      deferredState,
      replied,
      repliedState,
      connectionFor,
      client,
      boardOf,
      recordsOf,
      loadBoard,
      heldRowsDrawn,
    ],
  );
}

/**
 * The inbox of the half's one machine, over its runtime: its ferrets (read as soon as something draws them) and the
 * model above. `laneEditor` is each machine's Board lane editor, from its `agenda.lane-proposal` hook.
 */
/**
 * The Inbox a view of this half draws. With the device's `fleet` and a shell that lists the machines
 * (`useEveryDaemon`), it is EVERY machine's: each unlocked machine's ferrets through its own runtime, counted and dealt
 * through the fleet's one agenda client, and a locked machine as a line that says so with an Unlock (it is not read).
 * Without them (a harness, a shell that lists none) it is this half's one machine.
 */
export const useRuntimeInbox = (
  runtime: AgendaRuntime,
  laneEditor?: InboxLaneEditor,
  fleet?: AgendaFleet,
): AgendaInbox => {
  const rows = useEveryDaemon();
  const reach = useMemo(() => {
    if (fleet === undefined || rows.length === 0)
      return {
        runtimes: [runtime],
        pairings: [{ connection: runtime.connection, name: runtime.name }],
        locked: NO_LOCKED,
        lockedRows: NO_LOCKED_ROWS,
        agenda: runtime.agenda,
      };
    const open = rows.filter(row => !row.locked);
    const runtimes = open.map(row => fleet.runtimeOf(row.client));
    return {
      runtimes,
      pairings: runtimes.map((each, i) => ({ connection: each.connection, name: open[i]?.machine ?? each.name })),
      locked: rows
        .filter(row => row.locked)
        .map(row => ({ daemonId: toDaemonId(row.daemon), name: row.machine, unlock: () => void row.unlock() })),
      lockedRows: rows.filter(row => row.locked),
      agenda: fleet.agenda,
    };
  }, [fleet, rows, runtime]);
  const store = useMemo(
    () =>
      reach.runtimes.length === 1 && reach.runtimes[0] !== undefined
        ? reach.runtimes[0].ferrets
        : mergedFleet(reach.runtimes.map(each => each.ferrets)),
    [reach],
  );
  const machines = useInboxMachines(store, reach.pairings);
  const inbox = useAgendaInboxModel(reach.agenda, machines);
  const lockedHeld = useLockedHeld(reach.agenda, reach.lockedRows);
  // A rule suggestion the owner answered elsewhere leaves the Inbox: each machine's owner list is read through that
  // machine's own client (Accounts' `GET /v1/sign-in-rules/suggestions`); a machine that cannot answer hides nothing.
  const ruleClientFor = useCallback(
    async (connection: DaemonConnection) => {
      const runtime = reach.runtimes.find(each => each.connection.daemonId === connection.daemonId);
      if (runtime === undefined) throw new Error('That machine is no longer paired with this browser.');
      return ruleClientOf(runtime.client);
    },
    [reach],
  );
  useAnsweredSuggestionSweep(inbox.cards, inbox.connectionFor, ruleClientFor);
  // The machine this page is drawn for, when it is locked, is not in the Inbox (it is not read): nothing is settled
  // until it is unlocked and read, or the reader would be sent away from a task that was never looked for.
  const ownLocked = reach.locked.some(line => line.daemonId === runtime.connection.daemonId);
  const settled =
    machines.every(machine => machine.sessions !== null) &&
    !inbox.reading &&
    inbox.pending !== true &&
    (inbox.unreachable?.length ?? 0) === 0 &&
    !ownLocked;
  return useMemo(
    () => ({
      ...inbox,
      settled,
      ...(reach.locked.length === 0 ? {} : { locked: reach.locked }),
      ...(lockedHeld.length === 0 ? {} : { held: [...(inbox.held ?? []), ...lockedHeld] }),
      ...(laneEditor === undefined ? {} : { laneEditor }),
    }),
    [inbox, settled, reach.locked, lockedHeld, laneEditor],
  );
};

export const AgendaInboxContext = createContext<AgendaInbox | null>(null);

/** The shell's inbox, or `null` outside a shell (a harness, a render test that mounts no provider). */
export const useAgendaInbox = (): AgendaInbox | null => useContext(AgendaInboxContext);
