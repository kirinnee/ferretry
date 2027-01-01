import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { COMMAND_LOG_MAX_BYTES, type CommandLine, WorkerCommandsLog, WorkerPagesLog } from '../../contract/index.ts';
import { sameLine } from '../../contract/command-lines.upgrade.ts';
import { CommandLog } from '../../daemon/lib/log.ts';
import { LAB, OFFICE, WILLOW } from '../support/world.ts';

/** A file for each computer, as long as its lines are on the disk. */
function disk() {
  const files: Record<string, CommandLine[]> = {};
  const size = (lines: readonly CommandLine[]) =>
    lines.reduce((bytes, line) => bytes + Buffer.byteLength(JSON.stringify(line)) + 1, 0);
  const log = new CommandLog({
    append: async (_file: unknown, line: CommandLine, name: string) => {
      const before = files[name] ?? [];
      files[name] = [...before, line];
      return { offset: size(before), length: size([line]) };
    },
    async *lines(file: unknown, name: string) {
      yield* file === WorkerCommandsLog ? (files[name] ?? []) : [];
    },
    write: async (_file: unknown, lines: CommandLine[], name: string) => {
      files[name] = lines;
    },
  } as never);
  return { log, files, bytes: (name: string) => size(files[name] ?? []) };
}
const runOf = (at: number): string => `run${String(at).padStart(13, '0')}`;
/** One command whose words alone take an eighth of the file. */
const long = (at: number): CommandLine => ({
  format: 2,
  line: 'sent',
  run: runOf(at),
  at,
  ferret: WILLOW,
  ferretName: 'willow',
  grant: WILLOW,
  command: ['echo', 'x'.repeat(COMMAND_LOG_MAX_BYTES / 8)],
});

describe('the file of the commands on one computer', () => {
  test('a file of the format before is read whole, and a live terminal is written beside its lines', async () => {
    const folder = new MemoryStateFolder();
    folder.plant(
      WorkerCommandsLog,
      readFileSync(new URL('../fixtures/upgrade/worker-commands.v1.jsonl', import.meta.url), 'utf8'),
      OFFICE,
    );
    const log = new CommandLog(folder.port([WorkerCommandsLog, WorkerPagesLog]));
    await log.add(OFFICE, {
      format: 2,
      line: 'opened',
      run: runOf(2),
      at: 1_797_670_900_000,
      ferret: WILLOW,
      ferretName: 'willow',
      grant: WILLOW,
      terminal: 'build',
    });
    const { rows } = await log.rows(OFFICE, 50);
    expect(rows).toMatchObject([
      { run: runOf(2), command: [], terminal: 'build' },
      { run: runOf(1), command: ['df', '-h'], dir: '/srv', end: { kind: 'ended', code: 0 } },
    ]);
    expect(() => sameLine({ line: 'sung' })).toThrow();
  });

  test('web pages stand in a file of their own, and a person reads both as one list, the newest first', async () => {
    const folder = new MemoryStateFolder();
    const log = new CommandLog(folder.port([WorkerCommandsLog, WorkerPagesLog]));
    const who = { ferret: WILLOW, ferretName: 'willow', grant: WILLOW };
    await log.add(OFFICE, { format: 2, line: 'sent', run: runOf(1), at: 10, ...who, command: ['df'] });
    await log.addPage(OFFICE, { format: 1, line: 'page', run: runOf(2), at: 20, ...who, page: 'wiki.office.example' });
    await log.add(OFFICE, { format: 2, line: 'opened', run: runOf(3), at: 30, ...who, terminal: 'build' });
    const end = { kind: 'ended', code: 0, dropped: 0 } as const;
    await log.addPage(OFFICE, { format: 1, line: 'over', run: runOf(2), at: 40, end });
    const { rows } = await log.rows(OFFICE, 50);
    expect(rows.map(({ run }) => run)).toEqual([3, 2, 1].map(runOf));
    expect(rows[1]).toEqual({
      run: runOf(2),
      at: 20,
      ferret: WILLOW,
      ferretName: 'willow',
      command: [],
      page: 'wiki.office.example',
      end,
    });
    expect((await log.rows(OFFICE, 1, runOf(3))).rows).toEqual([rows[1] as never]);
  });

  test('past its bound the older half goes, and the newest stay whole with their ends', async () => {
    const { log, files, bytes } = disk();
    await log.add(LAB, long(0));
    for (let at = 1; at <= 7; at += 1) await log.add(OFFICE, long(at));
    expect(files[OFFICE]).toHaveLength(7);
    await log.add(OFFICE, long(8));
    // Each is a little more than an eighth, so three fit into the half that stays.
    const left = await log.rows(OFFICE, 50);
    expect(left.rows.map(({ run }) => run)).toEqual([8, 7, 6].map(runOf));
    expect(left.more).toBe(false);
    expect(bytes(OFFICE)).toBeLessThanOrEqual(COMMAND_LOG_MAX_BYTES / 2);
    const end = { kind: 'ended', code: 0, dropped: 0 } as const;
    await log.add(OFFICE, { format: 2, line: 'over', run: runOf(8), at: 9, end });
    expect((await log.rows(OFFICE, 1)).rows[0]).toMatchObject({ run: runOf(8), end });
    // Another computer's file is its own.
    expect(files[LAB]).toHaveLength(1);
  });
});
