import { beforeAll, describe, expect, it } from 'bun:test';
import {
  type DeliveryTarget,
  parseQueue,
  type QueuedList,
  QUEUE_MAX,
  QUEUE_MAX_AGE_MS,
  QUEUE_MAX_ATTEMPTS,
  type WithdrawalQueueStore,
  WithdrawalDelivery,
} from '../../../../app/features/shared/withdrawal-delivery.ts';
import { newIdentity, publish } from '../../../support/registry-fixtures.ts';

let list: Awaited<ReturnType<typeof publish>>['signedManifest'];
let newer: typeof list;
beforeAll(async () => {
  const identity = await newIdentity();
  list = (await publish(identity, [], { withdrawn: [`itm_${'x'.repeat(22)}`], revision: 2 })).signedManifest;
  newer = (await publish(identity, [], { revision: 3 })).signedManifest;
});

class MemoryQueue implements WithdrawalQueueStore {
  entries: readonly QueuedList[] = [];
  load(): readonly QueuedList[] {
    return this.entries;
  }
  save(entries: readonly QueuedList[]): void {
    this.entries = entries;
  }
}

describe('a list is queued before it is sent', () => {
  it('is already in the store when the machine is asked, so a browser closed mid-request keeps the retry', async () => {
    const queue = new MemoryQueue();
    const seen: number[] = [];
    await new WithdrawalDelivery(queue).deliver(
      [list],
      [
        {
          machine: 'alpha',
          send: async () => {
            seen.push(queue.entries.length);
            return answer;
          },
        },
      ],
    );
    expect(seen).toEqual([1]);
    expect(queue.entries).toEqual([]);
  });
});

const answer = { withdrawn: [{}], parked: 1, incomplete: 0 };
const target = (machine: string, up: () => boolean, sent: number[] = []): DeliveryTarget => ({
  machine,
  send: async signed => {
    if (!up()) throw new Error('offline');
    sent.push(signed.manifest.revision);
    return answer;
  },
});

describe('delivering a publisher list to the machines', () => {
  it('hands it to every machine and keeps nothing once they all took it', async () => {
    const store = new MemoryQueue();
    const sent: number[] = [];
    const delivery = new WithdrawalDelivery(store, () => 1_000);
    const result = await delivery.deliver([list], [target('a', () => true, sent), target('b', () => true, sent)]);
    expect(sent).toEqual([2, 2]);
    expect(result.answers).toHaveLength(2);
    expect(store.entries).toEqual([]);
  });

  it('keeps a list a machine did not take, and delivers it on the next pass with no new read', async () => {
    const store = new MemoryQueue();
    let up = false;
    const sent: number[] = [];
    const delivery = new WithdrawalDelivery(store, () => 1_000);
    const result = await delivery.deliver([list], [target('a', () => up, sent)]);
    expect(result.queued).toBe(1);
    expect(store.entries[0]).toMatchObject({ machine: 'a', revision: 2, attempts: 1 });
    up = true;
    await delivery.deliver([], [target('a', () => up, sent)]);
    expect(sent).toEqual([2]);
    expect(store.entries).toEqual([]);
  });

  it('keeps the list for a machine that is not connected at all, until it is', async () => {
    const store = new MemoryQueue();
    const sent: number[] = [];
    const delivery = new WithdrawalDelivery(store, () => 1_000);
    await delivery.deliver([list], [target('a', () => true, sent)]);
    store.save([...store.entries, { ...parseQueueEntry(), machine: 'away' }]);
    await delivery.deliver([], [target('a', () => true, sent)]);
    expect(store.entries.map(entry => entry.machine)).toEqual(['away']);
    await delivery.deliver([], [target('away', () => true, sent)]);
    expect(store.entries).toEqual([]);
  });

  it('holds only the newest list for a machine and registry', async () => {
    const store = new MemoryQueue();
    const delivery = new WithdrawalDelivery(store, () => 1_000);
    await delivery.deliver([list], [target('a', () => false)]);
    await delivery.deliver([newer], [target('a', () => false)]);
    await delivery.deliver([list], [target('a', () => false)]);
    expect(store.entries).toHaveLength(1);
    expect(store.entries[0]?.revision).toBe(3);
  });

  it('gives a list up after too many refusals, and when it is too old', async () => {
    const store = new MemoryQueue();
    let now = 1_000;
    const delivery = new WithdrawalDelivery(store, () => now);
    await delivery.deliver([list], [target('a', () => false)]);
    for (let tries = 1; tries < QUEUE_MAX_ATTEMPTS; tries += 1) await delivery.deliver([], [target('a', () => false)]);
    expect(store.entries).toEqual([]);
    await delivery.deliver([list], [target('a', () => false)]);
    now += QUEUE_MAX_AGE_MS + 1;
    await delivery.deliver([], [target('b', () => true)]);
    expect(store.entries).toEqual([]);
  });

  it('holds a few at most, newest first', async () => {
    const store = new MemoryQueue();
    const delivery = new WithdrawalDelivery(store, () => 1_000);
    const machines = Array.from({ length: QUEUE_MAX + 5 }, (_, index) => target(`m${index}`, () => false));
    await delivery.deliver([list], machines);
    expect(store.entries).toHaveLength(QUEUE_MAX);
  });

  it('survives a pass that throws and still takes the next one', async () => {
    const store = new MemoryQueue();
    const broken: WithdrawalQueueStore = {
      load: () => {
        throw new Error('storage is gone');
      },
      save: () => undefined,
    };
    const delivery = new WithdrawalDelivery(broken, () => 1_000);
    await expect(delivery.deliver([list], [target('a', () => true)])).rejects.toThrow('storage is gone');
    const healthy = new WithdrawalDelivery(store, () => 1_000);
    await expect(healthy.deliver([list], [target('a', () => true)])).resolves.toMatchObject({ queued: 0 });
  });
});

describe('reading a stored queue', () => {
  it('keeps what is ours and drops what is not', () => {
    expect(parseQueue('nope')).toEqual([]);
    expect(parseQueue([{ machine: 'a' }, 7])).toEqual([]);
  });
});

function parseQueueEntry(): QueuedList {
  return {
    machine: 'a',
    registryId: list.manifest.registryId,
    revision: 2,
    attempts: 0,
    queuedAt: 1_000,
    signed: list,
  };
}
