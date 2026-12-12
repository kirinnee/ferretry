import { describe, expect, it } from 'bun:test';
import type { SecretName } from '@ferretry/core-vault/contract';
import { FakeRedaction } from '@ferretry/core-vault/contract/testing';
import { redactedFile, redactedFileBase64 } from '../../../../../daemon/lib/session/filesystem/redacted-file.ts';

/**
 * CORE-4b: the file reader's OWN passes (four UTF-16 decodes with their unnamed-secret scans, the three looks' line
 * building, the per-unit row) hand the event loop back by work, so a 1 MiB ordinary file never holds the main thread
 * for long, whatever it holds. The vault calls inside the reader are the vault's own (measured in its perf tier); the
 * scope here is the contract's fake with a `linesAsync` like the vault's.
 */
describe('a file never holds the main thread for long', () => {
  const KEY = `sk-ant-api03-${'k7Qz'.repeat(24)}`;

  const timed = async (work: () => Promise<unknown>): Promise<{ maxGap: number; total: number; ticks: number }> => {
    let last = performance.now();
    let maxGap = 0;
    let ticks = 0;
    const timer = setInterval(() => {
      const now = performance.now();
      maxGap = Math.max(maxGap, now - last);
      last = now;
      ticks += 1;
    }, 1);
    const started = performance.now();
    last = started;
    await work();
    const total = performance.now() - started;
    maxGap = Math.max(maxGap, performance.now() - last);
    clearInterval(timer);
    return { maxGap, total, ticks };
  };

  const fileOf = (size: number, kind: 'ordinary' | 'flood'): string => {
    const lines: string[] = [];
    let length = 0;
    let index = 0;
    while (length < size) {
      const line =
        kind === 'flood'
          ? 'sk-ant-api03'.repeat(6)
          : `const value${index++} = compute(${index}) + other; // an ordinary line of source`;
      lines.push(line);
      length += line.length + 1;
    }
    return lines.join('\n');
  };

  const vault = new FakeRedaction(new Map([['ANTHROPIC' as SecretName, KEY]]));
  const read = async <T>(work: (scope: Parameters<Parameters<typeof vault.read<T>>[0]>[0]) => Promise<T>) =>
    await vault.read(async scope => await work({ ...scope, linesAsync: async (l, m) => scope.lines(l, m) }));

  for (const kind of ['ordinary', 'flood'] as const) {
    it(`a 1 MiB ${kind} text file (redactedFile): max gap under 60 ms, and the timer keeps ticking`, async () => {
      const text = fileOf(1 << 20, kind);
      await read(async scope => await redactedFile(text.slice(0, 2000), scope)); // warm
      const { maxGap, total, ticks } = await timed(
        async () => await read(async scope => await redactedFile(text, scope)),
      );
      console.log(`1 MiB ${kind} file: max gap ${maxGap.toFixed(1)} ms, total ${total.toFixed(0)} ms, ${ticks} ticks`);
      expect(ticks).toBeGreaterThan(2);
      expect(maxGap).toBeLessThan(60);
    }, 120_000);

    it(`a 1 MiB ${kind} file read as base64 (redactedFileBase64, the four UTF-16 looks): max gap under 60 ms`, async () => {
      const base64 = Buffer.from(fileOf(1 << 20, kind)).toString('base64');
      await read(async scope => await redactedFileBase64(base64.slice(0, 2000), scope)); // warm
      const { maxGap, total, ticks } = await timed(
        async () => await read(async scope => await redactedFileBase64(base64, scope)),
      );
      console.log(
        `1 MiB ${kind} base64 file: max gap ${maxGap.toFixed(1)} ms, total ${total.toFixed(0)} ms, ${ticks} ticks`,
      );
      expect(ticks).toBeGreaterThan(2);
      expect(maxGap).toBeLessThan(60);
    }, 120_000);
  }
});

describe('a file holding one hostile line (the credential-key scan is linear)', () => {
  it('finishes a 1 MiB `password=` line well under a second', async () => {
    const line = 'password='.repeat(Math.ceil((1024 * 1024) / 9)).slice(0, 1024 * 1024);
    const vault = new FakeRedaction(new Map());
    const started = performance.now();
    const out = await vault.read(async scope => await redactedFile(line, scope));
    expect(performance.now() - started).toBeLessThan(1000);
    expect(out.text.length).toBe(line.length);
  }, 60_000);
});
