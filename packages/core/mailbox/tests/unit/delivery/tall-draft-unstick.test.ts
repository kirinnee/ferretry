import { describe, it } from 'bun:test';
import should from 'should';
import {
  type ClockPort,
  type ComposerClearOutcome,
  type ComposerSubmitOutcome,
  defaultSendTrackerSettings,
  defaultSessionSendSettings,
  type InboundMessage,
  type LedgerRecord as SendRecord,
  type OutboundMessage,
  parseSessionId,
  type PeerWaitEnder,
  SendComposerUnreadable,
  type SendChannel,
  type SendHeldAt,
  type SendLaunchGate,
  type SendLedger,
  type SendPaneObservation,
  type SendQueueOutcome,
  type SendRepository,
  type SendReviver,
  type SendSettlement,
  type SendTarget,
  type SendTerminal,
  type SendTurnStore,
  type SendTransition,
  type SerialExecutor,
  type SessionId,
} from '../../../contract/index.ts';
import { SendTracker, SessionSendService } from '../../../daemon/lib/delivery/index.ts';
import { at } from '../../support/instant.ts';

/**
 * The stuck state of 2026-12-14, end to end: the REAL tracker and the REAL send service over one ledger.
 *
 * Send A is a long owner message of ours, typed and never submitted. A phone narrowed the pane, so the draft is taller
 * than the pane and its prompt row scrolled off the top. The box is unreadable, so every later send was kept `untyped`
 * and retried in silence until the stuck alarm. The terminal now also says the box holds a draft taller than the pane
 * (`draftClipped`, PR 3381) and nothing else: no draft text, and no key from any path. The waiting send is said
 * stuck AT ONCE, and goes by itself, once, when the box reads empty again.
 */

const ID = parseSessionId('session-1');
const T0 = Date.parse('2026-12-14T09:00:00.000Z');
const LONG_A = Array.from(
  { length: 12 },
  (_, index) => `Sentence ${index} is about a made-up garden with a quiet fountain and a stone bench.`,
).join(' ');

class World implements SendLedger, SendTerminal {
  nowMs = T0;
  readonly records = new Map<string, SendRecord>();
  readonly journal: Array<{ event: string; data: Readonly<Record<string, unknown>> }> = [];
  readonly typed: string[] = [];
  /** Every key a composer act would have pressed (the real terminal's acts press none on an unreadable box). */
  readonly keys: string[] = [];
  readonly alarms: string[] = [];
  /** A draft taller than the pane: occupied, and its text cannot be read. */
  clipped = true;
  private current: SendTarget = { id: ID, status: 'awaiting_user', mode: 'auto', turn: 4 };

  // SendLedger
  async accept(_id: SessionId, record: SendRecord): Promise<{ record: SendRecord; created: boolean }> {
    this.records.set(record.sendId, record);
    return { record, created: true };
  }
  async revise(_id: SessionId, sendId: string, patch: Partial<SendRecord>): Promise<SendRecord | undefined> {
    const next = { ...(this.records.get(sendId) as SendRecord), ...patch };
    this.records.set(sendId, next);
    return next;
  }
  async withdraw(_id: SessionId, sendId: string): Promise<SendRecord | undefined> {
    const record = this.records.get(sendId);
    this.records.delete(sendId);
    return record;
  }
  async list(): Promise<readonly SendRecord[]> {
    return [...this.records.values()];
  }
  async settle(_id: SessionId, sendId: string, patch: SendSettlement): Promise<SendRecord | undefined> {
    const merged: Record<string, unknown> = { ...(this.records.get(sendId) as SendRecord), ...patch };
    for (const [key, value] of Object.entries(patch)) if (value === undefined) delete merged[key];
    const next = merged as unknown as SendRecord;
    this.records.set(sendId, next);
    return next;
  }

  // SendRepository
  async read(): Promise<SendTarget | undefined> {
    return this.current;
  }
  async resolveSender(): Promise<SendTarget | undefined> {
    return undefined;
  }
  async journalEntry(event: string, data: Readonly<Record<string, unknown>>): Promise<void> {
    this.journal.push({ event, data });
  }
  async transition(_id: SessionId, change: SendTransition): Promise<SendTarget> {
    this.current = { ...this.current, ...(change.turn === undefined ? {} : { turn: change.turn }) };
    return this.current;
  }

  // SendTerminal
  async observe(): Promise<SendPaneObservation> {
    return { alive: true, dead: false, promptReady: !this.clipped, activeWork: false, draftClipped: this.clipped };
  }
  async deliver(_id: SessionId, text: string): Promise<void> {
    if (this.clipped) throw new SendComposerUnreadable();
    this.typed.push(text);
  }
  async queue(_id: SessionId, text: string): Promise<SendQueueOutcome> {
    if (this.clipped) throw new SendComposerUnreadable();
    this.typed.push(text);
    return 'held';
  }
  async heldAt(): Promise<SendHeldAt | undefined> {
    return undefined;
  }
  async clearComposer(): Promise<ComposerClearOutcome> {
    this.keys.push('C-u');
    return 'stuck';
  }
  async submitComposer(): Promise<ComposerSubmitOutcome> {
    this.keys.push('Enter');
    return 'absent';
  }
  async stopActiveTurn(): Promise<SendPaneObservation> {
    return await this.observe();
  }
}

function build(world: World): { readonly tracker: SendTracker; readonly service: SessionSendService } {
  const clock: ClockPort = { now: () => new Date(world.nowMs).toISOString() as ReturnType<ClockPort['now']> };
  const serial: SerialExecutor = {
    run: async (_key, work) => await work(),
    runExclusive: async work => await work(),
  };
  const repository: SendRepository = {
    read: async () => await world.read(),
    resolveSender: async () => await world.resolveSender(),
    journal: async (_id, event, data) => await world.journalEntry(event, data),
    transition: async (id, change) => await world.transition(id, change),
  };
  const turns: SendTurnStore = {
    writeTurn: async (_id, turn) => `/state/turns/turn-${String(turn).padStart(3, '0')}.md`,
    writeQueuedPayload: async (_id, sendId) => `/state/channel/queued-${sendId}.md`,
    clearMarkers: async () => undefined,
  };
  const channel: SendChannel = {
    recordInbound: async (_id: SessionId, _entry: InboundMessage) => undefined,
    recordOutbound: async (_id: SessionId, _entry: OutboundMessage) => undefined,
  };
  const gate: SendLaunchGate = { launching: () => false, awaitSettled: async () => true };
  const reviver: SendReviver = { revive: async () => undefined };
  const peerWaits: PeerWaitEnder = { endPeerWait: async () => undefined };
  const tracker: SendTracker = new SendTracker(
    {
      ledger: world,
      evidence: { read: async () => ({ readable: true, inputs: [] }) },
      terminal: world,
      repository,
      attempts: {
        reattempt: async (id, sendId) => await service.reattempt(id, sendId, { by: 'daemon' }),
        resubmit: async (id, sendId) => await service.resubmit(id, sendId),
      },
      notifier: { notify: async () => undefined },
      alarm: { stuck: async (_id, record) => void world.alarms.push(record.sendId) },
      channel: {
        claimedAt: () => undefined,
        writeBudgetMs: 0,
        bootedAt: T0 - 60_000,
        received: () => undefined,
        broken: () => false,
        fallBackToTyping: async () => undefined,
      },
      scheduler: { schedule: () => undefined, cancelAll: () => undefined },
      roster: { sessions: () => [ID] },
      serial,
      clock,
    },
    defaultSendTrackerSettings,
  );
  const service: SessionSendService = new SessionSendService(
    {
      repository,
      ledger: world,
      terminal: world,
      turns,
      channel,
      gate,
      reviver,
      peerWaits,
      serial,
      clock,
      tracking: { track: () => undefined },
    },
    defaultSessionSendSettings,
  );
  return { tracker, service };
}

function sends(): readonly SendRecord[] {
  const base = {
    acceptedTurn: 3,
    path: 'direct' as const,
    attempt: 1,
    senderKind: 'human' as const,
    acceptedAt: at('2026-12-14T09:00:00.000Z'),
    attemptAt: at('2026-12-14T09:00:00.000Z'),
  };
  return [
    {
      ...base,
      sendId: 'send-a',
      message: LONG_A,
      matchText: LONG_A,
      turn: 4,
      fate: 'unaccounted',
      unaccountedReason: 'timeout',
      typedNotSent: true,
    },
    {
      ...base,
      sendId: 'send-b',
      message: 'and then please run the whole suite',
      matchText: 'and then please run the whole suite',
      turn: undefined,
      fate: 'accepted',
      untyped: true,
      deadlineAt: at('2026-12-14T09:00:05.000Z'),
    },
  ];
}

describe('a tall draft in a narrow pane: said stuck at once, never keyed', () => {
  it('says the waiting send stuck on its first due look and presses nothing on any look (before: silent for minutes)', async () => {
    const world = new World();
    for (const record of sends()) world.records.set(record.sendId, record);
    const { tracker } = build(world);
    const { untypedLookMs, stuckAlarmMs } = defaultSendTrackerSettings;

    // Send B's look falls due at its `deadlineAt`, five seconds in: far inside the two-minute alarm.
    world.nowMs = T0 + 5_000;
    await tracker.check(ID);

    should(world.alarms).eql(['send-b']);
    should(world.records.get('send-b')?.stuckAt).not.be.undefined();
    for (let ms = 5_000 + untypedLookMs; ms <= stuckAlarmMs + untypedLookMs; ms += untypedLookMs) {
      world.nowMs = T0 + ms;
      await tracker.check(ID);
    }
    should(world.alarms).eql(['send-b']);
    should(world.keys).be.empty();
    should(world.typed).be.empty();
    should(world.journal.map(entry => entry.event)).not.containEql('control.send_resubmitted');
  });

  it('keeps a person’s send, says it stuck at once, and types it once when the box reads empty again', async () => {
    const world = new World();
    const { service, tracker } = build(world);
    const { untypedLookMs } = defaultSendTrackerSettings;

    await service.send({ id: ID, sendId: 'send-c', message: 'please run the suite' });
    should(world.records.get('send-c')?.untyped).equal(true);
    world.nowMs = T0 + untypedLookMs;
    await tracker.check(ID);
    should(world.alarms).eql(['send-c']);

    world.clipped = false;
    world.nowMs = T0 + 2 * untypedLookMs;
    await tracker.check(ID);
    world.nowMs = T0 + 3 * untypedLookMs;
    await tracker.check(ID);

    should(world.typed).eql(['please run the suite']);
    should(world.records.get('send-c')?.stuckAt).be.undefined();
    should(world.keys).be.empty();
  });
});
