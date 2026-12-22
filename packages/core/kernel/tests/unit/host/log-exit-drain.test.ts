import { expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { drainOnExit, fileLogWriter } from '../../../host/log-writer.ts';

/**
 * What the exit drain does when its process emits `exit`, on a process that is only an emitter. Which ways a real process
 * ends (an uncaught throw, an unhandled rejection, `process.exit`, an `exitCode` set) reach that event is
 * `tests/integration/host/log-exit-drain.test.ts`.
 */
async function withLog<T>(body: (path: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'fy-exit-drain-'));
  try {
    return await body(join(dir, 'fyd.log'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** The one listener the drain asks of its process, on an emitter. */
const emitter = (): EventEmitter & Pick<NodeJS.Process, 'on'> =>
  new EventEmitter() as EventEmitter & Pick<NodeJS.Process, 'on'>;

const read = async (path: string): Promise<string> => await readFile(path, 'utf8').catch(() => '');

test('the exit event leaves the buffered line in the file', async () => {
  await withLog(async path => {
    const proc = emitter();
    const writer = fileLogWriter(path);
    drainOnExit(writer, path, proc);
    writer.append('buffered line\n');
    proc.emit('exit', 1);
    expect(await read(path)).toBe('buffered line\n');
  });
});

test('a clean flush before the exit writes the line once, not twice', async () => {
  await withLog(async path => {
    const proc = emitter();
    const writer = fileLogWriter(path);
    drainOnExit(writer, path, proc);
    writer.append('buffered line\n');
    await writer.flush();
    proc.emit('exit', 0);
    expect(await read(path)).toBe('buffered line\n');
  });
});

test('a log that cannot be written at exit is dropped without throwing', async () => {
  const proc = emitter();
  const writer = fileLogWriter('/nonexistent-dir/fyd.log');
  drainOnExit(writer, '/nonexistent-dir/fyd.log', proc);
  writer.append('buffered line\n');
  expect(() => proc.emit('exit', 1)).not.toThrow();
});
