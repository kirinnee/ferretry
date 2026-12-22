import { describe, expect, test } from 'bun:test';
import { LaneWriter } from '../../agent/phones/writer.ts';
import type { ByteLink } from '../../contract/index.ts';

/** A lane that takes only what the test lets it: `room` bytes at a time, then `open()` wakes the writer. */
function slowLane() {
  let room = 0;
  const taken: number[][] = [];
  let writable: (() => void) | undefined;
  const lane: ByteLink = {
    write: bytes => {
      const n = Math.min(room, bytes.length);
      room -= n;
      if (n > 0) taken.push([...bytes.subarray(0, n)]);
      return n;
    },
    onData: () => () => undefined,
    onWritable: listener => {
      writable = listener;
      return () => undefined;
    },
    onClose: () => () => undefined,
    close: () => undefined,
  };
  return {
    lane,
    taken,
    open(bytes: number) {
      room += bytes;
      writable?.();
    },
  };
}

describe('the worker’s one writer on the phones lane', () => {
  test('a picture waits for the lane: it is not sent, and not done, until the lane takes it all; a small message goes first', async () => {
    const slow = slowLane();
    const writer = new LaneWriter(slow.lane, () => undefined);
    let sent: boolean | undefined;
    writer.message(new Uint8Array([1, 2, 3]));
    void writer.picture('a', new Uint8Array(100).fill(7)).then(done => {
      sent = done;
    });
    await new Promise(done => setTimeout(done, 0));
    expect(sent).toBeUndefined();
    slow.open(2);
    expect(sent).toBeUndefined();
    slow.open(1000);
    await new Promise(done => setTimeout(done, 0));
    expect(sent).toBe(true);
    expect(slow.taken.flat().slice(0, 3)).toEqual([1, 2, 3]);
    expect(slow.taken.flat().length).toBe(103);
  });

  test('a picture still waiting is replaced by the newer one of the same phone (never a queue), and a closed phone’s is dropped; one already going out finishes', async () => {
    const slow = slowLane();
    const writer = new LaneWriter(slow.lane, () => undefined);
    const results: string[] = [];
    const note = (name: string) => (done: boolean) => void results.push(`${name}:${String(done)}`);
    void writer.picture('x', new Uint8Array(10).fill(9)).then(note('x')); // this one is already going out
    void writer.picture('a', new Uint8Array(10).fill(1)).then(note('old'));
    void writer.picture('a', new Uint8Array(10).fill(2)).then(note('new'));
    void writer.picture('b', new Uint8Array(10).fill(3)).then(note('b'));
    writer.drop('b');
    slow.open(1000);
    await new Promise(done => setTimeout(done, 0));
    expect(results.sort()).toEqual(['b:false', 'new:true', 'old:false', 'x:true']);
    expect(slow.taken.flat()).toEqual([...new Array(10).fill(9), ...new Array(10).fill(2)]);
  });

  test('messages waiting past 1 MiB mean the daemon is not reading: the writer faults once and holds no more', () => {
    const slow = slowLane();
    const faults: string[] = [];
    const writer = new LaneWriter(slow.lane, sentence => void faults.push(sentence));
    const block = new Uint8Array(256 * 1024);
    for (let at = 0; at < 4; at += 1) writer.message(block);
    expect(faults).toEqual([]);
    writer.message(block);
    writer.message(block);
    expect(faults.length).toBeGreaterThanOrEqual(1);
    expect(faults[0]).toMatch(/not reading/);
  });
});
