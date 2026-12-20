import { describe, expect, test } from 'bun:test';
import type { Instant } from '@ferretry/std';
import { FerretRecordSchema, FerretSummarySchema, hasLocalFolder } from '../../../contract/index.ts';
import { FerretFiles } from '../../../contract/state/ferret.state.ts';

const record = {
  format: 1,
  id: 'f-1',
  name: 'fern',
  role: 'lead',
  harness: 'claude-code',
  runner: 'tmux',
  folder: '/work',
  state: 'idle',
  createdAt: '2026-11-06T09:00:00.000Z',
  stateAt: '2026-11-06T09:00:00.000Z',
};

describe('the machine a ferret lives on', () => {
  test('a record written before the field existed reads unchanged, as a ferret on this machine', () => {
    const parsed = FerretRecordSchema.parse(record);
    expect(parsed.machine).toBeUndefined();
    expect('machine' in parsed).toBe(false);
  });

  test('is a host id and nothing else: the shape the host key is registered under, never a name or an address', () => {
    expect(FerretRecordSchema.parse({ ...record, machine: 'host-1.lab_2' }).machine).toBe('host-1.lab_2');
    for (const machine of ['', 'a/b', 'tails@h1', 'my laptop', 'h'.repeat(65), 'host:7457', 'ünï'])
      expect(FerretRecordSchema.safeParse({ ...record, machine }).success).toBe(false);
  });

  test('a summary carries it, and the unreachable chip only as a derived field', () => {
    const { format: _format, ...summary } = record;
    expect(FerretSummarySchema.parse({ ...summary, machine: 'h1' }).machine).toBe('h1');
    expect(
      FerretSummarySchema.parse({
        ...summary,
        machine: 'h1',
        link: { show: 'unreachable', since: '2026-11-06T09:00:00.000Z', held: 3 },
      }).link,
    ).toEqual({ show: 'unreachable', since: '2026-11-06T09:00:00.000Z' as Instant, held: 3 });
    expect(FerretSummarySchema.safeParse({ ...summary, link: { show: 'unreachable', held: 3 } }).success).toBe(false);
    expect(FerretRecordSchema.safeParse({ ...record, link: { show: 'none' } }).success).toBe(false);
  });
});

describe('a ferret on a linked machine has a folder name there and no folder here', () => {
  const { folder: _folder, ...here } = record;
  const linked = { ...here, machine: 'h1', machineFolder: 'work', machineLedger: 'L1' };

  test('the file holds exactly one of the two, never both and never neither', () => {
    const file = FerretFiles.schema;
    if (file === undefined) throw new Error('the ferret file has no schema');
    expect(file.safeParse(record).success).toBe(true);
    expect(file.safeParse(linked).success).toBe(true);
    for (const wrong of [
      here,
      { ...linked, folder: '/work' },
      { ...record, machine: 'h1' },
      { ...record, machineFolder: 'work' },
      { ...here, machine: 'h1' },
    ])
      expect(file.safeParse(wrong).success).toBe(false);
  });

  test('a reader of folders asks first', () => {
    expect(hasLocalFolder({ folder: '/work' })).toBe(true);
    expect(hasLocalFolder({})).toBe(false);
  });
});
