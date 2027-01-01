/**
 * r12 H11 — THE PAGE'S SIDE OF READING A MESSAGE (`durian-reader.ts`): the time budget that ends a slow parse by terminating
 * its worker, the cache that keeps a message that was too slow twice from being parsed again, one worker and one parse at a time, and one ask
 * per streaming message. Every worker here is a fake the test drives, and every clock is a manual one: nothing waits, and
 * the only "slow parse" is a worker that never answers.
 */
import { nextTurn, pageClock } from '../../../support/app/page-clock.ts';
import { describe, expect, it } from 'bun:test';
import {
  CACHE_WEIGHT,
  createDurianReader,
  idPrefixOf,
  PARSE_BUDGET_MS,
  PATIENCE_MS,
  type Reading,
  type Slot,
  STARTUP_BUDGET_MS,
  STREAM_INTERVAL_MS,
  type Timers,
  type WorkerLike,
} from '../../../../app/hypermedia/durian-reader.ts';
import type { ReadRequest, WorkerMessage } from '../../../../app/hypermedia/durian-wire.ts';

/** A clock the test moves. */
class ManualClock implements Timers {
  now_ = 0;
  private next = 1;
  private readonly pending = new Map<number, { readonly at: number; readonly run: () => void }>();
  readonly now = (): number => this.now_;
  readonly set = (run: () => void, ms: number): unknown => {
    const id = this.next++;
    this.pending.set(id, { at: this.now_ + ms, run });
    return id;
  };
  readonly clear = (handle: unknown): void => {
    this.pending.delete(handle as number);
  };
  /** Moves time on, running every timer that falls due on the way, in order. */
  advance(ms: number): void {
    const until = this.now_ + ms;
    for (;;) {
      const due = [...this.pending.entries()]
        .filter(([, timer]) => timer.at <= until)
        .sort((a, b) => a[1].at - b[1].at)[0];
      if (due === undefined) break;
      this.pending.delete(due[0]);
      this.now_ = due[1].at;
      due[1].run();
    }
    this.now_ = until;
  }
  get timers(): number {
    return this.pending.size;
  }
}

/** A worker the test drives: it records what it was asked and answers only when told to. */
class FakeWorker implements WorkerLike {
  onmessage: WorkerLike['onmessage'] = null;
  onerror: WorkerLike['onerror'] = null;
  onmessageerror: WorkerLike['onmessageerror'] = null;
  terminated = false;
  readonly asked: ReadRequest[] = [];
  postMessage(message: unknown): void {
    this.asked.push(message as ReadRequest);
  }
  terminate(): void {
    this.terminated = true;
  }
  say(data: WorkerMessage | unknown): void {
    this.onmessage?.({ data } as MessageEvent);
  }
  ready(): void {
    this.say({ kind: 'ready' });
  }
  answer(id: number, doc: object = { blocks: [] }): void {
    this.say({ kind: 'read', id, doc });
  }
}

const settle = (): Promise<void> => nextTurn();

/** A reader over a fake clock, handing out the fake workers it starts. */
function rig(options: { cacheWeight?: number; failSpawn?: boolean } = {}) {
  const clock = new ManualClock();
  const workers: FakeWorker[] = [];
  let spawns = 0;
  const reader = createDurianReader({
    spawn: () => {
      spawns += 1;
      if (options.failSpawn === true) return Promise.reject(new Error('no worker'));
      const worker = new FakeWorker();
      workers.push(worker);
      return Promise.resolve(worker);
    },
    timers: clock,
    ...(options.cacheWeight === undefined ? {} : { cacheWeight: options.cacheWeight }),
  });
  const seen: Reading[] = [];
  let changes = 0;
  reader.subscribe(() => {
    changes += 1;
  });
  return {
    clock,
    workers,
    reader,
    seen,
    spawns: () => spawns,
    changes: () => changes,
    /** The newest worker, started and ready. */
    async up(): Promise<FakeWorker> {
      await settle();
      const worker = workers[workers.length - 1];
      if (worker === undefined) throw new Error('no worker was started');
      worker.ready();
      return worker;
    },
  };
}

const clock = pageClock({ dom: false });

describe('a message that reads in time', () => {
  it('is pending, then rich with the document the worker sent and its id prefix', async () => {
    const { reader, up, changes } = rig();
    const slot = reader.slot();
    expect(reader.snapshot(slot, 'hello', false)).toEqual({ kind: 'pending' });
    reader.want(slot, 'hello', false);
    const worker = await up();
    expect(worker.asked).toEqual([
      { kind: 'read', id: 1, source: 'hello', idPrefix: idPrefixOf('hello'), arriving: false },
    ]);
    worker.answer(1);
    const reading = reader.snapshot(slot, 'hello', false);
    expect(reading.kind).toBe('rich');
    if (reading.kind !== 'rich') return;
    expect(reading.read.doc as unknown).toEqual({ blocks: [] });
    expect(reading.prefix).toBe(idPrefixOf('hello'));
    expect(changes()).toBe(1);
  });

  it('is the same object until something changes (a store snapshot must be stable)', async () => {
    const { reader, up } = rig();
    const slot = reader.slot();
    reader.want(slot, 'hello', false);
    (await up()).answer(1);
    expect(reader.snapshot(slot, 'hello', false)).toBe(reader.snapshot(slot, 'hello', false));
  });

  it('is answered at once from the cache for another message of the same text (a remount does not blink)', async () => {
    const { reader, up, workers } = rig();
    const first = reader.slot();
    reader.want(first, 'hello', false);
    (await up()).answer(1);
    reader.release(first);
    const again = reader.slot();
    expect(reader.snapshot(again, 'hello', false).kind).toBe('rich');
    reader.want(again, 'hello', false);
    expect(workers[0]?.asked.length).toBe(1);
  });

  it('keeps a message that is finishing and one that is streaming apart, even for the same text', async () => {
    const { reader, up } = rig();
    const slot = reader.slot();
    reader.want(slot, 'same', true);
    (await up()).answer(1);
    expect(reader.snapshot(slot, 'same', true).kind).toBe('rich');
    expect(reader.snapshot(reader.slot(), 'same', false)).toEqual({ kind: 'pending' });
  });
});

describe('a parse that is too slow', () => {
  const SLOW: Reading = { kind: 'plain', reason: 'slow' };

  it('is ended with terminate() once its budget is spent, and read once more by itself: one slow moment is not kept', async () => {
    const { reader, up, clock, workers } = rig();
    const slot = reader.slot();
    reader.want(slot, 'slow one', false);
    const worker = await up();
    clock.advance(PARSE_BUDGET_MS - 1);
    expect(worker.terminated).toBe(false);
    clock.advance(1);
    expect(worker.terminated).toBe(true);
    // Still being read: no note says that it is plain text.
    expect(reader.snapshot(slot, 'slow one', false)).toEqual({ kind: 'pending' });
    const second = await up();
    expect(workers.length).toBe(2);
    expect(second.asked.map(ask => ask.source)).toEqual(['slow one']);
    second.answer(second.asked[0]?.id ?? 0);
    expect(reader.snapshot(slot, 'slow one', false).kind).toBe('rich');
  });

  it('is plain text after the second time, and not parsed a third time when it is opened again', async () => {
    const { reader, up, clock, spawns } = rig();
    const slot = reader.slot();
    reader.want(slot, 'slow one', false);
    await up();
    clock.advance(PARSE_BUDGET_MS);
    await up();
    clock.advance(PARSE_BUDGET_MS);
    expect(reader.snapshot(slot, 'slow one', false)).toEqual(SLOW);
    reader.release(slot);
    for (let open = 0; open < 3; open++) {
      const again = reader.slot();
      reader.want(again, 'slow one', false);
      expect(reader.snapshot(again, 'slow one', false)).toEqual(SLOW);
    }
    await settle();
    expect(spawns()).toBe(2);
  });

  it('is read when it is opened again, if it left the screen before its second time', async () => {
    const { reader, up, clock, spawns } = rig();
    const slot = reader.slot();
    reader.want(slot, 'slow one', false);
    const worker = await up();
    reader.release(slot);
    clock.advance(PARSE_BUDGET_MS);
    expect(worker.terminated).toBe(true);
    await settle();
    expect(spawns()).toBe(1);
    const again = reader.slot();
    reader.want(again, 'slow one', false);
    const second = await up();
    second.answer(second.asked[0]?.id ?? 0);
    expect(reader.snapshot(again, 'slow one', false).kind).toBe('rich');
  });

  it('keeps its worker when others wait, and they are read by a new one meanwhile', async () => {
    const { reader, up, clock, workers } = rig();
    const slow = reader.slot();
    const twin = reader.slot();
    const fast = reader.slot();
    reader.want(slow, 'slow one', false);
    reader.want(twin, 'slow one', false);
    const first = await up();
    clock.advance(PATIENCE_MS);
    await settle();
    // Nobody else waits: it goes on alone.
    expect(workers.length).toBe(1);
    reader.want(fast, 'fast one', false);
    const second = await up();
    expect(first.terminated).toBe(false);
    expect(second.asked.map(ask => ask.source)).toEqual(['fast one']);
    second.answer(second.asked[0]?.id ?? 0);
    expect(reader.snapshot(fast, 'fast one', false).kind).toBe('rich');
    first.answer(first.asked[0]?.id ?? 0);
    expect(first.terminated).toBe(true);
    expect(second.terminated).toBe(false);
    expect(reader.snapshot(slow, 'slow one', false).kind).toBe('rich');
    expect(reader.snapshot(twin, 'slow one', false).kind).toBe('rich');
    expect(workers.flatMap(each => each.asked).length).toBe(2);
  });

  it('makes room once when too many are slow: it is read after the others, to its end, and that is not a time it was too slow', async () => {
    const { reader, up, clock, workers } = rig();
    const names = ['slow a', 'slow b', 'slow c', 'fast one'];
    const slots = names.map(name => {
      const slot = reader.slot();
      reader.want(slot, name, false);
      return slot;
    });
    const first = await up();
    clock.advance(PATIENCE_MS);
    const second = await up();
    clock.advance(PATIENCE_MS);
    const third = await up();
    expect([first, second, third].map(each => each.asked[0]?.source)).toEqual(['slow a', 'slow b', 'slow c']);
    clock.advance(PATIENCE_MS);
    expect([first, second, third].map(each => each.terminated)).toEqual([false, false, true]);
    const fourth = await up();
    fourth.answer(fourth.asked[0]?.id ?? 0);
    expect(reader.snapshot(slots[3] as Slot, 'fast one', false).kind).toBe('rich');
    expect(fourth.asked.map(ask => ask.source)).toEqual(['fast one', 'slow c']);
    // A text asked for the first time now is read next; the one that made room already is ended for nobody.
    const late = reader.slot();
    reader.want(late, 'late one', false);
    clock.advance(PATIENCE_MS - 1);
    expect(fourth.terminated).toBe(false);
    clock.advance(1);
    const fifth = await up();
    expect(fourth.terminated).toBe(false);
    expect(fifth.asked.map(ask => ask.source)).toEqual(['late one']);
    fourth.answer(fourth.asked[1]?.id ?? 0);
    expect(reader.snapshot(slots[2] as Slot, 'slow c', false).kind).toBe('rich');
    expect(workers.length).toBe(5);
  });

  it('counts the budget from the ask, not from when the worker was started', async () => {
    const { reader, clock, workers } = rig();
    const slot = reader.slot();
    reader.want(slot, 'hello', false);
    await settle();
    clock.advance(STARTUP_BUDGET_MS - 1);
    expect(reader.snapshot(slot, 'hello', false)).toEqual({ kind: 'pending' });
    workers[0]?.ready();
    clock.advance(PARSE_BUDGET_MS - 1);
    expect(workers[0]?.terminated).toBe(false);
    clock.advance(1);
    expect(workers[0]?.terminated).toBe(true);
  });

  it('ends a parse that outlives the budget even when its answer is on the way: an answer after the kill is ignored', async () => {
    const { reader, up, clock } = rig();
    const slot = reader.slot();
    reader.want(slot, 'slow one', false);
    const worker = await up();
    clock.advance(PARSE_BUDGET_MS);
    worker.answer(1);
    expect(reader.snapshot(slot, 'slow one', false)).toEqual({ kind: 'pending' });
  });
});

describe('with the real clock', () => {
  it('ends a worker that never answers after its budget, and keeps one that does', async () => {
    const workers: FakeWorker[] = [];
    const reader = createDurianReader({
      spawn: () => {
        const worker = new FakeWorker();
        workers.push(worker);
        return Promise.resolve(worker);
      },
      parseBudgetMs: 20,
      streamIntervalMs: 1,
    });
    const hung = reader.slot();
    reader.want(hung, 'hung', false);
    await settle();
    workers[0]?.ready();
    await clock.wait(60);
    expect(workers[0]?.terminated).toBe(true);
    reader.release(hung);
    const fine = reader.slot();
    reader.want(fine, 'fine', true);
    await settle();
    workers[1]?.ready();
    workers[1]?.answer(workers[1]?.asked[0]?.id ?? 0);
    expect(reader.snapshot(fine, 'fine', true).kind).toBe('rich');
    reader.want(fine, 'fine and more', true);
    await clock.wait(10);
    expect(workers[1]?.asked.length).toBe(2);
  });
});

describe('what the worker answers besides a document', () => {
  it('shows the message as text when the worker says to', async () => {
    const { reader, up } = rig();
    const slot = reader.slot();
    reader.want(slot, 'big', false);
    (await up()).say({ kind: 'text', id: 1 });
    expect(reader.snapshot(slot, 'big', false)).toEqual({ kind: 'plain', reason: 'text' });
  });

  it('shows the message as text when the parse failed', async () => {
    const { reader, up } = rig();
    const slot = reader.slot();
    reader.want(slot, 'bad', false);
    (await up()).say({ kind: 'failed', id: 1 });
    expect(reader.snapshot(slot, 'bad', false)).toEqual({ kind: 'plain', reason: 'failed' });
  });

  it('ignores an answer for another ask, and anything that is not a well-formed message', async () => {
    const { reader, up } = rig();
    const slot = reader.slot();
    reader.want(slot, 'hello', false);
    const worker = await up();
    worker.answer(99);
    worker.say('hello');
    worker.say(null);
    worker.say({ kind: 'read', id: 1, doc: 'not a document' });
    worker.say({ kind: 'nope', id: 1 });
    expect(reader.snapshot(slot, 'hello', false)).toEqual({ kind: 'pending' });
    worker.answer(1);
    expect(reader.snapshot(slot, 'hello', false).kind).toBe('rich');
  });

  it('shows the message as text when the worker crashes while reading it, and starts a new one for the next', async () => {
    const { reader, up, workers } = rig();
    const slot = reader.slot();
    reader.want(slot, 'one', false);
    const worker = await up();
    worker.onerror?.({} as ErrorEvent);
    expect(worker.terminated).toBe(true);
    expect(reader.snapshot(slot, 'one', false)).toEqual({ kind: 'plain', reason: 'failed' });
    const next = reader.slot();
    reader.want(next, 'two', false);
    await up();
    expect(workers.length).toBe(2);
  });

  it('treats a message that cannot be cloned like a crash', async () => {
    const { reader, up } = rig();
    const slot = reader.slot();
    reader.want(slot, 'one', false);
    const worker = await up();
    worker.onmessageerror?.({} as MessageEvent);
    expect(reader.snapshot(slot, 'one', false)).toEqual({ kind: 'plain', reason: 'failed' });
  });
});

describe('where there is no worker', () => {
  it('shows every waiting message as text when the worker cannot be started, and never as nothing', async () => {
    const { reader, spawns } = rig({ failSpawn: true });
    const slot = reader.slot();
    const other = reader.slot();
    reader.want(slot, 'one', false);
    reader.want(other, 'two', false);
    await settle();
    expect(reader.snapshot(slot, 'one', false)).toEqual({ kind: 'plain', reason: 'unavailable' });
    expect(reader.snapshot(other, 'two', false)).toEqual({ kind: 'plain', reason: 'unavailable' });
    expect(spawns()).toBe(1);
  });

  it('gives up on a worker that never says it is ready, and ends it', async () => {
    const { reader, clock, workers } = rig();
    const slot = reader.slot();
    reader.want(slot, 'one', false);
    await settle();
    clock.advance(STARTUP_BUDGET_MS);
    expect(workers[0]?.terminated).toBe(true);
    expect(reader.snapshot(slot, 'one', false)).toEqual({ kind: 'plain', reason: 'unavailable' });
  });

  it('ends a worker that arrives after it was given up on', async () => {
    let arrive: (worker: FakeWorker) => void = () => undefined;
    const clock = new ManualClock();
    const reader = createDurianReader({
      spawn: () => new Promise<WorkerLike>(resolve => (arrive = resolve)),
      timers: clock,
    });
    const slot = reader.slot();
    reader.want(slot, 'one', false);
    clock.advance(STARTUP_BUDGET_MS);
    const late = new FakeWorker();
    arrive(late);
    await settle();
    expect(late.terminated).toBe(true);
    expect(reader.snapshot(slot, 'one', false)).toEqual({ kind: 'plain', reason: 'unavailable' });
  });

  it('shows the waiting messages as text when a worker fails before it is ready, and tries again for the next new message', async () => {
    const { reader, workers, spawns } = rig();
    const slot = reader.slot();
    reader.want(slot, 'one', false);
    await settle();
    workers[0]?.onerror?.({} as ErrorEvent);
    expect(workers[0]?.terminated).toBe(true);
    expect(reader.snapshot(slot, 'one', false)).toEqual({ kind: 'plain', reason: 'unavailable' });
    const next = reader.slot();
    reader.want(next, 'two', false);
    await settle();
    expect(spawns()).toBe(2);
  });

  it('reads the texts that stood plain as soon as there is a worker', async () => {
    const { reader, workers, up } = rig();
    const slot = reader.slot();
    reader.want(slot, 'one', false);
    await settle();
    workers[0]?.onerror?.({} as ErrorEvent);
    const next = reader.slot();
    reader.want(next, 'two', false);
    const worker = await up();
    worker.answer(worker.asked[0]?.id ?? 0);
    expect(worker.asked.map(ask => ask.source)).toEqual(['two', 'one']);
    worker.answer(worker.asked[1]?.id ?? 0);
    expect(reader.snapshot(slot, 'one', false).kind).toBe('rich');
  });

  it('asks for one again when it is opened again', async () => {
    const { reader, workers, up } = rig();
    const slot = reader.slot();
    reader.want(slot, 'one', false);
    await settle();
    workers[0]?.onerror?.({} as ErrorEvent);
    reader.release(slot);
    const again = reader.slot();
    reader.want(again, 'one', false);
    const worker = await up();
    worker.answer(worker.asked[0]?.id ?? 0);
    expect(reader.snapshot(again, 'one', false).kind).toBe('rich');
  });

  it('ignores a worker that was already replaced when its late event comes', async () => {
    const { reader, up, workers } = rig();
    const slot = reader.slot();
    reader.want(slot, 'one', false);
    const worker = await up();
    worker.answer(1);
    worker.onmessage = null;
    expect(workers.length).toBe(1);
    expect(reader.snapshot(slot, 'one', false).kind).toBe('rich');
  });
});

describe('a message too big to send', () => {
  it('is plain text at once and never reaches a worker', async () => {
    const { reader, spawns } = rig();
    const slot = reader.slot();
    const big = 'x'.repeat(300_001);
    expect(reader.snapshot(slot, big, false)).toEqual({ kind: 'plain', reason: 'capped' });
    reader.want(slot, big, false);
    await settle();
    expect(spawns()).toBe(0);
  });
});

describe('a message over a pre-parse limit (r12 H11a)', () => {
  it('is plain text at once, with its own reason, and no worker is started for it', async () => {
    const { reader, spawns } = rig();
    const slot = reader.slot();
    const over = '['.repeat(5_001);
    expect(reader.snapshot(slot, over, false)).toEqual({ kind: 'plain', reason: 'limit' });
    reader.want(slot, over, false);
    await settle();
    expect(spawns()).toBe(0);
    // Asked again, it is the same answer (kept), and a message under the limits is still asked of the worker.
    expect(reader.snapshot(slot, over, false)).toEqual({ kind: 'plain', reason: 'limit' });
    reader.want(reader.slot(), 'fine', false);
    await settle();
    expect(spawns()).toBe(1);
  });
});

describe('a file read (owner ask 15, review of PR 4301)', () => {
  const FILE = 'file:docs/a.md';

  it('is not held to the pre-parse limits (the worker budget and the cap decide), and the worker is told it is a file', async () => {
    const { reader, up, spawns } = rig();
    const slot = reader.slot();
    const over = '['.repeat(5_001);
    expect(reader.snapshot(slot, over, false, FILE)).toEqual({ kind: 'pending' });
    reader.want(slot, over, false, FILE);
    const worker = await up();
    expect(spawns()).toBe(1);
    expect(worker.asked[0]?.file).toBe(true);
    worker.answer(1);
    expect(reader.snapshot(slot, over, false, FILE).kind).toBe('rich');
    // The chat keeps its limit, and a file's answer is not the chat's: the same text is plain text there.
    expect(reader.snapshot(reader.slot(), over, false)).toEqual({ kind: 'plain', reason: 'limit' });
  });

  it('is still plain text over the author cap, at once, with no worker', async () => {
    const { reader, spawns } = rig();
    const slot = reader.slot();
    const big = 'x'.repeat(300_001);
    expect(reader.snapshot(slot, big, false, FILE)).toEqual({ kind: 'plain', reason: 'capped' });
    reader.want(slot, big, false, FILE);
    await settle();
    expect(spawns()).toBe(0);
  });

  it('keeps its last drawing while a rewrite of the SAME file is read, and draws the new one when it is ready', async () => {
    const { reader, up } = rig();
    const slot = reader.slot();
    reader.want(slot, 'one', false, FILE);
    const worker = await up();
    worker.answer(1, { blocks: ['one'] });
    const first = reader.snapshot(slot, 'one', false, FILE);
    expect(first.kind).toBe('rich');
    // A text that does not extend the old one: for a chat message it is plain until read; for a file the old drawing stays.
    expect(reader.snapshot(slot, 'two', false, FILE)).toBe(first);
    expect(reader.snapshot(reader.slot(), 'two', false)).toEqual({ kind: 'pending' });
    reader.want(slot, 'two', false, FILE);
    expect(reader.snapshot(slot, 'two', false, FILE)).toBe(first);
    worker.answer(2, { blocks: ['two'] });
    const second = reader.snapshot(slot, 'two', false, FILE);
    expect(second.kind === 'rich' && second.source).toBe('two');
  });

  it('never keeps a drawing for another file, nor for the same file once it is masked', async () => {
    const { reader, up } = rig();
    const slot = reader.slot();
    reader.want(slot, 'one', false, FILE);
    const worker = await up();
    worker.answer(1);
    expect(reader.snapshot(slot, 'one', false, FILE).kind).toBe('rich');
    // Another file, and the same file in its masked form (a different key): nothing of the old drawing, not even for the same text.
    expect(reader.snapshot(slot, 'two', false, 'file:docs/b.md')).toEqual({ kind: 'pending' });
    expect(reader.snapshot(slot, 'one', false, `${FILE}:masked`).kind).toBe('rich');
    expect(reader.snapshot(slot, 'two', false, `${FILE}:masked`)).toEqual({ kind: 'pending' });
    // Asking under the new key retires the old drawing for good: going back to the first key finds nothing kept.
    reader.want(slot, 'two', false, `${FILE}:masked`);
    expect(reader.snapshot(slot, 'three', false, FILE)).toEqual({ kind: 'pending' });
  });
});

describe('one parse at a time, one ask per message', () => {
  it('never has two asks in flight, and sends the waiting ones in order, each message once', async () => {
    const { reader, up } = rig();
    const slots = ['a', 'b', 'c'].map(source => ({ source, slot: reader.slot() }));
    for (const { source, slot } of slots) reader.want(slot, source, false);
    const worker = await up();
    expect(worker.asked.map(ask => ask.source)).toEqual(['a']);
    worker.answer(1);
    expect(worker.asked.map(ask => ask.source)).toEqual(['a', 'b']);
    worker.answer(2);
    worker.answer(3);
    expect(worker.asked.map(ask => ask.source)).toEqual(['a', 'b', 'c']);
  });

  it('asks once for two messages of the same text that are waiting together', async () => {
    const { reader, up } = rig();
    const one = reader.slot();
    const two = reader.slot();
    reader.want(one, 'same', false);
    reader.want(two, 'same', false);
    const worker = await up();
    worker.answer(1);
    expect(worker.asked.length).toBe(1);
    expect(reader.snapshot(two, 'same', false).kind).toBe('rich');
  });

  it('coalesces a streaming message: while one ask is in flight the latest text replaces the waiting one, and only it is sent', async () => {
    const { reader, up, clock } = rig();
    const slot = reader.slot();
    reader.want(slot, 'chunk 1', true);
    const worker = await up();
    expect(worker.asked.length).toBe(1);
    for (const chunk of ['chunk 2', 'chunk 3', 'chunk 4', 'chunk 5']) {
      clock.advance(10);
      reader.want(slot, chunk, true);
    }
    expect(worker.asked.length).toBe(1);
    worker.answer(1);
    clock.advance(STREAM_INTERVAL_MS);
    expect(worker.asked.map(ask => ask.source)).toEqual(['chunk 1', 'chunk 5']);
    worker.answer(2);
    expect(reader.snapshot(slot, 'chunk 5', true).kind).toBe('rich');
  });

  it('asks for a streaming message at most once per interval, and sends the latest text when the interval is over', async () => {
    const { reader, up, clock } = rig();
    const slot = reader.slot();
    reader.want(slot, 'chunk 1', true);
    const worker = await up();
    worker.answer(1);
    clock.advance(STREAM_INTERVAL_MS - 40);
    reader.want(slot, 'chunk 2', true);
    reader.want(slot, 'chunk 3', true);
    expect(worker.asked.length).toBe(1);
    clock.advance(39);
    expect(worker.asked.length).toBe(1);
    clock.advance(1);
    expect(worker.asked.map(ask => ask.source)).toEqual(['chunk 1', 'chunk 3']);
  });

  it('asks at once for a streaming message whose interval is already over', async () => {
    const { reader, up, clock } = rig();
    const slot = reader.slot();
    reader.want(slot, 'chunk 1', true);
    const worker = await up();
    worker.answer(1);
    clock.advance(STREAM_INTERVAL_MS);
    reader.want(slot, 'chunk 2', true);
    expect(worker.asked.map(ask => ask.source)).toEqual(['chunk 1', 'chunk 2']);
  });

  it('keeps the last document drawn while the next one is awaited, and never shows an older text as the cache hit of a newer one', async () => {
    const { reader, up } = rig();
    const slot = reader.slot();
    reader.want(slot, 'chunk 1', true);
    const worker = await up();
    worker.answer(1);
    const before = reader.snapshot(slot, 'chunk 1', true);
    expect(before.kind).toBe('rich');
    expect(reader.snapshot(slot, 'chunk 1 and more', true)).toBe(before);
    reader.want(slot, 'chunk 1 and more', true);
    expect(reader.snapshot(slot, 'chunk 1 and more', true)).toBe(before);
  });

  it('does not ask for a streaming message whose text is cached, nor keep an older ask waiting for it', async () => {
    const { reader, up, clock } = rig();
    const slot = reader.slot();
    reader.want(slot, 'one', true);
    const worker = await up();
    worker.answer(1);
    clock.advance(STREAM_INTERVAL_MS);
    reader.want(slot, 'two', true);
    worker.answer(2);
    reader.want(slot, 'one', true);
    clock.advance(1000);
    expect(worker.asked.length).toBe(2);
  });

  it('drops what a message that left the screen was waiting for, and its delayed ask', async () => {
    const { reader, up, clock } = rig();
    const busy = reader.slot();
    const gone = reader.slot();
    reader.want(busy, 'busy', false);
    const worker = await up();
    reader.want(gone, 'gone', true);
    reader.release(gone);
    worker.answer(1);
    const streaming = reader.slot();
    reader.want(streaming, 'first', true);
    worker.answer(2);
    clock.advance(10);
    reader.want(streaming, 'second', true);
    reader.release(streaming);
    clock.advance(1000);
    expect(worker.asked.map(ask => ask.source)).toEqual(['busy', 'first']);
    expect(clock.timers).toBe(0);
  });

  it('still keeps the answer of a message that left the screen while it was being read', async () => {
    const { reader, up } = rig();
    const slot = reader.slot();
    reader.want(slot, 'hello', false);
    const worker = await up();
    reader.release(slot);
    worker.answer(1);
    expect(reader.snapshot(reader.slot(), 'hello', false).kind).toBe('rich');
  });
});

describe('the latest ask wins: a late answer never draws over a newer reading (E20 round 5, #2)', () => {
  const sourceOf = (reading: Reading): string => (reading.kind === 'rich' ? reading.source : reading.kind);

  it('draws First, then Second, then Third as they are asked, and a rewrite that is still being read is its own plain text, never the older reading (round 8)', async () => {
    const { reader, up } = rig();
    const slot = reader.slot();
    reader.want(slot, 'First', false);
    const worker = await up();
    worker.answer(1);
    expect(sourceOf(reader.snapshot(slot, 'First', false))).toBe('First');
    reader.want(slot, 'Second', false);
    // Second is still being read: the rewrite is its own plain text (pending), never First (the lead's ruling, round 8).
    expect(reader.snapshot(slot, 'Second', false)).toEqual({ kind: 'pending' });
    expect(slot.drawn?.kind === 'rich' ? slot.drawn.source : '').toBe('First');
    reader.want(slot, 'Third', false);
    worker.answer(2);
    // Second's answer arrived after Third was asked: a slot draws only the text it LAST asked for (r6 #2), so nothing is drawn yet and Third shows as pending.
    expect(reader.snapshot(slot, 'Third', false)).toEqual({ kind: 'pending' });
    worker.answer(3);
    expect(sourceOf(reader.snapshot(slot, 'Third', false))).toBe('Third');
    expect(reader.snapshot(slot, 'Fourth', false)).toEqual({ kind: 'pending' });
  });

  it('keeps Third drawn when Second answers late, after Third was already answered from the cache', async () => {
    const { reader, up } = rig();
    const other = reader.slot();
    reader.want(other, 'Third', false);
    const worker = await up();
    worker.answer(1);
    const slot = reader.slot();
    reader.want(slot, 'First', false);
    worker.answer(2);
    expect(sourceOf(reader.snapshot(slot, 'First', false))).toBe('First');
    reader.want(slot, 'Second', false);
    // The text moves on to Third before Second is read: Third is known, and is what the message is now.
    reader.want(slot, 'Third', false);
    expect(sourceOf(reader.snapshot(slot, 'Third', false))).toBe('Third');
    worker.answer(3);
    // The late answer is kept for its own text, never drawn over Third: a Fourth that is still being read is pending, not Third, Second or First.
    expect(sourceOf(reader.snapshot(slot, 'Second', false))).toBe('Second');
    expect(reader.snapshot(slot, 'Fourth', false)).toEqual({ kind: 'pending' });
    expect(slot.drawn?.kind === 'rich' ? slot.drawn.source : '').toBe('Third');
  });

  it('still draws every streaming answer that is newer than the last drawn, even when it arrives after the next ask was queued', async () => {
    const { reader, up, clock } = rig();
    const slot = reader.slot();
    reader.want(slot, 'a', true);
    const worker = await up();
    clock.advance(STREAM_INTERVAL_MS);
    reader.want(slot, 'ab', true);
    worker.answer(1);
    expect(sourceOf(reader.snapshot(slot, 'abc', true))).toBe('a');
    worker.answer(2);
    expect(sourceOf(reader.snapshot(slot, 'abc', true))).toBe('ab');
  });

  it('draws a streaming message through a two-second stream: a delta every 50 ms, every parse answered 60 ms after it is sent (rich on most ticks)', async () => {
    const { reader, up, clock } = rig();
    const slot = reader.slot();
    let text = '';
    reader.warm();
    const worker = await up();
    const sentAt: number[] = [];
    let answered = 0;
    let rich = 0;
    const ticks = 200;
    for (let tick = 0; tick < ticks; tick++) {
      // A delta every 50 ms (every fifth tick of 10 ms); each parse is answered 60 ms after it was sent.
      if (tick % 5 === 0) {
        text += `word${String(tick)} `;
        reader.want(slot, text, true);
      }
      clock.advance(10);
      while (sentAt.length < worker.asked.length) sentAt.push(clock.now());
      for (
        let ask = worker.asked[answered];
        ask !== undefined && clock.now() - (sentAt[answered] ?? 0) >= 60;
        ask = worker.asked[answered]
      ) {
        worker.answer(ask.id);
        answered++;
        while (sentAt.length < worker.asked.length) sentAt.push(clock.now());
      }
      if (reader.snapshot(slot, text, true).kind === 'rich') rich++;
    }
    expect(answered).toBeGreaterThan(15);
    expect(rich).toBeGreaterThanOrEqual(ticks * 0.9);
  });
});

describe('two slots sharing a parse never draw a reading the slot did not last ask for (E20 round 6, #2)', () => {
  const sourceOf = (reading: Reading): string => (reading.kind === 'rich' ? reading.source : reading.kind);

  it('does not jump back to First when Third is asked after Second arrived from the other slot’s parse', async () => {
    const { reader, up } = rig();
    const a = reader.slot();
    const b = reader.slot();
    reader.want(a, 'First', false);
    const worker = await up();
    worker.answer(1);
    expect(sourceOf(reader.snapshot(a, 'First', false))).toBe('First');
    // B asks for Second and its parse runs; A asks for the same text while it runs (nothing is cached yet).
    reader.want(b, 'Second', false);
    reader.want(a, 'Second', false);
    expect(reader.snapshot(a, 'Second', false)).toEqual({ kind: 'pending' });
    // B's answer is A's answer too: A draws Second from the cache, and the queue moves A's drawn reading and order with it.
    worker.answer(2);
    expect(sourceOf(reader.snapshot(a, 'Second', false))).toBe('Second');
    // A moves on to Third, whose reply is held: Third is pending, and what A keeps for the order rule is Second, never First again.
    reader.want(a, 'Third', false);
    expect(reader.snapshot(a, 'Third', false)).toEqual({ kind: 'pending' });
    expect(a.drawn?.kind === 'rich' ? a.drawn.source : '').toBe('Second');
    worker.answer(3);
    expect(sourceOf(reader.snapshot(a, 'Third', false))).toBe('Third');
  });

  it('refuses a reading of another text, from the cache or the worker', async () => {
    const { reader, up } = rig();
    const slot = reader.slot();
    reader.want(slot, 'one', false);
    const worker = await up();
    reader.want(slot, 'two', false);
    worker.answer(1);
    expect(slot.drawn).toBeUndefined();
    worker.answer(2);
    expect(slot.drawn?.kind === 'rich' ? slot.drawn.source : '').toBe('two');
  });
});

describe('a rewrite answered as plain text never draws an older reading (E20 round 7, #2)', () => {
  const over = (): string => `# Plan\n${'`[x]` '.repeat(5_001)}`;
  const drawnSource = (slot: { drawn: Reading | undefined }): string =>
    slot.drawn?.kind === 'rich' ? slot.drawn.source : '';

  it('retires the old reading when the rewrite is over a pre-parse limit, and a further rewrite whose reply is held shows no old text', async () => {
    const { reader, up } = rig();
    const slot = reader.slot();
    reader.want(slot, 'Deploy to staging.', false);
    const worker = await up();
    worker.answer(1);
    expect(drawnSource(slot)).toBe('Deploy to staging.');
    // The reviewer's input: a heading and code spans over the limit is refused before the worker, and is plain text.
    expect(reader.snapshot(slot, over(), false)).toEqual({ kind: 'plain', reason: 'limit' });
    reader.want(slot, over(), false);
    expect(slot.drawn).toBeUndefined();
    reader.want(slot, 'Hold the deploy.', false);
    expect(reader.snapshot(slot, 'Hold the deploy.', false)).toEqual({ kind: 'pending' });
    worker.answer(2);
    expect(drawnSource(slot)).toBe('Hold the deploy.');
  });

  it('retires it when the worker says the text is plain, from a shared cache hit, on a failure, a timeout, a crash and with no worker', async () => {
    const { reader, up, clock } = rig();
    const slot = reader.slot();
    reader.want(slot, 'one', false);
    const worker = await up();
    worker.answer(1);
    expect(drawnSource(slot)).toBe('one');
    // The worker says: plain text.
    reader.want(slot, 'two', false);
    worker.say({ kind: 'text', id: 2 });
    expect(slot.drawn).toBeUndefined();
    expect(reader.snapshot(slot, 'three', false)).toEqual({ kind: 'pending' });
    // A document drawn again, then the failure of the next one.
    reader.want(slot, 'three', false);
    worker.answer(3);
    expect(drawnSource(slot)).toBe('three');
    reader.want(slot, 'four', false);
    worker.say({ kind: 'failed', id: 4 });
    expect(slot.drawn).toBeUndefined();
    // A shared cache hit: another slot already learned 'five' is plain.
    reader.want(slot, 'six', false);
    worker.answer(5);
    expect(drawnSource(slot)).toBe('six');
    const other = reader.slot();
    reader.want(other, 'seven', false);
    worker.say({ kind: 'text', id: 6 });
    reader.want(slot, 'seven', false);
    expect(slot.drawn).toBeUndefined();
    // A timeout.
    reader.want(slot, 'eight', false);
    worker.answer(7);
    expect(drawnSource(slot)).toBe('eight');
    reader.want(slot, 'nine', false);
    clock.advance(PARSE_BUDGET_MS);
    await up();
    clock.advance(PARSE_BUDGET_MS);
    expect(slot.drawn).toBeUndefined();
  });

  it('retires it when the worker crashes, and when no worker can be had', async () => {
    const { reader, up } = rig();
    const slot = reader.slot();
    reader.want(slot, 'one', false);
    const worker = await up();
    worker.answer(1);
    reader.want(slot, 'two', false);
    worker.onerror?.({} as ErrorEvent);
    expect(slot.drawn).toBeUndefined();

    const missing = rig({ failSpawn: true });
    const lone = missing.reader.slot();
    missing.reader.want(lone, 'plain', false);
    lone.drawn = {
      kind: 'rich',
      read: { doc: { blocks: [] } },
      source: 'old',
      prefix: 'p',
    } as never;
    await settle();
    expect(lone.drawn).toBeUndefined();
  });

  it('retires a streamed document too when the latest streamed text is answered as plain, and an older streamed answer never draws after it', async () => {
    const { reader, up, clock } = rig();
    const slot = reader.slot();
    reader.want(slot, 'a', true);
    const worker = await up();
    clock.advance(STREAM_INTERVAL_MS);
    reader.want(slot, 'ab', true);
    clock.advance(STREAM_INTERVAL_MS);
    worker.say({ kind: 'text', id: 1 });
    // 'a' answered plain: it is not the latest ask ('ab'), so nothing is retired and 'ab' may still draw.
    worker.answer(2);
    expect(drawnSource(slot)).toBe('ab');
    reader.want(slot, 'abc', true);
    expect(drawnSource(slot)).toBe('ab');
  });

  it('does not draw an older document over the plain text of the latest ask when its answer arrives late', async () => {
    const { reader, up } = rig();
    const slot = reader.slot();
    reader.want(slot, 'first', false);
    const worker = await up();
    reader.want(slot, '['.repeat(5_001), false);
    expect(slot.drawn).toBeUndefined();
    worker.answer(1);
    expect(slot.drawn).toBeUndefined();
  });
});

describe('a rewrite that is still being read shows its own plain text, never the older reading (E20 round 8)', () => {
  const sourceOf = (reading: Reading): string => (reading.kind === 'rich' ? reading.source : reading.kind);

  it('never shows the old brief while a slow chat parse holds the worker: not at once, not while it waits, and a new worker starts for the rewrite', async () => {
    const { reader, up, clock, workers } = rig();
    const brief = reader.slot();
    const chat = reader.slot();
    reader.want(brief, 'Deploy to staging.', false);
    const first = await up();
    first.answer(1);
    expect(sourceOf(reader.snapshot(brief, 'Deploy to staging.', false))).toBe('Deploy to staging.');
    // A chat message asks for a parse that never answers; then the brief is rewritten (not streaming).
    reader.want(chat, 'a chat message that is slow to read', false);
    reader.want(brief, 'Hold the deploy.', false);
    expect(reader.snapshot(brief, 'Hold the deploy.', false)).toEqual({ kind: 'pending' });
    clock.advance(500);
    expect(reader.snapshot(brief, 'Hold the deploy.', false).kind).not.toBe('rich');
    // The slow parse is ended at its budget and a new worker is started: still no old brief at any moment on the way.
    clock.advance(PARSE_BUDGET_MS);
    expect(first.terminated).toBe(true);
    expect(reader.snapshot(brief, 'Hold the deploy.', false).kind).not.toBe('rich');
    const second = await up();
    expect(workers.length).toBe(2);
    expect(reader.snapshot(brief, 'Hold the deploy.', false).kind).not.toBe('rich');
    const ask = second.asked[0];
    if (ask === undefined) throw new Error('the rewrite was never sent');
    second.answer(ask.id);
    expect(sourceOf(reader.snapshot(brief, 'Hold the deploy.', false))).toBe('Hold the deploy.');
  });

  it('shows the plain text of a rewrite even on the very first render of the new text, before its ask is made', async () => {
    const { reader, up } = rig();
    const slot = reader.slot();
    reader.want(slot, 'Deploy to staging.', false);
    const worker = await up();
    worker.answer(1);
    expect(reader.snapshot(slot, 'Hold the deploy.', false)).toEqual({ kind: 'pending' });
  });

  it('keeps the streaming twin: a streaming ask keeps the last streamed document while the next one is read', async () => {
    const { reader, up, clock } = rig();
    const slot = reader.slot();
    reader.want(slot, 'Deploy', true);
    const worker = await up();
    worker.answer(1);
    clock.advance(STREAM_INTERVAL_MS);
    reader.want(slot, 'Deploy to', true);
    expect(sourceOf(reader.snapshot(slot, 'Deploy to', true))).toBe('Deploy');
  });

  it('keeps the streamed prefix drawn at the end of the stream (the final text is not a rewrite), and not for an unrelated text', async () => {
    const { reader, up, clock } = rig();
    const slot = reader.slot();
    reader.want(slot, 'Deploy to', true);
    const worker = await up();
    worker.answer(1);
    clock.advance(STREAM_INTERVAL_MS);
    reader.want(slot, 'Deploy to staging.', false);
    expect(sourceOf(reader.snapshot(slot, 'Deploy to staging.', false))).toBe('Deploy to');
    expect(reader.snapshot(slot, 'Hold the deploy.', false)).toEqual({ kind: 'pending' });
  });

  it('keeps the drawn prefix for a text that grows without streaming (an append is not a rewrite), and not for one that changes it', async () => {
    const { reader, up } = rig();
    const slot = reader.slot();
    reader.want(slot, 'Deploy to', false);
    const worker = await up();
    worker.answer(1);
    reader.want(slot, 'Deploy to staging.', false);
    expect(sourceOf(reader.snapshot(slot, 'Deploy to staging.', false))).toBe('Deploy to');
    expect(reader.snapshot(slot, 'Deploy now.', false)).toEqual({ kind: 'pending' });
    expect(reader.snapshot(slot, 'Hold the deploy.', false)).toEqual({ kind: 'pending' });
  });

  it('shows the same text again from the held reading when its cache entry is gone', async () => {
    const { reader, up } = rig({ cacheWeight: 1 });
    const slot = reader.slot();
    reader.want(slot, 'Deploy to staging.', false);
    const worker = await up();
    worker.answer(1);
    const other = reader.slot();
    reader.want(other, 'something else that evicts it', false);
    worker.answer(2);
    expect(sourceOf(reader.snapshot(slot, 'Deploy to staging.', false))).toBe('Deploy to staging.');
  });
});

describe('warming the worker', () => {
  it('starts it once when there is none, so the first message waits for no load, and does nothing the second time', async () => {
    const { reader, spawns, workers, up } = rig();
    reader.warm();
    reader.warm();
    expect(spawns()).toBe(1);
    const worker = await up();
    reader.warm();
    expect(spawns()).toBe(1);
    // The message then goes straight to the warm worker.
    const slot = reader.slot();
    reader.want(slot, 'hello', false);
    expect(workers).toHaveLength(1);
    expect(worker.asked.map(ask => ask.source)).toEqual(['hello']);
  });

  it('tries again after a worker could not be had', async () => {
    const { reader, spawns } = rig({ failSpawn: true });
    reader.warm();
    await settle();
    reader.warm();
    expect(spawns()).toBe(2);
  });
});

describe('the cache is bounded by weight', () => {
  it('forgets the least recently used outcome when it is over, and always keeps the newest', async () => {
    const { reader, up } = rig({ cacheWeight: 280 });
    const slot = reader.slot();
    const texts = ['a'.repeat(60), 'b'.repeat(60), 'c'.repeat(60)];
    reader.want(slot, texts[0] ?? '', false);
    const worker = await up();
    worker.say({ kind: 'text', id: 1 });
    reader.want(slot, texts[1] ?? '', false);
    worker.say({ kind: 'text', id: 2 });
    // touch the first, so the second is the oldest
    expect(reader.snapshot(slot, texts[0] ?? '', false).kind).toBe('plain');
    reader.want(slot, texts[2] ?? '', false);
    worker.say({ kind: 'text', id: 3 });
    expect(reader.snapshot(slot, texts[2] ?? '', false).kind).toBe('plain');
    expect(reader.snapshot(slot, texts[0] ?? '', false).kind).toBe('plain');
    expect(reader.snapshot(slot, texts[1] ?? '', false).kind).toBe('pending');
  });

  it('weighs a read document more than a plain one: a heavy document is kept while it is the only outcome, and the first to go', async () => {
    const { reader, up } = rig({ cacheWeight: 1000 });
    const slot = reader.slot();
    const text = 'a'.repeat(60);
    reader.want(slot, text, false);
    const worker = await up();
    worker.answer(1);
    // 60 characters of source and its document weigh 1 + 60 * 25 = 1501, over this half of the cache (500) by itself.
    expect(reader.snapshot(slot, text, false).kind).toBe('rich');
    reader.want(slot, 'b'.repeat(60), false);
    worker.say({ kind: 'text', id: 2 });
    expect(reader.snapshot(slot, 'b'.repeat(60), false).kind).toBe('plain');
    expect(reader.snapshot(reader.slot(), text, false)).toEqual({ kind: 'pending' });
    expect(CACHE_WEIGHT).toBeGreaterThan(1000);
  });
});

describe('subscribing', () => {
  it('tells a listener of every outcome until it unsubscribes', async () => {
    const { reader, up } = rig();
    let told = 0;
    const off = reader.subscribe(() => {
      told += 1;
    });
    const slot = reader.slot();
    reader.want(slot, 'one', false);
    const worker = await up();
    worker.answer(1);
    expect(told).toBe(1);
    off();
    reader.want(slot, 'two', false);
    worker.answer(2);
    expect(told).toBe(1);
  });
});

describe('idPrefixOf', () => {
  it('is made of the text alone: the same for the same text, different for different text, and fit for an id', () => {
    expect(idPrefixOf('# Plan')).toBe(idPrefixOf('# Plan'));
    expect(idPrefixOf('# Plan')).not.toBe(idPrefixOf('# Plan!'));
    expect(idPrefixOf('')).toMatch(/^dh-[a-z0-9]+-$/u);
    expect(idPrefixOf('# Plan\n\ntext')).toMatch(/^dh-[a-z0-9]+-$/u);
  });
});
