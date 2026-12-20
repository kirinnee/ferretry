import { describe, expect, test } from 'bun:test';
import { state as hostState } from '@ferretry/kernel/host';
import { FerretCauseFiles } from '../../../../contract/index.ts';
import { causeFactOf, type CauseRecord } from '../../../../contract/causes.ts';
import { ferretId, T0 } from '../../../../contract/testing/index.ts';
import { stateCauseStore } from '../../../../daemon/adapters/causes/state-cause-store.ts';
import { createCauseLedger } from '../../../../daemon/lib/ferrets/causes.ts';

const id = ferretId('fern');
const home = '/fixture-causes';
const path = `${home}/state/ferrets/fern/causes.jsonl`;
const started: CauseRecord = {
  at: T0,
  act: 'start',
  actor: { kind: 'owner' },
  reason: 'private words',
  bootId: 'boot-1',
};
const line = (record = started) => `${JSON.stringify({ format: 1, ...record })}\n`;

function fixture(text?: string, failRead = false) {
  const disk = hostState.createMemoryHostFs();
  if (text !== undefined) disk.seed(path, text);
  const fs = {
    ...disk,
    readTail: async (...args: Parameters<typeof disk.readTail>) => {
      if (failRead) throw new Error('injected I/O failure');
      return await disk.readTail(...args);
    },
  };
  const port = hostState.createStatePort({ home, pluginId: 'ferrets', files: [FerretCauseFiles], fs });
  const store = stateCauseStore(port);
  const ledger = createCauseLedger({ store, now: () => T0, boot: { read: async () => 'boot-2' } });
  return { port, ledger, disk };
}

describe('cause inspection through the real kernel state port', () => {
  test('should distinguish absence from a clean empty file', async () => {
    expect(await fixture().ledger.inspect(id)).toEqual({ kind: 'absent' });
    expect(await fixture('').ledger.inspect(id)).toEqual({ kind: 'read', causes: [] });
  });

  test('should return structured facts in write order and omit private reasons', async () => {
    const stopped: CauseRecord = { ...started, act: 'stop', actor: { kind: 'ferret', id } };
    const result = await fixture(line() + line(stopped)).ledger.inspect(id);
    expect(result).toEqual({ kind: 'read', causes: [causeFactOf(started), causeFactOf(stopped)] });
    expect(JSON.stringify(result)).not.toContain('private words');
  });

  for (const malformed of ['not json\n', '{"format":1}\n', '{"format":99}\n', '{"format":1,"act":'])
    test(`should report damage on the first read, never a clean empty answer: ${malformed}`, async () => {
      expect(await fixture(malformed).ledger.inspect(id)).toEqual({ kind: 'damaged', causes: [], unreadable: 1 });
    });

  test('should keep good facts but count a malformed stop and a torn final stop', async () => {
    const f = fixture(`${line()}not json\n{"format":1,"act":"stop"`);
    expect(await f.ledger.inspect(id)).toEqual({ kind: 'damaged', causes: [causeFactOf(started)], unreadable: 2 });
    expect(await f.ledger.inspect(id)).toEqual({ kind: 'damaged', causes: [causeFactOf(started)], unreadable: 2 });
  });

  test('should report an I/O fault as unavailable even when the cause file exists', async () => {
    expect(await fixture(line(), true).ledger.inspect(id)).toEqual({ kind: 'unavailable' });
  });

  test('should inspect the actual bytes after an earlier default-policy verification rejected them', async () => {
    const f = fixture('bad\n');
    await expect(f.port.tail(FerretCauseFiles, { maxBytes: 1024, name: id })).rejects.toThrow('not valid JSON');
    expect(await f.ledger.inspect(id)).toEqual({ kind: 'damaged', causes: [], unreadable: 1 });
  });

  test('should refuse an oversized log instead of losing an earlier stop outside a tail window', async () => {
    const f = fixture(`${line({ ...started, act: 'stop' })}${' '.repeat(1024 * 1024)}${line()}`);
    const before = f.disk.snapshot().get(path);
    expect(await f.ledger.inspect(id)).toEqual({ kind: 'unavailable' });
    expect(f.disk.snapshot().get(path)).toBe(before);
    // Only a look: a long log never marks the cause files damaged, which would take Ferrets out of serving
    expect(f.port.damaged()).toEqual([]);
  });
});
