import { describe, expect, test } from 'bun:test';
import type { Log, SocketDownstream } from '@ferretry/kernel/contract';
import { fixedClock } from '@ferretry/kernel/testing';
import { HELLO_DEADLINE_MS, LANES, LINK_CLOSES, REMOTES_PROTOCOL } from '../../contract/index.ts';
import { WorkerLink } from '../../daemon/lib/link.ts';
import { WorkerRegistry } from '../../daemon/lib/registry.ts';

const warned: { message: string; fields: unknown }[] = [];
const log: Log = {
  debug() {},
  info() {},
  warn: (message, fields) => void warned.push({ message, fields }),
  error() {},
  child: () => log,
};

function world(options: { readonly max?: number; readonly sendAnswer?: () => number | undefined } = {}) {
  const sent: (string | Uint8Array)[] = [];
  const closed: { code: number; reason: string }[] = [];
  let buffered = 0;
  const downstream: SocketDownstream = {
    send: frame => {
      sent.push(frame);
      if (typeof frame === 'string') return frame.length;
      return options.sendAnswer === undefined ? frame.byteLength : options.sendAnswer();
    },
    close: (code, reason) => closed.push({ code, reason }),
    bufferedBytes: () => buffered,
  };
  const clock = fixedClock('2026-12-19T09:00:00.000Z');
  const registry = new WorkerRegistry(options.max);
  const link = new WorkerLink({ downstream, workerId: 'fy_device_w1', registry, clock, log });
  const hello = (over: Record<string, unknown> = {}): string =>
    JSON.stringify({
      t: 'hello',
      protocol: REMOTES_PROTOCOL,
      name: 'rig',
      capabilities: ['browser', 'proxy'],
      ...over,
    });
  const texts = (): unknown[] =>
    sent.filter(frame => typeof frame === 'string').map(frame => JSON.parse(frame as string));
  return { link, registry, sent, closed, clock, hello, texts, setBuffered: (n: number) => (buffered = n) };
}

describe('a worker link', () => {
  test('a good hello is welcomed with the id the SESSION proved, and the worker is listed with what it said it can run', async () => {
    const w = world();
    await w.link.open();
    w.link.fromClient(w.hello());
    expect(w.texts()).toEqual([{ t: 'welcome', protocol: REMOTES_PROTOCOL, worker: 'fy_device_w1' }]);
    expect(w.registry.list()).toEqual([
      { id: 'fy_device_w1', name: 'rig', capabilities: ['browser', 'proxy'], linkedAt: '2026-12-19T09:00:00.000Z' },
    ]);
    expect(w.closed).toEqual([]);
  });

  test('a count past the bound is capped, the welcome carries one sentence and the daemon logs it', async () => {
    warned.length = 0;
    const w = world();
    await w.link.open();
    w.link.fromClient(w.hello({ capabilities: ['android'], counts: { android: 100 } }));
    const note = 'This worker said 100 for android; Ferretry lists at most 64, so it shows 64.';
    expect(w.texts()).toEqual([{ t: 'welcome', protocol: REMOTES_PROTOCOL, worker: 'fy_device_w1', notes: [note] }]);
    expect(w.registry.list()[0]?.counts).toEqual({ android: 64 });
    expect(warned).toEqual([{ message: 'a worker hello was clipped', fields: { worker: 'fy_device_w1', note } }]);
  });

  test('an unknown capability is refused with its sentence, the link closes 4400 and nothing is listed', async () => {
    const w = world();
    await w.link.open();
    w.link.fromClient(w.hello({ capabilities: ['browser', 'toaster'] }));
    expect(w.closed).toEqual([{ code: LINK_CLOSES.badHello.code, reason: expect.stringContaining('"toaster"') }]);
    expect(w.texts()).toEqual([]);
    expect(w.registry.list()).toEqual([]);
  });

  test.each([
    ['binary before the hello', new Uint8Array([1, 2, 3])],
    ['text that is not a hello', 'ls -la'],
  ])('%s closes the link and lists nothing', async (_name, frame) => {
    const w = world();
    await w.link.open();
    w.link.fromClient(frame);
    expect(w.closed).toEqual([{ code: LINK_CLOSES.badHello.code, reason: expect.any(String) }]);
    expect(w.registry.list()).toEqual([]);
  });

  test('a text frame after the welcome ends the link and takes the worker off the list', async () => {
    const w = world();
    await w.link.open();
    w.link.fromClient(w.hello());
    w.link.fromClient('{"t":"hello"}');
    expect(w.closed).toEqual([{ code: LINK_CLOSES.badHello.code, reason: expect.any(String) }]);
    expect(w.registry.list()).toEqual([]);
  });

  test('no hello inside the deadline closes the link', async () => {
    const w = world();
    await w.link.open();
    await w.clock.advance(HELLO_DEADLINE_MS - 1);
    expect(w.closed).toEqual([]);
    await w.clock.advance(1);
    expect(w.closed).toEqual([{ code: LINK_CLOSES.helloLate.code, reason: expect.any(String) }]);
  });

  test('a hello in time cancels the deadline', async () => {
    const w = world();
    await w.link.open();
    w.link.fromClient(w.hello());
    await w.clock.advance(HELLO_DEADLINE_MS * 2);
    expect(w.closed).toEqual([]);
  });

  test('the stream ending takes the worker off the list', async () => {
    const w = world();
    await w.link.open();
    w.link.fromClient(w.hello());
    w.link.close();
    expect(w.registry.list()).toEqual([]);
  });

  test('the bus bytes ride the data frames both ways, whole and in order, and a worker\u2019s bytes reach a listener attached at link time', async () => {
    const w = world();
    const heard: number[][] = [];
    w.registry.onLinked(worker => worker.lane('processes').onData(chunk => heard.push([...chunk])));
    await w.link.open();
    w.link.fromClient(w.hello());
    // A lane frame: u32 length (lane byte + payload), the lane id, the payload. It may arrive in any pieces.
    w.link.fromClient(new Uint8Array([0, 0, 0, 3, LANES.processes]));
    w.link.fromClient(new Uint8Array([123, 125]));
    expect(heard).toEqual([[123, 125]]);

    const lane = w.registry.get('fy_device_w1')?.lane('processes');
    expect(lane?.write(new Uint8Array([9, 8, 7]))).toBe(3);
    expect(w.sent.at(-1)).toEqual(new Uint8Array([0, 0, 0, 4, LANES.processes, 9, 8, 7]));
  });

  test('a write is cut to one data frame, and the rest is for the caller to send again', async () => {
    const w = world();
    await w.link.open();
    w.link.fromClient(w.hello());
    const taken = w.registry.get('fy_device_w1')?.bytes.write(new Uint8Array(100_000)) ?? 0;
    expect(taken).toBeGreaterThan(0);
    expect(taken).toBeLessThan(100_000);
    expect((w.sent.at(-1) as Uint8Array).byteLength).toBe(taken);
  });

  test('a backed-up session holds bus bytes back instead of dropping them, then says it can take more', async () => {
    const w = world();
    await w.link.open();
    w.link.fromClient(w.hello());
    const bytes = w.registry.get('fy_device_w1')?.bytes;
    let writable = 0;
    bytes?.onWritable(() => (writable += 1));
    w.setBuffered(10_000_000);
    const before = w.sent.length;
    expect(bytes?.write(new Uint8Array([1]))).toBe(0);
    expect(w.sent.length).toBe(before);
    w.setBuffered(0);
    await w.clock.advance(100);
    expect(writable).toBe(1);
    expect(bytes?.write(new Uint8Array([1]))).toBe(1);
  });

  test('the stream ending tells the bus its link closed', async () => {
    const w = world();
    let closed = 0;
    w.registry.onLinked(worker => worker.bytes.onClose(() => (closed += 1)));
    await w.link.open();
    w.link.fromClient(w.hello());
    w.link.close();
    w.link.close();
    expect(closed).toBe(1);
  });

  test('bus bytes that arrive as an ArrayBuffer reach the bus whole', async () => {
    const w = world();
    const heard: number[][] = [];
    w.registry.onLinked(worker => worker.lane('phones').onData(chunk => heard.push([...chunk])));
    await w.link.open();
    w.link.fromClient(w.hello());
    w.link.fromClient(new Uint8Array([0, 0, 0, 4, LANES.phones, 4, 5, 6]).buffer);
    expect(heard).toEqual([[4, 5, 6]]);
  });

  test('a worker past the cap is refused 4429 with the registry\u2019s sentence, welcomed with nothing and listed nowhere', async () => {
    const w = world({ max: 0 });
    await w.link.open();
    w.link.fromClient(w.hello());
    expect(w.closed).toEqual([{ code: LINK_CLOSES.full.code, reason: LINK_CLOSES.full.reason }]);
    expect(w.texts()).toEqual([]);
    expect(w.registry.list()).toEqual([]);
  });

  test('a session that refuses a write for good (a negative answer) ends the link: the bus is told once and later writes take nothing', async () => {
    const w = world({ sendAnswer: () => -1 });
    let closed = 0;
    w.registry.onLinked(worker => worker.bytes.onClose(() => (closed += 1)));
    await w.link.open();
    w.link.fromClient(w.hello());
    const bytes = w.registry.get('fy_device_w1')?.bytes;
    expect(bytes?.write(new Uint8Array([1, 2]))).toBe(0);
    expect(closed).toBe(1);
    expect(bytes?.write(new Uint8Array([1, 2]))).toBe(0);
    expect(w.sent.filter(frame => typeof frame !== 'string')).toHaveLength(1);
  });

  test('the bus closing its end stops writing and any retry, without telling the bus its own close back', async () => {
    const w = world();
    let closed = 0;
    let writable = 0;
    w.registry.onLinked(worker => {
      worker.bytes.onClose(() => (closed += 1));
      worker.bytes.onWritable(() => (writable += 1));
    });
    await w.link.open();
    w.link.fromClient(w.hello());
    const bytes = w.registry.get('fy_device_w1')?.bytes;
    w.setBuffered(10_000_000);
    expect(bytes?.write(new Uint8Array([1]))).toBe(0); // arms the retry
    bytes?.close();
    w.setBuffered(0);
    await w.clock.advance(1000);
    expect(writable).toBe(0); // the retry was cancelled
    expect(bytes?.write(new Uint8Array([1]))).toBe(0);
    w.link.close(); // finish() after close() is a no-op: the bus already knows
    expect(closed).toBe(0);
  });
});
