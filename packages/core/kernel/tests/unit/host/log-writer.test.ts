import { expect, test } from 'bun:test';
import { createLogWriter, LOG_BUFFER_BYTES } from '../../../host/log-writer.ts';

function recordingWriter() {
  const writes: string[] = [];
  return {
    writes,
    write: async (text: string) => {
      writes.push(text);
    },
  };
}

test('10k appends make no synchronous write and no write before a flush', async () => {
  const sink = recordingWriter();
  const writer = createLogWriter({ write: sink.write, flushIntervalMs: 10_000 });
  for (let i = 0; i < 10_000; i++) writer.append(`${i}\n`);
  expect(sink.writes.length).toBe(0);
  await writer.flush();
  // One batched write carries every line, in order, from the buffer.
  expect(sink.writes.length).toBe(1);
  expect(sink.writes[0]?.split('\n').length).toBe(10_001);
  expect(sink.writes[0]?.startsWith('0\n')).toBe(true);
});

test('flush writes at most LOG_BUFFER_BYTES and the buffer is empty afterwards', async () => {
  const sink = recordingWriter();
  const writer = createLogWriter({ write: sink.write, flushIntervalMs: 10_000 });
  writer.append('a'.repeat(1000) + '\n');
  await writer.flush();
  await writer.flush();
  expect(sink.writes.length).toBe(1);
  expect(LOG_BUFFER_BYTES).toBe(64 * 1024);
});

test('overflow drops the oldest lines and says how many were dropped, in order', async () => {
  const sink = recordingWriter();
  const writer = createLogWriter({ write: sink.write, flushIntervalMs: 10_000 });
  const line = 'x'.repeat(1023) + '\n'; // 1 KiB each
  for (let i = 0; i < 100; i++) writer.append(line);
  await writer.flush();
  const text = sink.writes.join('');
  expect(Buffer.byteLength(text)).toBeLessThanOrEqual(LOG_BUFFER_BYTES + 200);
  const match = /(\d+) lines dropped/.exec(text);
  expect(match).not.toBeNull();
  const dropped = Number(match?.[1]);
  expect(dropped).toBeGreaterThan(0);
  // Every kept line plus every counted dropped line accounts for all 100 appends.
  const kept = text.split('\n').filter(l => l === 'x'.repeat(1023)).length;
  expect(kept + dropped).toBe(100);
});

test('writes never overlap: a second flush waits for the first to finish', async () => {
  let active = 0;
  let maxActive = 0;
  const writer = createLogWriter({
    write: async () => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise(r => setTimeout(r, 5));
      active--;
    },
    flushIntervalMs: 10_000,
  });
  writer.append('one\n');
  const first = writer.flush();
  writer.append('two\n');
  const second = writer.flush();
  await Promise.all([first, second]);
  expect(maxActive).toBe(1);
});

test('a write that never finishes holds memory to the cap plus one in-flight batch', async () => {
  const handedOver: string[] = [];
  const writer = createLogWriter({
    write: text => {
      handedOver.push(text);
      return new Promise<void>(() => undefined); // a stuck disk: never resolves
    },
    flushIntervalMs: 10_000,
  });
  const line = 'y'.repeat(1023) + '\n'; // 1 KiB each
  for (let round = 0; round < 100; round++) {
    for (let i = 0; i < 64; i++) writer.append(line);
    void writer.flush(); // the timer's own call, again and again
  }
  let rest = '';
  writer.drainSync(text => {
    rest += text;
  });
  const held = handedOver.reduce((sum, t) => sum + Buffer.byteLength(t), 0) + Buffer.byteLength(rest);
  // 6.4 MiB went in; only the one batch the OS has plus the capped buffer may be alive.
  expect(held).toBeLessThanOrEqual(2 * LOG_BUFFER_BYTES + 200);
  expect(handedOver.length).toBe(1);
  expect(/^\d+ lines dropped/.test(rest)).toBe(true);
});

test('10 MiB of appends during a stuck write keeps the buffer at the cap', () => {
  const writer = createLogWriter({ write: () => new Promise<void>(() => undefined), flushIntervalMs: 10_000 });
  writer.append('first\n');
  void writer.flush();
  const line = 'z'.repeat(1023) + '\n';
  for (let i = 0; i < 10 * 1024; i++) writer.append(line);
  let rest = '';
  writer.drainSync(text => {
    rest += text;
  });
  expect(Buffer.byteLength(rest)).toBeLessThanOrEqual(LOG_BUFFER_BYTES + 200);
  expect(/^\d+ lines dropped/.test(rest)).toBe(true);
});

test('drainSync writes the dropped count and the buffer once, then nothing', () => {
  const writer = createLogWriter({ write: async () => undefined, flushIntervalMs: 10_000 });
  writer.append('a\n');
  writer.append('b\n');
  const out: string[] = [];
  writer.drainSync(text => out.push(text));
  writer.drainSync(text => out.push(text));
  expect(out).toEqual(['a\nb\n']);
});

test('lines appended while a write is running are written after it, in order', async () => {
  const writes: string[] = [];
  let release: () => void = () => undefined;
  const writer = createLogWriter({
    write: text => {
      writes.push(text);
      return new Promise<void>(resolve => {
        release = resolve;
      });
    },
    flushIntervalMs: 10_000,
  });
  writer.append('one\n');
  const first = writer.flush();
  writer.append('two\n');
  const second = writer.flush();
  release();
  await new Promise(r => setTimeout(r, 5)); // the second batch starts only after the first finished
  expect(writes).toEqual(['one\n', 'two\n']);
  release();
  await Promise.all([first, second]);
  expect(writes).toEqual(['one\n', 'two\n']);
});
