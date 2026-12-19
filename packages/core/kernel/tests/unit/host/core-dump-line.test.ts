import { expect, test } from 'bun:test';
import { coreDumpsClosed, type CoreDumpState } from '../../../host/adapters/core-dumps.ts';
import { coreDumpCheckLine, coreDumpLine, coreDumpSummary } from '../../../host/core-dump-line.ts';
import { hostProgramLines } from '../../../host/doctor-programs.ts';

const closed: CoreDumpState = { platform: 'linux', soft: 0, hard: 0 };
const open: CoreDumpState = { platform: 'linux', soft: 'unlimited', hard: 'unlimited' };

test('closed means limit 0 soft and hard, on every platform', () => {
  expect(coreDumpsClosed(closed)).toBe(true);
  expect(coreDumpsClosed(open)).toBe(false);
  expect(coreDumpsClosed({ ...closed, hard: 1000 })).toBe(false); // a raisable soft limit is not closed
  expect(coreDumpsClosed({ ...closed, soft: 'unlimited' })).toBe(false);
  expect(coreDumpsClosed({ platform: 'darwin', soft: 0, hard: 0 })).toBe(true);
  expect(coreDumpsClosed({ platform: 'freebsd', soft: undefined, hard: undefined })).toBe(false); // unproven is not closed
});

test('the summary says what was found, and nothing about a dumpable flag', () => {
  expect(coreDumpSummary(closed)).toBe('core limit 0 bytes (hard 0 bytes)');
  expect(coreDumpSummary(open)).toBe('core limit unlimited (hard unlimited)');
  expect(coreDumpSummary({ platform: 'darwin', soft: 0, hard: 0 })).toBe('core limit 0 bytes (hard 0 bytes)');
});

test('the doctor row is ok when closed and a warning that names the loss when not', () => {
  expect(coreDumpLine(closed)).toMatchObject({ plugin: 'kernel', name: 'core dumps', state: 'ok' });
  const warning = coreDumpLine(open);
  expect(warning.state).toBe('warn');
  expect(warning.detail).toContain('NOT closed');
  expect(warning.detail).toContain('secrets');
});

test('the --check line is a failure (a ! in the label’s column) only when something is open', () => {
  const column = (line: string): string => line.slice(13);
  expect(coreDumpCheckLine(closed).startsWith('core dumps   ')).toBe(true);
  expect(column(coreDumpCheckLine(closed)).startsWith('!')).toBe(false);
  expect(column(coreDumpCheckLine(open)).startsWith('!')).toBe(true);
});

test('the host program rows end with the core-dump row, read from the host the facts name', async () => {
  const which = async (name: string): Promise<string | undefined> => `/usr/bin/${name}`;
  const shut = await hostProgramLines({ which, platform: 'linux', binary: 'fy', coreDumps: () => closed });
  expect(shut.at(-1)).toMatchObject({ name: 'core dumps', state: 'ok' });
  expect(shut.filter(line => line.name === 'core dumps')).toHaveLength(1);
  const exposed = await hostProgramLines({ which, platform: 'linux', binary: 'fy', coreDumps: () => open });
  expect(exposed.at(-1)).toMatchObject({ name: 'core dumps', state: 'warn' });
});
