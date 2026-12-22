/**
 * What the chat gets when the log says records are missing: a GAP ROW in its place, whatever the words the tail gave it, for
 * every way the ACP record file can lose records. Real Tail host, real ACP half, the conversation's own projection of rows.
 */
import { describe, expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import type { TailRecord } from '@ferretry/core-ferrets/contract';
import { createTailProcess } from '../../../../core/ferrets/tail/lib/process.ts';
import { literalMasker } from '../../../../core/ferrets/tests/unit/daemon/tail/masking.ts';
import { sqliteDouble } from '../../../../core/ferrets/tests/unit/daemon/tail-log/support.ts';
import { memoryFiles } from '../../../../core/ferrets/tests/unit/tail/support.ts';
import { rowOf } from '../../../conversation/daemon/lib/tail/rows.ts';
import type { AcpRecord } from '../../contract/index.ts';
import { acpTailImplementation, ferretryAcpTailImplementation } from '../../tail/index.ts';

const AT = '2026-05-01T10:00:00.000Z';
const OLD = '/h/state/acp/transcripts/F1.0000000000000001.jsonl';
const NEW = '/h/state/acp/transcripts/F1.0000000000000002.jsonl';

const lines = (...records: readonly AcpRecord[]): string =>
  records.map(record => `${JSON.stringify({ format: 1, ...record })}\n`).join('');
const said = (text: string): AcpRecord => ({ v: 1, at: AT, kind: 'user', text });

function world() {
  const files = memoryFiles();
  const clock = fixedClock();
  const host = createTailProcess({
    db: sqliteDouble(),
    clock,
    boot: 'boot-1',
    files,
    halves: [acpTailImplementation, ferretryAcpTailImplementation],
    masker: literalMasker(),
    emit: () => undefined,
    send: { deliver: () => true, settled: () => undefined, proof: () => undefined },
  });
  host.start();
  const attach = async (file: string, unsettled = false): Promise<void> => {
    // The host's own timers run on a driven clock: it is moved on while the attach waits.
    const ticking = setInterval(() => void clock.advance(200), 2);
    try {
      await host.handlers['tails.attach']?.({
        ferretId: 'F1',
        harness: 'kiro',
        file,
        format: 'acp-v1',
        ...(unsettled ? { unsettled: true } : {}),
      });
      for (let turn = 0; turn < 20; turn += 1) await new Promise(resolve => setTimeout(resolve, 2));
    } finally {
      clearInterval(ticking);
    }
  };
  /** The rows the chat is given, and the raw records under them. */
  const read = async () => {
    const page = await host.handlers['tails.read']?.({ ferretId: 'F1', epoch: 1, after: 0 });
    const records = page?.ok === true ? (page.value as unknown as { records: TailRecord[] }).records : [];
    return { records, rows: records.map(record => rowOf(record)) };
  };
  return { files, attach, read };
}

const shape = (rows: readonly { readonly [key: string]: unknown }[]) =>
  rows.map(row => (row.kind === 'gap' ? `gap:${String(row.reason)}` : String(row.text)));

describe('a gap in the ACP record file is a gap row in the chat', () => {
  test('a complete line that is no record: the rows around it, and the gap in its place', async () => {
    const w = world();
    w.files.append(OLD, lines(said('one')));
    await w.attach(OLD);
    w.files.append(OLD, `garbage\n${lines(said('two'))}`);
    await w.attach(OLD);
    const { rows } = await w.read();
    expect(shape(rows)).toEqual(['one', 'gap:source-rotated', 'two']);
  });

  test('a file that was read and is gone when the ferret moves to the next: a gap row, then the next file', async () => {
    const w = world();
    w.files.append(OLD, lines(said('one')));
    await w.attach(OLD);
    w.files.remove(OLD);
    w.files.append(NEW, lines(said('two')));
    await w.attach(NEW);
    const { rows, records } = await w.read();
    expect(shape(rows)).toEqual(['one', 'gap:source-rotated', 'two']);
    // The tail's own words for it are a sentence: the row is a gap by its kind and its id, not by those words.
    expect(records[1]?.text).toBe('the end of the earlier transcript could not be read');
  });

  test('a switch whose old file was not said to be written to its end: a gap row says what may be missing', async () => {
    const w = world();
    w.files.append(OLD, lines(said('one')));
    await w.attach(OLD);
    w.files.append(NEW, lines(said('two')));
    await w.attach(NEW, true);
    expect(shape((await w.read()).rows)).toEqual(['one', 'gap:source-rotated', 'two']);
  });
});
