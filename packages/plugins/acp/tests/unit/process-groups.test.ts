import { describe, expect, test } from 'bun:test';
import type { FerretId, StatePort } from '@ferretry/kernel/contract';
import { ChildLedger, type ProcessGroups } from '../../daemon/adapters/children.ts';
import { parseProcStat, parsePs } from '../../daemon/adapters/process-groups.ts';

/**
 * The two parsers and the ledger over a stub process table. The host's groups over REAL processes are the integration file
 * of this name (a unit test starts none).
 */

/** `/proc/<pid>/stat` after the command: state ppid pgrp session tty tpgid flags minflt cminflt majflt cmajflt utime stime cutime cstime priority nice threads itrealvalue starttime. */
const STAT = (command: string, group: number, ticks: number): string =>
  `4242 (${command}) S 1 ${group} ${group} 0 -1 4194560 100 0 0 0 1 2 0 0 20 0 1 0 ${ticks} 1000 200 18446744073709551615`;

describe('reading a process start mark', () => {
  test('/proc stat: the group and start ticks, with a command that holds spaces and parentheses', () => {
    expect(parseProcStat(STAT('node', 4242, 987654))).toEqual({ group: 4242, ticks: '987654' });
    expect(parseProcStat(STAT('a (b) c', 7, 55))).toEqual({ group: 7, ticks: '55' });
    expect(parseProcStat('garbage')).toBeUndefined();
  });

  test('ps: the group and the start text', () => {
    expect(parsePs('  4242 Fri Dec  2 03:22:41 2026\n')).toEqual({ group: 4242, started: 'Fri Dec  2 03:22:41 2026' });
    expect(parsePs('')).toBeUndefined();
  });
});

/** The ledger over a stub process table and a one-file state. */
const memory = (): StatePort => {
  const documents = new Map<string, unknown>();
  return {
    async read(_file: unknown, name?: string) {
      return { ok: true, value: documents.get(name ?? '') };
    },
    async write(_file: unknown, value: unknown, name?: string) {
      documents.set(name ?? '', value);
    },
    async remove(_file: unknown, name?: string) {
      documents.delete(name ?? '');
    },
    async list() {
      return [...documents.keys()];
    },
  } as unknown as StatePort;
};
const FERRET = 'f-ledger' as FerretId;

describe('the child ledger', () => {
  const table = (marks: Record<number, string>, killed: number[] = []): ProcessGroups => ({
    startOf: async pid => marks[pid],
    killGroup: async pid => {
      killed.push(pid);
      return true;
    },
  });

  test('ends a recorded child whose start mark still matches, and drops the record', async () => {
    const state = memory();
    const killed: number[] = [];
    await new ChildLedger(state, table({ 500: 'linux:9' })).record(FERRET, 500);
    expect(await new ChildLedger(state, table({ 500: 'linux:9' }, killed)).reap()).toEqual([FERRET]);
    expect(killed).toEqual([500]);
    expect(await state.list({} as never)).toEqual([]);
  });

  test('signals nothing for a process that is another one now, or gone, and still drops the record', async () => {
    for (const marks of [{ 500: 'linux:10' }, {}] as Record<number, string>[]) {
      const state = memory();
      await new ChildLedger(state, table({ 500: 'linux:9' })).record(FERRET, 500);
      const killed: number[] = [];
      expect(await new ChildLedger(state, table(marks, killed)).reap()).toEqual([]);
      expect(killed).toEqual([]);
      expect(await state.list({} as never)).toEqual([]);
    }
  });

  test("writes nothing for a child it cannot tell later, and retire spares a newer child's record", async () => {
    const state = memory();
    await new ChildLedger(state, table({})).record(FERRET, 500);
    expect(await state.list({} as never)).toEqual([]);
    const ledger = new ChildLedger(state, table({ 500: 'a', 501: 'b' }));
    await ledger.record(FERRET, 501);
    await ledger.retire(FERRET, 500);
    expect(await state.list({} as never)).toEqual([FERRET]);
    await ledger.retire(FERRET, 501);
    expect(await state.list({} as never)).toEqual([]);
  });
});
