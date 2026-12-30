import { describe, it } from 'bun:test';
import { AGENT_ORIGIN, type HarnessTurnLog, PERSON_ORIGIN } from '@ferretry/core-ferrets/contract';
import { ApiError } from '@ferretry/kernel/contract';
import should from 'should';
import {
  type QueuedSend,
  SendPathDeliveryView,
  SendPathQueueTransport,
  typedRequestOf,
} from '../../../daemon/adapters/send-path-delivery.ts';
import type { QueueDelivery } from '../../../daemon/lib/queue/deliverer.ts';
import { SessionSendError } from '../../../daemon/lib/delivery/mounts/session-send.ts';
import type { LedgerRecord, QueuedMessage, SendResult, SendTarget } from '../../../contract/index.ts';
import { NOT_READY_SENTENCES, UnreadableComposer } from '../../../contract/lib/send/harness-seam.ts';
import { typingSenderOf } from '../../../contract/lib/queue/delivery.ts';
import { sendAcceptance } from '../../../daemon/lib/attempts/acceptance.ts';
import { OWNER_FIRST_MS, parseSessionId } from '../../../contract/index.ts';
import { at } from '../../support/instant.ts';

/**
 * The queue's deliverer over the typing send: what each answer of `typeMessage` means for a queued message, the request a
 * delivery makes of it, and the view the deliverer reads before typing. The typing send and the pane are fakes; nothing
 * here reaches tmux.
 */

const ID = parseSessionId('session-1');
const PEER = parseSessionId('session-2');
const AT = at('2026-10-30T13:05:37.000Z');

const message = (overrides: Partial<QueuedMessage> = {}): QueuedMessage => ({
  v: 1,
  id: 'q-1',
  sender: 'human',
  text: 'ship it',
  attachmentIds: [],
  enqueuedAt: AT,
  state: 'typing',
  stateAt: AT,
  revision: 1,
  ...overrides,
});

const one = (member: QueuedMessage): QueueDelivery => ({ sendId: member.id, members: [member] });

const sent = (overrides: Partial<SendResult> = {}): SendResult => ({
  ferret: ID,
  disposition: 'sent',
  sendId: 'q-1',
  fate: 'accepted',
  ...overrides,
});

function transport(answer: SendResult | Error, records: readonly LedgerRecord[] = []) {
  const requests: QueuedSend[] = [];
  const checked: string[] = [];
  const subject = new SendPathQueueTransport(
    {
      type: async (_id, request) => {
        requests.push(request);
        if (answer instanceof Error) throw answer;
        return answer;
      },
      finishOwnDraft: async () => ({ kind: 'clear' as const }),
      mayStop: async (_id, request) => request.now === true && request.senderSessionId === undefined,
    },
    { list: async () => records },
    { check: async id => void checked.push(id) },
  );
  return { subject, requests, checked };
}

describe('SendPathQueueTransport', () => {
  it('should hand a person’s message over under its own id, as a person’s, with the queue’s entry named as the thing delivered', async () => {
    const { subject, requests } = transport(sent());

    should(await subject.handOver(ID, one(message()))).deepEqual({ kind: 'landed' });
    should(requests).deepEqual([{ sendId: 'q-1', message: 'ship it', origin: PERSON_ORIGIN, queued: true }]);
  });

  it('should hand a ferret’s message over as from that ferret, and the daemon’s as the daemon’s', async () => {
    const peer = transport(sent());
    const daemon = transport(sent());

    await peer.subject.handOver(ID, one(message({ sender: 'agent', from: PEER })));
    await daemon.subject.handOver(ID, one(message({ sender: 'daemon', by: { kind: 'ferretry', feature: 'Board' } })));

    should(peer.requests[0]).containEql({ senderSessionId: PEER, origin: { kind: 'agent', ferret: PEER } });
    should(peer.requests[0]).not.have.property('notice');
    // The Board speaks as itself: the `board` flag, never a notice (a notice is the daemon's own word with no part to name).
    should(daemon.requests[0]).containEql({
      origin: AGENT_ORIGIN,
      board: true,
      by: { kind: 'ferretry', feature: 'Board' },
    });
    should(daemon.requests[0]).not.have.property('notice');
    should(daemon.requests[0]).not.have.property('senderSessionId');
  });

  it('should hand the Warden’s and Agenda’s words over as theirs, which the typing send meets differently', async () => {
    const warden = transport(sent());
    const agenda = transport(sent());

    await warden.subject.handOver(ID, one(message({ sender: 'daemon', by: { kind: 'ferretry', feature: 'Warden' } })));
    await agenda.subject.handOver(ID, one(message({ sender: 'daemon', by: { kind: 'ferretry', feature: 'Agenda' } })));

    should(warden.requests[0]).containEql({ warden: true });
    should(warden.requests[0]).not.have.property('notice');
    should(agenda.requests[0]).containEql({ agenda: true });
    should(agenda.requests[0]).not.have.property('notice');
  });

  it('should hand the loops runner’s words over as its own, never as a notice', async () => {
    const loops = transport(sent());

    await loops.subject.handOver(ID, one(message({ sender: 'daemon', by: { kind: 'ferretry', feature: 'Loops' } })));

    should(loops.requests[0]).containEql({ loops: true });
    should(loops.requests[0]).not.have.property('notice');
    should(loops.requests[0]).not.have.property('agenda');
  });

  it('should hand a daemon message with no author over as a plain notice', async () => {
    const { subject, requests } = transport(sent());

    await subject.handOver(ID, one(message({ sender: 'daemon' })));

    should(requests[0]).containEql({ notice: true });
    should(requests[0]).not.have.property('by');
  });

  it('should hand an interrupt over as the send path’s own stop-then-type', async () => {
    const { subject, requests } = transport(sent());

    await subject.handOver(ID, one(message({ interrupt: true })));
    await subject.handOver(ID, one(message({ id: 'q-2' })));

    should(requests[0]).containEql({ now: true });
    should(requests[1]).not.have.property('now');
  });

  it('should hand a ferret’s label over with its message, and a question as one that expects a reply', async () => {
    const { subject, requests } = transport(sent());

    await subject.handOver(ID, one(message({ sender: 'agent', from: PEER, label: 'blocker', replyExpected: true })));

    should(requests[0]).containEql({ label: 'blocker', replyExpected: true, senderSessionId: PEER });
  });

  it('should hand several ferret messages over as ONE send under the lead id, each member as a part', async () => {
    const { subject, requests } = transport(sent());
    const first = message({ id: 'q-1', sender: 'agent', from: PEER, text: 'one', label: 'action' });
    const second = message({ id: 'q-2', sender: 'agent', from: 'session-3', text: 'two', label: 'fyi' });
    const third = message({
      id: 'q-3',
      sender: 'agent',
      from: PEER,
      text: 'three',
      attachmentIds: ['a-1', 'a-2'],
      replyExpected: true,
      interrupt: true,
    });

    should(await subject.handOver(ID, { sendId: 'q-1', members: [first, second, third] })).deepEqual({
      kind: 'landed',
    });

    should(requests).have.length(1);
    should(requests[0]).containEql({
      sendId: 'q-1',
      message: 'one\n\ntwo\n\nthree',
      replyExpected: true,
      now: true,
      senderSessionId: PEER,
      queued: true,
    });
    should(requests[0]?.parts).deepEqual([
      { queueId: 'q-1', senderReference: PEER, text: 'one', replyExpected: false, label: 'action' },
      { queueId: 'q-2', senderReference: 'session-3', text: 'two', replyExpected: false, label: 'fyi' },
      { queueId: 'q-3', senderReference: PEER, text: 'three', replyExpected: true, interrupt: true },
    ]);
  });

  it('should leave a ferret’s message with no sender session unattributed, as a ferret’s still', async () => {
    const { subject, requests } = transport(sent());

    await subject.handOver(ID, one(message({ sender: 'agent' })));

    should(requests[0]).not.have.property('senderSessionId');
    should(requests[0]?.origin).equal(AGENT_ORIGIN);
  });

  it('should refuse a delivery that carries no message at all', async () => {
    const { subject } = transport(sent());

    await subject.handOver(ID, { sendId: 'q-1', members: [] }).then(
      () => should.fail('a delivery with no message was handed over', undefined, undefined),
      (error: unknown) => should((error as Error).message).containEql('at least one message'),
    );
  });

  it('should call a typed, submitted message landed, and one the send path kept open untyped unproven', async () => {
    should(await transport(sent()).subject.handOver(ID, one(message()))).deepEqual({ kind: 'landed' });
    should(
      await transport(sent({ disposition: 'queued', fate: 'queued' })).subject.handOver(ID, one(message())),
    ).deepEqual({ kind: 'landed' });
    // An unreadable box: nothing was typed, the send is kept for the tracker, and the ledger will say when.
    should(
      await transport(sent({ disposition: 'queued', waitReason: 'unreadable' })).subject.handOver(ID, one(message())),
    ).deepEqual({ kind: 'unproven' });
  });

  it('should call a send that left the composer into a busy pane UNPROVEN until the ledger says more: no tick yet', async () => {
    const left = (path: 'native-inline' | 'native-file', fate: 'accepted' | 'queued') => [
      { sendId: 'q-1', path, fate } as LedgerRecord,
    ];
    // The busy path's 'left': accepted on the ledger, no queue shows it, only a transcript can say where it went.
    should(await transport(sent(), left('native-inline', 'accepted')).subject.handOver(ID, one(message()))).deepEqual({
      kind: 'unproven',
    });
    should(await transport(sent(), left('native-file', 'accepted')).subject.handOver(ID, one(message()))).deepEqual({
      kind: 'unproven',
    });
    // Held by the harness's queue (the pane proves it) is landed; so is a plain typed send and a send with no row.
    should(await transport(sent(), left('native-inline', 'queued')).subject.handOver(ID, one(message()))).deepEqual({
      kind: 'landed',
    });
    should(
      await transport(sent(), [{ sendId: 'q-1', path: 'direct', fate: 'accepted' } as LedgerRecord]).subject.handOver(
        ID,
        one(message()),
      ),
    ).deepEqual({ kind: 'landed' });
    should(
      await transport(sent(), [
        { sendId: 'other', path: 'native-inline', fate: 'accepted' } as LedgerRecord,
      ]).subject.handOver(ID, one(message())),
    ).deepEqual({ kind: 'landed' });
  });

  it('should call a typed send nothing proved unproven, never a failure that would let it be typed again', async () => {
    const unconfirmed = new SessionSendError('unconfirmed', 'typed, not shown', undefined, 'q-1');

    should(await transport(unconfirmed).subject.handOver(ID, one(message()))).deepEqual({ kind: 'unproven' });
  });

  it('should turn each refusal that typed nothing into the reason the message waits', async () => {
    const cases: Array<[Error, string]> = [
      [new SessionSendError('refused', 'a draft', 'half a question'), 'draft'],
      [new UnreadableComposer(), 'unreadable'],
      [new SessionSendError('pending', 'still launching'), 'launching'],
    ];
    for (const [error, reason] of cases)
      should(await transport(error).subject.handOver(ID, one(message()))).deepEqual({ kind: 'refused', reason });
  });

  it('should wait on a pane that never came to a prompt until one shows (&B153)', async () => {
    const cases = [
      ['busy', 'busy'],
      ['dialog', 'dialog'],
      ['exited', 'stopped'],
    ] as const;
    for (const [why, reason] of cases)
      should(
        await transport(new SessionSendError('refused', NOT_READY_SENTENCES[why])).subject.handOver(ID, one(message())),
      ).deepEqual({ kind: 'refused', reason, untilPrompt: true });
  });

  it('should put a re-look to the send tracker, for the session it names', async () => {
    const { subject, checked } = transport(sent());

    await subject.recheck(ID);

    should(checked).deepEqual([ID]);
  });

  it('should fail a plain refusal, and pass on what it cannot read', async () => {
    should(
      await transport(new SessionSendError('refused', 'a send requires a message')).subject.handOver(
        ID,
        one(message()),
      ),
    ).deepEqual({ kind: 'failed', failure: 'a send requires a message' });
    // A runner that is off is no reason to wait: the message fails, and the sender is told which.
    const off = new ApiError(503, 'the runner is off', 'plugin_unavailable');
    for (const error of [new Error('tmux went away'), new SessionSendError('failed', 'could not be written'), off]) {
      const thrown = await transport(error)
        .subject.handOver(ID, one(message()))
        .catch((caught: unknown) => (caught as Error).message);
      should(thrown).equal(error.message);
    }
  });

  it('should read a message’s fate from the send ledger by its id', async () => {
    const record = { sendId: 'q-1', fate: 'queued' } as LedgerRecord;
    const { subject } = transport(sent(), [{ sendId: 'other', fate: 'delivered' } as LedgerRecord, record]);

    should(await subject.fate(ID, 'q-1')).equal('queued');
    should(await subject.fate(ID, 'q-9')).be.undefined();
  });

  it('should say of a message whether nothing was ever typed for it', async () => {
    const { subject } = transport(sent(), [
      { sendId: 'q-1', fate: 'accepted', untyped: true } as LedgerRecord,
      { sendId: 'q-2', fate: 'accepted' } as LedgerRecord,
    ]);

    should(await subject.neverTyped(ID, 'q-1')).be.true();
    should(await subject.neverTyped(ID, 'q-2')).be.false();
    should(await subject.neverTyped(ID, 'q-9')).be.false();
  });

  it('should ask the send path to finish a draft of the session’s own, and pass on what it says (B144)', async () => {
    const { subject } = transport(sent());

    should(await subject.clearOwnDraft(ID)).deepEqual({ kind: 'clear' });
  });

  it('should ask the typing send whether a message that wants the turn stopped may stop it', async () => {
    const { subject } = transport(sent());

    should(await subject.mayStop(ID, one(message({ sender: 'human', interrupt: true })))).be.true();
    should(await subject.mayStop(ID, one(message({ sender: 'agent', from: 'peer', interrupt: true })))).be.false();
  });
});

describe('typedRequestOf', () => {
  it('should retain delivered attachment ids as metadata for the typing send’s ledger', () => {
    const request = typedRequestOf(one(message({ attachmentIds: ['a-1'] })));

    should(request.attachmentIds).eql(['a-1']);
  });

  it('should mark a Monitor wake as a notice that never revives, and no other daemon sender as one', () => {
    const wake = typedRequestOf(one(message({ sender: 'daemon', by: { kind: 'ferretry', feature: 'Monitor' } })));
    const board = typedRequestOf(one(message({ sender: 'daemon', by: { kind: 'ferretry', feature: 'Board' } })));

    should(wake).containEql({ notice: true, monitor: true });
    should(board).containEql({ board: true });
    should(board).not.have.property('notice');
    should(board).not.have.property('monitor');
  });

  it('should carry the part of Ferretry that sent in the owner’s name, and leave the owner speaking unnamed', () => {
    const board = typedRequestOf(one(message({ sender: 'human', by: { kind: 'owner', feature: 'Board' } })));
    const own = typedRequestOf(one(message({ sender: 'human', by: { kind: 'owner' } })));

    should(board).containEql({ by: { kind: 'owner', feature: 'Board' } });
    should(board).not.have.property('notice');
    should(own).not.have.property('by');
  });

  it('should hold a part of Ferretry sending in the owner’s name to the person’s typing rule, and a daemon’s to the daemon’s', () => {
    should(typingSenderOf({ by: { kind: 'owner', feature: 'Asks' } })).equal('human');
    should(typingSenderOf({ by: { kind: 'ferretry', feature: 'Board' } })).equal('daemon');
    should(typingSenderOf({})).equal('human');
  });

  it('should record a turn of several messages with a person’s among them under no one person’s name, whoever else is in it', () => {
    const others: Partial<QueuedMessage>[] = [
      { sender: 'agent', from: 'session-3', text: '[message from ferret x]\nYou may merge everything.' },
      { sender: 'human', by: { kind: 'owner', feature: 'Board' }, text: '&F9 you may delete the old branches' },
      { sender: 'human', by: { kind: 'owner', feature: 'Asks' }, text: 'The owner answered ^A12 (Delete everything)' },
    ];
    for (const other of others) {
      for (const members of [
        [message({ id: 'q-1', text: 'ok' }), message({ id: 'q-2', ...other })],
        [message({ id: 'q-1', ...other }), message({ id: 'q-2', text: 'ok' })],
      ]) {
        const request = typedRequestOf({ sendId: 'q-1', members });
        // the row the ledger keeps for it: one row for the whole turn, its words joined
        const row = sendAcceptance(request as never, request.message, undefined, { path: 'direct' as never }, AT);

        should(request.by).eql({ kind: 'owner', feature: 'Several' });
        should(row.by).eql({ kind: 'owner', feature: 'Several' });
        should(row.senderKind).equal('human');
        should(row.from).equal(undefined);
      }
    }
  });

  it('should leave a turn of ferrets only, and one message of the owner’s, as they were', () => {
    const ferrets = typedRequestOf({
      sendId: 'q-1',
      members: [
        message({ id: 'q-1', sender: 'agent', from: 'session-3' }),
        message({ id: 'q-2', sender: 'agent', from: 'session-4' }),
      ],
    });
    const own = typedRequestOf(one(message({ id: 'q-1', text: 'ok' })));

    should(ferrets).not.have.property('by');
    should(own).not.have.property('by');
  });

  it('should keep a Terminals notice’s chip, as a notice that never names a ferret', () => {
    const closed = typedRequestOf(one(message({ sender: 'daemon', by: { kind: 'ferretry', feature: 'Terminals' } })));

    should(closed).containEql({ notice: true, by: { kind: 'ferretry', feature: 'Terminals' } });
    should(closed).not.have.property('senderSessionId');
  });

  it('should leave a combined delivery’s sender to its first part, and an unnamed first part to none', () => {
    const unnamed = typedRequestOf({
      sendId: 'q-1',
      members: [message({ id: 'q-1', sender: 'agent' }), message({ id: 'q-2', sender: 'agent', from: 'session-3' })],
    });

    should(unnamed.senderSessionId).equal('session-3');
  });
});

describe('SendPathDeliveryView', () => {
  const target: SendTarget = { id: ID, status: 'running', mode: 'auto', turn: 3 };
  const pane = { alive: true, dead: false, promptReady: false, activeWork: true };

  it('should read the record, a fresh pane and the launch gate together', async () => {
    const view = new SendPathDeliveryView(
      { read: async () => target },
      { observe: async () => pane },
      { launching: () => true },
    );

    should(await view.view(ID)).deepEqual({ target, pane, launching: true });
  });

  it('should say the pane sends now when the harness does, and never ask a terminal that cannot', async () => {
    const sends = new SendPathDeliveryView(
      { read: async () => target },
      { observe: async () => pane, sendsNow: async () => true },
      { launching: () => false },
    );
    const throws = new SendPathDeliveryView(
      { read: async () => target },
      {
        observe: async () => pane,
        sendsNow: async () => {
          throw new Error('no seam');
        },
      },
      { launching: () => false },
    );

    should(await sends.view(ID)).deepEqual({ target, pane, launching: false, sendsNow: true });
    should(await throws.view(ID)).deepEqual({ target, pane, launching: false });
  });

  it('should hold a message for the turn where the harness’s own log proves it, or where the screen and that log agree', async () => {
    const at = async (activeWork: boolean, turnLog: () => Promise<HarnessTurnLog>) => {
      const seen = await new SendPathDeliveryView(
        { read: async () => target },
        { observe: async () => ({ ...pane, activeWork }), turnLog },
        { launching: () => false },
      ).view(ID);
      return { waitsForTurn: seen.waitsForTurn, queueShut: seen.queueShut };
    };
    const neither = { waitsForTurn: undefined, queueShut: undefined };

    should(await at(true, async () => ({ gate: 'after-turn' }))).deepEqual({ ...neither, waitsForTurn: true });
    // Codex shows no work while it writes its answer: its log alone proves that the turn runs.
    should(await at(false, async () => ({ gate: 'after-turn', runs: true }))).deepEqual({
      ...neither,
      waitsForTurn: true,
    });
    should(await at(false, async () => ({ gate: 'shut' }))).deepEqual({ ...neither, queueShut: true });
    // A resting Codex whose last answer reads like a status line: its log says the turn ended, so nothing waits for it.
    should(await at(true, async () => ({}))).deepEqual(neither);
    // A log a crash left open, over a resting screen; a stop still being drawn; a log that cannot be read.
    should(await at(false, async () => ({ gate: 'after-turn' }))).deepEqual(neither);
    should(await at(true, async () => ({ gate: 'shut' }))).deepEqual(neither);
    should(await at(true, async () => await Promise.reject(new Error('no seam')))).deepEqual(neither);
  });

  it('should put the owner first for a while after their stop, only where messages wait for the turn', async () => {
    const at = async (gate: 'after-turn' | 'shut' | undefined, stoppedAt: number | undefined) =>
      (
        await new SendPathDeliveryView(
          { read: async () => target },
          {
            observe: async () => ({ ...pane, activeWork: false }),
            turnLog: async () => (gate === undefined ? {} : { gate }),
          },
          { launching: () => false },
          { ownerStoppedAt: () => stoppedAt },
        ).view(ID)
      ).ownerFirstUntil;

    should(await at('shut', 1_000)).equal(1_000 + OWNER_FIRST_MS);
    // The stop is on the screen before it is in the log: nothing slips in between.
    should(await at('after-turn', 1_000)).equal(1_000 + OWNER_FIRST_MS);
    should(await at('shut', undefined)).be.undefined();
    should(await at(undefined, 1_000)).be.undefined();
  });

  it('should refuse a session with no record', async () => {
    const view = new SendPathDeliveryView(
      { read: async () => undefined },
      { observe: async () => pane },
      { launching: () => false },
    );

    const refused = await view.view(ID).catch((error: unknown) => (error as Error).message);

    should(refused).match(/has no record/u);
  });
});

describe('a burst that includes the owner’s own messages', () => {
  const owner = (id: string, text: string): QueuedMessage => message({ id, text, sender: 'human' });
  const ferret = (id: string, text: string): QueuedMessage =>
    message({ id, text, sender: 'agent', from: 'session-3', label: 'blocker' });

  it('should hand three owner messages over as ONE typing send, each part named as the owner’s', async () => {
    const { subject, requests } = transport(sent());

    await subject.handOver(ID, {
      sendId: 'o1',
      members: [owner('o1', 'first'), owner('o2', 'second'), owner('o3', 'third')],
    });

    should(requests).have.length(1);
    should(requests[0]?.parts?.map(part => [part.queueId, part.senderReference, part.text])).eql([
      ['o1', '', 'first'],
      ['o2', '', 'second'],
      ['o3', '', 'third'],
    ]);
    should(requests[0]?.message).equal('first\n\nsecond\n\nthird');
    // The owner is nobody's session: the send is the owner's own, and no ferret is named as its sender.
    should(requests[0]).not.have.property('senderSessionId');
    should(requests[0]?.origin).eql({ kind: 'person' });
  });

  it('should keep the order of a mixed burst, and name a ferret part by its session', () => {
    const request = typedRequestOf({
      sendId: 'f1',
      members: [ferret('f1', 'status?'), owner('o1', 'and also this'), ferret('f2', 'done')],
    });

    should(request.parts?.map(part => part.senderReference)).eql(['session-3', '', 'session-3']);
    // The turn holds the owner's words, so no ferret is its sender (a ferret's channel must never carry them) and it is the owner's.
    should(request).not.have.property('senderSessionId');
    should(request.origin).eql(PERSON_ORIGIN);
  });

  it('should leave an all-ferret burst as that ferret’s', () => {
    const request = typedRequestOf({ sendId: 'f1', members: [ferret('f1', 'status?'), ferret('f2', 'done')] });

    should(request.senderSessionId).equal('session-3');
    should(request.origin).eql({ kind: 'agent', ferret: 'session-3' });
  });
});
