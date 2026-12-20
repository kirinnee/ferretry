import { describe, expect, test } from 'bun:test';
import { type ByteLink, LANE_CHUNK_BYTES, LANES, LaneMux } from '../../contract/index.ts';

const track = <T>(set: Set<T>, listener: T) => {
  set.add(listener);
  return () => set.delete(listener);
};

/**
 * A raw link with `room` bytes it can take before it must be drained; a drain gives it `refill` more (when given), then tells
 * the mux. It records what it took, and can be fed and ended.
 */
function rawLink(room = Number.POSITIVE_INFINITY, refill?: number) {
  const data = new Set<(chunk: Uint8Array) => void>();
  const writable = new Set<() => void>();
  const closed = new Set<() => void>();
  const sent: number[] = [];
  const state = { room };
  const link: ByteLink = {
    write: bytes => {
      const taken = Math.min(state.room, bytes.length);
      sent.push(...bytes.subarray(0, taken));
      state.room -= taken;
      return taken;
    },
    onData: l => track(data, l),
    onWritable: l => track(writable, l),
    onClose: l => track(closed, l),
    close: () => undefined,
  };
  return {
    link,
    sent,
    state,
    feed: (bytes: readonly number[]) => {
      for (const l of [...data]) l(new Uint8Array(bytes));
    },
    drain: () => {
      if (refill !== undefined) state.room = refill;
      for (const l of [...writable]) l();
    },
    end: () => {
      for (const l of [...closed]) l();
    },
  };
}

const frame = (lane: number, payload: readonly number[]) => [0, 0, 0, payload.length + 1, lane, ...payload];

function rig(room?: number, refill?: number) {
  const raw = rawLink(room, refill);
  const fails: string[] = [];
  const mux = new LaneMux(raw.link, sentence => fails.push(sentence));
  return { raw, fails, mux };
}

describe('the lanes of one worker link', () => {
  test('each lane hears only its own bytes, cut anywhere, and a lane nobody listens on drops them', () => {
    const { raw, mux, fails } = rig();
    const phones: number[] = [];
    const processes: number[] = [];
    mux.lane('phones').onData(c => phones.push(...c));
    mux.lane('processes').onData(c => processes.push(...c));
    const wire = [...frame(LANES.phones, [1, 2, 3]), ...frame(LANES.processes, [9]), ...frame(LANES.phones, [4])];
    for (const byte of wire) raw.feed([byte]);
    expect(phones).toEqual([1, 2, 3, 4]);
    expect(processes).toEqual([9]);
    expect(fails).toEqual([]);
  });

  test('a lane that is closed hears nothing more, and a cancelled listener is not told', () => {
    const { raw, mux } = rig();
    const lane = mux.lane('phones');
    const heard: number[] = [];
    const cancel = lane.onData(c => heard.push(...c));
    raw.feed(frame(LANES.phones, [1]));
    cancel();
    raw.feed(frame(LANES.phones, [2]));
    const other: number[] = [];
    lane.onData(c => other.push(...c));
    let closed = 0;
    lane.onClose(() => {
      closed += 1;
    });
    lane.close();
    lane.close();
    raw.feed(frame(LANES.phones, [3]));
    expect(heard).toEqual([1]);
    expect(other).toEqual([]);
    expect(closed).toBe(1);
    expect(lane.write(new Uint8Array([1]))).toBe(0);
  });

  test.each([
    ['an empty frame', [0, 0, 0, 1, LANES.phones]],
    ['a frame over the cap', [0, 1, 0, 0, LANES.phones]],
    ['an unknown lane', [0, 0, 0, 2, 99, 1]],
  ])('%s ends the whole link, once, with a sentence', (_name, bytes) => {
    const { raw, mux, fails } = rig();
    let closed = 0;
    mux.lane('phones').onClose(() => (closed += 1));
    raw.feed(bytes);
    raw.feed(frame(LANES.phones, [1]));
    expect(fails).toHaveLength(1);
    expect(closed).toBe(1);
  });

  test('the raw link ending ends every lane, and writes after it take nothing', () => {
    const { raw, mux } = rig();
    let closed = 0;
    mux.lane('phones').onClose(() => (closed += 1));
    mux.lane('processes').onClose(() => (closed += 1));
    raw.end();
    raw.end();
    expect(closed).toBe(2);
    expect(mux.lane('phones').write(new Uint8Array([1]))).toBe(0);
  });

  test('a write is one frame of at most the chunk size; the caller sends the rest', () => {
    const { raw, mux } = rig();
    const lane = mux.lane('processes');
    const taken = lane.write(new Uint8Array(LANE_CHUNK_BYTES + 100));
    expect(taken).toBe(LANE_CHUNK_BYTES);
    expect(raw.sent).toHaveLength(5 + LANE_CHUNK_BYTES);
    expect(raw.sent.slice(0, 5)).toEqual([0, 0, 0x80, 0x01, LANES.processes]);
    expect(lane.write(new Uint8Array(0))).toBe(0);
  });

  test('a raw link that takes a slice keeps frames whole and never interleaved; a lane has one frame waiting behind the one in flight', () => {
    const { raw, mux } = rig(3, 3);
    const phones = mux.lane('phones');
    const processes = mux.lane('processes');
    let freed = 0;
    phones.onWritable(() => (freed += 1));
    expect(phones.write(new Uint8Array([1, 2, 3, 4]))).toBe(4); // in flight, part sent
    expect(phones.write(new Uint8Array([5]))).toBe(1); // waits behind it
    expect(phones.write(new Uint8Array([6]))).toBe(0); // one waiting is all a lane gets
    expect(processes.write(new Uint8Array([7, 8]))).toBe(2);
    for (let turn = 0; turn < 20; turn += 1) raw.drain();
    // The frame in flight finishes first; then the lanes take turns (the one after the lane served last goes next).
    expect(raw.sent).toEqual([
      ...frame(LANES.phones, [1, 2, 3, 4]),
      ...frame(LANES.processes, [7, 8]),
      ...frame(LANES.phones, [5]),
    ]);
    expect(freed).toBe(1); // told when its waiting frame went, not from inside its own write
    raw.drain(); // nothing waiting: a no-op
    expect(raw.sent).toHaveLength(9 + 7 + 6);
  });

  test('lanes take turns: a lane that keeps rewriting does not starve the other', () => {
    const { raw, mux } = rig(0);
    const phones = mux.lane('phones');
    const processes = mux.lane('processes');
    let refills = 0;
    phones.onWritable(() => {
      refills += 1;
      if (refills <= 3) phones.write(new Uint8Array([1]));
    });
    phones.write(new Uint8Array([1]));
    processes.write(new Uint8Array([2]));
    raw.state.room = Number.POSITIVE_INFINITY;
    raw.drain();
    // phones, then processes, then the phones refill: the process frame was not held back behind the refills.
    expect(raw.sent.slice(0, 12)).toEqual([...frame(LANES.phones, [1]), ...frame(LANES.processes, [2])]);
  });
});

describe('a lane and its own writable call', () => {
  test('a lane is never told it is writable from inside its own write (a drain loop would re-enter itself)', () => {
    const { mux } = rig();
    const lane = mux.lane('phones');
    let told = 0;
    lane.onWritable(() => (told += 1));
    expect(lane.write(new Uint8Array([1]))).toBe(1);
    expect(lane.write(new Uint8Array([2]))).toBe(1);
    expect(told).toBe(0);
  });

  test('another lane whose frame goes to the link in that write is told', () => {
    const { raw, mux } = rig(0);
    const phones = mux.lane('phones');
    const processes = mux.lane('processes');
    let told = 0;
    processes.onWritable(() => (told += 1));
    processes.write(new Uint8Array([2])); // in flight, stuck: the link takes nothing
    processes.write(new Uint8Array([3])); // waits behind it
    raw.state.room = Number.POSITIVE_INFINITY;
    phones.write(new Uint8Array([1])); // the link takes the stuck frame; the waiting ones go in turn
    expect(told).toBe(1);
  });
});

/**
 * A writer as the real ones are written (`FrameLink`, the phones channel): it advances its outbox only AFTER `write` returns,
 * and is told to drain when its lane is writable. `reentered` counts a drain that began while one of its own writes was still
 * on the stack, which would send the head of its outbox twice.
 */
function writer(lane: ByteLink, chunks: readonly number[][] = []) {
  const outbox = chunks.map(chunk => new Uint8Array(chunk));
  const state = { depth: 0, reentered: 0 };
  const drain = (): void => {
    if (state.depth > 0) state.reentered += 1;
    for (let head = outbox[0]; head !== undefined; head = outbox[0]) {
      state.depth += 1;
      const taken = lane.write(head);
      state.depth -= 1;
      if (taken <= 0) return;
      if (taken >= head.length) outbox.shift();
      else outbox[0] = head.subarray(taken);
    }
  };
  lane.onWritable(drain);
  return {
    state,
    drain,
    push: (...more: number[][]) => outbox.push(...more.map(chunk => new Uint8Array(chunk))),
  };
}

describe('lanes writing from their writable callbacks', () => {
  test('both lanes write from their callbacks after backpressure clears: exact ordered bytes, no writer re-entered', () => {
    const { raw, mux } = rig(0, Number.POSITIVE_INFINITY);
    const phones = writer(mux.lane('phones'), [[1]]);
    const processes = writer(mux.lane('processes'), [[11], [12], [13]]);
    phones.drain(); // [1] is in flight and stuck: the link takes nothing yet
    processes.drain(); // [11] waits behind it; [12] and [13] wait for a callback
    // The link has room again but has not said so. The next write, by the phones, is the active one: it sends everything
    // waiting, which frees the processes lane first and the phones lane second.
    raw.state.room = Number.POSITIVE_INFINITY;
    phones.push([2], [3]);
    phones.drain();
    expect(phones.state.reentered).toBe(0);
    expect(processes.state.reentered).toBe(0);
    expect(raw.sent).toEqual([
      ...frame(LANES.phones, [1]),
      ...frame(LANES.processes, [11]),
      ...frame(LANES.phones, [2]),
      ...frame(LANES.processes, [12]),
      ...frame(LANES.processes, [13]),
      ...frame(LANES.phones, [3]),
    ]);
  });

  test("a writable callback that writes does not start another lane's callback inside its own", () => {
    const { raw, mux } = rig(0, Number.POSITIVE_INFINITY);
    const phones = mux.lane('phones');
    const processes = mux.lane('processes');
    const order: string[] = [];
    let inside = 0;
    for (const [name, lane] of [
      ['phones', phones],
      ['processes', processes],
    ] as const) {
      let left = 2;
      lane.onWritable(() => {
        inside += 1;
        order.push(`${name} in (depth ${String(inside)})`);
        if (left > 0) {
          left -= 1;
          lane.write(new Uint8Array([left]));
        }
        inside -= 1;
      });
    }
    phones.write(new Uint8Array([9])); // in flight, stuck
    phones.write(new Uint8Array([8])); // waits
    processes.write(new Uint8Array([7])); // waits
    raw.drain();
    // One callback at a time, each at depth 1: the phones callback did not start inside the processes callback's write.
    expect(order).toEqual(['processes in (depth 1)', 'phones in (depth 1)']);
    expect(raw.sent).toEqual([
      ...frame(LANES.phones, [9]),
      ...frame(LANES.processes, [7]),
      ...frame(LANES.phones, [8]),
      ...frame(LANES.processes, [1]),
      ...frame(LANES.phones, [1]),
    ]);
  });
});
