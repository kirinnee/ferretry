import { describe, expect, it } from 'bun:test';
import type { SecretName } from '@ferretry/core-vault/contract';
import { FakeRedaction } from '@ferretry/core-vault/contract/testing';
import { redactedDiff } from '../../../../../daemon/lib/session/filesystem/redacted-diff.ts';

/**
 * CORE-4 round 3 (B2): a diff is one small scope call per line and three looks per hunk, each under the vault's own work
 * budget, so the vault never hands the loop a turn. `redactedDiff` paces itself by size, so a 1 MiB diff (a lockfile
 * change) never holds the main thread for long, ordinary or flooded with a key's public prefix. The scope is the
 * contract's fake with a `linesAsync` like the vault's; the same diff through the REAL `VaultRedaction` is measured in
 * the PR body (a test of this package cannot reach another package's daemon half).
 */
describe('a diff never holds the main thread for long', () => {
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

  const diffOf = (size: number, kind: 'plain' | 'flood'): string => {
    const body: string[] = [];
    let length = 0;
    let index = 0;
    while (length < size) {
      const line =
        kind === 'flood' ? `+${'sk-ant-api03'.repeat(6)}` : `+const value${index++} = compute(${index}) + other;`;
      body.push(line);
      length += line.length + 1;
    }
    return ['diff --git a/x b/x', '--- a/x', '+++ b/x', `@@ -0,0 +1,${body.length} @@`, ...body].join('\n');
  };

  for (const kind of ['plain', 'flood'] as const)
    it(`a 1 MiB ${kind} diff: max gap under 60 ms, and the timer keeps ticking`, async () => {
      const diff = diffOf(1 << 20, kind);
      const vault = new FakeRedaction(new Map([['ANTHROPIC' as SecretName, KEY]]));
      const run = async (text: string) =>
        await vault.read(
          async scope => await redactedDiff(text, { ...scope, linesAsync: async (l, m) => scope.lines(l, m) }),
        );
      await run(diff.slice(0, 2000)); // warm
      const { maxGap, total, ticks } = await timed(async () => await run(diff));
      console.log(`1 MiB ${kind} diff: max gap ${maxGap.toFixed(1)} ms, total ${total.toFixed(0)} ms, ${ticks} ticks`);
      expect(ticks).toBeGreaterThan(10);
      expect(maxGap).toBeLessThan(60);
    }, 120_000);
});

describe('a diff holding one hostile line (the credential-key scan is linear)', () => {
  it('finishes a 1 MiB `password=` line well under a second', async () => {
    const line = 'password='.repeat(Math.ceil((1024 * 1024) / 9)).slice(0, 1024 * 1024);
    const raw = `@@ -0,0 +1 @@\n+${line}\n`;
    const vault = new FakeRedaction(new Map());
    const started = performance.now();
    const out = await vault.read(async scope => await redactedDiff(raw, scope));
    expect(performance.now() - started).toBeLessThan(1000);
    expect(out.text.length).toBe(raw.length);
  }, 60_000);
});
