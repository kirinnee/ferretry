import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { state as kernelState } from '@ferretry/kernel/host';
import { instantFromEpochMs } from '@ferretry/std';
import { AttemptsFile } from '../../../contract/attempts.state.ts';
import { AttemptStateStore } from '../../../daemon/adapters/attempt-store.ts';
import { moveAttempt, newEntry, startAttempt, type SendEntry } from '../../../daemon/lib/attempts/rules.ts';
import { wordKey } from '../../../daemon/lib/attempts/words.ts';

test('ten thousand equal and fenced attempts retain their original claims through real disk compaction and M7 writes', async () => {
  const home = await mkdtemp(join(tmpdir(), 'fy-attempt-growth-'));
  const fs = kernelState.createNodeHostFs();
  const state = kernelState.createStatePort({ home, pluginId: 'mailbox', files: [AttemptsFile], fs });
  let compactions = 0;
  let markerBytes = 0;
  const store = await AttemptStateStore.open(
    {
      lines: state.lines.bind(state),
      append: async (...args) => {
        const line = args[1];
        if (typeof line === 'object' && line !== null && 'entries' in line && 'sourceGapThrough' in line)
          markerBytes = Buffer.byteLength(JSON.stringify(line));
        return await state.append(...args);
      },
      write: async (...args) => {
        compactions += 1;
        await state.write(...args);
      },
    },
    'invented-ferret',
  );
  const size = async () => (await state.version(AttemptsFile, 'invented-ferret'))?.size ?? 0;
  const started = performance.now();
  let longest = 0;
  let tick = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    longest = Math.max(longest, now - tick);
    tick = now;
  }, 1);
  const original = 'Invented equal words.';
  try {
    for (let index = 0; index < 10000; index += 1) {
      const text = index % 2 === 0 ? original : `Invented fenced words ${index % 40}.`;
      const sendId = `invented-${index}`;
      const at = instantFromEpochMs(index + 1);
      const first = startAttempt(newEntry(sendId, text, ['typed']), at);
      if (!first.ok) throw new Error(first.error);
      let entry: SendEntry = { ...first.value, words: wordKey(text) };
      await store.put(entry);
      const hand = moveAttempt(entry, 1, 'handed', at, {
        handedOrder: index * 2 + 1,
        processIdentity: 'invented-old',
        handedAt: at,
      });
      if (!hand.ok) throw new Error(hand.error);
      entry =
        index % 2 === 0
          ? hand.value
          : {
              ...hand.value,
              attempts: hand.value.attempts.map(attempt => ({
                ...attempt,
                idleFences: [{ processIdentity: 'invented-new', at }],
              })),
            };
      await store.put(entry);
      expect(
        await store.claimExecution({ ferretId: 'invented-ferret' as never, sendId, n: 1, channel: 'typed', text }),
      ).toBe(true);
      const ack = moveAttempt(entry, 1, 'acked', at, { ackedOrder: index * 2 + 2 });
      if (!ack.ok) throw new Error(ack.error);
      await store.put(ack.value);
      const uncertain = moveAttempt(ack.value, 1, 'unconfirmed', at, { reason: 'Invented missing receipt.' });
      if (!uncertain.ok) throw new Error(uncertain.error);
      await store.put(uncertain.value);
    }
    const before = await size();
    await store.putGroup([], undefined, undefined, undefined, 20001);
    const reopened = await AttemptStateStore.open(state, 'invented-ferret');
    const snapshot = await reopened.snapshot();
    expect(snapshot.entries).toHaveLength(10000);
    expect(snapshot.sourceGapThrough).toBe(20001);
    expect((await reopened.get('invented-0'))?.text).toBe(original);
    expect((await reopened.get('invented-9999'))?.attempts[0]?.execution).toEqual({ started: true });
    expect((await reopened.get('invented-9999'))?.attempts[0]?.idleFences).toHaveLength(1);
    expect(compactions).toBeGreaterThan(0);
    expect(markerBytes).toBeGreaterThan(0);
    expect(markerBytes).toBeLessThan(100);
    console.log(
      JSON.stringify({
        kind: 'attempt-growth',
        sends: 10000,
        equal: 5000,
        fenced: 5000,
        startedWrites: 10000,
        beforeBytes: before,
        reopenedBytes: await size(),
        compactions,
        markerBytes,
        elapsedMs: Math.round(performance.now() - started),
        longestLoopGapMs: Number(longest.toFixed(2)),
      }),
    );
  } finally {
    clearInterval(timer);
    await rm(home, { recursive: true, force: true });
  }
}, 300000);
