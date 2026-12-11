import { describe, it } from 'bun:test';
import { state as kernelState } from '@ferretry/kernel/host';
import type { StatePort } from '@ferretry/kernel/contract';
import type { QueueEvent, QueuedMessage } from '@ferretry/core-mailbox/contract';
import type { Instant } from '@ferretry/std';
import should from 'should';
import { CONVERSATION_STATE } from '../../../../contract/index.ts';
import { BLOB_THRESHOLD_BYTES, StateQueueStore } from '../../../../daemon/queue/adapters/index.ts';
import { parseSessionId } from '../../../../daemon/seams/ferret-id.ts';

const HOME = '/home/fy';
const F1 = parseSessionId('f1');
const AT = '2026-11-01T08:00:00.000Z' as Instant;
const MIB = 1024 * 1024;

function world(rotateEvents?: number) {
  const fs = kernelState.createMemoryHostFs();
  const port = kernelState.createStatePort({ home: HOME, pluginId: 'conversation', files: CONVERSATION_STATE, fs });
  return { fs, port, store: new StateQueueStore(port, rotateEvents) };
}
type World = ReturnType<typeof world>;

const files = (fs: World['fs'], folder: string): string[] =>
  [...fs.snapshot().keys()].filter(path => path.includes(`/${folder}/`)).sort();
const sizeOf = (fs: World['fs'], path: string): number => Buffer.byteLength(fs.snapshot().get(path) ?? '', 'utf8');
const blobs = (fs: World['fs']): string[] => files(fs, 'queue-blobs');

/** A text of `bytes` UTF-8 bytes whose first characters say which one it is. */
const big = (tag: string, bytes: number): string => `${tag}:`.padEnd(bytes, 'x');

const enqueued = (id: string, text: string): QueueEvent => ({
  v: 1,
  kind: 'enqueued',
  at: AT,
  message: {
    v: 1,
    id,
    sender: 'human',
    text,
    attachmentIds: [],
    enqueuedAt: AT,
    state: 'queued',
    stateAt: AT,
    revision: 1,
  },
});
const moved = (id: string, state: QueuedMessage['state']): QueueEvent => ({ v: 1, kind: 'moved', at: AT, id, state });
const edited = (id: string, text: string, revision: number): QueueEvent => ({
  v: 1,
  kind: 'edited',
  at: AT,
  id,
  text,
  revision,
});

const storeOver = (port: StatePort): StateQueueStore => new StateQueueStore(port);

/** A port whose queue appends can be held: `before` waits ahead of an append of a big message, `after` behind an append that landed. */
function gated(port: StatePort, gates: { before?: Promise<void>; after?: Promise<void> }): StatePort {
  return new Proxy(port, {
    get(target, key, receiver) {
      const value = Reflect.get(target, key, receiver) as unknown;
      if (typeof value !== 'function') return value;
      if (key !== 'append')
        return (...args: unknown[]) => (value as (...rest: unknown[]) => unknown).apply(target, args);
      return async (...args: unknown[]) => {
        const big = typeof args[1] === 'object' && args[1] !== null && 'blob' in args[1];
        if (big) await gates.before;
        const done = await (value as (...rest: unknown[]) => Promise<unknown>).apply(target, args);
        if (!big) await gates.after;
        return done;
      };
    },
  });
}

/** A port whose writes die the way a killed daemon does: the call throws and nothing after it runs. */
function dying(port: StatePort, dies: { append?: boolean; remove?: boolean }): StatePort {
  return new Proxy(port, {
    get(target, key, receiver) {
      const value = Reflect.get(target, key, receiver) as unknown;
      if (typeof value !== 'function') return value;
      if (key === 'append' && dies.append === true)
        return () => Promise.reject(new Error('the daemon died before the line landed'));
      if (key === 'remove' && dies.remove === true)
        return () => Promise.reject(new Error('the daemon died before the file was removed'));
      return (...args: unknown[]) => (value as (...rest: unknown[]) => unknown).apply(target, args);
    },
  });
}

describe('a big queued message is a file, not part of the queue', () => {
  it('should queue a 3 MiB pasted message, type it whole, deliver it once and leave no file', async () => {
    const { fs, store } = world();
    const text = big('paste', 3 * MIB);

    await store.append(F1, enqueued('m1', text));

    should(blobs(fs).length).equal(1);
    // A listing shows a preview; the whole text is read only for the message about to be typed.
    const queued = await store.messages(F1);
    should(queued.length).equal(1);
    should((queued[0] as QueuedMessage).text.length).be.below(200);
    should(await store.textOf(F1, queued[0] as QueuedMessage)).equal(text);
    // The queue file never held the text: the line is a preview and a reference.
    const live = files(fs, 'f1').find(path => path.endsWith('queue.jsonl')) as string;
    should(sizeOf(fs, live)).be.below(4096);

    await store.append(F1, moved('m1', 'typing'));
    should(await store.textOf(F1, (await store.messages(F1))[0] as QueuedMessage)).equal(text);
    should(blobs(fs).length).equal(1);

    await store.append(F1, moved('m1', 'delivered'));
    should(blobs(fs)).eql([]);
    await store.append(F1, moved('m1', 'read'));

    const done = await store.messages(F1);
    should(done.length).equal(1);
    should((done[0] as QueuedMessage).state).equal('read');
    should(blobs(fs)).eql([]);
  });

  it('should keep the live file, the carry file and a shard under 64 KiB with 100 queued 2 MiB messages', async () => {
    const { fs, store } = world(120);
    for (let n = 0; n < 100; n += 1) await store.append(F1, enqueued(`m${n}`, big(`m${n}`, 2 * MIB)));
    should(blobs(fs).length).equal(100);

    const live = files(fs, 'f1').find(path => path.endsWith('queue.jsonl')) as string;
    should(sizeOf(fs, live)).be.below(64 * 1024);

    // Push it through a rotation: a few moves, then enough events to rotate once.
    for (let n = 0; n < 10; n += 1) {
      await store.append(F1, moved(`m${n}`, 'typing'));
      await store.append(F1, moved(`m${n}`, 'delivered'));
      await store.append(F1, moved(`m${n}`, 'read'));
    }
    const carries = files(fs, 'queue-carry');
    const shards = files(fs, 'queue-shards');
    should(carries.length).equal(1);
    should(shards.length).equal(1);
    for (const path of [live, ...carries, ...shards]) should(sizeOf(fs, path)).be.below(64 * 1024);
    // The ten delivered are gone from disk; the ninety open ones are not.
    should(blobs(fs).length).equal(90);

    // After the rotation (and a cold read) every open message still reads back whole.
    const port = kernelState.createStatePort({ home: HOME, pluginId: 'conversation', files: CONVERSATION_STATE, fs });
    const again = await storeOver(port).messages(F1);
    const open = again.filter(message => message.state === 'queued');
    should(open.length).equal(90);
    // No listing holds a big text: every message shows its preview.
    for (const message of open) should(message.text.length).be.below(200);
    should((await storeOver(port).textOf(F1, open[0] as QueuedMessage))?.length).equal(2 * MIB);
    should((await storeOver(port).textOf(F1, open[89] as QueuedMessage))?.startsWith('m99:')).equal(true);
  }, 120_000);

  it('should leave at most one file when the daemon dies between the file and the line, and remove it at the next write', async () => {
    const { fs, port } = world();
    const dead = new StateQueueStore(dying(port, { append: true, remove: true }));
    await dead.append(F1, enqueued('m1', big('lost', 2 * MIB))).catch(() => undefined);
    should(blobs(fs).length).equal(1);
    should(await new StateQueueStore(port).messages(F1)).eql([]);

    // A restart: the next write of that ferret's queue sweeps the file nobody refers to.
    const next = new StateQueueStore(port);
    await next.append(F1, enqueued('m2', 'hello'));
    should(blobs(fs)).eql([]);
    should((await next.messages(F1)).map(message => message.id)).eql(['m2']);
  });

  it('should leave at most one file when the daemon dies between the delivered line and the removal, and remove it next', async () => {
    const { fs, port, store } = world();
    await store.append(F1, enqueued('m1', big('one', 2 * MIB)));
    await store.append(F1, moved('m1', 'typing'));

    const dead = new StateQueueStore(dying(port, { remove: true }));
    await dead.append(F1, moved('m1', 'delivered'));
    should(blobs(fs).length).equal(1);
    should(((await new StateQueueStore(port).messages(F1))[0] as QueuedMessage).state).equal('delivered');

    const next = new StateQueueStore(port);
    await next.append(F1, enqueued('m2', 'hello'));
    should(blobs(fs)).eql([]);
  });

  it('should hand a message to the deliverer once, however often it is asked and across a restart', async () => {
    const { port, store } = world();
    await store.append(F1, enqueued('m1', big('once', 2 * MIB)));
    // A retried request for the same message (same id) is the same message.
    await store.append(F1, enqueued('m1', big('once', 2 * MIB)));
    await store.append(F1, moved('m1', 'typing'));
    await store.append(F1, moved('m1', 'delivered'));
    await store.append(F1, moved('m1', 'read'));
    // A retry arriving after it was delivered must not make a second message or a new file.
    await store.append(F1, enqueued('m1', big('once', 2 * MIB)));

    for (const reader of [store, new StateQueueStore(port)]) {
      const all = await reader.messages(F1);
      should(all.map(message => `${message.id}:${message.state}`)).eql(['m1:read']);
    }
  });

  it('should replace the file when a big message is edited, and drop it when the new text is small', async () => {
    const { fs, store } = world();
    await store.append(F1, enqueued('m1', big('v1', 2 * MIB)));
    await store.append(F1, edited('m1', big('v2', 2 * MIB), 2));
    should(blobs(fs).length).equal(1);
    should((await store.textOf(F1, (await store.messages(F1))[0] as QueuedMessage))?.startsWith('v2:')).equal(true);

    await store.append(F1, edited('m1', 'short now', 3));
    should(blobs(fs)).eql([]);
    should(((await store.messages(F1))[0] as QueuedMessage).text).equal('short now');
  });

  it('should show a message whose file is damaged as failed, so a stand-in text is never typed', async () => {
    const { fs, port, store } = world();
    await store.append(F1, enqueued('m1', big('real', 2 * MIB)));
    const [path] = blobs(fs) as [string];
    await fs.writeAtomic(path, new TextEncoder().encode('not the text'), 0o600);

    // The listing still shows the message; asking for the text to type finds the file is not the accepted text.
    const cold = new StateQueueStore(port);
    const [listed] = await cold.messages(F1);
    should((listed as QueuedMessage).state).equal('queued');
    should(await cold.textOf(F1, listed as QueuedMessage)).equal(undefined);
  });

  it('should keep a text just under the limit in the queue line', async () => {
    const { fs, store } = world();
    await store.append(F1, enqueued('m1', big('small', BLOB_THRESHOLD_BYTES - 4096)));
    should(blobs(fs)).eql([]);
  });

  it('should not sweep the file of a big message whose line has not landed yet', async () => {
    const { fs, port } = world();
    // Another message already queued, from an earlier run: this run's first append of the ferret will sweep.
    await new StateQueueStore(port).append(F1, enqueued('m0', 'hello'));
    let release = (): void => undefined;
    const before = new Promise<void>(resolve => (release = resolve));
    const store = new StateQueueStore(gated(port, { before }));

    // The big message's file is written; its line waits. Meanwhile the deliverer's first append of the ferret sweeps.
    const writing = store.append(F1, enqueued('big', big('paste', 2 * MIB)));
    await Bun.sleep(20);
    should(blobs(fs).length).equal(1);
    await store.append(F1, moved('m0', 'typing'));
    should(blobs(fs).length).equal(1);

    release();
    await writing;
    const listed = (await store.messages(F1)).find(message => message.id === 'big') as QueuedMessage;
    should(listed.state).equal('queued');
    should((await store.textOf(F1, listed))?.length).equal(2 * MIB);
  });

  it('should remove the file of a message delivered while a concurrent read replaced what the store kept', async () => {
    const { fs, port } = world();
    const first = new StateQueueStore(port);
    await first.append(F1, enqueued('m1', big('one', 2 * MIB)));
    await first.append(F1, moved('m1', 'typing'));

    const gates: { after?: Promise<void> } = {};
    const store = new StateQueueStore(gated(port, gates));
    // This run has already swept once, so only a drop (not a first sweep) can remove the file.
    await store.append(F1, enqueued('m2', 'hello'));
    let release = (): void => undefined;
    gates.after = new Promise<void>(resolve => (release = resolve));
    // The delivered line lands, and before the append finishes somebody reads the queue: the kept fold is replaced.
    const delivering = store.append(F1, moved('m1', 'delivered'));
    await Bun.sleep(20);
    await store.messages(F1);
    release();
    await delivering;

    should(blobs(fs)).eql([]);
  });
});

describe('a big queued message that cannot be kept', () => {
  it('should refuse a text past the most a message may hold, naming both sizes, and keep nothing of it', async () => {
    const { fs, store } = world();

    const refused = await store.append(F1, enqueued('m1', big('huge', 32 * MIB + 1))).catch((error: unknown) => error);

    should(refused).be.instanceOf(Error);
    should((refused as Error).message).match(/may hold 33554432 bytes of text, and this one holds 33554433/u);
    should(blobs(fs)).eql([]);
    should(await store.messages(F1)).eql([]);
  });

  it('should raise a file that cannot be written, leave no line of it, and take the same message once the disk can', async () => {
    const { fs, port } = world();
    let failing = true;
    const writing = new Proxy(port, {
      get(target, key, receiver) {
        const value = Reflect.get(target, key, receiver) as unknown;
        if (typeof value !== 'function') return value;
        if (key === 'write' && failing) return () => Promise.reject(new Error('the disk is full'));
        return (...args: unknown[]) => (value as (...rest: unknown[]) => unknown).apply(target, args);
      },
    });
    const store = new StateQueueStore(writing);
    const text = big('paste', 2 * MIB);

    const refused = await store.append(F1, enqueued('m1', text)).catch((error: unknown) => error);

    should((refused as Error).message).equal('the disk is full');
    should(await store.messages(F1)).eql([]);
    should(blobs(fs)).eql([]);

    failing = false;
    await store.append(F1, enqueued('m1', text));
    const queued = await store.messages(F1);
    should(queued.map(message => message.id)).eql(['m1']);
    should(await store.textOf(F1, queued[0] as QueuedMessage)).equal(text);
  });
});
