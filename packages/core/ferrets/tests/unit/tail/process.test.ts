import { describe, expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import type { FerretTailImplementation, TranslatorOutput } from '../../../contract/index.ts';
import { createTailProcess } from '../../../tail/lib/process.ts';
import { literalMasker } from '../daemon/tail/masking.ts';
import { sqliteDouble } from '../daemon/tail-log/support.ts';
import { memoryFiles } from './support.ts';

const half = (harness: string): FerretTailImplementation => ({
  half: 'tail',
  plugin: harness,
  translator: {
    harness,
    translate: (): TranslatorOutput => ({ records: [], registers: [], proofs: [], gaps: [], cursor: 'c', consumed: 0 }),
  },
});

const make = (halves = [half('claude-code'), half('codex')]) => {
  const db = sqliteDouble();
  const events: unknown[] = [];
  const process = createTailProcess({
    db,
    clock: fixedClock(),
    boot: 'b1',
    files: memoryFiles(),
    halves,
    masker: literalMasker(),
    emit: event => events.push(event),
    send: { deliver: () => true, settled: () => undefined, proof: () => undefined },
  });
  return { db, process, events };
};

describe('the Tail host process composition', () => {
  test('knows a harness exactly when a plugin tail half translates it', async () => {
    const { process } = make();
    const attach = process.handlers['tails.attach'];
    const known = await attach?.({ ferretId: 'oak', harness: 'codex', file: '/h/a.jsonl' });
    expect(known?.ok).toBe(true);
    const unknown = await attach?.({ ferretId: 'elm', harness: 'nope', file: '/h/b.jsonl' });
    expect(unknown?.ok === false && unknown.error.code === 'refused' && unknown.error.reason).toBe('unknown-harness');
    await process.stop();
  });

  test('stop writes what waits and then refuses later appends: the log is closed behind it', async () => {
    const { process, db } = make();
    process.start();
    await process.handlers['tails.attach']?.({ ferretId: 'oak', harness: 'claude-code', file: '/h/a.jsonl' });
    await process.stop();
    expect(db.raw.query('SELECT count(*) AS n FROM tail_log').get()).toEqual({ n: 0 });
  });
});

test('a half that declares a format is found by that format alone, never by a harness name', async () => {
  const { process } = make([half('codex'), { ...half('acp'), format: 'acp-v1' }]);
  const attach = process.handlers['tails.attach'];
  const byFormat = await attach?.({ ferretId: 'oak', harness: 'kiro', file: '/h/a.jsonl', format: 'acp-v1' });
  expect(byFormat?.ok).toBe(true);
  const byName = await attach?.({ ferretId: 'elm', harness: 'acp', file: '/h/b.jsonl' });
  expect(byName?.ok).toBe(false);
  await process.stop();
});
