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
  SendComposerOccupied,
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
 * The stuck state of 2026-12-14, reproduced end to end: the REAL tracker and the REAL send service over one ledger.
 *
 * Send A is a long owner message of ours, typed and never submitted. A phone narrowed the pane, so the draft is
 * taller than the pane and the composer reads `…<tail>` (its prompt row scrolled off the top). Send B is an owner
 * send kept `untyped` behind it. Before the fix `showsOwnText` knew no head clip, so A's draft was "somebody's draft":
 * B stayed `untyped` on every look and `control.send_stuck` was raised at `stuckAlarmMs`. Now one verified Enter
 * finishes A, and B types once.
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
  readonly enters: string[] = [];
  readonly alarms: string[] = [];
  /** What the composer reads, as the pane draws it: `undefined` is empty. */
  draft: string | undefined = `…${LONG_A.slice(-300)}`;
  working = false;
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
    return {
      alive: true,
      dead: false,
      promptReady: !this.working,
      activeWork: this.working,
      ...(this.draft === undefined ? {} : { draft: this.draft }),
    };
  }
  async deliver(_id: SessionId, text: string): Promise<void> {
    if (this.draft !== undefined) throw new SendComposerOccupied(this.draft);
    this.typed.push(text);
  }
  async queue(_id: SessionId, text: string): Promise<SendQueueOutcome> {
    if (this.draft !== undefined) throw new SendComposerOccupied(this.draft);
    this.typed.push(text);
    return 'held';
  }
  /** Once Enter took A, the running turn holds it in its own queue, which is where the tracker finds it. */
  async heldAt(_id: SessionId, text: string): Promise<SendHeldAt | undefined> {
    return this.working && text === LONG_A ? 'queue' : undefined;
  }
  async clearComposer(): Promise<ComposerClearOutcome> {
    this.draft = undefined;
    return 'cleared';
  }
  async submitComposer(): Promise<ComposerSubmitOutcome> {
    this.enters.push(this.draft ?? '');
    this.draft = undefined;
    this.working = true;
    return 'submitted';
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

describe('a tall draft of ours in a narrow pane no longer blocks the send behind it', () => {
  it('finishes it with one verified Enter, types the waiting send once, and raises no stuck alarm', async () => {
    const world = new World();
    for (const record of sends()) world.records.set(record.sendId, record);
    const { tracker } = build(world);
    const { untypedLookMs, stuckAlarmMs } = defaultSendTrackerSettings;

    for (let ms = untypedLookMs; ms <= stuckAlarmMs + untypedLookMs; ms += untypedLookMs) {
      world.nowMs = T0 + ms;
      await tracker.check(ID);
    }

    const resubmitted = world.journal.filter(entry => entry.event === 'control.send_resubmitted');
    should(resubmitted.map(entry => entry.data.sendId)).eql(['send-a']);
    should(world.enters).have.length(1);
    should(world.typed).eql(['and then please run the whole suite']);
    should(world.records.get('send-b')?.untyped).be.undefined();
    should(world.draft).be.undefined();
    should(world.journal.map(entry => entry.event)).not.containEql('control.send_stuck');
    should(world.alarms).be.empty();
  });
});
