import { expect, test } from 'bun:test';
import { coreDumpsClosed, type CoreDumpState } from '../../../host/adapters/core-dumps.ts';
import { coreDumpCheckLine, coreDumpLine, coreDumpSummary } from '../../../host/core-dump-line.ts';
import { hostProgramLines } from '../../../host/doctor-programs.ts';

const closed: CoreDumpState = { platform: 'linux', soft: 0, hard: 0, dumpable: false };
const open: CoreDumpState = { platform: 'linux', soft: 'unlimited', hard: 'unlimited', dumpable: true };

test('closed means limit 0 soft and hard, and on Linux not dumpable; a plugin child needs only the limit', () => {
  expect(coreDumpsClosed(closed)).toBe(true);
  expect(coreDumpsClosed(open)).toBe(false);
  expect(coreDumpsClosed({ ...closed, hard: 1000 })).toBe(false); // a raisable soft limit is not closed
  expect(coreDumpsClosed({ ...closed, dumpable: true })).toBe(false);
  expect(coreDumpsClosed({ ...closed, dumpable: undefined })).toBe(false); // unproven is not closed
  expect(coreDumpsClosed({ ...closed, dumpable: true }, 'limit')).toBe(true);
  expect(coreDumpsClosed({ platform: 'darwin', soft: 0, hard: 0, dumpable: undefined })).toBe(true); // macOS has no flag
  expect(coreDumpsClosed({ platform: 'freebsd', soft: undefined, hard: undefined, dumpable: undefined })).toBe(false);
});

test('the summary says what was found, and the dumpable flag only on Linux', () => {
  expect(coreDumpSummary(closed)).toBe('core limit 0 bytes (hard 0 bytes), not dumpable');
  expect(coreDumpSummary(open)).toBe('core limit unlimited (hard unlimited), still dumpable');
  expect(coreDumpSummary({ platform: 'darwin', soft: 0, hard: 0, dumpable: undefined })).toBe(
    'core limit 0 bytes (hard 0 bytes)',
  );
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
