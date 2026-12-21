/**
 * The core half of the served-model chain a live daemon uses: a harness's tail record (what its parser emits, proved in
 * each plugin's own tail test) through `HarnessTranscript` and the observer's fold. Hand-built `TranscriptEvent`s hid
 * that the tail dropped the model, so the chip kept showing the requested model on a real ferret.
 */
import { describe, expect, test } from 'bun:test';
import type { FerretId } from '@ferretry/kernel/contract';
import type { HarnessTailRecord } from '../../../../../contract/index.ts';
import { FAKE_HARNESS_FACTS, FakeHarness } from '../../../../../contract/testing/index.ts';
import { HarnessTranscript } from '../../../../../daemon/adapters/session/live/harness-transcript.ts';
import { projectObservedModel } from '../../../../../daemon/lib/session/observer/observed-runtime.ts';

const FERRET = 'wren-1' as FerretId;
const AT = '2026-11-08T10:00:01.000Z' as HarnessTailRecord['at'];

async function observedFrom(format: 'claude' | 'codex', records: readonly HarnessTailRecord[]) {
  const harness = new FakeHarness('claude-code' as never, undefined, {
    ...FAKE_HARNESS_FACTS,
    transcriptFormat: format,
  });
  harness.transcripts.set(FERRET, { stamp: { file: '/t/a.jsonl', size: 5, mtimeMs: 7 }, records });
  const read = await new HarnessTranscript(
    () => harness,
    () => 'claude-code',
  ).tail.tail(FERRET, 50);
  if (read.kind !== 'read') throw new Error(`tail was ${read.kind}`);
  return projectObservedModel(read.events);
}

describe('the served model on a live daemon (core half)', () => {
  test('a usage record carrying the served model reaches the fold', async () => {
    const observed = await observedFrom('claude', [
      { kind: 'usage', at: AT, inputTokens: 10, outputTokens: 4, model: 'MiniMax-M3' },
    ]);

    expect(observed).toEqual({ model: 'MiniMax-M3', at: AT, modelAt: AT });
  });

  test('a Claude <synthetic> usage record is no evidence', async () => {
    expect(await observedFrom('claude', [{ kind: 'usage', at: AT, inputTokens: 1, model: '<synthetic>' }])).toEqual({});
  });

  test('a settings record reaches the fold with its effort and tier', async () => {
    const observed = await observedFrom('codex', [
      { kind: 'settings', at: AT, model: 'gpt-6.1-sol', reasoningEffort: 'high', serviceTier: 'priority' },
    ]);

    expect(observed).toEqual({ model: 'gpt-6.1-sol', reasoningEffort: 'high', fast: true, at: AT, modelAt: AT });
  });
});
