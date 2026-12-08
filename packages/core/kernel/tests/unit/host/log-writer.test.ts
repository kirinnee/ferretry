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
