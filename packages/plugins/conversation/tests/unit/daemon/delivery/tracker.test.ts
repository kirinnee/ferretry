import type { Instant } from '@ferretry/std';
import { describe, it } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import { turnFileInstruction } from '@ferretry/core-mailbox/contract';
import should from 'should';
import { CHANNEL_WRITE_BUDGET_MS } from '../../../../contract/wire-channel.ts';
import type { ClockPort, SerialExecutor } from '../../../../daemon/seams/ports.ts';
import { parseSessionId, type SessionId } from '../../../../daemon/seams/ferret-id.ts';
import type { SendRecord } from '../../../../daemon/seams/ledger-types.ts';
import {
  defaultSendTrackerSettings,
  type SendEvidenceReading,
  type SendHeldAt,
  type SendPaneObservation,
  SendRetypeWithheld,
  SendDraftRefused,
  type SendRetypeWithholding,
  type SendSettlement,
  type SendTarget,
} from '@ferretry/core-mailbox/contract';
import {
  lookBeforeReading,
  OWED_NOTICE_RETRY_LIMIT,
  SEND_READ_LOOK_BUDGET_MS,
  SendTracker,
} from '../../../../../../core/mailbox/daemon/lib/delivery/index.ts';
import {
  ClaudeObservedInputObserver,
  CodexObservedInputObserver,
} from '../../../../daemon/reader/lib/transcript/observed-input.ts';
import type { ObservedHumanInput, TranscriptInputObserver } from '../../../../daemon/seams/transcript-types.ts';

/**
 * Where a send WENT, decided only from proof.
 *
 * Every case feeds REAL harness record shapes — Claude's `user`, `queue-operation` and
 * `queued_command` records, Codex's `response_item` — through the daemon's own observers, so what is
 * under test is the whole chain from a transcript line to a ledger fate.
 */

const ID = parseSessionId('session-1');
const SENDER = 'session-2';
const T0 = Date.parse('2026-08-01T12:00:00.000Z');
const at = (ms: number): Instant => new Date(T0 + ms).toISOString() as Instant as Instant;

/** Real record shapes, as each harness writes them. */
const claude = {
  user: (text: string, ms: number, uuid = `u-${ms}`) => ({
    type: 'user',
    uuid,
    timestamp: at(ms),
    message: { role: 'user', content: text },
  }),
  enqueue: (text: string, ms: number) => ({
    type: 'queue-operation',
    operation: 'enqueue',
    timestamp: at(ms),
    content: text,
  }),
  dequeue: (text: string, ms: number) => ({
    type: 'queue-operation',
    operation: 'dequeue',
    timestamp: at(ms),
    content: text,
  }),
  remove: (text: string, ms: number) => ({
    type: 'queue-operation',
    operation: 'remove',
    timestamp: at(ms),
    content: text,
  }),
  drained: (text: string, ms: number) => ({
    type: 'attachment',
    uuid: `q-${ms}`,
    timestamp: at(ms),
    attachment: { type: 'queued_command', prompt: text, commandMode: 'prompt', origin: { kind: 'human' } },
  }),
};

const codex = {
  user: (text: string, ms: number, id = `c-${ms}`) => ({
    type: 'response_item',
    timestamp: at(ms),
    payload: { type: 'message', id, role: 'user', content: [{ type: 'input_text', text }] },
  }),
};

function observe(observer: TranscriptInputObserver, records: readonly unknown[]): ObservedHumanInput[] {
  return records.flatMap((record, index) =>
    observer.observe(record, { source: '/t.jsonl', byteOffset: index * 100, byteLength: 100 }),
  );
}

function record(overrides: Partial<SendRecord> = {}): SendRecord {
  return {
    sendId: 'send-1',
    acceptedAt: at(0),
    acceptedTurn: 3,
    path: 'direct',
    message: 'ship it now please',
    matchText: 'ship it now please',
    turn: 4,
    fate: 'accepted',
    attempt: 1,
    attemptAt: at(0),
    senderKind: 'human',
    ...overrides,
  };
}

function pane(overrides: Partial<SendPaneObservation> = {}): SendPaneObservation {
  return { alive: true, dead: false, promptReady: true, activeWork: false, ...overrides };
}

class World {
  readonly records = new Map<string, SendRecord>();
  readonly journal: Array<{ event: string; data: Readonly<Record<string, unknown>> }> = [];
  readonly scheduled: Array<{ id: SessionId; delayMs: number; run: () => void }> = [];
  readonly retyped: string[] = [];
  /** Sends the tracker asked to press Enter for again, and whether that Enter takes. */
  readonly resubmitted: string[] = [];
  enterTakes = false;
  resubmitDeclines = false;
  readonly notices: Array<{ sender: string; recipient: string; record: SendRecord }> = [];
  /** What reached a sender, keyed as the real notifier keys it — a repeated attempt lands once, as in the send service. */
  readonly told = new Set<string>();
  /** Every "it did arrive after all" a sender that had been told otherwise was given. */
  readonly corrections: Array<{ sender: string; sendId: string }> = [];
  /** The notifier throws, so a notice is attempted and not sent. */
  noticeFails = false;
  /** Every stuck alarm the tracker raised: the send, and how long it had waited. */
  readonly alarms: Array<{ sendId: string; waitedMs: number }> = [];
  /** The alarm throws, as a log that cannot be written would. */
  alarmFails = false;
  /** The daemon dies on this write of a notice crossed off a record (1 = the first), before the line is written. */
  crashOnCrossOff: number | undefined;
  private crossOffs = 0;
  reading: SendEvidenceReading = { readable: true, inputs: [] };
  /** Readings handed out first, one per read, before `reading` answers again (the transcript changing between two looks). */
  readings: SendEvidenceReading[] = [];
  /** The sends the MCP server said it forwarded through the Claude channel, and the ones the tracker typed instead. */
  /** Send ids the MCP server CLAIMED, with the instant of the claim (epoch ms). */
  readonly channelClaims = new Map<string, number>();
  /** Runs at the start of every transcript read (a claim granted while the tracker reads, say). */
  onRead: (() => void) | undefined;
  /** When this daemon booted, as an offset in ms from the epoch the tests use (before every send by default). */
  channelBootedAt = -60_000;
  /** Whether the channel was marked broken (a claimed message showed no receipt). */
  channelBroken = false;
  /** The sends the transcript showed Claude receiving (told to the channel). */
  readonly channelReceipts: string[] = [];
  /** When set, the fall back to typing throws this (a failed bind, a refused question, a crash). */
  fallBackFails: Error | undefined;
  readonly fellBack: string[] = [];
  readonly warned: Array<{ message: string; fields: Readonly<Record<string, unknown>> }> = [];
  readFails = false;
  /** What the evidence answers when asked whether the harness went on in another conversation: no, yes, or the look fails. */
  moved: boolean | 'fails' = false;
  readonly movedAsked: string[] = [];
  readonly sinces: string[] = [];
  readonly timers = fixedClock(at(0));
  readOverride: ((index: number) => Promise<SendEvidenceReading>) | undefined;
  readonly judged: Array<Pick<SendRecord, 'attempt' | 'attemptAt'>> = [];
  onRetype: (() => void) | undefined;
  target: SendTarget | undefined = { id: ID, status: 'running', mode: 'auto', turn: 4 };
  pane: SendPaneObservation | undefined = pane();
  inPane: SendHeldAt | false | undefined = false;
  retypeFails = false;
  /** The resend was counted and its keys went, then the transport's answer was lost. */
  retypeFailsAfterKeys = false;
  draftRefused = false;
  /** After the keys: what the service stored for the new attempt (it may settle it), and the error it then threw. */
  afterTyped: ((next: SendRecord) => { stored: SendRecord; error: Error }) | undefined;
  /** The service, re-reading the pane under its lock, refuses to type — and why. */
  withhold: SendRetypeWithholding | undefined;
  /** The service's re-read finds the send held, and proves it queued instead of typing it. */
  retypeFindsHeld = false;
  targetFails = false;
  cancelled = 0;
  nowMs = T0;
  /** The sessions the boot walk covers, and which of them a look has started on, in order. */
  roster: readonly SessionId[] = [ID];
  readonly looked: SessionId[] = [];
  /** When set, each look waits here until the test releases it. */
  readonly holds: Array<() => void> = [];
  holdLooks = false;
  /** The ledger cannot be read at all, so a look and the debt behind it both fail. */
  listFails = false;
  readonly tracker: SendTracker;

  constructor(...initial: SendRecord[]) {
    for (const entry of initial) this.records.set(entry.sendId, entry);
    const serial: SerialExecutor = {
      run: async (_key, work) => await work(),
      runExclusive: async work => await work(),
    };
    const clock: ClockPort = { now: () => new Date(this.nowMs).toISOString() as Instant };
    const booted = (): number => T0 + this.channelBootedAt;
    this.tracker = new SendTracker(
      {
        after: this.timers.after,
        ledger: {
          list: async id => {
            this.looked.push(id);
            if (this.listFails) throw new Error('ledger unreadable');
            if (this.holdLooks) await new Promise<void>(resolve => this.holds.push(resolve));
            return [...this.records.values()];
          },
          settle: async (_id, sendId, patch: SendSettlement, expected) => {
            if (Object.keys(patch).join() === 'noticesOwed' && ++this.crossOffs === this.crashOnCrossOff)
              throw new Error('daemon died');
            const current = this.records.get(sendId);
            if (current === undefined) return undefined;
            if (expected && (current.attempt !== expected.attempt || current.attemptAt !== expected.attemptAt))
              return current;
            const merged: Record<string, unknown> = { ...current, ...patch };
            for (const [key, value] of Object.entries(patch)) if (value === undefined) delete merged[key];
            const next = merged as unknown as SendRecord;
            this.records.set(sendId, next);
            return next;
          },
        },
        evidence: {
          read: async (_id, since) => {
            this.sinces.push(since);
            this.onRead?.();
            if (this.readOverride !== undefined) return await this.readOverride(this.sinces.length);
            if (this.readFails) throw new Error('transcript gone');
            return this.readings.shift() ?? this.reading;
          },
          movedOn: async (_id, since) => {
            this.movedAsked.push(since);
            if (this.moved === 'fails') throw new Error('the folder cannot be listed');
            return this.moved;
          },
        },
        terminal: {
          observe: async () => {
            if (this.pane === undefined) throw new Error('no pane');
            return this.pane;
          },
          heldAt: async () => {
            if (this.inPane === undefined) throw new Error('capture failed');
            return this.inPane === false ? undefined : this.inPane;
          },
        },
        warn: (message, fields) => void this.warned.push({ message, fields }),
        repository: {
          read: async () => {
            if (this.targetFails) throw new Error('session file unreadable');
            return this.target;
          },
          journal: async (_id, event, data) => void this.journal.push({ event, data }),
        },
        channel: {
          claimedAt: (_id, sendId) => this.channelClaims.get(sendId),
          writeBudgetMs: CHANNEL_WRITE_BUDGET_MS,
          get bootedAt() {
            return booted();
          },
          received: (_id, sendId) => void this.channelReceipts.push(sendId),
          broken: () => this.channelBroken,
          fallBackToTyping: async (_id, entry) => {
            if (this.fallBackFails !== undefined) throw this.fallBackFails;
            this.fellBack.push(entry.sendId);
            this.records.set(entry.sendId, { ...entry, path: 'direct', attempt: 1, attemptAt: clock.now() });
          },
        },
        attempts: {
          reattempt: async (_id, sendId, expected) => {
            this.judged.push(expected);
            this.onRetype?.();
            if (this.draftRefused) throw new SendDraftRefused('the composer holds a draft', 'owner draft');
            if (this.retypeFails) throw new Error('pane went away');
            if (this.withhold !== undefined) throw new SendRetypeWithheld('the pane said no', this.withhold);
            const current = this.records.get(sendId) as SendRecord;
            if (this.retypeFindsHeld) {
              const queued = {
                ...current,
                fate: 'queued' as const,
                queuedAt: clock.now(),
                queueProof: 'pane' as const,
              };
              this.records.set(sendId, queued);
              return queued;
            }
            this.retyped.push(sendId);
            // As the service does: a send nothing was typed for keeps its attempt — this is its first typing.
            const next = {
              ...current,
              fate: 'accepted' as const,
              attempt: current.untyped === true ? (current.attempt ?? 1) : (current.attempt ?? 1) + 1,
              attemptAt: clock.now(),
            };
            delete (next as { deadlineAt?: string }).deadlineAt;
            delete (next as { untyped?: boolean }).untyped;
            this.records.set(sendId, next);
            if (this.afterTyped !== undefined) {
              const after = this.afterTyped(next);
              this.records.set(sendId, after.stored);
              throw after.error;
            }
            if (this.retypeFailsAfterKeys) throw new Error('resend answer lost after keys');
            return next;
          },
          // The service's own re-checks are its to test; here an Enter either takes or it does not.
          resubmit: async (_id, sendId) => {
            const current = this.records.get(sendId) as SendRecord;
            if (this.resubmitDeclines) return current;
            this.resubmitted.push(sendId);
            const counted = { ...current, submitNudges: (current.submitNudges ?? 0) + 1 };
            // An Enter that takes re-opens an unconfirmed send, as the service's `entered` does.
            const entered = { ...counted, attemptAt: clock.now() };
            if (entered.fate === 'unaccounted') {
              entered.fate = 'accepted';
              delete (entered as { unaccountedReason?: string }).unaccountedReason;
            }
            this.records.set(sendId, this.enterTakes ? entered : counted);
            if (this.enterTakes) this.inPane = false;
            return this.records.get(sendId);
          },
        },
        notifier: {
          notify: async (sender, recipient, entry) => {
            this.notices.push({ sender, recipient, record: entry });
            if (this.noticeFails) throw new Error('sender unreachable');
            this.told.add(`send-failed:${recipient}:${entry.sendId}`);
          },
          // As the real notifier: a correction goes only to a sender whose failure notice was sent.
          arrived: async (sender, recipient, entry) => {
            if (!this.told.has(`send-failed:${recipient}:${entry.sendId}`)) return;
            this.corrections.push({ sender, sendId: entry.sendId });
            if (this.noticeFails) throw new Error('sender unreachable');
          },
        },
        alarm: {
          stuck: async (_id, entry, waitedMs) => {
            this.alarms.push({ sendId: entry.sendId, waitedMs });
            if (this.alarmFails) throw new Error('log unwritable');
          },
        },
        scheduler: {
          schedule: (id, delayMs, run) => void this.scheduled.push({ id, delayMs, run }),
          cancelAll: () => {
            this.cancelled += 1;
          },
        },
        roster: { sessions: () => this.roster },
        serial,
        clock,
      },
      defaultSendTrackerSettings,
    );
  }

  evidence(observer: TranscriptInputObserver, records: readonly unknown[]): void {
    this.reading = { readable: true, inputs: observe(observer, records) };
  }

  get only(): SendRecord {
    return this.records.get('send-1') as SendRecord;
  }

  get events(): string[] {
    return this.journal.map(entry => entry.event);
  }

  /** Runs the look the tracker last asked the scheduler for — what the daemon's timer would do — and lets it finish. */
  async fireScheduled(): Promise<void> {
    const next = this.scheduled.pop();
    if (next === undefined) throw new Error('nothing was scheduled');
    this.scheduled.length = 0;
    next.run();
    await new Promise<void>(resolve => setTimeout(resolve, 0));
  }

  async checkAt(ms: number): Promise<void> {
    this.nowMs = T0 + ms;
    await this.tracker.check(ID);
  }
}

describe('proving a send delivered', () => {
  it('never watches, retypes or resubmits a passive courtesy, even a stranded row left accepted', async () => {
    for (const fate of ['accepted', 'unaccounted', 'delivered'] as const) {
      const world = new World(
        record({
          passive: true,
          fate,
          path: 'turn-file',
          matchText: 'Read the file /state/turns/turn-004.md now, then follow it.',
          typedNotSent: true,
        }),
      );
      world.inPane = 'composer';
      await world.checkAt(60_000);
      should(world.resubmitted).be.empty();
      should(world.retyped).be.empty();
      should(world.scheduled).be.empty();
    }
  });
  it('cites the Claude user record that carries it, and never claims a record twice', async () => {
    const world = new World(record(), record({ sendId: 'send-2', acceptedAt: at(500), attemptAt: at(500) }));
    world.evidence(new ClaudeObservedInputObserver(), [
      claude.user('ship it now please', -60_000, 'older'),
      claude.user('ship it now please', 400, 'first'),
      claude.user('ship it now please', 900, 'second'),
    ]);

    await world.checkAt(1_000);

    should(world.only).match({
      fate: 'delivered',
      fateAt: at(1_000),
      evidence: { key: 'first', kind: 'chat.user', proof: 'normal-user-record', tier: 'exact-text', matchedTurn: 4 },
    });
    should(world.records.get('send-2')?.evidence?.key).equal('second');
    should(world.events).eql(['control.send_delivered', 'control.send_delivered']);
    should(world.scheduled).be.empty();
  });

  it('proves a Codex send from its response_item, a drained Claude queue, and a turn-file instruction', async () => {
    const codexWorld = new World(record());
    codexWorld.evidence(new CodexObservedInputObserver(), [codex.user('ship it now please', 300, 'item-1')]);
    await codexWorld.checkAt(1_000);
    const drained = new World(record({ path: 'native-inline' }));
    drained.evidence(new ClaudeObservedInputObserver(), [
      claude.remove('ship it now please', 700),
      claude.drained('ship it now please', 800),
    ]);
    await drained.checkAt(1_000);
    const turnFile = new World(record({ path: 'turn-file', matchText: 'Read /state/turns/turn-004.md and do it' }));
    turnFile.evidence(new ClaudeObservedInputObserver(), [
      claude.user('<ide_context/>\nRead /state/turns/turn-004.md and do it', 300),
    ]);
    await turnFile.checkAt(1_000);

    should(codexWorld.only.evidence).match({ key: 'item-1', kind: 'response_item', harness: 'codex' });
    should(drained.only.evidence).match({ kind: 'queued_command', proof: 'native-queue-drain' });
    should(turnFile.only.evidence?.tier).equal('turn-instruction');
  });

  it('does not let a short message be proven by a longer record that merely contains it', async () => {
    const world = new World(record({ message: 'ok', matchText: 'ok' }));
    world.evidence(new ClaudeObservedInputObserver(), [claude.user('ok, but first explain why', 300)]);
    await world.checkAt(1_000);

    should(world.only.fate).equal('accepted');
    should(world.scheduled.at(-1)?.delayMs).equal(59_000);
  });
});

describe('proving a send queued', () => {
  it('moves to queued on Claude’s own enqueue record, then delivered once dequeued into a user turn', async () => {
    const world = new World(record({ path: 'native-inline' }));
    world.evidence(new ClaudeObservedInputObserver(), [claude.enqueue('ship it now please', 200)]);
    await world.checkAt(1_000);
    const queued = world.only;
    world.evidence(new ClaudeObservedInputObserver(), [
      claude.enqueue('ship it now please', 200),
      claude.dequeue('ship it now please', 5_000),
      claude.user('ship it now please', 5_001, 'later'),
    ]);
    await world.checkAt(6_000);

    should(queued).match({ fate: 'queued', queueProof: 'transcript', queuedAt: at(200) });
    should(world.only).match({ fate: 'delivered', evidence: { key: 'later' } });
    should(world.events).eql(['control.send_queued', 'control.send_delivered']);
  });

  it('never calls a send queued on a busy pane alone', async () => {
    const world = new World(record({ path: 'native-inline' }));
    world.pane = pane({ activeWork: true, promptReady: false });
    await world.checkAt(1_000);

    should(world.only.fate).equal('accepted');
  });
});

describe('a send past its deadline', () => {
  it('waits, without spending an attempt, while Claude is still holding it behind a busy turn', async () => {
    const world = new World(record({ path: 'native-inline' }));
    world.pane = pane({ activeWork: true, promptReady: false });
    world.evidence(new ClaudeObservedInputObserver(), [claude.enqueue('ship it now please', 200)]);

    await world.checkAt(61_000);

    should(world.only).match({ fate: 'queued', attempt: 1, deadlineAt: at(121_000) });
    should(world.retyped).be.empty();
    should(world.scheduled.at(-1)?.delayMs).equal(60_000);
  });

  it('waits while a Codex pane still shows the message held in its queue', async () => {
    const world = new World(record({ path: 'native-inline', fate: 'queued', queueProof: 'pane' }));
    world.pane = pane({ activeWork: true, promptReady: false });
    world.inPane = 'queue';
    world.evidence(new CodexObservedInputObserver(), []);

    await world.checkAt(61_000);

    should(world.only).match({ fate: 'queued', deadlineAt: at(121_000) });
  });

  it('reports a message held past the ceiling as unconfirmed, never as lost', async () => {
    const world = new World(record({ fate: 'queued', deadlineAt: at(7_200_000) }));
    world.inPane = 'queue';

    await world.checkAt(7_200_000);

    should(world.only).match({ fate: 'unaccounted', unaccountedReason: 'timeout', retryable: false });
  });

  it('re-attempts a human send ONCE when proven absent, then times it out with a retry offered', async () => {
    const world = new World(record());
    world.evidence(new ClaudeObservedInputObserver(), []);

    await world.checkAt(60_000);
    const retried = world.only;
    await world.checkAt(120_000);

    should(retried).match({ fate: 'accepted', attempt: 2 });
    should(world.retyped).eql(['send-1']);
    should(world.only).match({ fate: 'timed_out', unaccountedReason: 'not_delivered', retryable: true, attempt: 2 });
    should(world.events).eql(['control.send_timed_out']);
    should(world.notices).be.empty();
  });

  it('never types a send again, nor calls it failed, while the harness went on in another conversation (a /clear)', async () => {
    const world = new World(record());
    world.evidence(new ClaudeObservedInputObserver(), []);
    world.moved = true;

    await world.checkAt(60_000);

    // The conversation read never shows what was said after the /clear: "not in it" is no proof. Said as "may still have
    // landed" (the send-again button), and nothing was typed.
    should(world.only).match({ fate: 'unaccounted', unaccountedReason: 'transcript_unreadable' });
    should(world.retyped).be.empty();
    should(world.movedAsked).have.length(1);
  });

  it('reads a look that cannot be made as the same doubt, not as "nothing newer"', async () => {
    const world = new World(record());
    world.evidence(new ClaudeObservedInputObserver(), []);
    world.moved = 'fails';

    await world.checkAt(60_000);

    should(world.only).match({ fate: 'unaccounted', unaccountedReason: 'transcript_unreadable' });
    should(world.retyped).be.empty();
  });

  it('keeps waiting while Claude holds the message, though another conversation began: the doubt replaces only "proven absent"', async () => {
    const world = new World(record({ path: 'native-inline' }));
    world.pane = pane({ activeWork: true, promptReady: false });
    world.evidence(new ClaudeObservedInputObserver(), [claude.enqueue('ship it now please', 200)]);
    world.moved = true;

    await world.checkAt(61_000);

    should(world.only).match({ fate: 'queued', attempt: 1, deadlineAt: at(121_000) });
    should(world.retyped).be.empty();
    // Asked only when absence is about to be said: never while the message is held.
    should(world.movedAsked).be.empty();
  });

  it('names a Claude queue entry let go of without a user turn as discarded', async () => {
    const world = new World(record({ path: 'native-inline', attempt: 2 }));
    world.evidence(new ClaudeObservedInputObserver(), [
      claude.enqueue('ship it now please', 200),
      claude.remove('ship it now please', 400),
    ]);

    await world.checkAt(120_000);

    should(world.only).match({ fate: 'timed_out', unaccountedReason: 'composer_discarded' });
  });

  it('keeps an unknown retype failure unconfirmed instead of claiming no keys could have gone', async () => {
    // SendRetypeWithheld is the explicit BEFORE-KEY refusal: busy/held wait, unreadable stays
    // unconfirmed (those paths are tested below). A plain Error carries no such guarantee,
    // even when this fake happens to throw before writing its key counter.
    const world = new World(record());
    world.retypeFails = true;

    await world.checkAt(60_000);

    should(world.only).match({
      fate: 'unaccounted',
      unaccountedReason: 'landing_unconfirmed',
      attempt: 1,
      retryable: false,
    });
  });

  it('waits — never settles — while a long transcript is still being read, then proves the send', async () => {
    const world = new World(record());
    world.reading = { readable: false, catchingUp: true, inputs: [] };

    await world.checkAt(60_000);
    should(world.only).match({ fate: 'accepted', attempt: 1 });
    should(world.events).not.containEql('control.send_unaccounted');
    should(world.retyped).be.empty();

    world.evidence(new ClaudeObservedInputObserver(), [claude.user('ship it now please', 30_000)]);
    await world.checkAt(130_000);
    should(world.only.fate).equal('delivered');
  });

  it('cannot prove absence from an unreadable transcript, a failed pane read, or a failed capture', async () => {
    const unreadable = new World(record());
    unreadable.reading = { readable: false, inputs: [] };
    await unreadable.checkAt(60_000);
    const thrown = new World(record());
    thrown.readFails = true;
    await thrown.checkAt(60_000);
    const noPane = new World(record());
    noPane.pane = undefined;
    await noPane.checkAt(60_000);
    const noCapture = new World(record());
    noCapture.inPane = undefined;
    await noCapture.checkAt(60_000);

    should(unreadable.only).match({
      fate: 'unaccounted',
      unaccountedReason: 'transcript_unreadable',
      retryable: false,
    });
    should(thrown.only.unaccountedReason).equal('transcript_unreadable');
    should(noPane.only.unaccountedReason).equal('pane_unreadable');
    should(noCapture.only.unaccountedReason).equal('pane_unreadable');
    should(unreadable.events).eql(['control.send_unaccounted']);
  });

  it('says a dialog on screen blocked the send, rather than that the transcript was unreadable', async () => {
    // A harness parked on a one-shot dialog writes no transcript at all: "unreadable" was true and useless.
    const NUDGE = 'Make auto mode your default permission mode?';
    const noTranscript = new World(record());
    noTranscript.reading = { readable: false, inputs: [] };
    noTranscript.pane = pane({ promptReady: false, blockingPrompt: NUDGE });
    await noTranscript.checkAt(60_000);
    // With a transcript, the dialog still means nothing will land — and a retype would type into it.
    const readable = new World(record());
    readable.pane = pane({ promptReady: false, blockingPrompt: NUDGE });
    await readable.checkAt(60_000);
    // An unreadable transcript whose pane cannot be read either stays what it was.
    const blind = new World(record());
    blind.reading = { readable: false, inputs: [] };
    blind.pane = undefined;
    await blind.checkAt(60_000);

    should(noTranscript.only).match({ fate: 'unaccounted', unaccountedReason: 'blocked_by_prompt', retryable: false });
    should(readable.only).match({ fate: 'unaccounted', unaccountedReason: 'blocked_by_prompt', attempt: 1 });
    should(blind.only.unaccountedReason).equal('transcript_unreadable');
  });

  it('says the transcript was never proven, which a restart fixes and a re-send does not', async () => {
    // The owner's Codex session: typed into the pane, answered there, and no rollout it could prove.
    const unbound = new World(record());
    unbound.reading = { readable: false, unbound: true, inputs: [] };
    await unbound.checkAt(60_000);
    // A dialog on screen is still the more useful thing to say.
    const blocked = new World(record());
    blocked.reading = { readable: false, unbound: true, inputs: [] };
    blocked.pane = pane({ promptReady: false, blockingPrompt: 'Trust this folder?' });
    await blocked.checkAt(60_000);

    should(unbound.only).match({ fate: 'unaccounted', unaccountedReason: 'transcript_unbound', retryable: false });
    should(blocked.only.unaccountedReason).equal('blocked_by_prompt');
  });

  it('calls a typed send whose session ended or whose pane is gone unconfirmed, never not delivered', async () => {
    // A harness queue holding it at a restart delivers it all the same: the lead read tremaine's
    // message on 2026-10-30, and the owner's phone said "not delivered".
    const ended = new World(record());
    ended.target = { id: ID, status: 'stopped', mode: 'auto', turn: 4 };
    await ended.checkAt(60_000);
    const vanished = new World(record());
    vanished.target = undefined;
    await vanished.checkAt(60_000);
    const dead = new World(record());
    dead.pane = pane({ dead: true });
    await dead.checkAt(60_000);

    for (const world of [ended, vanished, dead])
      should(world.only).match({ fate: 'unaccounted', unaccountedReason: 'ferret_ended', retryable: false });
  });

  it('times out a send nothing was ever typed for when its session ends: that one is proven absent', async () => {
    const world = new World(record({ untyped: true }));
    world.target = { id: ID, status: 'stopped', mode: 'auto', turn: 4 };

    await world.checkAt(60_000);

    should(world.only).match({ fate: 'timed_out', unaccountedReason: 'ferret_ended', retryable: false });
  });
});

describe('an agent-to-agent send', () => {
  const agentSend = () => record({ senderKind: 'agent', from: SENDER, fromName: 'hadi' });

  it('waits for a known before-key draft refusal and spends its one resend only after the draft clears', async () => {
    const world = new World(agentSend());
    world.draftRefused = true;
    await world.checkAt(15_000);
    should(world.only).match({ fate: 'accepted', attempt: 1 });
    should(world.retyped).be.empty();
    should(world.notices).be.empty();
    world.draftRefused = false;
    await world.checkAt(75_000);
    await world.checkAt(90_000);
    should(world.retyped).eql(['send-1']);
    should(world.only).match({ fate: 'timed_out', attempt: 2 });
  });

  it('checks fresh transcript proof immediately before a resend: late delivery, a queued copy or an unreadable read withhold keys', async () => {
    for (const outcome of ['delivered', 'queued', 'unreadable'] as const) {
      const world = new World(agentSend());
      const inputs =
        outcome === 'delivered'
          ? observe(new CodexObservedInputObserver(), [codex.user(world.only.message, 14_999)])
          : outcome === 'queued'
            ? observe(new ClaudeObservedInputObserver(), [claude.enqueue(world.only.message, 14_999)])
            : [];
      world.readings = [
        { readable: true, inputs: [] },
        { readable: outcome !== 'unreadable', inputs },
      ];
      await world.checkAt(15_000);
      should(world.retyped).be.empty();
      should(world.notices).be.empty();
      should(world.only.fate).equal(outcome === 'delivered' ? 'delivered' : 'accepted');
      should(world.only.attempt).equal(1);
    }
  });

  it('settles all receipts found by the fresh read, including a receipt shared by two sends', async () => {
    for (const merged of [true, false]) {
      const a = { ...agentSend(), message: 'hi', matchText: 'hi' };
      const b = { ...agentSend(), sendId: 'send-2', message: 'hello', matchText: 'hello' };
      const world = new World(a, b);
      const inputs = observe(
        new CodexObservedInputObserver(),
        merged ? [codex.user('hihello', 14_999)] : [codex.user('hi', 14_998), codex.user('hello', 14_999)],
      );
      world.readings = [
        { readable: true, inputs: [] },
        { readable: true, inputs },
      ];
      await world.checkAt(15_000);
      should(world.retyped).be.empty();
      should(world.notices).be.empty();
      for (const row of world.records.values()) should(row).match({ fate: 'delivered', attempt: 1 });
      should(world.sinces).have.length(2);
    }
  });

  it('withholds a resend after a torn merged settlement or an indistinguishable equal message', async () => {
    for (const mode of ['merged', 'equal', 'short'] as const) {
      const first = mode === 'short' ? 'hi' : 'first long message';
      const a = { ...agentSend(), message: first, matchText: first };
      const text = mode === 'equal' ? a.message : mode === 'short' ? 'hello' : 'second long message';
      const b = { ...agentSend(), sendId: 'send-2', message: text, matchText: text };
      const inputs = observe(new CodexObservedInputObserver(), [
        codex.user(mode === 'equal' ? text : a.message + text, 1),
      ]);
      const landed = new World(a, b);
      landed.reading = { readable: true, inputs };
      await landed.checkAt(2_000);
      const deliveredA = landed.records.get(a.sendId);
      if (deliveredA?.evidence === undefined) throw new Error('fixture has no receipt');
      const world = new World(deliveredA, b);
      world.reading = { readable: true, inputs };
      await world.checkAt(15_000);
      should(world.records.get(b.sendId)).match({ fate: 'accepted', attempt: 1 });
      should(world.retyped).be.empty();
      await world.checkAt(defaultSendTrackerSettings.holdLimitMs);
      should(world.records.get(b.sendId)).match({ fate: 'unaccounted', attempt: 1, retryable: false });
      should(world.retyped).be.empty();
    }
  });

  it('does not write or notify over a forced Retry during a timed-out read, below or at the ceiling', async () => {
    for (const now of [15_000, defaultSendTrackerSettings.holdLimitMs]) {
      const world = new World(agentSend());
      world.readOverride = async index =>
        index === 2 ? await new Promise<SendEvidenceReading>(() => {}) : { readable: true, inputs: [] };
      const checking = world.checkAt(now);
      for (let i = 0; i < 100 && world.sinces.length < 2; i++) await Promise.resolve();
      should(world.sinces).have.length(2);
      const newer = { ...world.only, attempt: 2, attemptAt: at(now), deadlineAt: at(now + 900_000) };
      world.records.set('send-1', newer);
      await world.timers.advance(5_000);
      await checking;
      should(world.only).eql(newer);
      should(world.journal).be.empty();
      should(world.notices).be.empty();
      should(world.retyped).be.empty();
    }
  });

  it('does not apply stale error settlement or hold-off after a newer attempt takes the retry lane', async () => {
    for (const outcome of ['throw', 'unreadable', 'busy'] as const) {
      const world = new World(agentSend());
      let newer = world.only;
      world.onRetype = () => {
        newer = { ...world.only, attempt: 2, attemptAt: at(14_000), deadlineAt: at(900_000) };
        world.records.set('send-1', newer);
      };
      world.retypeFails = outcome === 'throw';
      world.withhold = outcome === 'throw' ? undefined : outcome;
      await world.checkAt(15_000);
      should(world.only).eql(newer);
      should(world.journal).be.empty();
      should(world.notices).be.empty();
    }
  });

  it('passes the exact attempt whose absence it judged to the send lock', async () => {
    const world = new World(agentSend());
    await world.checkAt(15_000);
    should(world.judged).have.length(1);
    should(world.judged[0]).match({ attempt: 1, attemptAt: at(0) });
    should(world.timers.pending()).equal(0);
  });

  it('keeps another send held when this look has already found its fresh queue receipt', async () => {
    const a = agentSend();
    const b = { ...agentSend(), sendId: 'send-2', message: 'hello', matchText: 'hello' };
    const world = new World(a, b);
    world.readings = [
      { readable: true, inputs: [] },
      { readable: true, inputs: observe(new ClaudeObservedInputObserver(), [claude.enqueue(b.message, 14_999)]) },
    ];
    await world.checkAt(15_000);
    should(world.retyped).eql(['send-1']);
    should(world.records.get(b.sendId)).match({ fate: 'queued', attempt: 1 });
    should(world.sinces).have.length(2);
  });

  it('bounds a fresh read at five seconds, proceeds with the next send and ignores a late answer', async () => {
    const a = agentSend();
    const b = { ...agentSend(), sendId: 'send-2', message: 'hello', matchText: 'hello' };
    const c = { ...b, sendId: 'send-3', message: 'third message', matchText: 'third message' };
    const world = new World(a, b, c);
    let late: (value: SendEvidenceReading) => void = () => should.fail('', '', 'fresh read never started');
    world.readOverride = async index =>
      index === 2
        ? await new Promise(resolve => {
            late = resolve;
          })
        : { readable: true, inputs: [] };
    const checking = world.checkAt(15_000);
    for (let i = 0; i < 100 && world.sinces.length < 2; i++) await Promise.resolve();
    should(world.sinces).have.length(2);
    await world.timers.advance(4_999);
    should(world.retyped).be.empty();
    await world.timers.advance(1);
    await checking;
    should(world.records.get(a.sendId)).match({ fate: 'accepted', attempt: 1, deadlineAt: at(75_000) });
    should(world.retyped).be.empty();
    should(world.sinces).have.length(2);
    should(world.records.get(b.sendId)).match({ fate: 'accepted', attempt: 1 });
    should(world.records.get(c.sendId)).match({ fate: 'accepted', attempt: 1 });
    const before = [...world.records.values()];
    late({ readable: true, inputs: observe(new CodexObservedInputObserver(), [codex.user(a.message, 14_999)]) });
    await Promise.resolve();
    await Promise.resolve();
    should([...world.records.values()]).eql(before);
    should(world.notices).be.empty();
    await world.checkAt(75_000);
    should(world.sinces.length).be.above(3);
    should(world.retyped).eql(['send-1', 'send-2', 'send-3']);
  });

  it('refuses a resend from a vanished or changed ledger row and waits when the final read throws', async () => {
    const vanished = new World(agentSend());
    vanished.onRead = () => vanished.records.delete('send-1');
    await should(vanished.checkAt(15_000)).be.rejectedWith('the send disappeared before its resend');
    should(vanished.retyped).be.empty();
    should(vanished.notices).be.empty();
    for (const change of [{ fate: 'cancelled' as const }, { attempt: 2 }, { attemptAt: at(1) }]) {
      const world = new World(agentSend());
      world.onRead = () => world.records.set('send-1', { ...world.only, ...change });
      await world.checkAt(15_000);
      should(world.retyped).be.empty();
    }
    const unreadable = new World(agentSend());
    let reads = 0;
    unreadable.onRead = () => {
      if (++reads === 2) unreadable.readFails = true;
    };
    await unreadable.checkAt(15_000);
    should(unreadable.retyped).be.empty();
    should(unreadable.only).match({ fate: 'accepted', attempt: 1 });
  });

  it('resends ONCE after its lease, only while proven absent, then returns it to the sender (once)', async () => {
    const world = new World(agentSend());
    world.evidence(new CodexObservedInputObserver(), []);

    await world.checkAt(15_000);
    should(world.scheduled.at(-1)?.delayMs).equal(2_000);
    await world.checkAt(30_000);
    // Later looks find it settled: no third typing, and the sender is not told twice.
    await world.checkAt(60_000);
    await world.checkAt(75_000);

    should(world.retyped).eql(['send-1']);
    should(world.only).match({ fate: 'timed_out', attempt: 2, unaccountedReason: 'not_delivered' });
    should(world.notices).have.length(1);
    should(world.notices[0]).match({ sender: SENDER, recipient: ID, record: { fate: 'timed_out' } });
  });

  it('stops re-attempting the moment the transcript proves it arrived', async () => {
    const world = new World(agentSend());
    world.evidence(new CodexObservedInputObserver(), []);
    await world.checkAt(15_000);
    world.evidence(new CodexObservedInputObserver(), [codex.user('ship it now please', 16_000)]);
    await world.checkAt(30_000);

    should(world.retyped).eql(['send-1']);
    should(world.only.fate).equal('delivered');
    should(world.notices).be.empty();
  });

  it('keeps the one-resend budget after a restart, including a crash after reserving the resend', async () => {
    const before = new World(agentSend());
    await before.checkAt(15_000);
    should(before.only.attempt).equal(2);
    // The real send service persists this attempt BEFORE any keys, so a crash before or after typing
    // has the same conservative budget on boot: an uncertain attempt is spent, never a third copy.
    const boot = new World(before.only);
    await boot.checkAt(30_000);
    await boot.checkAt(60_000);
    should(boot.retyped).be.empty();
    should(boot.only).match({ fate: 'timed_out', attempt: 2 });
    should(boot.only.message).equal(before.only.message);
    should(boot.notices).have.length(1);
    const reboot = new World(boot.only);
    await reboot.checkAt(75_000);
    should(reboot.retyped).be.empty();
    should(reboot.notices).be.empty();
  });

  it('never spends its resend while a proof is missing or a held copy could still arrive', async () => {
    for (const blocked of ['transcript', 'capture', 'dialog', 'composer', 'queue', 'person', 'ended'] as const) {
      const world = new World(agentSend());
      if (blocked === 'transcript') world.reading = { readable: false, inputs: [] };
      if (blocked === 'capture') world.inPane = undefined;
      if (blocked === 'dialog') world.pane = pane({ blockingPrompt: 'Allow?' });
      if (blocked === 'composer') world.inPane = 'composer';
      if (blocked === 'queue')
        world.evidence(new ClaudeObservedInputObserver(), [claude.enqueue(world.only.message, 1)]);
      if (blocked === 'person') world.withhold = 'busy';
      if (blocked === 'ended') world.target = { ...world.target!, status: 'stopped' };
      await world.checkAt(15_000);
      should(world.retyped).be.empty();
      // When it is finally safe and absence CAN be proved, there is only one resend left.
      if (blocked === 'composer' || blocked === 'queue' || blocked === 'person') {
        world.inPane = false;
        world.withhold = undefined;
        world.reading = { readable: true, inputs: [] };
        await world.checkAt(75_000);
        await world.checkAt(90_000);
        should(world.retyped).eql(['send-1']);
        should(world.only).match({ fate: 'timed_out', attempt: 2 });
      }
    }
  });

  it('tells the sender when its message could be proven neither way', async () => {
    const world = new World(agentSend());
    world.reading = { readable: false, inputs: [] };

    await world.checkAt(15_000);

    should(world.notices[0]?.record).match({ fate: 'unaccounted', unaccountedReason: 'transcript_unreadable' });
  });

  it('settles its own open second attempt as unconfirmed, with its notice, after a lost resend answer', async () => {
    const world = new World(agentSend());
    world.retypeFailsAfterKeys = true;
    await world.checkAt(15_000);
    should(world.only).match({ fate: 'unaccounted', attempt: 2, unaccountedReason: 'landing_unconfirmed' });
    should(world.retyped).eql(['send-1']);
    should(world.notices).have.length(1);
    await world.checkAt(60_000);
    await world.checkAt(600_000);
    should(world.retyped).eql(['send-1']);
    should(world.notices).have.length(1);
  });

  const landingUnconfirmed = (next: SendRecord) => ({
    stored: {
      ...next,
      fate: 'unaccounted' as const,
      fateAt: next.attemptAt,
      unaccountedReason: 'landing_unconfirmed' as const,
      retryable: undefined,
    },
    error: new Error('typed, landing unconfirmed'),
  });

  describe('a resend the service stored as unconfirmed before it threw', () => {
    it('tells an agent sender exactly once, however often it is looked at, and never types a third time', async () => {
      const world = new World(agentSend());
      world.afterTyped = landingUnconfirmed;
      for (const ms of [15_000, 60_000, 600_000, 3_600_000]) await world.checkAt(ms);
      should(world.retyped).eql(['send-1']);
      should(world.notices).have.length(1);
      should(world.notices[0]).match({ sender: SENDER, recipient: ID, record: { attempt: 2, fate: 'unaccounted' } });
      should(world.only).match({ attempt: 2, unaccountedReason: 'landing_unconfirmed' });
      should(world.only.noticesOwed).be.undefined();
      should(world.events.filter(event => event === 'control.send_unaccounted')).have.length(0);
    });

    it('(a) keeps the debt when the notice cannot be sent, and a later look pays it once', async () => {
      const world = new World(agentSend());
      world.afterTyped = landingUnconfirmed;
      world.noticeFails = true;
      await world.checkAt(15_000);
      should(world.only.noticesOwed).eql([{ from: SENDER, sendId: 'send-1' }]);
      world.noticeFails = false;
      await world.checkAt(60_000);
      await world.checkAt(600_000);
      should(world.only.noticesOwed).be.undefined();
      should(world.notices.filter(entry => entry.record.attempt === 2 && world.told.size > 0)).not.be.empty();
      should(world.told.size).equal(1);
    });

    it('(b) settles its own still-open second attempt as unconfirmed, with its notice', async () => {
      const world = new World(agentSend());
      world.afterTyped = next => ({ stored: { ...next, deadlineAt: at(900_000) }, error: new Error('answer lost') });
      await world.checkAt(15_000);
      should(world.only).match({ attempt: 2, fate: 'unaccounted', unaccountedReason: 'landing_unconfirmed' });
      should(world.notices).have.length(1);
      should(world.events.filter(event => event === 'control.send_unaccounted')).have.length(1);
    });

    it('(c) settles the old attempt as before when the service never stored a new one', async () => {
      const world = new World(agentSend());
      world.retypeFails = true;
      await world.checkAt(15_000);
      should(world.only).match({ attempt: 1, fate: 'unaccounted', unaccountedReason: 'landing_unconfirmed' });
      should(world.notices).have.length(1);
    });

    it('(d) leaves a newer attempt that is not this lease’s own alone, and never tells', async () => {
      for (const attempt of [3, 2]) {
        const world = new World(agentSend());
        world.afterTyped = next => ({
          // A person's Retry: either a further attempt, or one made before this typing began.
          stored: { ...next, attempt, attemptAt: attempt === 3 ? next.attemptAt : at(14_000), deadlineAt: at(900_000) },
          error: new Error('answer lost'),
        });
        await world.checkAt(15_000);
        should(world.only).match({ attempt, fate: 'accepted' });
        should(world.notices).be.empty();
        should(world.events).not.containEql('control.send_unaccounted');
      }
    });

    it('tells nothing when its own second attempt was cancelled or delivered meanwhile', async () => {
      for (const fate of ['cancelled', 'delivered'] as const) {
        const world = new World(agentSend());
        world.afterTyped = next => ({ stored: { ...next, fate }, error: new Error('answer lost') });
        await world.checkAt(15_000);
        await world.checkAt(60_000);
        should(world.only.fate).equal(fate);
        should(world.only.noticesOwed).be.undefined();
        should(world.notices).be.empty();
      }
    });

    it('tells a person’s send nothing: only an agent sender has an audience', async () => {
      const world = new World(record());
      world.afterTyped = landingUnconfirmed;
      await world.checkAt(15_000);
      await world.checkAt(60_000);
      should(world.notices).be.empty();
      should(world.only.noticesOwed).be.undefined();
    });
  });

  it('does not skip its own look when another row’s delivery meets a changed attempt', async () => {
    const world = new World(agentSend(), {
      ...agentSend(),
      sendId: 'send-2',
      message: 'hello',
      matchText: 'hello',
    });
    const inputs = observe(new CodexObservedInputObserver(), [codex.user('hello', 14_999)]);
    let reads = 0;
    world.onRead = () => {
      // The second read is the fresh one: while it is read, a person's Retry takes send-2 to a new attempt.
      if (++reads === 2)
        world.records.set('send-2', {
          ...(world.records.get('send-2') as SendRecord),
          attempt: 2,
          attemptAt: at(14_000),
        });
    };
    world.readings = [
      { readable: true, inputs: [] },
      { readable: true, inputs },
    ];
    await world.checkAt(15_000);
    should(world.retyped).eql(['send-1']);
    should(world.records.get('send-2')).match({ attempt: 2, fate: 'accepted' });
  });
});

describe('a combined send that fails', () => {
  const combined = () =>
    record({
      senderKind: 'agent',
      from: SENDER,
      batch: [
        { queueId: 'send-1', from: SENDER },
        { queueId: 'q-2', from: 'session-3' },
        { queueId: 'q-3', from: SENDER },
      ],
    });

  it('tells every sender whose message was in it, each under its own message id', async () => {
    const world = new World(combined());
    world.reading = { readable: false, inputs: [] };

    await world.checkAt(15_000);

    should(world.notices.map(notice => [notice.sender, notice.record.sendId])).eql([
      [SENDER, 'send-1'],
      ['session-3', 'q-2'],
      [SENDER, 'q-3'],
    ]);
    should(world.notices.every(notice => notice.record.fate === 'unaccounted')).be.true();
  });

  it('tells them once more after a restart re-derives the failure, under the same ids so the notice dedupes', async () => {
    const world = new World(combined());
    world.reading = { readable: false, inputs: [] };
    await world.checkAt(15_000);
    const first = world.notices.map(notice => notice.record.sendId);
    world.notices.length = 0;
    world.records.set('send-1', combined());

    await world.checkAt(15_000);

    should(world.notices.map(notice => notice.record.sendId)).eql(first);
  });

  it('still tells the one sender of an ordinary send', async () => {
    const world = new World(record({ senderKind: 'agent', from: SENDER }));
    world.reading = { readable: false, inputs: [] };

    await world.checkAt(15_000);

    should(world.notices.map(notice => [notice.sender, notice.record.sendId])).eql([[SENDER, 'send-1']]);
  });
});

describe('a failure notice a crash interrupted', () => {
  const owedAll = [
    { from: SENDER, sendId: 'send-1' },
    { from: 'session-3', sendId: 'q-2' },
    { from: SENDER, sendId: 'q-3' },
  ];
  const combined = () =>
    record({
      senderKind: 'agent',
      from: SENDER,
      batch: [
        { queueId: 'send-1', from: SENDER },
        { queueId: 'q-2', from: 'session-3' },
        { queueId: 'q-3', from: SENDER },
      ],
    });
  // A revive-carried send has no composer to look in, so the only look it asks for is the debt's own.
  const quiet = () => ({ ...combined(), path: 'revive' as const });
  const keys = (...sendIds: string[]) => sendIds.map(sendId => `send-failed:${ID}:${sendId}`);
  const reboot = async (world: World) => {
    world.notices.length = 0;
    world.crashOnCrossOff = undefined;
    world.noticeFails = false;
    await world.tracker.check(ID);
  };

  it('writes the debt with the fate, so a notice that cannot be sent is still owed afterwards', async () => {
    const world = new World(combined());
    world.reading = { readable: false, inputs: [] };
    world.noticeFails = true;

    await world.checkAt(15_000);

    should(world.only).match({ fate: 'unaccounted' });
    should(world.only.noticesOwed).eql(owedAll);
    should(world.told.size).equal(0);
  });

  it('crash after the fate, before any notice: a reboot tells every member once and clears the debt', async () => {
    const world = new World(combined());
    world.reading = { readable: false, inputs: [] };
    world.noticeFails = true;
    await world.checkAt(15_000);
    world.notices.length = 0;
    world.noticeFails = false;

    await world.tracker.check(ID);

    should(world.notices.map(notice => [notice.sender, notice.record.sendId])).eql([
      [SENDER, 'send-1'],
      ['session-3', 'q-2'],
      [SENDER, 'q-3'],
    ]);
    should(world.notices.every(notice => notice.record.fate === 'unaccounted')).be.true();
    should([...world.told]).eql(keys('send-1', 'q-2', 'q-3'));
    should(world.only.noticesOwed).be.undefined();
  });

  it('crash mid-loop: a reboot tells only the members not yet crossed off, and nobody twice', async () => {
    const world = new World(combined());
    world.reading = { readable: false, inputs: [] };
    world.crashOnCrossOff = 2;
    await world.checkAt(15_000).catch(() => undefined);
    // send-1 was told and crossed off; q-2 was told but the daemon died before it was crossed off.
    should(world.only.noticesOwed).eql(owedAll.slice(1));
    should([...world.told]).eql(keys('send-1', 'q-2'));

    await reboot(world);

    should(world.notices.map(notice => notice.record.sendId)).eql(['q-2', 'q-3']);
    should([...world.told]).eql(keys('send-1', 'q-2', 'q-3'));
    should(world.only.noticesOwed).be.undefined();
  });

  it('a boot that finds nothing owed stays quiet, however many times it looks', async () => {
    const world = new World(combined());
    world.reading = { readable: false, inputs: [] };
    await world.checkAt(15_000);
    world.notices.length = 0;

    await world.tracker.check(ID);
    await world.tracker.check(ID);

    should(world.notices).be.empty();
  });

  it('keeps quiet for final records that owe nothing, and for one delivered after the failure was written', async () => {
    const settled = record({ sendId: 'a', senderKind: 'agent', from: SENDER, fate: 'timed_out', fateAt: at(10_000) });
    const delivered = record({
      sendId: 'b',
      senderKind: 'agent',
      from: SENDER,
      fate: 'delivered',
      noticesOwed: [{ from: SENDER, sendId: 'b' }],
    });
    const world = new World(settled, delivered);

    await world.tracker.check(ID);

    should(world.notices).be.empty();
  });

  it('crosses a debt off when the send turns out to have been delivered', async () => {
    const world = new World(combined());
    world.reading = { readable: false, inputs: [] };
    world.noticeFails = true;
    await world.checkAt(15_000);
    world.evidence(new ClaudeObservedInputObserver(), [claude.user('ship it now please', 400, 'late')]);
    world.notices.length = 0;
    world.noticeFails = false;

    await world.checkAt(16_000);

    should(world.only.fate).equal('delivered');
    should(world.only.noticesOwed).be.undefined();
    should(world.notices).be.empty();
  });

  it('keeps a look scheduled while a notice is unsent, and pays each member once when the scheduled look runs', async () => {
    const world = new World(quiet());
    world.reading = { readable: false, inputs: [] };
    world.noticeFails = true;

    await world.checkAt(15_000);

    should(world.only.noticesOwed).eql(owedAll);
    should(world.scheduled.map(entry => [entry.id, entry.delayMs])).eql([[ID, 60_000]]);

    world.noticeFails = false;
    world.notices.length = 0;
    await world.fireScheduled();

    should(world.notices.map(notice => notice.record.sendId)).eql(['send-1', 'q-2', 'q-3']);
    should([...world.told]).eql(keys('send-1', 'q-2', 'q-3'));
    should(world.only.noticesOwed).be.undefined();
    should(world.scheduled).be.empty();
  });

  it('retries a partly paid debt without telling anyone twice, and stops once it is cleared', async () => {
    const world = new World(quiet());
    world.reading = { readable: false, inputs: [] };
    world.crashOnCrossOff = 2;
    await world.checkAt(15_000).catch(() => undefined);
    world.crashOnCrossOff = undefined;
    world.notices.length = 0;
    world.scheduled.length = 0;
    world.noticeFails = true;

    await world.tracker.check(ID).catch(() => undefined);
    world.scheduled.splice(0, world.scheduled.length - 1);
    world.noticeFails = false;
    world.notices.length = 0;
    await world.fireScheduled();

    should(world.notices.map(notice => notice.record.sendId)).eql(['q-2', 'q-3']);
    should([...world.told]).eql(keys('send-1', 'q-2', 'q-3'));
    should(world.only.noticesOwed).be.undefined();
    should(world.scheduled).be.empty();
  });

  it('backs off between retries, gives up scheduling after a bounded number, and a later look still pays', async () => {
    const world = new World(quiet());
    world.reading = { readable: false, inputs: [] };
    world.noticeFails = true;
    await world.checkAt(15_000);
    const delays = [world.scheduled.at(-1)?.delayMs];

    for (let retry = 0; retry < OWED_NOTICE_RETRY_LIMIT; retry += 1) {
      await world.fireScheduled().catch(() => undefined);
      delays.push(world.scheduled.at(-1)?.delayMs);
    }

    should(delays).eql([60_000, 120_000, 240_000, 480_000, 960_000, 1_920_000, undefined]);
    should(world.scheduled).be.empty();
    should(world.only.noticesOwed).eql(owedAll);
    should(await world.tracker.watching(ID)).be.true();

    world.noticeFails = false;
    world.notices.length = 0;
    await world.tracker.check(ID);

    should([...world.told]).eql(keys('send-1', 'q-2', 'q-3'));
    should(world.only.noticesOwed).be.undefined();
    should(world.scheduled).be.empty();
  });

  it('pays an old debt found at boot from the scheduled look once the notifier recovers, however old the send', async () => {
    const world = new World({ ...quiet(), fate: 'unaccounted', fateAt: at(15_000), noticesOwed: owedAll });
    world.nowMs = T0 + 4 * 24 * 60 * 60_000;
    world.noticeFails = true;

    should(await world.tracker.watching(ID)).be.true();
    await world.tracker.check(ID);

    should(world.notices).have.length(3);
    should(world.only.noticesOwed).eql(owedAll);
    should(world.scheduled.map(entry => entry.delayMs)).eql([60_000]);

    world.noticeFails = false;
    world.notices.length = 0;
    await world.fireScheduled();

    should(world.notices.map(notice => notice.record.sendId)).eql(['send-1', 'q-2', 'q-3']);
    should([...world.told]).eql(keys('send-1', 'q-2', 'q-3'));
    should(world.only.noticesOwed).be.undefined();
    should(world.scheduled).be.empty();
    should(await world.tracker.watching(ID)).be.false();
  });

  it('keeps a debt it cannot read owed, and looks again once the ledger is readable', async () => {
    const world = new World({ ...quiet(), fate: 'unaccounted', fateAt: at(15_000), noticesOwed: owedAll });
    world.nowMs = T0 + 15_000;
    world.listFails = true;

    await world.tracker.check(ID).catch(() => undefined);

    should(world.notices).be.empty();
    should(world.scheduled.length).be.above(0);
    should(world.scheduled.every(entry => entry.delayMs === 60_000)).be.true();

    world.listFails = false;
    await world.fireScheduled();

    should(world.only.noticesOwed).be.undefined();
    should(world.scheduled).be.empty();
  });

  it('schedules nothing for a debt that is paid on the first look', async () => {
    const world = new World(quiet());
    world.reading = { readable: false, inputs: [] };

    await world.checkAt(15_000);

    should(world.only.noticesOwed).be.undefined();
    should(world.scheduled).be.empty();
  });

  it('schedules nothing from a look still in flight when it is disarmed, and schedules again once re-armed', async () => {
    const world = new World({ ...quiet(), fate: 'unaccounted', fateAt: at(15_000), noticesOwed: owedAll });
    world.nowMs = T0 + 15_000;
    world.noticeFails = true;
    world.holdLooks = true;

    const disarm = world.tracker.arm();
    await Bun.sleep(0);
    disarm();
    while (world.holds.length > 0) {
      world.holds.shift()?.();
      await Bun.sleep(0);
    }

    should(world.notices).have.length(3);
    should(world.scheduled).be.empty();
    world.tracker.track(ID);
    should(world.scheduled).be.empty();

    world.holdLooks = false;
    world.tracker.arm();
    await Bun.sleep(0);
    should(world.scheduled.map(entry => entry.delayMs)).eql([60_000]);
    should(world.scheduled).have.length(1);
    world.tracker.track(ID);
    should(world.scheduled.at(-1)?.delayMs).equal(2_000);
  });
});

describe('a send that arrived after its sender was told it could not be confirmed', () => {
  const unread = { readable: false, inputs: [] };
  const landed = [claude.user('ship it now please', 400, 'late')];

  it('tells that sender once, and keeps the correction owed while it cannot be sent', async () => {
    const world = new World(record({ senderKind: 'agent', from: SENDER }));
    world.reading = unread;
    await world.checkAt(16_000);
    should(world.only.fate).equal('unaccounted');
    world.evidence(new ClaudeObservedInputObserver(), landed);
    world.noticeFails = true;
    await world.checkAt(30_000);
    should(world.only.fate).equal('delivered');
    should(world.only.noticesOwed).eql([{ from: SENDER, sendId: 'send-1' }]);
    should(await world.tracker.watching(ID)).be.true();

    world.noticeFails = false;
    await world.checkAt(100_000);
    await world.checkAt(200_000);
    should(world.only.noticesOwed).be.undefined();
    should(world.corrections).have.length(2);
    should(world.notices).have.length(1);
    should(world.retyped).be.empty();
  });

  it('tells it too when an Enter or a later attempt had opened the send again', async () => {
    for (const again of [{ submitNudges: 1 }, { attempt: 2 }]) {
      const world = new World(record({ senderKind: 'agent', from: SENDER, ...again }));
      world.told.add(`send-failed:${ID}:send-1`);
      world.evidence(new ClaudeObservedInputObserver(), landed);
      await world.checkAt(2_000);
      should(world.corrections).eql([{ sender: SENDER, sendId: 'send-1' }]);
    }
  });

  it('says nothing to a sender that was told nothing, nor to a person', async () => {
    for (const from of [{ senderKind: 'agent' as const, from: SENDER }, { senderKind: 'human' as const }])
      for (const fate of ['accepted', 'unaccounted'] as const) {
        const world = new World(record({ ...from, fate }));
        world.evidence(new ClaudeObservedInputObserver(), landed);
        await world.checkAt(2_000);
        should(world.only.fate).equal('delivered');
        should(world.only.noticesOwed).be.undefined();
        should(world.corrections).be.empty();
      }
  });
});

describe('a cut read, judged for each send by its own time', () => {
  const cut = { readable: false, readableFrom: at(-10_000), inputs: [] };

  it('proves a send absent that is newer than where the read starts, and never one that is older', async () => {
    const newer = new World(record({ senderKind: 'agent', from: SENDER }));
    newer.reading = cut;
    await newer.checkAt(16_000);
    should(newer.retyped).eql(['send-1']);
    const older = new World(
      record({ senderKind: 'agent', from: SENDER, acceptedAt: at(-6_000), attemptAt: at(-6_000) }),
    );
    older.reading = cut;
    await older.checkAt(16_000);
    should(older.retyped).be.empty();
    should(older.only.unaccountedReason).equal('transcript_unreadable');
  });

  it('does not resend when the last read before the keys no longer reaches back to the send', async () => {
    const world = new World(record({ senderKind: 'agent', from: SENDER }));
    world.readings = [cut];
    world.reading = { readable: false, readableFrom: at(5_000), inputs: [] };
    await world.checkAt(16_000);
    should(world.retyped).be.empty();
    should(world.only.fate).equal('accepted');
  });
});

describe('an unreadable transcript while the harness still holds the message', () => {
  const unread = { readable: false, inputs: [] };
  const sent = () => record({ senderKind: 'agent', from: SENDER });

  it('waits, whichever way the hold is seen, and types and tells nothing', async () => {
    for (const where of ['queue', 'composer', 'record', 'busy'] as const) {
      const world = new World({ ...sent(), ...(where === 'busy' ? { path: 'native-inline' as const } : {}) });
      world.reading = unread;
      world.pane = pane({ promptReady: false, activeWork: true });
      if (where === 'queue' || where === 'composer') world.inPane = where;
      if (where === 'record')
        world.reading = {
          ...unread,
          inputs: observe(new ClaudeObservedInputObserver(), [claude.enqueue('ship it now please', 400)]),
        };
      await world.checkAt(16_000);
      should(['accepted', 'queued']).containEql(world.only.fate);
      should(world.notices).be.empty();
      should(world.retyped).be.empty();
    }
  });

  it('still says what is wrong for an ended ferret, a dead pane, a dialog and a transcript never proven', async () => {
    const ended = new World(sent());
    ended.target = { id: ID, status: 'completed', mode: 'auto', turn: 4 };
    const dead = new World(sent());
    dead.pane = pane({ dead: true });
    const dialog = new World(sent());
    dialog.pane = pane({ promptReady: false, blockingPrompt: 'Trust this folder?' });
    const unbound = new World(sent());
    for (const world of [ended, dead, dialog, unbound]) {
      world.reading = world === unbound ? { ...unread, unbound: true } : unread;
      world.inPane = 'queue';
      await world.checkAt(16_000);
      should(world.only.fate).equal('unaccounted');
    }
    should(dialog.only.unaccountedReason).equal('blocked_by_prompt');
    should(unbound.only.unaccountedReason).equal('transcript_unbound');
  });
});

describe('a message a revive carried', () => {
  const pointer = turnFileInstruction('/state/sessions/session-1/turns/turn-004.md');
  const revived = (overrides: Partial<SendRecord> = {}) =>
    record({ path: 'revive', senderKind: 'agent', from: SENDER, matchText: pointer, ...overrides });

  it('is proven by the pointer the relaunch typed, at the turn-instruction tier', async () => {
    const world = new World(revived());
    world.evidence(new ClaudeObservedInputObserver(), [claude.user(pointer, 2_300)]);

    await world.checkAt(2_000);

    should(world.only).match({
      fate: 'delivered',
      evidence: { tier: 'turn-instruction', proof: 'normal-user-record' },
    });
  });

  it('is not judged before the relaunch window ends while the relaunch has not said what it typed', async () => {
    const world = new World(revived({ matchText: undefined }));
    world.evidence(new ClaudeObservedInputObserver(), []);

    await world.checkAt(60_000);

    should(world.only.fate).equal('accepted');
    should(world.scheduled.at(-1)?.delayMs).equal(defaultSendTrackerSettings.reviveLaunchMs - 60_000);
  });

  it('is unconfirmed — never re-typed, never "not delivered" — once its window passes unproven', async () => {
    const world = new World(revived());
    world.evidence(new ClaudeObservedInputObserver(), []);

    await world.checkAt(15_000);

    should(world.retyped).be.empty();
    should(world.only).match({ fate: 'unaccounted', unaccountedReason: 'revive_unconfirmed', retryable: false });
    should(world.notices[0]?.record).match({ fate: 'unaccounted', unaccountedReason: 'revive_unconfirmed' });
  });

  it('is unconfirmed even when the relaunched session has already finished', async () => {
    // The agent read the turn and wrote its done marker before the look: not "session ended".
    const world = new World(revived());
    world.evidence(new ClaudeObservedInputObserver(), []);
    world.target = { id: ID, status: 'completed', mode: 'auto', turn: 4 };
    world.pane = pane({ alive: false, dead: true });

    await world.checkAt(15_000);

    should(world.only).match({ fate: 'unaccounted', unaccountedReason: 'revive_unconfirmed' });
  });

  it('waits while its pointer is still visibly typed in the composer', async () => {
    const world = new World(revived());
    world.evidence(new ClaudeObservedInputObserver(), []);
    world.inPane = 'composer';

    await world.checkAt(15_000);

    should(world.only.fate).equal('accepted');
    should(world.only.deadlineAt).equal(at(15_000 + defaultSendTrackerSettings.busyExtensionMs));
  });

  it('says a dialog is in the way when one is', async () => {
    const world = new World(revived());
    world.evidence(new ClaudeObservedInputObserver(), []);
    world.pane = pane({ blockingPrompt: 'Do you trust the files in this folder?' });

    await world.checkAt(15_000);

    should(world.only).match({ fate: 'unaccounted', unaccountedReason: 'blocked_by_prompt' });
  });
});

describe('the tracker as the daemon runs it', () => {
  it('looks soon after a transport, and re-derives every session at boot without re-typing', async () => {
    const world = new World(record({ fate: 'queued', queueProof: 'pane' }));
    world.evidence(new ClaudeObservedInputObserver(), [claude.user('ship it now please', 300)]);

    world.tracker.track(ID);
    const disarm = world.tracker.arm();
    await Bun.sleep(0);
    world.scheduled[0]?.run();
    disarm();

    should(world.scheduled[0]).match({ id: ID, delayMs: 2_000 });
    should(world.only.fate).equal('delivered');
    should(world.retyped).be.empty();
    should(world.cancelled).equal(1);
  });

  it('re-derives the sessions at boot one at a time, and stops the walk once disarmed', async () => {
    // Every session's look used to start at once, and a look can parse a window hundreds of megabytes
    // back: a restart over long conversations parsed all of them together on the event loop.
    const world = new World();
    const second = parseSessionId('session-2');
    const third = parseSessionId('session-3');
    world.roster = [ID, second, third];
    world.holdLooks = true;

    const disarm = world.tracker.arm();
    await Bun.sleep(0);
    const whileFirstRuns = [...world.looked];
    world.holds.shift()?.();
    await Bun.sleep(0);
    const afterFirst = [...world.looked];
    disarm();
    world.holds.shift()?.();
    await Bun.sleep(0);

    should(whileFirstRuns).eql([ID]);
    should(afterFirst).eql([ID, second]);
    should(world.looked).eql([ID, second]);
    should(world.cancelled).equal(1);
  });

  it('keeps watching an unconfirmed send for a late proof, and stops after the hold ceiling', async () => {
    const world = new World(record({ fate: 'unaccounted', unaccountedReason: 'transcript_unreadable' }));
    should(await world.tracker.watching(ID)).be.true();
    world.evidence(new ClaudeObservedInputObserver(), [claude.user('ship it now please', 90_000)]);
    await world.checkAt(100_000);
    should(world.only.fate).equal('delivered');

    const stale = new World(
      record({ fate: 'unaccounted', unaccountedReason: 'timeout' }),
      record({ sendId: 'held', held: true }),
    );
    stale.nowMs = T0 + 7_200_000;
    should(await stale.tracker.watching(ID)).be.false();
    await stale.checkAt(7_200_000);
    should(stale.only.fate).equal('unaccounted');
  });

  it('corrects a timed-out send the transcript proves the agent had, for as long as a repair is looked for', async () => {
    // The reader once missed Claude's drained prompts, so a message the lead had read was called absent.
    const world = new World(record({ fate: 'timed_out', unaccountedReason: 'not_delivered', retryable: true }));
    world.nowMs = T0 + 7_200_000;
    should(await world.tracker.watching(ID)).be.true();
    world.evidence(new ClaudeObservedInputObserver(), [claude.user('ship it now please', 30_000)]);

    await world.checkAt(7_200_000);

    should(world.only.fate).equal('delivered');
    should(world.only).not.have.property('retryable');

    const old = new World(record({ fate: 'timed_out', unaccountedReason: 'not_delivered' }));
    old.nowMs = T0 + defaultSendTrackerSettings.repairLimitMs;
    should(await old.tracker.watching(ID)).be.false();
  });

  it('settles nothing it could not record, and leaves a settled send alone', async () => {
    const world = new World(record({ fate: 'timed_out', unaccountedReason: 'not_delivered' }));
    await world.checkAt(60_000);
    should(world.only.fate).equal('timed_out');
    should(world.journal).be.empty();
  });
});

describe('what the pane shows, on every look', () => {
  it('says a message left typed in the composer once it has sat there a few seconds, and keeps waiting rather than retyping', async () => {
    const world = new World(record({ message: 'hi', matchText: 'hi' }));
    world.inPane = 'composer';
    world.evidence(new CodexObservedInputObserver(), []);

    await world.checkAt(2_000);
    const early = world.only;
    await world.checkAt(4_000);
    const settled = world.only;
    await world.checkAt(61_000);

    should(early.typedNotSent).be.undefined();
    should(settled).match({ fate: 'accepted', typedNotSent: true });
    should(world.only).match({ fate: 'accepted', typedNotSent: true, deadlineAt: at(63_000) });
    should(world.retyped).be.empty();
    should(world.events.filter(event => event === 'control.send_typed_not_sent')).have.length(1);
  });

  it('never says typed-not-sent for a message the harness submits within the first seconds', async () => {
    const world = new World(record({ message: 'hi', matchText: 'hi' }));
    world.inPane = 'composer';
    world.evidence(new CodexObservedInputObserver(), []);

    await world.checkAt(2_000);
    const typing = world.only;
    world.inPane = false;
    world.evidence(new CodexObservedInputObserver(), [codex.user('hi', 3_000)]);
    await world.checkAt(4_000);

    should(typing.typedNotSent).be.undefined();
    should(world.only).match({ fate: 'delivered' });
    should(Object.hasOwn(world.only, 'typedNotSent')).be.false();
    should(world.events).not.containEql('control.send_typed_not_sent');
  });

  it('looks again exactly when the text has been stable long enough, not at the far deadline', async () => {
    const world = new World(record({ message: 'hi', matchText: 'hi' }));
    world.inPane = 'composer';
    world.evidence(new CodexObservedInputObserver(), []);

    await world.checkAt(2_000);

    should(world.scheduled.at(-1)?.delayMs).equal(2_000);
  });

  it('drops the typed flag once the composer no longer holds it, and ignores a pane it cannot read', async () => {
    const world = new World(record({ typedNotSent: true }));
    world.inPane = undefined;
    world.evidence(new CodexObservedInputObserver(), []);

    await world.checkAt(2_000);
    const unread = world.only;
    world.inPane = false;
    await world.checkAt(3_000);

    should(unread.typedNotSent).be.true();
    should(world.only.typedNotSent).be.undefined();
  });

  it('calls a send queued when the pane shows it in the harness queue, with the pane as proof', async () => {
    const world = new World(record({ path: 'native-inline' }));
    world.inPane = 'queue';
    world.evidence(new CodexObservedInputObserver(), []);

    await world.checkAt(2_000);

    should(world.only).match({ fate: 'queued', queueProof: 'pane', queuedAt: at(2_000) });
  });
});

describe('a pointer of ours left typed in the composer', () => {
  const POINTER = turnFileInstruction('/state/sessions/session-1/turns/turn-004.md');
  const pointer = (overrides: Partial<SendRecord> = {}) =>
    record({ path: 'turn-file', message: 'the long message', matchText: POINTER, ...overrides });

  it('presses Enter again on a backoff, a bounded number of times, before calling it typed and not sent', async () => {
    const world = new World(pointer());
    world.inPane = 'composer';
    world.evidence(new ClaudeObservedInputObserver(), []);

    for (const ms of [2_000, 4_000, 6_000, 12_000, 30_000, 33_000]) await world.checkAt(ms);
    const beforeTyped = world.only;
    await world.checkAt(34_000);
    await world.checkAt(90_000);

    should(world.resubmitted).eql(['send-1', 'send-1', 'send-1']);
    should(beforeTyped.typedNotSent).be.undefined();
    should(world.only).match({ submitNudges: 3, typedNotSent: true });
    should(world.retyped).be.empty();
  });

  it('stops nudging the moment one takes, and the send is then proven from the transcript as usual', async () => {
    const world = new World(pointer());
    world.inPane = 'composer';
    world.enterTakes = true;
    world.evidence(new ClaudeObservedInputObserver(), []);

    await world.checkAt(4_000);
    world.evidence(new ClaudeObservedInputObserver(), [claude.user(POINTER, 4_500)]);
    await world.checkAt(6_000);

    should(world.resubmitted).eql(['send-1']);
    should(world.only).match({ fate: 'delivered', submitNudges: 1 });
    should(world.events).not.containEql('control.send_typed_not_sent');
  });

  it('looks again when the next nudge is due, and only after the deferral once one is overdue and was not pressed', async () => {
    const due = new World(pointer());
    due.inPane = 'composer';
    due.evidence(new ClaudeObservedInputObserver(), []);
    const overdue = new World(pointer({ submitNudges: 1 }));
    overdue.inPane = 'composer';
    overdue.evidence(new ClaudeObservedInputObserver(), []);
    // The service declined the press — a pane gone busy — so the nudge is still owed.
    overdue.resubmitDeclines = true;

    await due.checkAt(2_000);
    await overdue.checkAt(20_000);

    should(due.scheduled.at(-1)?.delayMs).equal(2_000);
    should(overdue.scheduled.at(-1)?.delayMs).equal(defaultSendTrackerSettings.deferredNudgeMs);
  });

  it('keeps an owed nudge after the row says typed-not-sent, so a long turn ending still gets its Enter', async () => {
    // braelynn, 2026-11-02: a message typed into her busy pane kept its swallowed Enter in the box. Every
    // nudge fell due mid-turn and was deferred; once the row said "typed, not sent" none was ever pressed,
    // and she sat idle with it there for fourteen hours after the turn ended.
    const world = new World(pointer());
    world.inPane = 'composer';
    world.resubmitDeclines = true;
    world.evidence(new ClaudeObservedInputObserver(), []);

    for (const ms of [2_000, 4_000, 12_000, 34_000, 40_000]) await world.checkAt(ms);
    should(world.only.typedNotSent).be.true();
    world.resubmitDeclines = false;
    await world.checkAt(45_000);

    should(world.resubmitted).eql(['send-1']);
  });

  it('never nudges a message typed as itself too short to tell from a word a person might have typed', async () => {
    const world = new World(record({ message: 'hi', matchText: 'hi' }));
    world.inPane = 'composer';
    world.evidence(new CodexObservedInputObserver(), []);

    for (const ms of [2_000, 4_000, 12_000, 30_000]) await world.checkAt(ms);

    should(world.resubmitted).be.empty();
    should(world.only.typedNotSent).be.true();
  });
});

describe('B144: text of ours left unsubmitted, the ferret idle', () => {
  const DIRECT_TEXT = '[message · from :ireland · peer]\nplease keep the queue ordering as v4';
  const directUnconfirmed = (overrides: Partial<SendRecord> = {}) =>
    record({
      path: 'direct',
      message: DIRECT_TEXT,
      matchText: DIRECT_TEXT,
      senderKind: 'agent',
      from: SENDER,
      fate: 'unaccounted',
      unaccountedReason: 'landing_unconfirmed',
      fateAt: at(6_000),
      ...overrides,
    });

  const POINTER = turnFileInstruction('/state/sessions/session-1/turns/turn-063.md');
  const unconfirmed = (overrides: Partial<SendRecord> = {}) =>
    record({
      path: 'turn-file',
      message: 'the long message',
      matchText: POINTER,
      senderKind: 'agent',
      from: SENDER,
      fate: 'unaccounted',
      unaccountedReason: 'landing_unconfirmed',
      fateAt: at(25_000),
      ...overrides,
    });

  it('presses Enter on an unconfirmed pointer that turns up in the composer after the fill gave up', async () => {
    // annabeth, 2026-11-02 15:00: the fill typed her turn pointer into a stalled pane, saw nothing within its
    // window, and settled it unconfirmed. The pointer was drawn later; nothing ever pressed Enter on it.
    const world = new World(unconfirmed());
    world.evidence(new ClaudeObservedInputObserver(), []);
    world.inPane = false;
    // Settled at 25 s: looked at 5 s and 15 s after that, and only then once a minute.
    const looks: number[] = [];
    let ms = 27_000;
    for (let look = 0; look < 4; look += 1) {
      await world.checkAt(ms);
      ms += world.scheduled.at(-1)?.delayMs as number;
      looks.push(ms);
    }
    should(looks).eql([30_000, 40_000, 100_000, 160_000]);
    should(world.resubmitted).be.empty();

    world.inPane = 'composer';
    world.enterTakes = true;
    await world.checkAt(ms);

    should(world.resubmitted).eql(['send-1']);
    should(world.only).match({ fate: 'accepted', submitNudges: 1 });
    should(world.retyped).be.empty();
  });

  it('presses Enter five seconds after the fill gave up when the words are drawn by then, not a minute later', async () => {
    const world = new World(directUnconfirmed());
    world.inPane = false;
    world.evidence(new ClaudeObservedInputObserver(), []);
    await world.checkAt(8_000);
    should(world.scheduled.at(-1)?.delayMs).equal(3_000);

    world.inPane = 'composer';
    world.enterTakes = true;
    world.nowMs = T0 + 11_000;
    await world.fireScheduled();

    should(world.resubmitted).eql(['send-1']);
    should(world.only).match({ fate: 'accepted', submitNudges: 1 });
    should(world.retyped).be.empty();
  });

  it('never waits longer than a minute for words not yet shown when the clock was set back', async () => {
    const world = new World(directUnconfirmed());
    world.inPane = false;
    world.evidence(new ClaudeObservedInputObserver(), []);

    await world.checkAt(-60 * 60_000);

    should(world.scheduled.at(-1)?.delayMs).equal(defaultSendTrackerSettings.busyExtensionMs);
  });

  it('presses at most the bounded number of times while the Enter does not take, then leaves it to the Warden', async () => {
    const world = new World(unconfirmed());
    world.inPane = 'composer';
    world.evidence(new ClaudeObservedInputObserver(), []);

    for (const ms of [27_000, 29_000, 31_000, 33_000, 35_000, 60_000]) await world.checkAt(ms);

    should(world.resubmitted).eql(['send-1', 'send-1', 'send-1']);
    should(world.only).match({ fate: 'unaccounted', submitNudges: 3 });
    should(world.retyped).be.empty();
  });

  it('B187 an unconfirmed direct send first seen after strandedWatchMs is still looked at, on a back-off', async () => {
    // nelly: a two-line direct send settled unconfirmed; the pane drew it long after the old 10-minute look ended.
    const world = new World(directUnconfirmed());
    world.inPane = false;
    world.evidence(new ClaudeObservedInputObserver(), []);
    const settings = defaultSendTrackerSettings;

    await world.checkAt(settings.strandedWatchMs - 1_000);
    should(world.scheduled.at(-1)?.delayMs).equal(settings.busyExtensionMs);
    // Past the fast window: the wait starts at 60 s and doubles, never beyond the back-off ceiling.
    const delays: number[] = [];
    let ms = settings.strandedWatchMs + 1_000;
    for (let look = 0; look < 8; look += 1) {
      await world.checkAt(ms);
      const delay = world.scheduled.at(-1)?.delayMs as number;
      delays.push(delay);
      ms += delay;
    }
    should(delays).eql([60_000, 61_000, 122_000, 244_000, 488_000, 600_000, 600_000, 600_000]);
    should(world.resubmitted).be.empty();

    world.inPane = 'composer';
    world.enterTakes = true;
    await world.checkAt(ms);

    should(world.events).containEql('control.send_typed_not_sent');
    should(world.resubmitted).eql(['send-1']);
    should(world.only.fate).equal('accepted');
  });

  it('B187 an unconfirmed send seen late gets exactly one Enter', async () => {
    const world = new World(directUnconfirmed());
    world.inPane = 'composer';
    world.evidence(new ClaudeObservedInputObserver(), []);
    const first = defaultSendTrackerSettings.strandedWatchMs + 1_000;

    await world.checkAt(first);
    should(world.resubmitted).eql(['send-1']);
    // The one Enter has not had `typedStableMs` yet: neither pressed again nor raised, and the next look is set for its end.
    await world.checkAt(first + 2_000);
    should(world.resubmitted).eql(['send-1']);
    should(world.only.unaccountedReason).equal('landing_unconfirmed');
    should(world.scheduled.at(-1)?.delayMs).equal(defaultSendTrackerSettings.typedStableMs - 2_000);
    for (const extra of [5_000, 60_000, 120_000]) await world.checkAt(first + extra);

    should(world.resubmitted).eql(['send-1']);
  });

  it('B187 still in the box after its one Enter, it is raised typed_not_submitted and journalled send_stranded', async () => {
    const world = new World(directUnconfirmed());
    world.inPane = 'composer';
    world.evidence(new ClaudeObservedInputObserver(), []);
    const first = defaultSendTrackerSettings.strandedWatchMs + 1_000;

    await world.checkAt(first);
    await world.checkAt(first + defaultSendTrackerSettings.typedStableMs);
    for (const extra of [10_000, 70_000]) await world.checkAt(first + extra);

    should(world.only).match({ fate: 'unaccounted', unaccountedReason: 'typed_not_submitted', typedNotSent: true });
    should(world.events.filter(event => event === 'control.send_stranded')).have.length(1);
    should(world.journal.find(entry => entry.event === 'control.send_stranded')?.data).eql({ sendId: 'send-1' });
    should(world.scheduled.at(-1)?.delayMs).equal(defaultSendTrackerSettings.busyExtensionMs);
  });

  it('B187 a restart between the Enter and the raise raises at once: the Enter is long past', async () => {
    const world = new World(directUnconfirmed({ typedNotSent: true, submitNudges: 1 }));
    world.inPane = 'composer';
    world.evidence(new ClaudeObservedInputObserver(), []);

    await world.checkAt(defaultSendTrackerSettings.strandedWatchMs + 5_000);

    should(world.resubmitted).be.empty();
    should(world.only.unaccountedReason).equal('typed_not_submitted');
  });

  it('B187 gone from the box after its Enter, it re-opens and is proven from the transcript', async () => {
    const world = new World(directUnconfirmed());
    world.inPane = 'composer';
    world.enterTakes = true;
    world.evidence(new ClaudeObservedInputObserver(), []);
    const first = defaultSendTrackerSettings.strandedWatchMs + 1_000;

    await world.checkAt(first);
    should(world.only).match({ fate: 'accepted', submitNudges: 1 });
    should(world.events).not.containEql('control.send_stranded');

    world.evidence(new ClaudeObservedInputObserver(), [claude.user(DIRECT_TEXT, first + 1_000)]);
    await world.checkAt(first + 2_000);

    should(world.only.fate).equal('delivered');
    should(world.resubmitted).eql(['send-1']);
  });

  it('B187 never seen and past holdLimitMs, it is no longer looked at', async () => {
    const world = new World(directUnconfirmed());
    world.inPane = false;
    world.evidence(new ClaudeObservedInputObserver(), []);

    await world.checkAt(defaultSendTrackerSettings.holdLimitMs - 1_000);
    should(world.scheduled.at(-1)?.delayMs).equal(defaultSendTrackerSettings.strandedBackoffMaxMs);
    world.scheduled.length = 0;
    await world.checkAt(defaultSendTrackerSettings.holdLimitMs + 1_000);

    should(await world.tracker.watching(ID)).be.false();
    should(world.scheduled).be.empty();
    should(world.resubmitted).be.empty();
  });

  it('keeps looking at a send settled unconfirmed at the hold ceiling with its text still in the box (review)', async () => {
    const world = new World(
      record({ path: 'native-inline', message: 'please re-run the suite', matchText: 'please re-run the suite' }),
    );
    world.inPane = 'composer';
    world.resubmitDeclines = true;
    world.pane = pane({ activeWork: true });
    world.target = { id: ID, status: 'running', mode: 'auto', turn: 4, turnState: 'working', turnStateAt: at(0) };
    world.evidence(new ClaudeObservedInputObserver(), []);

    await world.checkAt(defaultSendTrackerSettings.holdLimitMs + 1_000);

    should(world.only).match({ fate: 'unaccounted', typedNotSent: true });
    should(world.scheduled.at(-1)?.delayMs).equal(defaultSendTrackerSettings.busyExtensionMs);
  });

  it('presses Enter on a long message typed as itself once its nudge is due', async () => {
    const world = new World(
      record({ path: 'native-inline', message: 'please re-run the suite', matchText: 'please re-run the suite' }),
    );
    world.inPane = 'composer';
    world.enterTakes = true;
    world.evidence(new ClaudeObservedInputObserver(), []);

    await world.checkAt(2_000);
    should(world.resubmitted).be.empty();
    await world.checkAt(4_000);

    should(world.resubmitted).eql(['send-1']);
  });

  it('never presses for a send that was never typed, or one settled for good', async () => {
    const world = new World(
      unconfirmed({ sendId: 'untyped', fate: 'accepted', untyped: true, senderKind: 'human' }),
      unconfirmed({ sendId: 'gone', fate: 'cancelled' }),
    );
    world.inPane = 'composer';
    world.evidence(new ClaudeObservedInputObserver(), []);

    await world.checkAt(30_000);

    should(world.resubmitted).be.empty();
  });
});

describe('a message the harness received joined to its neighbour', () => {
  it('proves each half of `hihello` by the one record, in order, and never a part on its own', async () => {
    const hi = record({ sendId: 'send-1', message: 'hi', matchText: 'hi' });
    const hello = record({ sendId: 'send-2', message: 'hello', matchText: 'hello', acceptedAt: at(1_000) });
    const world = new World(hi, hello);
    world.evidence(new CodexObservedInputObserver(), [codex.user('hihello', 1_500)]);

    await world.checkAt(2_000);

    should(world.records.get('send-1')).match({ fate: 'delivered', evidence: { tier: 'merged-text' } });
    should(world.records.get('send-2')).match({ fate: 'delivered', evidence: { tier: 'merged-text' } });
  });

  const yard = record({ sendId: 'send-1', message: 'And the yard, please.', matchText: 'And the yard, please.' });
  const shed = record({
    sendId: 'send-2',
    message: 'And the shed, please.',
    matchText: 'And the shed, please.',
    acceptedAt: at(1_000),
  });
  const BOTH = 'And the yard, please.And the shed, please.';

  it('proves both of two long ones: the first does not take the record for merely standing in it', async () => {
    const world = new World(yard, shed);
    world.evidence(new CodexObservedInputObserver(), [codex.user(BOTH, 1_500)]);

    await world.checkAt(2_000);

    for (const id of ['send-1', 'send-2'])
      should(world.records.get(id)).match({ fate: 'delivered', evidence: { tier: 'merged-text' } });
  });

  it('still proves the first by it when the second has a record of its own', async () => {
    const world = new World(yard, shed);
    world.evidence(new CodexObservedInputObserver(), [
      codex.user('And the shed, please.', 1_200),
      codex.user(BOTH, 1_500),
    ]);

    await world.checkAt(2_000);

    should(world.records.get('send-1')).match({ fate: 'delivered', evidence: { tier: 'exact-text' } });
    should(world.records.get('send-2')).match({ fate: 'delivered', evidence: { tier: 'exact-text' } });
  });

  it('refuses a join that is not exactly consecutive sends, or that predates one of them', async () => {
    const hi = record({ sendId: 'send-1', message: 'hi', matchText: 'hi' });
    const hello = record({ sendId: 'send-2', message: 'hello', matchText: 'hello', acceptedAt: at(60_000) });
    const world = new World(hi, hello);
    world.evidence(new CodexObservedInputObserver(), [codex.user('hihello', 1_000), codex.user('hixyz', 1_200)]);

    await world.checkAt(2_000);

    should(world.records.get('send-1')?.fate).equal('accepted');
    should(world.records.get('send-2')?.fate).equal('accepted');
  });
});

describe('a look that fails', () => {
  it('still schedules the next look, so an open send is never left with nobody coming back to it', async () => {
    // Arrange — the deadline has passed and the session file cannot be read.
    const world = new World(record());
    world.targetFails = true;

    // Act
    const failed = await world.checkAt(61_000).then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
    const retry = world.scheduled.at(-1);
    world.targetFails = false;
    world.target = undefined;
    retry?.run();
    await new Promise(resolve => setTimeout(resolve, 0));

    // Assert
    should((failed as Error).message).equal('session file unreadable');
    should(retry?.delayMs).equal(defaultSendTrackerSettings.busyExtensionMs);
    should(world.only.fate).equal('unaccounted');
    should(world.only.unaccountedReason).equal('ferret_ended');
  });
});

describe('a ledger read that asks for a look first', () => {
  const tracker = (watching: boolean, look: () => Promise<void>) => {
    const looked: string[] = [];
    return {
      looked,
      port: {
        watching: async () => watching,
        check: async (id: SessionId) => {
          looked.push(id);
          await look();
        },
      },
    };
  };

  it('looks first and waits for a look that finishes inside the budget', async () => {
    // Arrange
    let settled = false;
    const { port, looked } = tracker(true, async () => {
      settled = true;
    });

    // Act
    await lookBeforeReading(port, ID, () => new Promise(() => undefined));

    // Assert
    should(looked).eql([ID]);
    should(settled).be.true();
  });

  it('answers once the budget is spent, leaving a slow look to finish by itself', async () => {
    // Arrange
    const waited: number[] = [];
    const { port } = tracker(true, () => new Promise(() => undefined));

    // Act
    await lookBeforeReading(port, ID, async milliseconds => void waited.push(milliseconds));

    // Assert
    should(waited).eql([SEND_READ_LOOK_BUDGET_MS]);
  });

  it('answers at once for a look that throws, and takes none when nothing is open', async () => {
    // Arrange
    const failing = tracker(true, async () => {
      throw new Error('pane gone');
    });
    const idle = tracker(false, async () => undefined);
    const never = () => new Promise<void>(() => undefined);

    // Act
    await lookBeforeReading(failing.port, ID, never, 10);
    await lookBeforeReading(idle.port, ID, never);

    // Assert
    should(failing.looked).eql([ID]);
    should(idle.looked).eql([]);
  });
});

describe('a send the harness recorded with a placeholder in it', () => {
  const PATH = '/state/attachments/a1/shot.png';
  const typed = `[from hadi] please look at the failing layout test\n\nAttached files — open them from these paths:\n- ${PATH} (image/png)`;
  const sent = () => record({ message: typed, matchText: typed });

  it('is proven by a record where Claude turned the attached image path into [Image #5]', async () => {
    const world = new World(sent());
    world.evidence(new ClaudeObservedInputObserver(), [
      claude.user(typed.replace(PATH, '[Image #5]'), 400, 'with-image'),
    ]);

    await world.checkAt(1_000);

    should(world.only).match({ fate: 'delivered', evidence: { key: 'with-image' } });
  });

  it('is proven when the image is its own text block and the typed text arrives whole after it', async () => {
    const world = new World(sent());
    world.evidence(new ClaudeObservedInputObserver(), [
      {
        type: 'user',
        uuid: 'blocks',
        timestamp: at(400),
        message: {
          role: 'user',
          content: [
            { type: 'text', text: '[Image #5]' },
            { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } },
            { type: 'text', text: typed },
          ],
        },
      },
    ]);

    await world.checkAt(1_000);

    should(world.only).match({ fate: 'delivered', evidence: { key: 'blocks' } });
  });

  it('is proven when the placeholder leads and the record is wrapped across lines', async () => {
    const world = new World(sent());
    world.evidence(new ClaudeObservedInputObserver(), [
      claude.user(`[Image #5]\n${typed.replace(PATH, '[Image #5]').replaceAll(' ', '\n')}`, 400, 'wrapped'),
    ]);

    await world.checkAt(1_000);

    should(world.only.fate).equal('delivered');
  });

  it('is proven through a drained queue entry carrying the placeholder, and seen as held by its enqueue', async () => {
    const world = new World(record({ ...sent(), path: 'native-inline' }));
    world.evidence(new ClaudeObservedInputObserver(), [claude.enqueue(typed.replace(PATH, '[Image #5]'), 200)]);
    await world.checkAt(1_000);
    const held = world.only;
    world.evidence(new ClaudeObservedInputObserver(), [
      claude.enqueue(typed.replace(PATH, '[Image #5]'), 200),
      claude.remove(typed.replace(PATH, '[Image #5]'), 4_900),
      claude.drained(typed.replace(PATH, '[Image #5]'), 5_000),
    ]);
    await world.checkAt(6_000);

    should(held).match({ fate: 'queued', queueProof: 'transcript' });
    should(world.only).match({ fate: 'delivered', evidence: { kind: 'queued_command' } });
  });

  it('is proven when a long paste is recorded with its middle elided', async () => {
    const body = `${'line of a long report that the harness elides '.repeat(30)}the end of the report`;
    const world = new World(
      record({ message: `start of the report ${body}`, matchText: `start of the report ${body}` }),
    );
    world.evidence(new ClaudeObservedInputObserver(), [
      claude.user('start of the report [...Truncated text #1 +40 lines...] the end of the report', 400, 'elided'),
    ]);

    await world.checkAt(1_000);

    should(world.only).match({ fate: 'delivered', evidence: { key: 'elided' } });
  });

  it('is NOT proven by a different message that merely shares the start and an image', async () => {
    const world = new World(sent());
    world.evidence(new ClaudeObservedInputObserver(), [
      claude.user(
        '[from hadi] please look at the failing layout test [Image #5] and then also fix everything else',
        400,
      ),
      claude.user('[Image #5] [from hadi] please look', 500),
      claude.user('[from hadi] please look at the failing layout test and nothing was attached [Image #5]', 600),
    ]);

    await world.checkAt(1_000);

    should(world.only.fate).equal('accepted');
  });
});

/**
 * The shape Claude Code 2.1.281 recorded on 2026-10-30 for a ferret's message the lead read four times: the
 * typed text wrapped in `<pasted_content>`, re-wrapped across lines, the one path that named a real file
 * lifted out as an image with its `[Image #N]` in FRONT, and the templated paths that named no file left in.
 */
describe('a send the harness recorded as a paste it lifted an image out of', () => {
  const SHOT = '/tmp/claude-1000/mobile-inbox-after-390-neo-dark-end.png';
  const typed = [
    '[message from ferret kenton (session mvuq4mdo-e8151ebb) — not from the owner]',
    'No reply needed. To reply: fy send kenton "<reply>"',
    '',
    'Bug B23 fix is up: https://github.com/kirinnee/ferretry/pull/967',
    '',
    'Screenshots (390 and 412 wide; top and end of the list):',
    '  before: /tmp/claude-1000/mobile-inbox-before-<390|412>-<theme>-<top|end>.png',
    '  owner original: /tmp/claude-1000/owner-mobile-inbox.png',
    `Example: ${SHOT}`,
  ].join('\n');
  const recorded = (body: string, n = 7) =>
    [`[Image #${n}]`, '', '<pasted_content id="703a">', body, '</pasted_content id="703a">'].join('\n');
  const lifted = recorded(
    typed
      .replace(`Example: ${SHOT}`, 'Example:')
      .replace('  before: /tmp/', '  before:\n/tmp/')
      .replace('  owner original: /tmp/', '  owner original:\n/tmp/'),
  );
  const sent = () => record({ message: typed, matchText: typed, path: 'native-inline' });

  it('is proven by the record, wrapper, moved placeholder and re-wrapped lines and all', async () => {
    const world = new World(sent());
    world.evidence(new ClaudeObservedInputObserver(), [claude.user(lifted, 400, 'pasted')]);

    await world.checkAt(1_000);

    should(world.only).match({ fate: 'delivered', evidence: { key: 'pasted' } });
  });

  it('is proven through a drained queue entry of that shape', async () => {
    const world = new World(sent());
    world.evidence(new ClaudeObservedInputObserver(), [
      claude.enqueue(lifted, 200),
      claude.remove(lifted, 4_900),
      claude.drained(lifted, 5_000),
    ]);

    await world.checkAt(6_000);

    should(world.only).match({ fate: 'delivered', evidence: { kind: 'queued_command' } });
  });

  it('is NOT proven by a paste with an image whose words differ, or by one with no image lifted', async () => {
    const world = new World(sent());
    world.evidence(new ClaudeObservedInputObserver(), [
      claude.user(recorded(typed.replace('Bug B23 fix is up', 'Bug B24 fix is up').replace(` ${SHOT}`, '')), 400),
      claude.user(
        ['<pasted_content id="9">', typed.replace(` ${SHOT}`, ''), '</pasted_content id="9">'].join('\n'),
        500,
      ),
    ]);

    await world.checkAt(1_000);

    should(world.only.fate).not.equal('delivered');
  });
});

describe('a send the agent already started working on', () => {
  const agentSend = (overrides: Partial<SendRecord> = {}) =>
    record({ senderKind: 'agent', from: SENDER, fromName: 'kenton', path: 'native-inline', ...overrides });

  it('is never typed again once a turn began after the harness queued it, even if the transcript cannot match it', async () => {
    const world = new World(agentSend());
    world.evidence(new ClaudeObservedInputObserver(), [claude.enqueue('ship it now please', 200)]);
    await world.checkAt(1_000);
    // The queue drained into a turn the matcher could not read, and the pane is idle again.
    world.target = { id: ID, status: 'running', mode: 'auto', turn: 5, turnState: 'idle', turnStateAt: at(20_000) };
    world.evidence(new ClaudeObservedInputObserver(), [
      claude.enqueue('ship it now please', 200),
      claude.dequeue('ship it now please', 19_000),
    ]);
    world.inPane = false;

    await world.checkAt(75_000);
    await world.checkAt(90_000);
    await world.checkAt(120_000);

    should(world.retyped).be.empty();
    should(world.events).not.containEql('control.send_retried');
    should(world.only.fate).equal('queued');
    should(world.only.attempt).equal(1);
  });

  it('is not typed again while the turn that began after it was typed is still working', async () => {
    const world = new World(agentSend({ path: 'direct' }));
    world.evidence(new ClaudeObservedInputObserver(), []);
    world.target = { id: ID, status: 'running', mode: 'auto', turn: 5, turnState: 'working', turnStateAt: at(8_000) };

    await world.checkAt(16_000);
    await world.checkAt(40_000);

    should(world.retyped).be.empty();
    should(world.only).match({ fate: 'accepted', attempt: 1 });
  });

  it('is still ended as unconfirmed, not lost, once the hold ceiling passes', async () => {
    const world = new World(agentSend({ path: 'direct' }));
    world.evidence(new ClaudeObservedInputObserver(), []);
    world.target = { id: ID, status: 'running', mode: 'auto', turn: 5, turnState: 'working', turnStateAt: at(8_000) };

    await world.checkAt(16_000);
    await world.checkAt(7_200_000);

    should(world.retyped).be.empty();
    should(world.only).match({ fate: 'unaccounted', unaccountedReason: 'timeout' });
  });

  it('is still typed again when no turn began after it, or the turn clock cannot be read', async () => {
    const stale = new World(agentSend({ path: 'direct' }));
    stale.evidence(new ClaudeObservedInputObserver(), []);
    stale.target = { id: ID, status: 'running', mode: 'auto', turn: 4, turnState: 'working', turnStateAt: at(-5_000) };
    const unread = new World(agentSend({ path: 'direct' }));
    unread.evidence(new ClaudeObservedInputObserver(), []);
    const idleAfter = new World(agentSend({ path: 'direct' }));
    idleAfter.evidence(new ClaudeObservedInputObserver(), []);
    idleAfter.target = { id: ID, status: 'running', mode: 'auto', turn: 4, turnState: 'idle', turnStateAt: at(8_000) };

    await stale.checkAt(16_000);
    await unread.checkAt(16_000);
    await idleAfter.checkAt(16_000);

    should(stale.retyped).eql(['send-1']);
    should(unread.retyped).eql(['send-1']);
    should(idleAfter.retyped).eql(['send-1']);
  });
});

describe('a conversation too large to read whole', () => {
  it('reads evidence only from the oldest watched send on, less the clock slack', async () => {
    const world = new World(
      record({ sendId: 'send-1', acceptedAt: at(30_000) }),
      record({ sendId: 'send-2', acceptedAt: at(10_000), message: 'and the docs', matchText: 'and the docs' }),
      record({ sendId: 'send-3', acceptedAt: at(0), fate: 'delivered' }),
    );

    await world.checkAt(31_000);

    should(world.sinces).eql([at(10_000 - defaultSendTrackerSettings.matchSlackMs)]);
  });

  it('settles a send delivered on the record it saw, even when absence could not be proven', async () => {
    const world = new World(record());
    world.reading = {
      readable: false,
      inputs: observe(new ClaudeObservedInputObserver(), [claude.user('ship it now please', 1_000)]),
    };

    await world.checkAt(2_000);

    should(world.only).match({ fate: 'delivered' });
    should(world.journal).eql([{ event: 'control.send_delivered', data: { sendId: 'send-1', attempt: 1 } }]);
  });

  it('repairs a send settled unconfirmed by an unreadable transcript, and says what it corrected', async () => {
    const day = 24 * 60 * 60_000;
    const world = new World(
      record({ fate: 'unaccounted', unaccountedReason: 'transcript_unreadable', retryable: false }),
      record({ sendId: 'send-2', fate: 'unaccounted', unaccountedReason: 'pane_unreadable' }),
    );
    world.evidence(new ClaudeObservedInputObserver(), [claude.user('ship it now please', 1_000)]);

    const watching = await world.tracker.watching(ID);
    await world.checkAt(day);
    world.nowMs = T0 + 4 * day;
    const stale = await new World(
      record({ fate: 'unaccounted', unaccountedReason: 'transcript_unreadable' }),
    ).tracker.watching(ID);

    should(watching).be.true();
    should(world.only).match({ fate: 'delivered' });
    should(world.only.unaccountedReason).be.undefined();
    should(world.only.retryable).be.undefined();
    should(world.journal).eql([
      { event: 'control.send_delivered', data: { sendId: 'send-1', attempt: 1, corrected: 'unaccounted' } },
    ]);
    // Any other unconfirmed send is still watched only for the ordinary two hours.
    should(world.records.get('send-2')?.fate).equal('unaccounted');
    should(world.sinces).eql([at(-defaultSendTrackerSettings.matchSlackMs)]);
    should(stale).be.true();
  });

  it('lets a repairable send go after the repair window', async () => {
    const world = new World(record({ fate: 'cancelled', fateAt: at(1_000), cancelEffect: 'not_in_pane' }));
    world.nowMs = T0 + defaultSendTrackerSettings.repairLimitMs;

    should(await world.tracker.watching(ID)).be.false();
  });

  it('judges a cancelled send only by records written before the cancel, after every live send', async () => {
    const world = new World(
      record({ sendId: 'send-1', fate: 'cancelled', fateAt: at(1_000), cancelEffect: 'not_in_pane' }),
      record({ sendId: 'send-2', acceptedAt: at(20_000), attemptAt: at(20_000) }),
      record({ sendId: 'send-3', acceptedAt: at(500), fate: 'cancelled', fateAt: at(30_000) }),
    );
    world.evidence(new ClaudeObservedInputObserver(), [
      claude.user('ship it now please', 21_000, 'later'),
      claude.user('ship it now please', 8_000, 'earlier'),
    ]);

    await world.checkAt(22_000);

    // send-2 is live and takes the record written after it; send-1 was cancelled before either record
    // and proves nothing; send-3 was cancelled after the earlier one, so the agent had it.
    should(world.records.get('send-2')).match({ fate: 'delivered', evidence: { key: 'later' } });
    should(world.records.get('send-1')?.fate).equal('cancelled');
    should(world.records.get('send-3')).match({ fate: 'delivered', evidence: { key: 'earlier' } });
  });
});

/**
 * The incident: one `fy send` to a mid-turn Claude ferret, held in Claude Code 2.1.281's queue in a
 * rendering the daemon did not recognise and with no transcript record for it — so it was called lost
 * and typed again at 15 s, 30 s and 60 s, four copies in one queue, and the sender told it never came.
 */
describe('a message held in a queue the daemon cannot see', () => {
  const busyPane = () => pane({ activeWork: true, promptReady: false });
  const queuedSend = () =>
    record({ path: 'native-inline', senderKind: 'agent', from: SENDER, fromName: 'lizzette', turn: undefined });

  it('is never typed into the mid-turn pane again, however many deadlines pass, and is queued once seen', async () => {
    // Arrange — typed into a busy pane, unrecognised in its queue, absent from the transcript.
    const world = new World(queuedSend());
    world.pane = busyPane();
    world.evidence(new ClaudeObservedInputObserver(), []);

    // Act — every deadline of the agent schedule, then the pane's queue recognised.
    for (const ms of [15_000, 30_000, 60_000, 75_000, 600_000]) await world.checkAt(ms);
    const waiting = world.only;
    world.inPane = 'queue';
    await world.checkAt(601_000);
    const queued = world.only;
    world.pane = pane();
    world.inPane = false;
    world.evidence(new ClaudeObservedInputObserver(), [claude.user('ship it now please', 602_000)]);
    await world.checkAt(603_000);

    // Assert
    should(world.retyped).be.empty();
    should(waiting).match({ fate: 'accepted', attempt: 1, deadlineAt: at(660_000) });
    should(queued).match({ fate: 'queued', queueProof: 'pane', attempt: 1 });
    should(world.only).match({ fate: 'delivered', attempt: 1 });
    should(world.notices).be.empty();
  });

  it('waits, with no notice, when the busy pane cannot be read — and is delivered once the turn ends', async () => {
    // The incident: a queue that runs past the top of a short pane makes the capture unreadable, and the
    // send used to be settled "unconfirmed" at its first deadline although the queue held it.
    const world = new World(queuedSend());
    world.pane = busyPane();
    world.inPane = undefined;
    world.evidence(new ClaudeObservedInputObserver(), []);

    for (const ms of [15_000, 30_000, 60_000, 75_000]) await world.checkAt(ms);
    const waiting = world.only;
    world.pane = pane();
    world.evidence(new ClaudeObservedInputObserver(), [claude.user('ship it now please', 80_000)]);
    await world.checkAt(81_000);

    should(waiting).match({ fate: 'accepted', attempt: 1 });
    should(world.retyped).be.empty();
    should(world.only).match({ fate: 'delivered', attempt: 1 });
    should(world.events).eql(['control.send_delivered']);
    should(world.notices).be.empty();
  });

  it('is unconfirmed, and told so, when the pane is unreadable and no turn is running to wait for', async () => {
    const world = new World(queuedSend());
    world.inPane = undefined;
    world.evidence(new ClaudeObservedInputObserver(), []);
    await world.checkAt(15_000);

    should(world.only).match({ fate: 'unaccounted', unaccountedReason: 'pane_unreadable' });
    should(world.notices).have.length(1);
  });

  it('still reports a dialog it cannot type past, even from a busy unreadable pane', async () => {
    const world = new World(queuedSend());
    world.pane = pane({ activeWork: true, promptReady: false, blockingPrompt: 'permission' });
    world.inPane = undefined;
    world.evidence(new ClaudeObservedInputObserver(), []);
    await world.checkAt(15_000);

    should(world.only).match({ fate: 'unaccounted', unaccountedReason: 'blocked_by_prompt' });
  });

  it('is typed again once the turn has ended and it is proven absent — into an idle pane', async () => {
    const world = new World(queuedSend());
    world.pane = busyPane();
    world.evidence(new ClaudeObservedInputObserver(), []);
    await world.checkAt(15_000);
    world.pane = pane();
    await world.checkAt(75_000);

    should(world.retyped).eql(['send-1']);
    should(world.only).match({ fate: 'accepted', attempt: 2 });
  });

  it('is typed again once into a mid-turn pane when no copy of it was ever typed into one', async () => {
    // Its first copy went into an idle pane, which leaves no queue a copy could be hiding in.
    const world = new World(record({ senderKind: 'agent', from: SENDER }));
    world.pane = busyPane();
    world.evidence(new CodexObservedInputObserver(), []);
    await world.checkAt(15_000);

    should(world.retyped).eql(['send-1']);
  });

  it('waits when the pane, re-read under the send lock, shows it held or mid-turn — and never says lost', async () => {
    const held = new World(record());
    held.withhold = 'held';
    await held.checkAt(60_000);
    const midTurn = new World(record());
    midTurn.withhold = 'busy';
    await midTurn.checkAt(60_000);

    for (const world of [held, midTurn]) {
      should(world.only).match({ fate: 'accepted', attempt: 1, deadlineAt: at(120_000) });
      should(world.events).be.empty();
    }
  });

  it('is unconfirmed, not "not delivered", when the re-read could not rule a held copy out', async () => {
    const world = new World(record({ senderKind: 'agent', from: SENDER }));
    world.withhold = 'unreadable';
    await world.checkAt(15_000);

    should(world.only).match({ fate: 'unaccounted', unaccountedReason: 'pane_unreadable', retryable: false });
    should(world.notices[0]?.record).match({ fate: 'unaccounted', unaccountedReason: 'pane_unreadable' });
  });

  it('is proven queued, and waits like a queued send, when the retry finds it held instead of typing it', async () => {
    const world = new World(record());
    world.retypeFindsHeld = true;
    await world.checkAt(60_000);

    should(world.only).match({ fate: 'queued', queueProof: 'pane', attempt: 1, deadlineAt: at(120_000) });
    should(world.retyped).be.empty();
  });
});

/**
 * A person's send the screen refused before any key is kept open as `untyped`, and this tracker types
 * it. The owner's message used to be withdrawn instead, and nothing ever tried it again.
 */
describe("typing a person's send that nothing was typed for yet", () => {
  it('does not use a stale untyped row when its failed first typing no longer has a stored row', async () => {
    const world = new World(record({ untyped: true }));
    world.retypeFails = true;
    world.onRead = () => world.records.delete('send-1');
    await should(world.checkAt(1_000)).be.rejectedWith('the send disappeared during its first typing');
    should(world.retyped).be.empty();
    should(world.notices).be.empty();
  });
  it('re-reads the ledger after a lost first-typing answer and never calls the now-typed owner message safe to retry', async () => {
    const world = new World(record({ untyped: true, senderKind: 'human', stuckAt: at(120_000) }));
    world.retypeFailsAfterKeys = true;
    await world.checkAt(defaultSendTrackerSettings.holdLimitMs);
    should(world.retyped).eql(['send-1']);
    should(world.only).match({ fate: 'unaccounted', unaccountedReason: 'timeout', retryable: false, attempt: 1 });
    should(world.only.untyped).not.equal(true);
    const boot = new World(world.only);
    await boot.checkAt(defaultSendTrackerSettings.holdLimitMs + 1_000);
    should(boot.retyped).be.empty();
    should(boot.only.message).equal(world.only.message);
  });
  it('looks again within seconds, not at the minute-long deadline a typed send waits for', async () => {
    const world = new World(record({ untyped: true }));
    world.withhold = 'unreadable';

    await world.checkAt(defaultSendTrackerSettings.untypedLookMs);

    should(world.only.fate).equal('accepted');
    should(world.only.untyped).be.true();
    should(world.only.deadlineAt).equal(at(2 * defaultSendTrackerSettings.untypedLookMs));
    should(world.events).not.containEql('control.send_unaccounted');
  });

  it('looks for a message it typed for the first time after seconds, so the next message does not wait a minute for it', async () => {
    const { firstCheckMs, untypedLookMs } = defaultSendTrackerSettings;
    const world = new World(record({ untyped: true }));

    await world.checkAt(untypedLookMs);

    should(world.retyped).eql(['send-1']);
    should(world.only).match({ fate: 'accepted', attempt: 1 });
    should(world.scheduled.at(-1)?.delayMs).equal(firstCheckMs);

    world.evidence(new ClaudeObservedInputObserver(), [claude.user(world.only.message, untypedLookMs + 50)]);
    world.nowMs = T0 + untypedLookMs + firstCheckMs;
    await world.fireScheduled();

    should(world.only.fate).equal('delivered');
    should(world.retyped).eql(['send-1']);
  });

  it('keeps a look asked for while a look runs, though the running look wants a later one', async () => {
    const { firstCheckMs } = defaultSendTrackerSettings;
    const world = new World(record({}));
    world.evidence(new ClaudeObservedInputObserver(), []);
    world.onRead = () => {
      world.onRead = undefined;
      world.tracker.track(ID);
      world.nowMs += 500;
    };

    await world.checkAt(10_000);
    should(world.scheduled.at(-1)?.delayMs).equal(firstCheckMs - 500);

    // Once that look has run, the next one is the send's own again.
    world.nowMs = T0 + 10_000 + firstCheckMs;
    await world.fireScheduled();
    should(world.scheduled.at(-1)?.delayMs).equal(60_000 - 10_000 - firstCheckMs);
  });

  it('waits its whole minute after a look that failed, though that look asked for a sooner one', async () => {
    const { busyExtensionMs, untypedLookMs } = defaultSendTrackerSettings;
    const world = new World(record({ untyped: true }));
    world.onRead = () => {
      world.tracker.track(ID);
      world.records.clear();
    };
    world.retypeFails = true;

    await should(world.checkAt(untypedLookMs)).be.rejected();
    should(world.scheduled.at(-1)?.delayMs).equal(busyExtensionMs);
  });

  it('drops a look asked for that is past', async () => {
    const { firstCheckMs } = defaultSendTrackerSettings;
    const world = new World(record({}));
    world.evidence(new ClaudeObservedInputObserver(), []);
    world.tracker.track(ID);

    await world.checkAt(firstCheckMs + 500);
    should(world.scheduled.at(-1)?.delayMs).equal(60_000 - firstCheckMs - 500);
  });

  it('waits out a draft in the way or a failed retype rather than settling it', async () => {
    const world = new World(record({ untyped: true }));
    world.retypeFails = true;

    await world.checkAt(defaultSendTrackerSettings.untypedLookMs);

    should(world.only).containEql({ fate: 'accepted', untyped: true });
  });

  it('types it even when no transcript can be read and the agent took a turn since: nothing typed can be a copy', async () => {
    const world = new World(record({ path: 'native-file', untyped: true }));
    world.readFails = true;
    world.target = { id: ID, status: 'running', mode: 'auto', turn: 6, turnState: 'working', turnStateAt: at(1_000) };
    world.pane = pane({ activeWork: true, promptReady: false });

    await world.checkAt(defaultSendTrackerSettings.untypedLookMs);

    should(world.retyped).eql(['send-1']);
    should(world.only.attempt).equal(1);
    should(world.only.untyped).be.undefined();
  });

  it("types the person's send before any other in the same look", async () => {
    const world = new World(
      record({ sendId: 'agent-1', senderKind: 'agent', from: SENDER, acceptedAt: at(0), attemptAt: at(0) }),
      record({ sendId: 'owner-1', untyped: true, acceptedAt: at(1_000), attemptAt: at(1_000) }),
    );

    await world.checkAt(defaultSendTrackerSettings.deadlinesMs.agent[0] as number);

    should(world.retyped).eql(['owner-1', 'agent-1']);
  });

  it.each([
    ['23 hours', 23, { fate: 'accepted' }, ['send-1']],
    ['25 hours', 25, { fate: 'timed_out', unaccountedReason: 'not_delivered', retryable: true }, []],
  ] as const)(
    'a send left untyped for %s: typed within a day, said as not delivered after it',
    async (_, hours, now, typed) => {
      const world = new World(record({ untyped: true, owner: 'mailbox' }));

      await world.checkAt(hours * 3_600_000);

      should(world.only).containEql(now);
      should(world.retyped).eql([...typed]);
    },
  );

  it('says a send never typed by the hold ceiling was not delivered, and lets the person retry it', async () => {
    const world = new World(record({ untyped: true }));
    world.withhold = 'unreadable';

    await world.checkAt(defaultSendTrackerSettings.holdLimitMs);

    should(world.only).containEql({ fate: 'timed_out', unaccountedReason: 'not_delivered', retryable: true });
  });

  /**
   * THE STUCK STATE, as v4 left it for six and a half hours: an idle pane whose composer the reader cannot prove
   * empty draws nothing by itself, so every try meets the same refusal. Each try is silent; past `stuckAlarmMs` the
   * send must be said out loud, once, and still be tried, so a redraw lets it through.
   */
  it('says a send stuck untyped past the limit out loud, once, and keeps trying until the screen reads clear', async () => {
    const { untypedLookMs, stuckAlarmMs } = defaultSendTrackerSettings;
    const world = new World(record({ untyped: true }));
    world.withhold = 'unreadable';

    // Every try up to the limit is a quiet retry: nothing typed, nobody told yet.
    for (let ms = untypedLookMs; ms < stuckAlarmMs; ms += untypedLookMs) await world.checkAt(ms);
    should(world.alarms).be.empty();
    should(world.only.stuckAt).be.undefined();

    // Past it, the send is marked, journalled and alarmed ONCE however many more tries meet the same screen.
    for (let ms = stuckAlarmMs; ms <= stuckAlarmMs + 12 * untypedLookMs; ms += untypedLookMs) await world.checkAt(ms);
    should(world.alarms).eql([{ sendId: 'send-1', waitedMs: stuckAlarmMs }]);
    should(world.only).containEql({ fate: 'accepted', untyped: true, stuckAt: at(stuckAlarmMs) });
    should(world.events.filter(event => event === 'control.send_stuck')).have.length(1);
    should(world.retyped).be.empty();

    // Something redraws the screen: the next try types it, and the mark comes off.
    world.withhold = undefined;
    await world.checkAt(stuckAlarmMs + 13 * untypedLookMs);
    should(world.retyped).eql(['send-1']);
    should(world.only.untyped).be.undefined();
    should(world.only.stuckAt).be.undefined();
    should(world.events).containEql('control.send_unstuck');
  });

  it('still marks and retries a stuck send when the alarm itself fails', async () => {
    const world = new World(record({ untyped: true }));
    world.withhold = 'unreadable';
    world.alarmFails = true;

    await world.checkAt(defaultSendTrackerSettings.stuckAlarmMs);

    should(world.alarms).have.length(1);
    should(world.only).containEql({
      fate: 'accepted',
      untyped: true,
      stuckAt: at(defaultSendTrackerSettings.stuckAlarmMs),
    });
    should(world.only.deadlineAt).equal(
      at(defaultSendTrackerSettings.stuckAlarmMs + defaultSendTrackerSettings.untypedLookMs),
    );
  });

  it('drops the stuck mark when the hold ceiling settles the send', async () => {
    const world = new World(record({ untyped: true, stuckAt: at(defaultSendTrackerSettings.stuckAlarmMs) }));
    world.withhold = 'unreadable';

    await world.checkAt(defaultSendTrackerSettings.holdLimitMs);

    should(world.only).containEql({ fate: 'timed_out', unaccountedReason: 'not_delivered' });
    should(world.only.stuckAt).be.undefined();
    should(world.alarms).be.empty();
  });

  it('settles it as ended when its session has ended', async () => {
    const world = new World(record({ untyped: true }));
    world.target = { id: ID, status: 'completed', mode: 'auto', turn: 4 };

    await world.checkAt(defaultSendTrackerSettings.untypedLookMs);

    should(world.only).containEql({ fate: 'timed_out', unaccountedReason: 'ferret_ended' });
    should(world.retyped).be.empty();
  });
});

/**
 * A send handed to a Claude ferret's MCP channel is never typed first; only the transcript says it arrived. The harness's
 * own RECEIPT (its `enqueue` line, written the instant a channel message arrives even mid-turn) is what stops the clock.
 * The MCP server's CLAIM is not a receipt: a send with no receipt within the window of its claim (or of the send, when
 * never claimed) falls back to typing — once, after one more look at the transcript — and a claimed one marks the channel
 * broken (the port's business; here only that the tracker asks for the fall back).
 */
describe('a send handed to the Claude channel', () => {
  const { channelReceiptMs, channelUnreadableMs, busyExtensionMs, untypedLookMs } = defaultSendTrackerSettings;
  const channelSend = (overrides: Partial<SendRecord> = {}) =>
    record({ path: 'channel', senderKind: 'agent', from: SENDER, ...overrides });
  const WRAPPED = '<channel source="ferretry" send_id="send-1">\nship it now please\n</channel>';
  /** The busy form: the harness drains the queued channel message as an attachment at the next tool boundary. */
  const channelDrained = (ms: number) => ({
    type: 'attachment',
    uuid: `q-${ms}`,
    timestamp: at(ms),
    attachment: {
      type: 'queued_command',
      prompt: WRAPPED,
      commandMode: 'prompt',
      origin: { kind: 'channel', server: 'ferretry' },
    },
  });

  it('is proven delivered by the user entry the channel message becomes, with nothing typed', async () => {
    const world = new World(channelSend());
    world.evidence(new ClaudeObservedInputObserver(), [
      claude.enqueue(WRAPPED, 20),
      { ...claude.user(WRAPPED, 40, 'u-1'), isMeta: true, origin: { kind: 'channel', server: 'ferretry' } },
    ]);

    await world.checkAt(2_000);

    should(world.only).match({ fate: 'delivered', evidence: { proof: 'normal-user-record' } });
    should(world.fellBack).be.empty();
    should(world.retyped).be.empty();
    should(world.channelReceipts).eql(['send-1']);
  });

  describe('two sends with IDENTICAL text', () => {
    const WRAPPED_2 = '<channel source="ferretry" send_id="send-2">\nship it now please\n</channel>';
    const twin = () => [channelSend(), channelSend({ sendId: 'send-2' })] as const;
    const byId = (world: World, sendId: string) => world.records.get(sendId);

    it('never share one receipt: only s1 enqueued -> s1 is received, s2 falls back and is typed once', async () => {
      const world = new World(...twin());
      world.evidence(new ClaudeObservedInputObserver(), [claude.enqueue(WRAPPED, 20)]);

      await world.checkAt(2_000);
      should(byId(world, 'send-1')).containEql({ fate: 'queued', path: 'channel' });
      should(byId(world, 'send-2')).containEql({ fate: 'accepted', path: 'channel' });

      await world.checkAt(channelReceiptMs);
      should(world.fellBack).eql(['send-2']);
      should(byId(world, 'send-1')).containEql({ fate: 'queued', path: 'channel' });
      should(world.channelReceipts).not.containEql('send-2');
    });

    it('each is received by its OWN enqueue line when both were enqueued: neither is typed', async () => {
      const world = new World(...twin());
      world.evidence(new ClaudeObservedInputObserver(), [claude.enqueue(WRAPPED, 20), claude.enqueue(WRAPPED_2, 30)]);

      await world.checkAt(2_000);
      await world.checkAt(channelReceiptMs + 1_000);

      should(byId(world, 'send-1')).containEql({ fate: 'queued', path: 'channel' });
      should(byId(world, 'send-2')).containEql({ fate: 'queued', path: 'channel' });
      should(world.fellBack).be.empty();
      should(world.channelReceipts).containEql('send-1').and.containEql('send-2');
    });

    it('are delivered only by their own user entry: s2 does not take s1’s delivery', async () => {
      const world = new World(...twin());
      world.evidence(new ClaudeObservedInputObserver(), [
        claude.enqueue(WRAPPED, 20),
        { ...claude.user(WRAPPED, 40, 'u-1'), isMeta: true, origin: { kind: 'channel', server: 'ferretry' } },
      ]);

      await world.checkAt(2_000);

      should(byId(world, 'send-1')).containEql({ fate: 'delivered' });
      should(byId(world, 'send-2')).containEql({ fate: 'accepted' });
      await world.checkAt(channelReceiptMs);
      should(world.fellBack).eql(['send-2']);
    });

    it('a typed send with the same text never takes a channel message’s proof for its own', async () => {
      const world = new World(record({ sendId: 'send-9', acceptedAt: at(0) }));
      world.evidence(new ClaudeObservedInputObserver(), [
        { ...claude.user(WRAPPED, 40, 'u-1'), isMeta: true, origin: { kind: 'channel', server: 'ferretry' } },
      ]);

      await world.checkAt(2_000);

      should(byId(world, 'send-9')).containEql({ fate: 'accepted' });
    });
  });

  it('counts the enqueue line as the receipt — queued, never typed — tells the channel, and waits for the delivery', async () => {
    const world = new World(channelSend());
    world.evidence(new ClaudeObservedInputObserver(), [claude.enqueue(WRAPPED, 20)]);

    await world.checkAt(2_000);
    await world.checkAt(channelReceiptMs + 1_000);

    should(world.only).containEql({ fate: 'queued', queueProof: 'transcript' });
    should(world.fellBack).be.empty();
    should(world.channelReceipts).eql(['send-1', 'send-1']);
    should(world.scheduled.at(-1)?.delayMs).equal(busyExtensionMs);
    // the tool boundary comes and the queued command is drained: delivered
    world.evidence(new ClaudeObservedInputObserver(), [
      claude.enqueue(WRAPPED, 20),
      claude.remove(WRAPPED, 7_000),
      channelDrained(7_000),
    ]);
    await world.checkAt(8_000);
    should(world.only).containEql({ fate: 'delivered' });
  });

  it('looks again at the receipt deadline instead of judging a send that is only seconds old', async () => {
    const world = new World(channelSend());

    await world.checkAt(2_000);

    should(world.only.fate).equal('accepted');
    should(world.fellBack).be.empty();
    should(world.scheduled.at(-1)?.delayMs).equal(channelReceiptMs - 2_000);
  });

  it('types it ONCE when the deadline passes with no receipt, and looks again within a second', async () => {
    const world = new World(channelSend());

    await world.checkAt(channelReceiptMs);

    should(world.fellBack).eql(['send-1']);
    should(world.only.path).equal('direct');
    should(world.scheduled.at(-1)?.delayMs).equal(untypedLookMs);
    // the row is a typed send now: it is never handed to the channel path again
    await world.checkAt(channelReceiptMs + 100);
    should(world.fellBack).eql(['send-1']);
  });

  it('a server CLAIM is not a receipt: a claimed send with no enqueue line waits for its own window from the claim, then falls back', async () => {
    const world = new World(channelSend());
    world.channelClaims.set('send-1', Date.parse(at(4_000)));

    // The send's own window is over, but the claim is only 6 s old: the push may still be landing.
    await world.checkAt(channelReceiptMs);
    should(world.fellBack).be.empty();
    should(world.scheduled.at(-1)?.delayMs).equal(4_000 + CHANNEL_WRITE_BUDGET_MS);

    await world.checkAt(4_000 + channelReceiptMs);
    should(world.fellBack).be.empty();
    should(world.scheduled.at(-1)?.delayMs).equal(CHANNEL_WRITE_BUDGET_MS);

    await world.checkAt(4_000 + CHANNEL_WRITE_BUDGET_MS + channelReceiptMs);
    should(world.fellBack).eql(['send-1']);
    should(world.channelReceipts).be.empty();
  });

  it('does not type a CLAIMED channel send when the harness went on in another conversation (a /clear): the receipt may have landed there', async () => {
    const world = new World(channelSend());
    world.channelClaims.set('send-1', Date.parse(at(4_000)));
    world.moved = true;

    await world.checkAt(4_000 + CHANNEL_WRITE_BUDGET_MS + channelReceiptMs);

    should(world.fellBack).be.empty();
    should(world.only).match({ fate: 'unaccounted', unaccountedReason: 'transcript_unreadable' });
  });

  it('still types a channel send nobody claimed once, though another conversation began: it was never handed over', async () => {
    const world = new World(channelSend());
    world.moved = true;

    await world.checkAt(channelReceiptMs);

    should(world.fellBack).eql(['send-1']);
    should(world.movedAsked).be.empty();
  });

  it('waits out a late GRANT: the server may still write it for the write budget after the grant, so nothing is typed before grant + budget + window', async () => {
    const world = new World(channelSend());
    world.channelClaims.set('send-1', Date.parse(at(9_000)));

    // The receipt window of the claim is over only at 9 s + 2 s budget + 10 s window; one ms short types nothing.
    await world.checkAt(9_000 + CHANNEL_WRITE_BUDGET_MS + channelReceiptMs - 1);
    should(world.fellBack).be.empty();
    should(world.scheduled.at(-1)?.delayMs).equal(1);

    await world.checkAt(9_000 + CHANNEL_WRITE_BUDGET_MS + channelReceiptMs);
    should(world.fellBack).eql(['send-1']);
  });

  it('does not type a send whose claim was granted WHILE the final transcript was being read: it waits for that grant’s own deadline', async () => {
    const world = new World(channelSend());
    world.onRead = () => {
      world.onRead = undefined;
      world.channelClaims.set('send-1', Date.parse(at(channelReceiptMs)));
    };

    await world.checkAt(channelReceiptMs);

    should(world.fellBack).be.empty();
    should(world.scheduled.at(-1)?.delayMs).equal(CHANNEL_WRITE_BUDGET_MS + channelReceiptMs);

    await world.checkAt(channelReceiptMs + CHANNEL_WRITE_BUDGET_MS + channelReceiptMs);
    should(world.fellBack).eql(['send-1']);
  });

  it('a send accepted BEFORE this daemon booted has an unknown claim state: it waits write budget + window from boot, re-reads, and only then types', async () => {
    const world = new World(channelSend());
    world.channelBootedAt = 30_000;
    world.channelBroken = true;

    // Its own window is long over, but a grant by the previous process could still be written: nothing before boot + budget + window.
    await world.checkAt(30_000 + CHANNEL_WRITE_BUDGET_MS + channelReceiptMs - 1);
    should(world.fellBack).be.empty();
    should(world.scheduled.at(-1)?.delayMs).equal(1);

    const reads = world.sinces.length;
    await world.checkAt(30_000 + CHANNEL_WRITE_BUDGET_MS + channelReceiptMs);
    should(world.fellBack).eql(['send-1']);
    // the transcript was read again at that instant (the guard right before the only typing)
    should(world.sinces.length).be.greaterThan(reads);
  });

  it('does not wait out the window for a send the server never claimed once the channel is marked broken', async () => {
    const world = new World(channelSend());
    world.channelBroken = true;

    await world.checkAt(2_000);

    should(world.fellBack).eql(['send-1']);
  });

  it('still waits out the window for a CLAIMED send on a broken channel: the claim might be landing', async () => {
    const world = new World(channelSend());
    world.channelBroken = true;
    world.channelClaims.set('send-1', Date.parse(at(1_500)));

    await world.checkAt(2_000);

    should(world.fellBack).be.empty();
  });

  it('keeps the send and SAYS so, with ids, when the fall back fails: the row is still a channel row and the next look retries', async () => {
    const world = new World(channelSend());
    world.fallBackFails = new Error('bind failed');

    await world.checkAt(channelReceiptMs);

    should(world.fellBack).be.empty();
    should(world.only.path).equal('channel');
    should(world.warned).have.length(1);
    should(world.warned[0]?.fields).eql({ ferret: ID, sendId: 'send-1', error: 'bind failed' });
    should(world.scheduled.at(-1)?.delayMs).equal(untypedLookMs);
    // the failure clears (the bind works again): the very next look types it, exactly once
    world.fallBackFails = undefined;
    await world.checkAt(channelReceiptMs + untypedLookMs);
    should(world.fellBack).eql(['send-1']);
    should(world.only.path).equal('direct');
  });

  it('says a failure that is not an Error as its text', async () => {
    const world = new World(channelSend());
    world.fallBackFails = 'plain failure' as unknown as Error;

    await world.checkAt(channelReceiptMs);

    should(world.warned[0]?.fields.error).equal('plain failure');
  });

  it('does NOT type when the enqueue line appears between the deadline and the typing: a slow receipt is a receipt', async () => {
    const world = new World(channelSend());
    // The first read (the look's own) shows nothing; the one-more look right before typing finds the enqueue line.
    world.readings = [
      { readable: true, inputs: [] },
      { readable: true, inputs: observe(new ClaudeObservedInputObserver(), [claude.enqueue(WRAPPED, 4_900)]) },
    ];

    await world.checkAt(channelReceiptMs);

    should(world.fellBack).be.empty();
    should(world.only).containEql({ fate: 'queued', queueProof: 'transcript', path: 'channel' });
    should(world.channelReceipts).eql(['send-1']);
  });

  it('does NOT type when the delivered user entry appears between the deadline and the typing', async () => {
    const world = new World(channelSend());
    world.readings = [
      { readable: true, inputs: [] },
      {
        readable: true,
        inputs: observe(new ClaudeObservedInputObserver(), [
          { ...claude.user(WRAPPED, 4_950, 'late'), isMeta: true, origin: { kind: 'channel', server: 'ferretry' } },
        ]),
      },
    ];

    await world.checkAt(channelReceiptMs);

    should(world.fellBack).be.empty();
    should(world.only).containEql({ fate: 'delivered' });
  });

  it('never types on a guess: a transcript the last look cannot read waits, then says it is unconfirmed', async () => {
    const world = new World(channelSend());
    world.readings = [
      { readable: true, inputs: [] },
      { readable: false, inputs: [] },
    ];

    await world.checkAt(channelReceiptMs);
    should(world.fellBack).be.empty();
    should(world.only.fate).equal('accepted');

    world.readings = [
      { readable: true, inputs: [] },
      { readable: false, unbound: true, inputs: [] },
    ];
    await world.checkAt(channelUnreadableMs);
    should(world.only).containEql({ fate: 'unaccounted', unaccountedReason: 'transcript_unbound' });
    should(world.fellBack).be.empty();

    const other = new World(channelSend());
    other.readings = [
      { readable: true, inputs: [] },
      { readable: false, inputs: [] },
    ];
    await other.checkAt(channelUnreadableMs);
    should(other.only).containEql({ fate: 'unaccounted', unaccountedReason: 'transcript_unreadable' });
  });

  it('is said unconfirmed at the hold ceiling, whatever the transcript did or did not show', async () => {
    const world = new World(channelSend({ fate: 'queued', queuedAt: at(20) }));

    await world.checkAt(defaultSendTrackerSettings.holdLimitMs);

    should(world.only).containEql({ fate: 'unaccounted', unaccountedReason: 'timeout' });
  });
});

/**
 * The owner's ruling (2026-11-15): the sender checks EVERY SECOND, and types only into a pane that is not compacting, is
 * not parked on a dialog or consent prompt, and whose composer is empty. Each condition is the send service's own refusal
 * (see service.test.ts); here the tracker's cadence is pinned — a withheld try is looked at again within a second and
 * the send is typed on the first try after the condition clears.
 */
describe('the sender checks every second before it types', () => {
  const { untypedLookMs } = defaultSendTrackerSettings;

  it('looks again every second, not every five', () => {
    should(untypedLookMs).equal(1_000);
    should(defaultSendTrackerSettings.deferredNudgeMs).equal(1_000);
  });

  const holds: ReadonlyArray<readonly [string, SendRetypeWithholding]> = [
    ['the pane is compacting its context (busy)', 'busy'],
    ['the pane is parked on a dialog or consent prompt (not at a prompt)', 'busy'],
  ];
  for (const [name, reason] of holds) {
    it(`does NOT type while ${name}, and types within a second of it clearing`, async () => {
      const world = new World(record({ untyped: true, senderKind: 'agent', from: SENDER }));
      world.withhold = reason;

      await world.checkAt(untypedLookMs);
      await world.checkAt(2 * untypedLookMs);
      should(world.retyped).be.empty();
      should(world.scheduled.at(-1)?.delayMs).equal(untypedLookMs);

      world.withhold = undefined;
      await world.checkAt(3 * untypedLookMs);
      should(world.retyped).eql(['send-1']);
    });
  }

  it('does NOT type while the composer holds text, and types within a second of it being empty', async () => {
    const world = new World(record({ untyped: true }));
    world.retypeFails = true; // the service refuses with the composer's draft; the tracker treats it as "not yet"

    await world.checkAt(untypedLookMs);
    await world.checkAt(2 * untypedLookMs);
    should(world.retyped).be.empty();
    should(world.only).containEql({ fate: 'accepted', untyped: true });
    should(world.only.deadlineAt).equal(at(3 * untypedLookMs));

    world.retypeFails = false;
    await world.checkAt(3 * untypedLookMs);
    should(world.retyped).eql(['send-1']);
  });
});

/**
 * A `/compact` typed in the moment a turn ended: the pane still looked busy, so it went in by the busy road, and Claude Code ran
 * it at once. Its queue never recorded it, and the transcript names a command in tags of its own. The send stayed `accepted`, and
 * every message behind it stood still at an idle ferret.
 */
describe('a typed command, in the words Claude Code writes for it', () => {
  const typed = (message: string, overrides: Partial<SendRecord> = {}) =>
    record({ path: 'native-inline', busyTyped: true, message, matchText: message, turn: undefined, ...overrides });
  const ran = (name: string, words: string) =>
    `<command-name>${name}</command-name>\n            <command-message>${name.slice(1)}</command-message>\n            <command-args>${words}</command-args>`;

  it('is proven by the record of that very command, with its words, whatever the order of the tags', async () => {
    for (const [message, text] of [
      ['/compact', ran('/compact', '')],
      ['/compact keep the names', ran('/compact', 'keep the names')],
      ['/tidy', '<command-message>tidy is running…</command-message>\n<command-name>/tidy</command-name>'],
    ] as const) {
      const world = new World(typed(message));
      world.evidence(new ClaudeObservedInputObserver(), [claude.user(text, 900, 'the-command')]);

      await world.checkAt(2_000);

      should(world.only).match({ fate: 'delivered', evidence: { key: 'the-command', tier: 'exact-text' } });
    }
  });

  it('gives each of two equal commands a record of its own', async () => {
    const world = new World(
      typed('/compact'),
      typed('/compact', { sendId: 'send-2', acceptedAt: at(500), attemptAt: at(500) }),
    );
    world.evidence(new ClaudeObservedInputObserver(), [claude.user(ran('/compact', ''), 900, 'first')]);

    await world.checkAt(2_000);

    should(world.only.evidence?.key).equal('first');
    should(world.records.get('send-2')?.fate).equal('accepted');
  });

  it('is waited for while the ferret works or compacts, then proven by its late record, however long it ran', async () => {
    for (const running of [{ compacting: true }, { activeWork: true }]) {
      // Typed at an idle ferret, so no busy road holds it.
      const world = new World(typed('/compact', { path: 'direct', busyTyped: undefined }));
      world.evidence(new ClaudeObservedInputObserver(), []);
      world.pane = pane({ promptReady: false, ...running });

      for (const ms of [60_000, 120_000]) await world.checkAt(ms);
      should(world.only).match({ fate: 'accepted', attempt: 1 });
      should(world.events).be.empty();
      world.pane = pane();
      world.evidence(new ClaudeObservedInputObserver(), [claude.user(ran('/compact', ''), 130_000)]);
      await world.checkAt(180_000);

      should(world.events).eql(['control.send_delivered']);
      should(world.retyped).be.empty();
    }
  });

  it('is never typed a second time when no record says it ran, where a message that begins with a path still is', async () => {
    const world = new World(typed('/cost', { path: 'direct', busyTyped: undefined }));
    world.evidence(new ClaudeObservedInputObserver(), []);
    const path = new World(typed('/srv/app is where it broke', { path: 'direct', busyTyped: undefined }));
    path.evidence(new ClaudeObservedInputObserver(), []);

    for (const ms of [60_000, 62_000, 120_000]) await world.checkAt(ms);
    await path.checkAt(60_000);

    should(world.retyped).be.empty();
    should(world.only).match({ fate: 'unaccounted', unaccountedReason: 'landing_unconfirmed' });
    should(path.retyped).eql(['send-1']);
  });

  it('is not proven by another command, by other words, or by a message that only speaks of it', async () => {
    for (const text of [
      ran('/model', ''),
      ran('/compact', 'keep the names'),
      `what does ${ran('/compact', '')} mean?`,
      '<local-command-stdout>/compact</local-command-stdout>',
    ]) {
      const world = new World(typed('/compact'));
      world.evidence(new ClaudeObservedInputObserver(), [claude.user(text, 900)]);

      await world.checkAt(2_000);

      should(world.only.fate).equal('accepted');
    }
  });
});

describe('a send nothing can prove, at a ferret at rest', () => {
  const busyPane = () => pane({ activeWork: true, promptReady: false });
  const behind = (overrides: Partial<SendRecord> = {}) =>
    record({ path: 'native-inline', busyTyped: true, turn: undefined, ...overrides });
  /** Its words are in the transcript, which rules out absence, in a record that proves nothing. */
  const spokenOf = claude.user('the owner said: shipitnowplease and left', 900);

  it('is said unconfirmed after a minute, so the queue goes on, and is never typed again', async () => {
    const world = new World(behind());
    world.evidence(new ClaudeObservedInputObserver(), [spokenOf]);

    await world.checkAt(60_000);
    const first = world.only;
    await world.checkAt(62_000);
    const second = world.only;
    await world.checkAt(200_000);

    // One look may have met a turn just as it ended: the next one, two seconds later, decides.
    should(first).match({ fate: 'accepted', deadlineAt: at(62_000) });
    should(second).match({ fate: 'unaccounted', unaccountedReason: 'landing_unconfirmed' });
    should(world.retyped).be.empty();
    should(world.resubmitted).be.empty();
  });

  it('is still proven by a record that turns up later', async () => {
    const world = new World(behind());
    world.evidence(new ClaudeObservedInputObserver(), [spokenOf]);
    for (const ms of [60_000, 62_000]) await world.checkAt(ms);

    world.evidence(new ClaudeObservedInputObserver(), [spokenOf, claude.user('ship it now please', 63_000)]);
    await world.checkAt(70_000);

    should(world.only.fate).equal('delivered');
  });

  it('is delivered, not doubted, when its proof is written between the two looks', async () => {
    const world = new World(behind());
    world.evidence(new ClaudeObservedInputObserver(), [spokenOf]);
    await world.checkAt(60_000);

    world.evidence(new ClaudeObservedInputObserver(), [spokenOf, claude.user('ship it now please', 60_500)]);
    await world.checkAt(62_000);

    should(world.events).eql(['control.send_delivered']);
  });

  it('is waited for while the ferret works, compacts, starts, shows a dialog or is typed into', async () => {
    for (const shown of [
      busyPane(),
      pane({ compacting: true }),
      pane({ startupParked: true }),
      pane({ typing: true }),
      pane({ promptReady: false }),
    ]) {
      const world = new World(behind());
      world.evidence(new ClaudeObservedInputObserver(), [spokenOf]);
      world.pane = shown;

      for (const ms of [60_000, 62_000, 120_000, 600_000]) await world.checkAt(ms);

      should(world.only).match({ fate: 'accepted', attempt: 1 });
      should(world.retyped).be.empty();
    }
  });

  it('starts its two looks over when the ferret worked in between', async () => {
    const world = new World(behind());
    world.evidence(new ClaudeObservedInputObserver(), [spokenOf]);
    await world.checkAt(60_000);
    world.pane = busyPane();
    await world.checkAt(62_000);
    world.pane = pane();
    await world.checkAt(122_000);

    should(world.only).match({ fate: 'accepted', deadlineAt: at(124_000) });
  });

  it('is given up the same way while a person has their own words in the box', async () => {
    const world = new World(behind());
    world.evidence(new ClaudeObservedInputObserver(), []);
    world.pane = pane({ promptReady: false, draft: 'words of a person' });

    for (const ms of [60_000, 62_000]) await world.checkAt(ms);

    should(world.only).match({ fate: 'unaccounted', unaccountedReason: 'landing_unconfirmed' });
    should(world.retyped).be.empty();
  });

  it('is said to sit typed in the box when that is where it is, a short word too, which no Enter is pressed for', async () => {
    const world = new World(behind({ message: 'yes', matchText: 'yes' }));
    world.evidence(new ClaudeObservedInputObserver(), []);
    world.pane = pane({ promptReady: false, draft: 'yes' });
    world.inPane = 'composer';

    for (const ms of [60_000, 62_000]) await world.checkAt(ms);

    should(world.only).match({ fate: 'unaccounted', unaccountedReason: 'typed_not_submitted', typedNotSent: true });
    should(world.resubmitted).be.empty();
  });

  /** One look whose last read before the keys does not end within its five seconds. */
  const slowLook = async (world: World, ms: number): Promise<void> => {
    const reads = world.sinces.length + 2;
    const checking = world.checkAt(ms);
    for (let turn = 0; turn < 100 && world.sinces.length < reads; turn += 1) await Promise.resolve();
    await world.timers.advance(5_000);
    await checking;
  };

  it('arrives, once, when the terminal swallowed it and the last read before the keys was too slow twice', async () => {
    const world = new World(record());
    const late: Array<(reading: SendEvidenceReading) => void> = [];
    // A look reads once for itself and once more right before the keys.
    world.readOverride = async index =>
      index === 2 || index === 4 ? await new Promise(resolve => void late.push(resolve)) : world.reading;

    for (const ms of [60_000, 120_000]) {
      await slowLook(world, ms);
      should(world.only).match({ fate: 'accepted', attempt: 1, deadlineAt: at(ms + 60_000) });
      late.pop()?.({ readable: true, inputs: [] });
      await Promise.resolve();
    }
    await world.checkAt(180_000);
    world.evidence(new ClaudeObservedInputObserver(), [claude.user('ship it now please', 180_500)]);
    for (const ms of [182_000, 242_000, 600_000]) await world.checkAt(ms);

    should(world.retyped).eql(['send-1']);
    should(world.only).match({ fate: 'delivered', attempt: 2 });
    should(world.events).eql(['control.send_delivered']);
  });

  it('is given up only when it is five minutes old while that last read fails, or never ends', async () => {
    const failing = new World(record());
    failing.readOverride = async index => ({ readable: index % 2 === 1, inputs: [] });
    await failing.checkAt(60_000);
    const endless = new World(record());
    endless.readOverride = async index =>
      index === 2 ? await new Promise<SendEvidenceReading>(() => {}) : { readable: true, inputs: [] };
    await slowLook(endless, 60_000);

    for (const world of [failing, endless]) {
      for (const ms of [120_000, 180_000, 240_000]) await world.checkAt(ms);
      should(world.only).match({ fate: 'accepted', deadlineAt: at(300_000) });
      await world.checkAt(300_000);
      should(world.only).match({ fate: 'accepted', deadlineAt: at(302_000) });
      await world.checkAt(302_000);

      should(world.only).match({ fate: 'unaccounted', attempt: 1, unaccountedReason: 'landing_unconfirmed' });
      should(world.retyped).be.empty();
    }
  });

  it('gives each attempt two looks of its own: one look at an earlier attempt does not count', async () => {
    const short = { message: 'yes', matchText: 'yes' };
    const world = new World(behind(short));
    world.evidence(new ClaudeObservedInputObserver(), []);
    world.pane = pane({ promptReady: false, draft: 'yes' });
    world.inPane = 'composer';
    await world.checkAt(60_000);
    // Typed again by another road (a person's Send again) before the second look.
    world.records.set('send-1', behind({ ...short, attempt: 2, attemptAt: at(61_000), deadlineAt: at(121_000) }));

    await world.checkAt(121_000);
    should(world.only).match({ fate: 'accepted', attempt: 2, deadlineAt: at(123_000) });
    await world.checkAt(123_000);

    should(world.only).match({ fate: 'unaccounted', attempt: 2, unaccountedReason: 'typed_not_submitted' });
  });
});
