import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { LedgerSchema, ViewAnswerSchema, WorkerAccessLedger } from '../../contract/index.ts';
import { ledgerWithAllows } from '../../contract/ledger.upgrade.ts';
import { world } from '../support/world.ts';

const old = readFileSync(new URL('../fixtures/upgrade/worker-access-ledger.v1.json', import.meta.url), 'utf8');

describe('the notes of the grants', () => {
  test('a file of the format before opens through its step: every yes in it covers commands and nothing else', async () => {
    const folder = new MemoryStateFolder();
    folder.plant(WorkerAccessLedger, old);
    const read = await folder.port([WorkerAccessLedger]).read(WorkerAccessLedger);
    if (!read.ok || read.value === undefined) throw new Error('not read');
    const before = JSON.parse(old);
    expect(read.value).toEqual({
      ...before,
      format: 2,
      asks: [{ ...before.asks[0], worker: { ...before.asks[0].worker, can: ['run'] } }],
      grants: [{ ...before.grants[0], allows: ['run'], others: {} }],
    });
  });

  test('a file of another shape is refused, not guessed', () => {
    expect(() => ledgerWithAllows({ grants: [] })).toThrow();
  });

  test('what is written reads back, and a name that is not known here covers nothing', async () => {
    const made = world();
    await made.allow();
    const last = made.written.at(-1);
    expect(LedgerSchema.parse(JSON.parse(JSON.stringify(last)))).toEqual(last as never);
    // And what the page is told of it is what the page takes: the counts stay here.
    const view = await made.access.view();
    expect(view.grants).toHaveLength(1);
    expect(ViewAnswerSchema.parse(JSON.parse(JSON.stringify(view)))).toEqual(view);
    const later = JSON.parse(JSON.stringify(last));
    later.grants[0].allows = ['run', 'something-later'];
    expect(LedgerSchema.parse(later).grants[0]?.allows).toEqual(['run']);
  });
});
