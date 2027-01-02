import { describe, it } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import should from 'should';
import { SessionSendError } from '../../../daemon/lib/delivery/mounts/session-send.ts';
import { CancellableTimers } from '../../../daemon/adapters/cancellable-timers.ts';
import { ClockSendScheduler } from '../../../daemon/adapters/clock-send-scheduler.ts';
import {
  type QueuedSend,
  SendPathDeliveryView,
  SendPathQueueTransport,
} from '../../../daemon/adapters/send-path-delivery.ts';
import { QueueDeliverer } from '../../../daemon/lib/queue/deliverer.ts';
import { QueueingSends } from '../../../daemon/lib/queue/queueing-sends.ts';
import { SessionQueueService } from '../../../daemon/lib/queue/service.ts';
import {
  foldQueue,
  KeyedSerialExecutor,
  type LedgerRecord,
  parseSessionId,
  type QueueEvent,
  type SendResult,
  type SessionQueueStore,
  type SessionStatus,
} from '../../../contract/index.ts';

/**
 * A MESSAGE TO A FERRET THAT IS STILL STARTING WAITS FOR IT. A start can take many seconds (it may even wait in the start
 * line before it has a pane), and a message typed meanwhile was refused as "no live agent to type into" and failed for
 * good. Here the pane and the typing are fakes; what is real is the queue, its deliverer and the view it reads.
 */

const ID = parseSessionId('session-1');
const LEAD = parseSessionId('session-2');
const START = '2026-12-23T06:00:00.000Z';

class World {
  readonly clock = fixedClock(START);
  readonly timers = new CancellableTimers(this.clock);
  readonly log: QueueEvent[] = [];
  /** What each key was, and when (seconds after the start of the test). */
  readonly keys: { readonly words: string; readonly at: number }[] = [];
  /** What the ferret is: `starting` has no pane, as a ferret waiting for its start has none. */
  status: SessionStatus = 'starting';
  /** Whether this process is the one starting it; a `starting` record a restart left behind is not. */
  startedHere = true;
  readonly sends: QueueingSends;
  readonly deliverer: QueueDeliverer;
  readonly began = this.clock.nowMs();

  constructor(kind: 'human' | 'agent') {
    const store: SessionQueueStore = {
      messages: async () => foldQueue(this.log),
      append: async (_id, event) => void this.log.push(event),
    };
    const queue = new SessionQueueService({
      store,
      clock: { now: () => this.clock.now() },
      serial: new KeyedSerialExecutor(),
    });
    this.deliverer = new QueueDeliverer({
      store,
      serial: new KeyedSerialExecutor(),
      clock: { now: () => this.clock.now() },
      scheduler: new ClockSendScheduler(this.clock),
      view: async id =>
        await new SendPathDeliveryView(
          {
            read: async () => ({
              id,
              status: this.status,
              mode: 'auto',
              turn: 0,
              ...(this.status === 'starting' && this.startedHere ? { startingHere: true as const } : {}),
            }),
          },
          {
            observe: async () =>
              this.status === 'starting'
                ? { alive: false, dead: false, promptReady: false, activeWork: false }
                : { alive: true, dead: false, promptReady: true, activeWork: false },
          },
          { launching: () => false },
        ).view(id),
      transport: new SendPathQueueTransport(
        {
          type: async (_id, request: QueuedSend): Promise<SendResult> => {
            // What the real pane did: no pane, nothing to type into, and the message failed for good. A stopped ferret
            // refuses too: a message that waited never starts one (its sender is told to send it again).
            if (this.status === 'starting')
              throw new SessionSendError(
                'refused',
                'session session-1 has no live agent to type into; revive it first',
              );
            if (this.status === 'stopped')
              throw new SessionSendError('refused', 'it stopped before this message could be typed; send it again');
            this.keys.push({ words: request.message, at: (this.clock.nowMs() - this.began) / 1000 });
            return { ferret: ID, disposition: 'sent', sendId: request.sendId, fate: 'accepted' };
          },
          finishOwnDraft: async () => ({ kind: 'clear' as const }),
          typedUnshown: () => false,
          mayStop: async () => true,
        },
        { list: async () => [] as LedgerRecord[] },
        { check: async () => undefined },
      ),
      sessions: () => [ID],
      sleep: async milliseconds => await this.timers.after(milliseconds).done,
    });
    this.sends = new QueueingSends(
      {
        queue,
        deliverer: this.deliverer,
        direct: { send: async () => ({ ferret: ID, disposition: 'sent' }), authorize: async () => undefined },
        target: async () => ({ mode: 'auto' }),
        timer: milliseconds => this.timers.after(milliseconds),
      },
      kind,
    );
  }

  state(sendId: string): string | undefined {
    return foldQueue(this.log).find(message => message.id === sendId)?.state;
  }

  /** Moves the clock to `seconds` after the test began, letting every look due on the way run. */
  async at(seconds: number): Promise<void> {
    for (let step = 0; step < Math.ceil(seconds) + 5 && this.clock.nowMs() - this.began < seconds * 1000; step += 1) {
      await this.clock.advance(Math.min(1_000, seconds * 1000 - (this.clock.nowMs() - this.began)));
      await settle();
    }
  }
}

const settle = async (): Promise<void> => {
  for (let index = 0; index < 20; index += 1) await new Promise(resolve => setTimeout(resolve, 0));
};

describe('a message to a ferret that is still starting', () => {
  for (const kind of ['human', 'agent'] as const)
    for (const startsAt of [0, 2, 5, 8, 15])
      it(`should wait for it, from ${kind === 'human' ? 'the owner' : 'a lead'}, and be typed once when its start is done at ${startsAt} s`, async () => {
        const world = new World(kind);
        void world.sends.send({
          id: ID,
          sendId: 'q-1',
          message: 'after your task, report',
          ...(kind === 'agent' ? { senderReference: LEAD, label: 'blocker' as const } : {}),
        });
        await settle();
        // The start takes `startsAt` seconds: the message is held all that time, never failed, never typed.
        for (const second of [0, 2, 5, 8, 15].filter(second => second < startsAt)) {
          await world.at(second);
          should(world.keys).eql([]);
          should(world.state('q-1')).equal('queued');
        }
        await world.at(startsAt);
        should(world.keys).eql([]);
        world.status = 'running';
        await world.deliverer.changed(ID);
        await world.at(startsAt + 6);
        should(world.keys.map(key => key.words)).eql(['after your task, report']);
        should(world.state('q-1')).equal('delivered');
        // Typed once, and never before the start was done.
        should(world.keys[0]?.at ?? 0).aboveOrEqual(startsAt);
      });

  for (const kind of ['human', 'agent'] as const)
    it(`should not wait for ever for a start that failed: ${kind === 'human' ? 'the owner' : 'a lead'}'s message is handed over`, async () => {
      const world = new World(kind);
      void world.sends.send({
        id: ID,
        sendId: 'q-1',
        message: 'hello',
        ...(kind === 'agent' ? { senderReference: LEAD, label: 'blocker' as const } : {}),
      });
      await settle();
      await world.at(5);
      should(world.keys).eql([]);
      should(world.state('q-1')).equal('queued');
      // The start failed: the ferret is stopped. Nothing holds the message for "launching" any more: the send path
      // answers it (refused, nothing typed), so its sender hears of it and it is not left waiting.
      world.status = 'stopped';
      await world.deliverer.changed(ID);
      await world.at(10);
      should(world.keys).eql([]);
      should(world.state('q-1')).equal('failed');
    });

  for (const kind of ['human', 'agent'] as const)
    it(`should not hold ${kind === 'human' ? "the owner's" : "a lead's"} message for a start a restart cut off: it fails at once, as before`, async () => {
      const world = new World(kind);
      // The record says `starting`, but it is from before this boot: nobody in this process is starting it.
      world.startedHere = false;
      void world.sends.send({
        id: ID,
        sendId: 'q-1',
        message: 'hello',
        ...(kind === 'agent' ? { senderReference: LEAD, label: 'blocker' as const } : {}),
      });
      await settle();
      await world.at(2);
      should(world.keys).eql([]);
      should(world.state('q-1')).equal('failed');
    });
});
