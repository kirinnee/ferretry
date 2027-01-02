import type { Instant } from '@ferretry/std';
import { describe, it } from 'bun:test';
import type { QueuedMessage } from '../../../contract/index.ts';
import should from 'should';
import {
  boardOnly,
  deliveryOrder,
  effectiveLabel,
  LANE_COLOUR,
  LANE_ORDER,
  planDelivery,
  promotedToUrgent,
} from '../../../contract/index.ts';
import { defaultQueueCoalesceSettings, type QueueCoalesceSettings } from '../../../contract/index.ts';
import type { SendTarget } from '../../../contract/index.ts';
import { parseSessionId } from '../../../contract/index.ts';

const at = (seconds: number): Instant =>
  new Date(Date.UTC(2026, 9, 30, 13, 0, seconds)).toISOString() as Instant as Instant;

function message(
  id: string,
  sender: QueuedMessage['sender'],
  seconds: number,
  state: QueuedMessage['state'] = 'queued',
) {
  return {
    v: 1,
    id,
    sender,
    text: id,
    attachmentIds: [],
    enqueuedAt: at(seconds),
    state,
    stateAt: at(seconds),
    revision: 1,
  } satisfies QueuedMessage;
}

describe('who goes first', () => {
  it("should deliver the owner's message before any ferret's, and a ferret's before the daemon's", () => {
    // Nine Warden notices were typed ahead of the owner's message on 2026-10-30.
    const queue = [
      message('warden-1', 'daemon', 0),
      message('peer-1', 'agent', 1),
      message('warden-2', 'daemon', 2),
      message('owner-1', 'human', 3),
      message('peer-2', 'agent', 4),
    ];

    should(deliveryOrder(queue, 'auto').map(entry => entry.id)).eql([
      'owner-1',
      'peer-1',
      'peer-2',
      'warden-1',
      'warden-2',
    ]);
  });

  it('should deliver what a script sent behind everything the owner typed, and before a ferret’s', () => {
    const script = {
      ...message('script', 'human', 0),
      by: { kind: 'owner' as const, feature: 'Script', name: 'nova' },
    };
    const queue = [script, message('peer', 'agent', 1), message('typed', 'human', 5)];

    should(deliveryOrder(queue, 'auto').map(entry => entry.id)).eql(['typed', 'script', 'peer']);
    // It waits for nothing: with no word of the owner's before it, it goes at once and alone.
    should(
      planDelivery(
        [script, message('peer', 'agent', 1)],
        { target: { id: parseSessionId('s'), status: 'awaiting_user', mode: 'auto', turn: 1 } },
        at(1),
        defaultQueueCoalesceSettings,
      ),
    ).eql({ kind: 'single', message: script });
  });

  it('should keep acceptance order within one sender, even for messages accepted in the same instant', () => {
    const queue = [message('b', 'human', 5), message('a', 'human', 5), message('c', 'human', 1)];

    should(deliveryOrder(queue, 'auto').map(entry => entry.id)).eql(['c', 'b', 'a']);
  });

  it('should leave out every message that is not waiting', () => {
    const queue = [
      message('typing', 'human', 0, 'typing'),
      message('done', 'human', 0, 'delivered'),
      message('gone', 'human', 0, 'cancelled'),
      message('next', 'agent', 1),
    ];

    should(deliveryOrder(queue, 'auto').map(entry => entry.id)).eql(['next']);
  });
});

describe("the owner's own chat", () => {
  it('should never type a daemon notice into an interactive session', () => {
    const queue = [message('warden', 'daemon', 0), message('peer', 'agent', 1)];

    should(boardOnly(queue[0] as QueuedMessage, 'interactive')).be.true();
    should(boardOnly(queue[0] as QueuedMessage, 'auto')).be.false();
    should(boardOnly(queue[1] as QueuedMessage, 'interactive')).be.false();
    should(deliveryOrder(queue, 'interactive').map(entry => entry.id)).eql(['peer']);
  });
});

describe('what to deliver next, and when', () => {
  const TARGET: SendTarget = {
    id: parseSessionId('session-1'),
    status: 'running',
    mode: 'auto',
    turn: 1,
    harness: 'claude',
  };
  const SETTINGS = defaultQueueCoalesceSettings;
  const NOW_S = 100;

  const ferret = (
    id: string,
    seconds: number,
    label: 'blocker' | 'action' | 'fyi' | undefined,
    extra: Partial<QueuedMessage> = {},
  ): QueuedMessage => {
    const hold = label === 'fyi' && extra.replyExpected !== true ? SETTINGS.fyiMaxHoldMs : SETTINGS.actionWindowMs;
    return {
      ...message(id, 'agent', seconds),
      ...(label === undefined ? {} : { label }),
      ...(label === 'blocker' || label === undefined
        ? {}
        : { holdUntil: new Date(Date.parse(at(seconds)) + hold).toISOString() as Instant }),
      ...extra,
    };
  };
  const plan = (
    messages: readonly QueuedMessage[],
    nowSeconds = NOW_S,
    target: Partial<SendTarget> = {},
    settings: Partial<QueueCoalesceSettings> = {},
  ) => planDelivery(messages, { target: { ...TARGET, ...target } }, at(nowSeconds), { ...SETTINGS, ...settings });
  const ids = (result: ReturnType<typeof plan>): string[] =>
    result?.kind === 'batch'
      ? result.members.map(entry => entry.id)
      : result?.kind === 'single'
        ? [result.message.id]
        : [];

  it("should deliver the owner's message alone and first, however much ferret mail is due", () => {
    const result = plan([ferret('b', 0, 'blocker'), message('owner', 'human', 50)]);

    should(result).eql({ kind: 'single', message: message('owner', 'human', 50) });
  });

  it('should never hold a daemon notice behind a ferret message that is still held', () => {
    const result = plan([ferret('a', 90, 'action'), message('warden', 'daemon', 95)]);

    should(ids(result)).eql(['warden']);
  });

  it('should hold an action until its window ends, and name when', () => {
    const queue = [ferret('a', 90, 'action')];

    should(plan(queue, 100)).eql({ kind: 'hold', until: queue[0]?.holdUntil });
    should(ids(plan(queue, 150))).eql(['a']);
  });

  it('should deliver a blocker at once, carrying every pending ferret message in acceptance order', () => {
    const queue = [ferret('a', 10, 'action'), ferret('f', 20, 'fyi'), ferret('b', 30, 'blocker')];

    should(plan(queue, 31)).have.property('kind', 'batch');
    should(ids(plan(queue, 31))).eql(['a', 'f', 'b']);
  });

  it('should combine actions that arrive within the window, and start a new window afterwards', () => {
    should(ids(plan([ferret('a', 0, 'action'), ferret('b', 59, 'action')], 60))).eql(['a', 'b']);
    should(ids(plan([ferret('late', 61, 'action')], 62))).eql([]);
  });

  it('should hold an FYI past the end of a turn that came BEFORE it, and deliver it at the next one', () => {
    const queue = [ferret('f', 50, 'fyi')];

    should(plan(queue, 60, { turnState: 'your-turn', turnStateAt: at(40) })?.kind).equal('hold');
    should(ids(plan(queue, 70, { turnState: 'your-turn', turnStateAt: at(65) }))).eql(['f']);
    should(plan(queue, 70, { turnState: 'working', turnStateAt: at(65) })?.kind).equal('hold');
  });

  it('should deliver an FYI at its cap with no turn end at all', () => {
    const queue = [ferret('f', 0, 'fyi')];

    should(plan(queue, 599)?.kind).equal('hold');
    should(ids(plan(queue, 600))).eql(['f']);
  });

  it('should let a due action carry the FYIs waiting with it', () => {
    should(ids(plan([ferret('f', 0, 'fyi'), ferret('a', 30, 'action')], 90))).eql(['f', 'a']);
  });

  it('should never hold a question — as news or to be combined — nor a reply to a ferret that is waiting on it', () => {
    for (const label of ['fyi', 'action', undefined] as const) {
      const question = ferret('q', 0, label, { replyExpected: true });
      should(effectiveLabel(question, TARGET, SETTINGS)).equal('blocker');
      should(ids(plan([question], 1))).eql(['q']);
    }

    const reply = ferret('r', 0, 'action', { from: 'peer-1' });
    should(ids(plan([reply], 1, { waiting: { peer: 'peer-1' } }))).eql(['r']);
  });

  it('should deliver an interrupt (--now) at once', () => {
    should(ids(plan([ferret('n', 0, 'action', { interrupt: true })], 1))).eql(['n']);
  });

  it('should hand each message to a stopped session alone, in order, so each is refused and goes back to its sender', () => {
    const stopped = { status: 'stopped' } as const;
    const queue = [ferret('f', 0, 'fyi'), ferret('a', 10, 'blocker'), message('warden', 'daemon', 20)];

    should(plan([ferret('f', 0, 'fyi')], 700, stopped)).have.property('kind', 'single');
    should(ids(plan(queue, 700, stopped, { batchMax: 3 }))).eql(['f']);
    should(ids(plan(queue.slice(1), 700, stopped, { batchMax: 3 }))).eql(['a']);
    should(ids(plan([message('warden', 'daemon', 20)], 700, stopped))).eql(['warden']);
  });

  it('should still start a stopped session for the owner', () => {
    const queue = [ferret('f', 0, 'fyi'), message('owner', 'human', 5)];

    should(ids(plan(queue, 700, { status: 'stopped' }))).eql(['owner']);
  });

  it('should cap one turn at batchMax and leave the rest for the next', () => {
    const queue = ['a', 'b', 'c', 'd', 'e'].map((id, index) => ferret(id, index, 'action'));

    should(ids(plan(queue, 70, {}, { batchMax: 2 }))).eql(['a', 'b']);
  });

  it('should deliver a lone ferret message as a plain single, not a batch of one', () => {
    should(plan([ferret('a', 0, 'action')], 70)).have.property('kind', 'single');
  });

  it('should deliver every ferret message at once, one turn each, with the kill switch off', () => {
    const queue = [ferret('a', 90, 'action'), ferret('f', 91, 'fyi')];

    should(ids(plan(queue, 92, {}, { coalesce: false }))).eql(['a']);
    should(effectiveLabel(queue[1] as QueuedMessage, TARGET, { coalesce: false })).equal('blocker');
  });

  it('should deliver mail queued before labels existed straight away', () => {
    should(ids(plan([ferret('old', 0, undefined)], 1))).eql(['old']);
  });

  it('should deliver nothing while a message is being typed', () => {
    should(plan([message('t', 'agent', 0, 'typing'), ferret('b', 0, 'blocker')])).equal(undefined);
    should(plan([message('typing', 'agent', 0, 'typing'), message('owner', 'human', 1)])).equal(undefined);
  });
});

describe('lanes decide delivery', () => {
  const lane = (
    id: string,
    laneName: NonNullable<QueuedMessage['lane']>,
    seconds: number,
    extra: Partial<QueuedMessage> = {},
  ) =>
    ({
      ...message(id, laneName === 'owner' ? 'human' : laneName === 'ferretry' ? 'daemon' : 'agent', seconds),
      lane: laneName,
      ...(laneName === 'action' ? { holdUntil: at(seconds + 60) } : {}),
      ...(laneName === 'fyi' ? { holdUntil: at(seconds + 600) } : {}),
      ...extra,
    }) satisfies QueuedMessage;
  const target = { id: parseSessionId('s'), status: 'running', mode: 'auto', turn: 1 } as const satisfies SendTarget;
  const plan = (queue: readonly QueuedMessage[], nowSeconds: number, view: Partial<SendTarget> = {}) =>
    planDelivery(queue, { target: { ...target, ...view } }, at(nowSeconds), defaultQueueCoalesceSettings);
  const ids = (result: ReturnType<typeof plan>): string[] =>
    result?.kind === 'batch'
      ? result.members.map(entry => entry.id)
      : result?.kind === 'single'
        ? [result.message.id]
        : [];

  it('should go owner, then urgent carrying what waits, then ferretry, then the held action and fyi', () => {
    const queue = [
      lane('fyi', 'fyi', 0),
      lane('action', 'action', 1),
      lane('warden', 'ferretry', 2),
      lane('urgent', 'urgent', 3),
      lane('owner', 'owner', 4),
    ];

    should(ids(plan(queue, 10))).eql(['owner']);
    should(ids(plan(queue.slice(0, 4), 10))).eql(['fyi', 'action', 'urgent']);
    should(ids(plan([queue[0]!, queue[1]!, queue[2]!], 10))).eql(['warden']);
  });

  it('should let Ferretry pass a held action or fyi, but never one that is already due', () => {
    const queue = [lane('action', 'action', 0), lane('fyi', 'fyi', 1), lane('warden', 'ferretry', 2)];

    should(ids(plan(queue, 30))).eql(['warden']);
    should(ids(plan(queue, 61))).eql(['action', 'fyi']);
  });

  it('should read the stored lane, never the label or flags again', () => {
    // Accepted as an fyi: a label that now says blocker does not make it urgent.
    const stored = lane('f', 'fyi', 0, { label: 'blocker', replyExpected: true, interrupt: true });

    should(effectiveLabel(stored, target, defaultQueueCoalesceSettings)).equal('fyi');
    should(plan([stored], 10)).eql({ kind: 'hold', until: stored.holdUntil });
  });

  it('should derive the lane of an old message that has none, from its fields, for this read only', () => {
    const old = { ...message('o', 'agent', 0), label: 'fyi', holdUntil: at(600) } satisfies QueuedMessage;

    should(effectiveLabel(old, target, defaultQueueCoalesceSettings)).equal('fyi');
    should(effectiveLabel({ ...old, replyExpected: true }, target, defaultQueueCoalesceSettings)).equal('blocker');
  });

  it('should promote an action or fyi that answers what the receiver waits on, and no other lane', () => {
    const waiting = { waiting: { peer: 'peer-1' } } as const;
    const settings = defaultQueueCoalesceSettings;
    const withTarget = { ...target, ...waiting };
    const reply = (laneName: NonNullable<QueuedMessage['lane']>) => lane('r', laneName, 0, { from: 'peer-1' });

    should(promotedToUrgent(reply('action'), withTarget, settings)).be.true();
    should(promotedToUrgent(reply('fyi'), withTarget, settings)).be.true();
    should(promotedToUrgent(reply('urgent'), withTarget, settings)).be.false();
    should(promotedToUrgent(reply('action'), target, settings)).be.false();
    should(promotedToUrgent(reply('action'), withTarget, { ...settings, coalesce: false })).be.false();
    should(ids(plan([reply('fyi')], 1, waiting))).eql(['r']);
  });

  it('should send every lane at once, one turn each, with the kill switch off', () => {
    const queue = [lane('a', 'action', 0), lane('f', 'fyi', 1)];
    const result = planDelivery(queue, { target }, at(2), { ...defaultQueueCoalesceSettings, coalesce: false });

    should(result).eql({ kind: 'single', message: queue[0] });
  });

  it('should name a colour token per lane', () => {
    should(LANE_COLOUR).eql({ owner: '--accent', urgent: '--err', ferretry: '--ok', action: '--warn', fyi: '--pend' });
    should(LANE_ORDER).eql(['owner', 'urgent', 'ferretry', 'action', 'fyi']);
  });
});

describe('a flurry to a pane that sends now (Claude Code: C-x C-s interrupts the running turn)', () => {
  const TARGET: SendTarget = {
    id: parseSessionId('session-1'),
    status: 'running',
    mode: 'auto',
    turn: 1,
    harness: 'claude',
  };
  const BUSY = { alive: true, dead: false, promptReady: false, activeWork: true } as const;
  const IDLE = { alive: true, dead: false, promptReady: true, activeWork: false } as const;
  const WINDOW = defaultQueueCoalesceSettings.sendNowWindowMs;
  /** Milliseconds past 13:00:00, so a window of 1.5 s can be told apart from a second. */
  const atMs = (ms: number): Instant => new Date(Date.UTC(2026, 9, 30, 13, 0, 0, ms)).toISOString() as Instant;
  const blocker = (id: string, ms: number): QueuedMessage => ({
    ...message(id, 'agent', 0),
    enqueuedAt: atMs(ms),
    stateAt: atMs(ms),
    label: 'blocker',
  });
  const plan = (
    messages: readonly QueuedMessage[],
    nowMs: number,
    view: { pane?: typeof BUSY | typeof IDLE; sendsNow?: boolean; target?: Partial<SendTarget> } = {},
    settings: Partial<QueueCoalesceSettings> = {},
  ) =>
    planDelivery(
      messages,
      { target: { ...TARGET, ...view.target }, pane: view.pane ?? BUSY, sendsNow: view.sendsNow ?? true },
      atMs(nowMs),
      { ...defaultQueueCoalesceSettings, ...settings },
    );
  const ids = (result: ReturnType<typeof plan>): string[] =>
    result?.kind === 'batch'
      ? result.members.map(entry => entry.id)
      : result?.kind === 'single'
        ? [result.message.id]
        : [];

  it('sends what scripts sent in a turn of their own, behind the one with the words of the owner and of ferrets', () => {
    const typed = (id: string, ms: number): QueuedMessage => ({
      ...message(id, 'human', 0),
      enqueuedAt: atMs(ms),
      stateAt: atMs(ms),
    });
    const script = (id: string, ms: number): QueuedMessage => ({
      ...typed(id, ms),
      by: { kind: 'owner', feature: 'Script', name: 'nova' },
    });
    const queue = [script('s1', 1_000), typed('o', 1_100), blocker('f', 1_200), script('s2', 1_300)];

    // Nothing says where a script's words end, so the owner's never stand behind them in one turn.
    should(ids(plan(queue, 1_100 + WINDOW))).eql(['o', 'f']);
    // Scripts alone are one turn, so the running one is cut once.
    should(ids(plan([script('s1', 1_000), script('s2', 1_300)], 1_000 + WINDOW))).eql(['s1', 's2']);
  });

  it('names a window of 1.5 s by default', () => {
    should(WINDOW).equal(1_500);
  });

  it('holds the first due message for the window, and names when it ends', () => {
    const queue = [blocker('a', 1_000)];

    should(plan(queue, 1_200)).eql({ kind: 'hold', until: atMs(1_000 + WINDOW) });
    should(plan(queue, 1_000 + WINDOW - 1)).have.property('kind', 'hold');
  });

  it('sends a five-message burst as ONE combined turn, oldest first, once the window ends', () => {
    const queue = ['a', 'b', 'c', 'd', 'e'].map((id, index) => blocker(id, 1_000 + index * 200));

    should(plan(queue, 1_900)).have.property('kind', 'hold');
    const sent = plan(queue, 1_000 + WINDOW);
    should(sent).have.property('kind', 'batch');
    should(ids(sent)).eql(['a', 'b', 'c', 'd', 'e']);
  });

  it('starts a new window for a message that arrives after the flush', () => {
    should(plan([blocker('late', 5_000)], 5_100)).eql({ kind: 'hold', until: atMs(5_000 + WINDOW) });
    should(ids(plan([blocker('late', 5_000)], 5_000 + WINDOW))).eql(['late']);
  });

  it('counts the window from the first DUE message, not from an FYI that rides along', () => {
    const fyi: QueuedMessage = {
      ...message('f', 'agent', 0),
      enqueuedAt: atMs(0),
      label: 'fyi',
      holdUntil: atMs(600_000),
    };
    const queue = [fyi, blocker('b', 10_000)];

    should(plan(queue, 10_100)).eql({ kind: 'hold', until: atMs(10_000 + WINDOW) });
    should(ids(plan(queue, 10_000 + WINDOW))).eql(['f', 'b']);
  });

  it('cuts the window exactly: a message that arrives after it ends starts the NEXT window, never rides', () => {
    const queue = [blocker('a', 1_000), blocker('late', 1_000 + WINDOW + 1)];

    should(ids(plan(queue, 1_000 + WINDOW + 5))).eql(['a']);
    should(ids(plan(queue, 1_000 + WINDOW + 5))).not.containEql('late');
    // One at the very edge of the window still rides.
    should(ids(plan([blocker('a', 1_000), blocker('edge', 1_000 + WINDOW)], 1_000 + WINDOW + 5))).eql(['a', 'edge']);
  });

  it('opens the window when an action BECOMES due (its hold end), not when it was enqueued', () => {
    const action: QueuedMessage = {
      ...message('act', 'agent', 0),
      enqueuedAt: atMs(0),
      stateAt: atMs(0),
      label: 'action',
      holdUntil: atMs(60_000),
    };

    should(plan([action], 59_000)).have.property('kind', 'hold');
    // Due at 60 s: the window runs to 61.5 s, it does not fire the moment it is due.
    should(plan([action], 60_000)).eql({ kind: 'hold', until: atMs(60_000 + WINDOW) });
    should(ids(plan([action], 60_000 + WINDOW))).eql(['act']);
  });

  it('opens the window at the turn end that makes an FYI due, not at its enqueue time', () => {
    const fyi: QueuedMessage = {
      ...message('f', 'agent', 0),
      enqueuedAt: atMs(0),
      stateAt: atMs(0),
      label: 'fyi',
      holdUntil: atMs(600_000),
    };
    const turnEnd = { turnState: 'your-turn' as const, turnStateAt: atMs(30_000) };

    should(plan([fyi], 30_100, { target: turnEnd })).eql({ kind: 'hold', until: atMs(30_000 + WINDOW) });
  });

  it('does not hold at an idle prompt: that send is a plain submit, as before', () => {
    should(ids(plan([blocker('a', 1_000)], 1_100, { pane: IDLE }))).eql(['a']);
  });

  it('does not hold for a harness that cannot send now', () => {
    should(ids(plan([blocker('a', 1_000)], 1_100, { sendsNow: false }))).eql(['a']);
  });

  it('does not hold when the view says nothing about the pane or the harness', () => {
    const queue = [blocker('a', 1_000)];

    should(ids(planDelivery(queue, { target: TARGET }, atMs(1_100), defaultQueueCoalesceSettings))).eql(['a']);
  });

  const owner = (id: string, ms: number): QueuedMessage => ({
    ...message(id, 'human', 0),
    enqueuedAt: atMs(ms),
    stateAt: atMs(ms),
  });

  it('sends the owner’s messages to an idle prompt alone and at once, as before', () => {
    const queue = [owner('o1', 1_000), blocker('a', 1_050)];

    should(plan(queue, 1_100, { pane: IDLE })).eql({ kind: 'single', message: queue[0] });
  });

  it('holds the owner’s own message for the window too, and names when it ends', () => {
    should(plan([owner('o1', 1_000)], 1_100)).eql({ kind: 'hold', until: atMs(1_000 + WINDOW) });
    should(plan([owner('o1', 1_000)], 1_000 + WINDOW)).eql({ kind: 'single', message: owner('o1', 1_000) });
  });

  it('sends three owner messages 0.3 s apart as ONE turn, oldest first', () => {
    const queue = [owner('o1', 1_000), owner('o2', 1_300), owner('o3', 1_600)];

    should(plan(queue, 2_000)).have.property('kind', 'hold');
    const sent = plan(queue, 1_000 + WINDOW);
    should(sent).have.property('kind', 'batch');
    should(ids(sent)).eql(['o1', 'o2', 'o3']);
  });

  it('keeps acceptance order for messages that arrived in the same instant', () => {
    const queue = [owner('o2', 1_000), owner('o1', 1_000)];

    should(ids(plan(queue, 1_000 + WINDOW))).eql(['o2', 'o1']);
  });

  it('sends a mixed burst of the owner and ferrets as ONE turn, in the order the messages arrived', () => {
    const queue = [blocker('a', 1_000), owner('o1', 1_200), blocker('b', 1_400), owner('o2', 1_500)];

    should(ids(plan(queue, 1_000 + WINDOW))).eql(['a', 'o1', 'b', 'o2']);
  });

  it('leaves a daemon notice out of a burst: it goes alone, never inside the owner’s turn', () => {
    const queue = [owner('o1', 1_000), { ...message('warden', 'daemon', 0), enqueuedAt: atMs(1_100) }];

    should(ids(plan(queue, 1_000 + WINDOW))).eql(['o1']);
  });

  it('caps a burst at batchMax', () => {
    const queue = [owner('o1', 1_000), owner('o2', 1_100), owner('o3', 1_200)];

    should(ids(plan(queue, 1_000 + WINDOW, {}, { batchMax: 2 }))).eql(['o1', 'o2']);
  });

  it('hands a daemon notice over at once when no owner or ferret message is waiting', () => {
    should(ids(plan([{ ...message('warden', 'daemon', 0), enqueuedAt: atMs(1_100) }], 1_100))).eql(['warden']);
  });

  it('never holds a message to a stopped session', () => {
    should(ids(plan([blocker('a', 1_000)], 1_100, { target: { status: 'stopped' } }))).eql(['a']);
  });

  it('holds nothing with the kill switch off, or a window of 0', () => {
    should(ids(plan([blocker('a', 1_000)], 1_100, {}, { coalesce: false }))).eql(['a']);
    should(ids(plan([blocker('a', 1_000)], 1_100, {}, { sendNowWindowMs: 0 }))).eql(['a']);
  });
});
