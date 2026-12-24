/**
 * Many logs with unread text at once (a machine that comes back after a while) are read piece by piece with a turn of the loop
 * between two pieces. Without that the pieces of all logs were translated in ONE turn, the beat of the process did not go out,
 * and the daemon ended a healthy Tail host; three times in ten minutes and every chat stood still for five minutes.
 */
import { expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import type { FerretTailImplementation, TranslatorOutput } from '../../../contract/index.ts';
import { loopTurns } from '../../../tail/adapters/loop-turns.ts';
import { createTailProcess } from '../../../tail/lib/process.ts';
import { READ_CHUNK_BYTES } from '../../../tail/lib/taps.ts';
import { literalMasker } from '../daemon/tail/masking.ts';
import { sqliteDouble } from '../daemon/tail-log/support.ts';
import { line, memoryFiles } from './support.ts';

const FERRETS = 30;
const PIECES = 3;

/** A process of 30 ferrets, and how many pieces it translated in the turn of the loop in which it translated the most. */
async function reading(turn: (() => Promise<void>) | undefined) {
  const files = memoryFiles();
  let inThisTurn = 0;
  let most = 0;
  const bytesOf = new Map<string, number>();
  const half: FerretTailImplementation = {
    half: 'tail',
    plugin: 'fake',
    translator: {
      harness: 'fake',
      translate: ({ input }): TranslatorOutput => {
        const read = input.source === 'transcript' ? input : { file: '', bytes: new Uint8Array() };
        inThisTurn += 1;
        most = Math.max(most, inThisTurn);
        bytesOf.set(read.file, (bytesOf.get(read.file) ?? 0) + read.bytes.length);
        return { records: [], registers: [], proofs: [], gaps: [], cursor: 'c', consumed: read.bytes.length };
      },
    },
  };
  const process = createTailProcess({
    db: sqliteDouble(),
    clock: fixedClock(),
    boot: 'b1',
    files,
    halves: [half],
    masker: literalMasker(),
    turn,
    emit: () => undefined,
    send: { deliver: () => true, settled: () => undefined, proof: () => undefined },
  });
  const names = Array.from({ length: FERRETS }, (_, at) => `ferret-${at}`);
  const fileOf = (name: string): string => `/h/${name}.jsonl`;
  for (const name of names)
    await process.handlers['tails.attach']?.({ ferretId: name, harness: 'fake', file: fileOf(name) });
  const text = line('x'.repeat(READ_CHUNK_BYTES - line('').length)).repeat(PIECES);
  most = 0;
  for (const name of names) files.append(fileOf(name), text);
  const wanted = FERRETS * text.length;
  const readBytes = (): number => [...bytesOf.values()].reduce((sum, bytes) => sum + bytes, 0);
  for (let turns = 0; turns < 2_000 && readBytes() < wanted; turns += 1) {
    await new Promise<void>(resolve => void setImmediate(resolve));
    inThisTurn = 0;
  }
  const read = readBytes();
  await process.stop();
  return { most, read, wanted };
}

test('thirty logs with unread text: the loop gets a turn between two pieces, and every byte is read', async () => {
  const { most, read, wanted } = await reading(loopTurns());

  expect(read).toBe(wanted);
  expect(most).toBeLessThanOrEqual(2);
});

test('without a turn-taker the pieces of all logs come in one turn: what this is for', async () => {
  expect((await reading(undefined)).most).toBeGreaterThanOrEqual(FERRETS);
});
