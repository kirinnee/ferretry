/**
 * A fake Agenda inbox for render tests: real `DeferredAgendaActions` on a hand-cranked clock, and
 * the cards the shell would deal — minus whatever is held or in flight — so an answer leaves the deck,
 * an undo brings it back, and nothing is "sent" until the test turns the clock past the window.
 */

import { type AgendaAsk, type AgendaItem, agendaTurn } from '@ferretry/core-asks/contract';
import type { SessionView } from '../../../app/shell.ts';
import { type ReactElement, useEffect, useSyncExternalStore } from 'react';
import { ScreenHrefProvider, type ScreenHrefOf } from '@ferretry/app';
import { AgendaClientContext } from '../../../app/lib/agenda-client-context.tsx';
import type { AgendaCall } from '../../../app/lib/agenda-call.ts';
import type { AgendaLaneEditor } from '../../../contract/app-hooks.ts';
import type { AgendaInbox } from '../../../app/hooks/use-agenda-inbox.ts';
import {
  type BoardItemRead,
  RepliedAgenda,
  type Withdrawal,
  withRepliedCards,
  withRepliedParked,
} from '../../../app/lib/agenda-replied.ts';
import {
  DeferredAgendaActions,
  type DeferredTimers,
  type InboxAction,
  type InboxCard,
  inboxCardKey,
  isOnOwner,
} from '../../../app/lib/agenda-inbox.ts';
import type { AnswerReceipts } from '../../../app/lib/answer-receipts.ts';
import { type DaemonId, daemonId } from '../../../app/shell.ts';
import { sessionView } from './sessions.ts';

interface ManualClock extends DeferredTimers {
  /** Runs every timer due within `ms` from now, in order. */
  readonly advance: (ms: number) => void;
}

const manualClock = (start = 1_000_000): ManualClock => {
  let now = start;
  let seq = 0;
  const timers = new Map<number, { readonly at: number; readonly run: () => void }>();
  return {
    now: () => now,
    setTimeout: (run, ms) => {
      seq += 1;
      timers.set(seq, { at: now + ms, run });
      return seq;
    },
    clearTimeout: handle => {
      timers.delete(handle as number);
    },
    advance: ms => {
      const until = now + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, timer]) => timer.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
        if (due === undefined) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].run();
      }
      now = until;
    },
  };
};

const MACHINE: DaemonId = daemonId('workshop');

export const agendaItem = (id: string, overrides: Partial<AgendaItem> = {}): AgendaItem =>
  ({
    id,
    source: 'agent-raised',
    sourceRef: null,
    sourceSeq: 1,
    subject: `Ask ${id}`,
    why: `Why ${id} needs you.`,
    waitingSince: '2026-08-01T11:00:00.000Z',
    howToResolve: 'Answer it.',
    raisedBy: 'agent',
    raisedBySession: 'sess-1',
    raisedByName: 'zoe',
    ...overrides,
  }) as AgendaItem;

export const choices = (...labels: string[]): AgendaAsk =>
  ({ kind: 'multiple-choice', options: labels.map(label => ({ label })) }) as AgendaAsk;

export const inboxCard = (
  item: AgendaItem,
  view: SessionView = sessionView('sess-1', { config: { teammate: 'zoe', name: 'Fix the build' } }),
  machineName = 'Workshop',
  daemon: DaemonId = MACHINE,
): InboxCard => ({
  key: inboxCardKey(daemon, view.config.id, item.id),
  daemonId: daemon,
  machineName,
  view,
  item,
});

interface Commit {
  readonly card: InboxCard;
  readonly action: InboxAction;
}

export interface FakeInbox {
  readonly deferred: DeferredAgendaActions;
  readonly clock: ManualClock;
  readonly commits: Commit[];
  /** Makes the next commit fail with this message. */
  failNext: string | null;
  /** While true a commit waits for the test to settle it, through `gates`, in the order they were sent. */
  holdCommits: boolean;
  readonly gates: { readonly resolve: () => void; readonly reject: (reason: Error) => void }[];
  /** The replies the owner sent from an Inbox card, held for their Undo like the shell holds them. */
  readonly replied: RepliedAgenda;
  /** What the queue says to the next withdrawal: it was waiting (`withdrawn`), the ferret has it (`taken`), or a refusal. */
  withdrawal: Withdrawal | Error;
  /** The queued messages Undo withdrew, by the card they were about. */
  readonly withdrawn: { readonly card: InboxCard; readonly sendId: string }[];
  /** The cards Undo put back on the owner's list. */
  readonly unsnoozed: InboxCard[];
}

/** `receipts` shared with the app's (`answerReceipts`) puts a chat line beside this Inbox on the same answers. */
export const fakeInbox = (receipts?: AnswerReceipts): FakeInbox => {
  const clock = manualClock();
  const commits: Commit[] = [];
  const fake: FakeInbox = {
    clock,
    commits,
    failNext: null,
    holdCommits: false,
    gates: [],
    withdrawal: 'withdrawn',
    withdrawn: [],
    unsnoozed: [],
    replied: new RepliedAgenda(
      {
        withdraw: async (card, sendId) => {
          fake.withdrawn.push({ card, sendId });
          if (fake.withdrawal instanceof Error) throw fake.withdrawal;
          return fake.withdrawal;
        },
        unsnooze: async card => {
          const failure = fake.failNext;
          fake.failNext = null;
          if (failure !== null) throw new Error(failure);
          fake.unsnoozed.push(card);
        },
      },
      clock,
    ),
    deferred: new DeferredAgendaActions(
      async (card, action) => {
        commits.push({ card, action });
        const failure = fake.failNext;
        fake.failNext = null;
        if (failure !== null) throw new Error(failure);
        if (fake.holdCommits) await new Promise<void>((resolve, reject) => fake.gates.push({ resolve, reject }));
      },
      clock,
      undefined,
      receipts,
    ),
  };
  return fake;
};

/** Renders `render(inbox)` against a live inbox built from `cards` and the fake's deferral. */
export function InboxHarness({
  fake,
  cards,
  reading = false,
  unavailable = [],
  pending = false,
  unreachable = [],
  resolved = [],
  resolvedReading = false,
  parked = [],
  parkedWhole = false,
  loadResolved = () => undefined,
  client,
  render,
}: {
  readonly fake: FakeInbox;
  readonly cards: readonly InboxCard[];
  readonly reading?: boolean;
  readonly unavailable?: AgendaInbox['unavailable'];
  /** A machine's list has not answered yet / could not be read at all (A1). */
  readonly pending?: boolean;
  readonly unreachable?: NonNullable<AgendaInbox['unreachable']>;
  readonly resolved?: AgendaInbox['resolved'];
  readonly resolvedReading?: boolean;
  readonly parked?: AgendaInbox['parked'];
  readonly parkedWhole?: boolean;
  readonly loadResolved?: () => void;
  /** The half's one client the views call through (a scripted one); absent, every call is refused. */
  readonly client?: AgendaCall;
  readonly render: (inbox: AgendaInbox) => ReactElement;
}) {
  const state = useSyncExternalStore(fake.deferred.subscribe, fake.deferred.getSnapshot);
  const hidden = new Set([...state.pending.map(entry => entry.key), ...state.sending.map(entry => entry.key)]);
  const replied = useSyncExternalStore(fake.replied.subscribe, fake.replied.getSnapshot);
  const shown = withRepliedCards(
    cards.filter(card => !hidden.has(card.key)),
    replied,
  );
  const shownParked = withRepliedParked(
    parked.filter(card => !hidden.has(card.key)),
    replied,
  );
  // As the shell does: the overlay goes once what the boards say agrees with it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `replied` is the trigger -- a new entry must be checked against the boards at once
  useEffect(() => {
    fake.replied.reconcile(
      (card): BoardItemRead => {
        const found = [...cards, ...parked].find(each => each.key === card.key);
        return found === undefined ? undefined : found.item;
      },
      new Set(cards.filter(card => isOnOwner(card.item)).map(card => card.key)),
    );
  }, [fake, cards, parked, replied]);
  const inbox: AgendaInbox = {
    unread: [],
    // As the shell counts: the deck that shows, plus what an unreadable machine holds.
    total:
      shown.filter(card => isOnOwner(card.item)).length + unavailable.reduce((sum, machine) => sum + machine.items, 0),
    // Split as the shell splits them: by whose turn the item is on.
    withFerret: shown.filter(card => agendaTurn(card.item) === 'ferret'),
    cards: shown.filter(card => isOnOwner(card.item)),
    reading,
    unavailable,
    pending,
    unreachable,
    resolved,
    resolvedReading,
    parked: shownParked,
    parkedWhole,
    loadResolved,
    deferred: fake.deferred,
    deferredState: state,
    replied: fake.replied,
    repliedState: replied,
    connectionFor: () => undefined,
    // As the screen binds it: the lane editor Board's `agenda.lane-proposal` hook answers (a stand-in path here).
    laneEditor: (_daemon, ask, answer) => testLaneEditor(ask, answer),
  };
  const drawn = <ScreenHrefProvider href={SCREENS}>{render(inbox)}</ScreenHrefProvider>;
  return client === undefined ? (
    drawn
  ) : (
    <AgendaClientContext.Provider value={client}>{drawn}</AgendaClientContext.Provider>
  );
}

/**
 * The route table the suites draw in, as a shell with Conversation and Board installed would spell it: a ferret's chat,
 * a card, and this half's own Agenda page, each on its machine.
 */
const SCREENS: ScreenHrefOf = (daemon, plugin, screen, params = {}) => {
  const at = `/d/${encodeURIComponent(daemon)}`;
  if (plugin === 'conversation' && screen === 'chat') return `${at}/session/${encodeURIComponent(params.ferret ?? '')}`;
  if (plugin === 'board' && screen === 'card') return `${at}/board/${encodeURIComponent(params.id ?? '')}`;
  if (plugin === 'board' && screen === 'board') return `${at}/board/${encodeURIComponent(params.project ?? '')}`;
  if (plugin === 'agenda' && screen === 'agenda') return `${at}/agenda`;
  return undefined;
};

/** The choice labels of a lane-proposal ask (Board's `LANE_PROPOSAL_ANSWERS`). */
export const LANE_PROPOSAL_ANSWERS = { accept: 'Accept', edit: 'Edit' } as const;

/**
 * A stand-in for Board's `agenda.lane-proposal` hook: Edit on an ask that carries a lane proposal opens
 * `/lane-editor/<sourceRef>`; any other answer opens nothing. Board's own rule is tested in Board.
 */
export const testLaneEditor: AgendaLaneEditor = (ask, answer) =>
  answer.kind === 'respond' &&
  answer.response?.kind === 'multiple-choice' &&
  answer.response.choice === LANE_PROPOSAL_ANSWERS.edit &&
  (ask.sourceRef ?? '').startsWith('lanes:')
    ? `/lane-editor/${ask.sourceRef}`
    : undefined;
