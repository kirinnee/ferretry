import { describe, expect, test } from 'bun:test';
import type { Redaction, RedactionScope } from '@ferretry/kernel/contract';
import { describeGaps, gapsOf, gapsOfRepeated, holdProblems } from '@ferretry/std/testing/gaps';
import { maskedRedactor } from '../../daemon/lib/masked-redactor.ts';
import { redactTriageSnapshot, triageSnapshotOf } from '../../daemon/lib/triage.ts';

/**
 * CORE-4c-6 (perf tier): the Jev snapshot never holds the main thread. Cap (D): none in code. A flag's `detail` is built from
 * `state.reason` (`daemon/lib/state.ts:293`), which no schema bounds, so the worst case here is 2 MiB (G). The stand-in Vault
 * spends 50 ns per character (the real keyed matcher on a flood of key prefixes, M, core/vault async-masks perf test) in one
 * block by `text`, in 16 KiB pieces by `textAsync`.
 */
const SECRET = 'hunter2-warden-secret';
const star = (text: string): string => text.split(SECRET).join('*'.repeat(SECRET.length));
const burn = (characters: number): void => {
  const until = performance.now() + (0.05 * characters) / 1000;
  while (performance.now() < until);
};
const standIn = (): Redaction => {
  const scope: RedactionScope = {
    text: text => {
      burn(text.length);
      return star(text);
    },
    textAsync: async text => {
      for (let at = 0; at < text.length; at += 16_384) {
        burn(Math.min(16_384, text.length - at));
        await new Promise(resolve => setImmediate(resolve));
      }
      return star(text);
    },
    cells: grid => grid,
    lines: lines => lines.map(star),
  };
  return { read: async fn => await fn(scope) };
};

describe('the Jev snapshot never holds the main thread', () => {
  test('a 2 MiB reason: p90 gap under 60 ms, where the synchronous text held the thread far longer', async () => {
    const size = 2 * 1024 * 1024;
    const reason = `a stuck reason ${SECRET} and its words\n`.repeat(Math.ceil(size / 40)).slice(0, size);
    const snapshot = triageSnapshotOf(
      { kind: 'sus_thinking', sessionId: 's1', status: 'thinking', detail: reason },
      { recentTurns: [] },
    );
    const before = await gapsOf(async () => await standIn().read(scope => scope.text(snapshot.summary)));
    const after = await gapsOfRepeated(async () => await redactTriageSnapshot(snapshot, maskedRedactor(standIn())));
    const beforeWorst = Math.max(...before.gaps);
    console.log(
      `warden triage summary 2 MiB: before worst gap ${beforeWorst.toFixed(1)} ms; after ${describeGaps(after.gaps, 60)}, ${after.ticks} ticks, ${after.runs} runs`,
    );
    expect(beforeWorst).toBeGreaterThan(60);
    expect(after.ticks).toBeGreaterThan(20);
    expect(holdProblems(after.gaps, 60)).toEqual([]);
  }, 60_000);
});
