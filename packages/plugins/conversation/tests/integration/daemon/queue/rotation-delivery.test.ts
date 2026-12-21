import type { Instant } from '@ferretry/std';
import { describe, it } from 'bun:test';
import { state as kernelState } from '@ferretry/kernel/host';
import should from 'should';
import { CONVERSATION_STATE } from '../../../../contract/index.ts';
import { StateQueueStore } from '../../../../daemon/queue/adapters/index.ts';
import {
  defaultQueueDeliverySettings,
  QueueDeliverer,
  type QueueDelivery,
} from '../../../../../../core/mailbox/daemon/lib/queue/deliverer.ts';
import type { DeliveryView, HandOver } from '@ferretry/core-mailbox/contract';
import type { QueueEvent } from '@ferretry/core-mailbox/contract';
import type { SessionQueueStore } from '@ferretry/core-mailbox/contract';
import { SessionQueueService } from '../../../../../../core/mailbox/daemon/lib/queue/service.ts';
import type { SendFate } from '../../../../daemon/seams/ledger-types.ts';
import { KeyedSerialExecutor } from '../../../../daemon/seams/keyed-serial-executor.ts';
import { parseSessionId, type SessionId } from '../../../../daemon/seams/ferret-id.ts';

const ID = parseSessionId('session-1');
const T0 = Date.UTC(2026, 10, 1, 8, 0, 0);

/** The real store over a real state port (in memory), the real service and deliverer, and a lock that is checked. */
function world(rotateEvents: number) {
  const fs = kernelState.createMemoryHostFs();
  const port = kernelState.createStatePort({
    home: '/home/fy',
    pluginId: 'conversation',
    files: CONVERSATION_STATE,
    fs,
  });
  const inner = new StateQueueStore(port, rotateEvents);
  const locks = new KeyedSerialExecutor();
  const held = new Set<string>();
  const appended: QueueEvent[] = [];
  const serial = {
    run: async <T>(key: string, work: () => Promise<T>): Promise<T> =>
      await locks.run(key, async () => {
        held.add(key);
        try {
          return await work();
        } finally {
          held.delete(key);
        }
      }),
    runExclusive: async <T>(work: () => Promise<T>): Promise<T> => await locks.runExclusive(work),
  };
  /** Every append is checked to hold the session's queue lock, which is what a rotation relies on. */
  const store: SessionQueueStore = {
    messages: async id => await inner.messages(id),
    textOf: async (id, message) => await inner.textOf(id, message),
    append: async (id, event) => {
      if (!held.has(id)) throw new Error(`an append of ${event.kind} did not hold the queue lock`);
      appended.push(event);
      await inner.append(id, event);
    },
  };
  let seconds = 0;
  const clock = { now: () => new Date(T0 + seconds++ * 1_000).toISOString() as Instant };
  const service = new SessionQueueService({ store, clock, serial });
  const handed: string[] = [];
  /** The text of each member of each hand-over, as the transport was given it. */
  const typed: string[] = [];
  const fates = new Map<string, SendFate>();
  const answers: HandOver[] = [];
  const deliverer = new QueueDeliverer(
    {
      store,
      serial,
      // Never the look's own lock: the re-check runs INSIDE a look, and a keyed lock is not re-entrant.
      rows: new KeyedSerialExecutor(),
      clock,
      scheduler: { schedule: () => undefined, cancelAll: () => undefined },
      view: async (): Promise<DeliveryView> => ({
        target: { id: ID, status: 'running', mode: 'auto', turn: 4, harness: 'claude' },
        pane: { alive: true, dead: false, promptReady: false, activeWork: true },
        launching: false,
      }),
      transport: {
        handOver: async (_id: SessionId, delivery: QueueDelivery) => {
          handed.push(delivery.sendId);
          for (const member of delivery.members) typed.push(member.text);
          return answers.shift() ?? { kind: 'landed' };
        },
        fate: async (_id: SessionId, messageId: string) => fates.get(messageId),
        clearOwnDraft: async () => ({ kind: 'foreign' }),
        recheck: async () => undefined,
      },
      sessions: () => [ID],
      sleep: async () => undefined,
    },
    { ...defaultQueueDeliverySettings },
  );
  return { fs, port, store, service, deliverer, handed, typed, fates, answers, appended, clock };
}

describe('delivering across a rotation of the queue log', () => {
  it('should hand every message over exactly once when the log rotates while one is typing and others wait', async () => {
    const { fs, port, service, deliverer, handed, fates, answers } = world(8);
    await service.enqueue(ID, { id: 'a', sender: 'human', text: 'first' });
    await service.enqueue(ID, { id: 'b', sender: 'human', text: 'second' });
    await service.enqueue(ID, { id: 'c', sender: 'human', text: 'third' });
    // The pane takes `a` but proves nothing: it stays typing, and nothing is typed behind it.
    answers.push({ kind: 'unproven' });
    await deliverer.enqueued(ID);
    should(handed).eql(['a']);

    // Enough traffic from other messages to rotate the log with `a` typing and `b`, `c` waiting.
    for (const pad of ['p1', 'p2', 'p3']) {
      await service.enqueue(ID, { id: pad, sender: 'human', text: pad });
      await service.cancel(ID, pad);
    }
    const shards = [...fs.snapshot().keys()].filter(path => path.includes('/queue-shards/'));
    should(shards.length).be.above(0);
    should((await service.list(ID)).map(entry => [entry.id, entry.state])).eql([
      ['a', 'typing'],
      ['b', 'queued'],
      ['c', 'queued'],
      ['p1', 'cancelled'],
      ['p2', 'cancelled'],
      ['p3', 'cancelled'],
    ]);

    // The ledger proves `a` landed; the deliverer goes on with the rest. A daemon restart in the middle changes nothing.
    fates.set('a', 'delivered');
    await deliverer.changed(ID);
    await deliverer.look(ID);
    await deliverer.look(ID);

    should(handed).eql(['a', 'b', 'c']);
    should((await service.list(ID)).map(entry => [entry.id, entry.state])).eql([
      ['a', 'read'],
      ['b', 'delivered'],
      ['c', 'delivered'],
      ['p1', 'cancelled'],
      ['p2', 'cancelled'],
      ['p3', 'cancelled'],
    ]);
    // A cold start over the files alone hands nothing again.
    const cold = new StateQueueStore(port, 8);
    should((await cold.messages(ID)).filter(entry => entry.state === 'queued')).eql([]);
  });

  it('should hold the queue lock for every append the service and the deliverer make', async () => {
    const { service, deliverer, appended, handed, answers } = world(1_000);
    await service.enqueue(ID, { id: 'a', sender: 'human', text: 'first' });
    await service.enqueue(ID, { id: 'b', sender: 'human', text: 'second' });
    await service.edit(ID, 'b', 'second, revised');
    await service.cancel(ID, 'b');
    answers.push({ kind: 'refused', reason: 'unreadable' });
    await deliverer.enqueued(ID);
    await deliverer.look(ID);

    // A throw from the checked store would have failed one of the calls above; and every kind was written.
    should(new Set(appended.map(event => event.kind))).eql(new Set(['enqueued', 'edited', 'moved', 'waiting']));
    should(handed.length).be.above(0);
  });

  it('should not be able to append outside the lock (the check itself works)', async () => {
    const { store } = world(10);

    await should(
      store.append(ID, {
        v: 1,
        kind: 'moved',
        at: '2026-11-01T08:00:00.000Z' as Instant,
        id: 'a',
        state: 'read',
      }),
    ).be.rejectedWith(/did not hold the queue lock/);
  });

  it('should hand a big message over with its whole text and only for the message being typed', async () => {
    const { fs, service, deliverer, typed, fates, handed } = world(1_000);
    const text = `paste:${'z'.repeat(3 * 1024 * 1024)}`;
    await service.enqueue(ID, { id: 'big', sender: 'human', text });
    // Every listing shows the preview; no text is held for it.
    should((await service.list(ID))[0]?.text.length).be.below(200);

    await deliverer.enqueued(ID);

    should(handed).eql(['big']);
    should(typed).eql([text]);
    fates.set('big', 'delivered');
    await deliverer.look(ID);
    should((await service.list(ID)).map(entry => [entry.id, entry.state])).eql([['big', 'read']]);
    should([...fs.snapshot().keys()].filter(path => path.includes('/queue-blobs/'))).eql([]);
  });

  it('should fail a big message whose file is damaged without typing it, and go on to the next', async () => {
    const { fs, service, deliverer, typed, handed } = world(1_000);
    await service.enqueue(ID, { id: 'big', sender: 'human', text: `paste:${'z'.repeat(2 * 1024 * 1024)}` });
    const [path] = [...fs.snapshot().keys()].filter(file => file.includes('/queue-blobs/')) as [string];
    await fs.writeAtomic(path, new TextEncoder().encode('not the text'), 0o600);
    await service.enqueue(ID, { id: 'small', sender: 'human', text: 'after it' });

    await deliverer.enqueued(ID);

    should(typed).eql(['after it']);
    should(handed).eql(['small']);
    const states = (await service.list(ID)).map(entry => [entry.id, entry.state]);
    should(states).eql([
      ['big', 'failed'],
      ['small', 'delivered'],
    ]);
    should((await service.list(ID))[0]?.failure ?? '').containEql('missing or damaged');
  });
});
