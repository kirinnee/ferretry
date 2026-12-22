import { afterAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { WorkerHandle, WorkersPort } from '../../../contract/ports.ts';
import { inThreadDatabases } from '../../../testing/in-thread-db.ts';
import { WORKER_STATE_KEY } from '../../../worker.ts';
import { sharedClockMs } from '../../../worker-db/protocol.ts';

const folder = mkdtempSync(join(tmpdir(), 'in-thread-db-'));
afterAll(() => rmSync(folder, { force: true, recursive: true }));
const SERVE = resolve(import.meta.dir, '../../../worker-db/index.ts');

/** A worker module on disk, like a plugin's own, with a table only it has. */
const program = (name: string, body?: string): URL => {
  const file = join(folder, `${name}.worker.ts`);
  const def = `{ name: '${name}', path: '${name}.sqlite', store: 'sqlite', format: 1 }`;
  writeFileSync(
    file,
    body ??
      `import { serveWorkerDb } from ${JSON.stringify(SERVE)};\nconst def = ${def} as never;\nserveWorkerDb({ def, schema: ['CREATE TABLE ${name} (a INTEGER)'] });\n`,
  );
  return pathToFileURL(file);
};
const granted = (name: string) => {
  mkdirSync(join(folder, 'state'), { recursive: true });
  const file = { name, path: `${name}.sqlite`, store: 'sqlite', format: 1 };
  return { workerData: { [WORKER_STATE_KEY]: [{ file, path: join(folder, 'state', `${name}.sqlite`), label: name }] } };
};
const threads: string[] = [];
const workers = inThreadDatabases({
  start: url => {
    threads.push(String(url));
    return {} as WorkerHandle;
  },
} satisfies WorkersPort);
const heard = (handle: WorkerHandle, count: number): Promise<unknown[]> =>
  new Promise(done => {
    const messages: unknown[] = [];
    handle.onMessage(message => {
      messages.push(message);
      if (messages.length === count) done(messages);
    });
  });
const tables = {
  op: 'read',
  sql: `SELECT name FROM sqlite_master WHERE name IN ('one','two')`,
  params: [],
  shape: 'point',
};
const asked = { id: 1, at: 0, startedAt: sharedClockMs(), deadlineMs: 5_000 };

test('two databases started together each serve their own tables', async () => {
  const [one, two] = ['one', 'two'].map(name => {
    const handle = workers.start(program(name), granted(name) as never);
    const answers = heard(handle, 2);
    handle.post({ ...asked, ...tables });
    return { handle, answers };
  });
  for (const [started, name] of [
    [one, 'one'],
    [two, 'two'],
  ] as const) {
    const [ready, answer] = (await started!.answers) as [{ kind: string }, unknown];
    expect(ready).toEqual({ kind: 'ready' } as never);
    expect(JSON.stringify(answer)).toContain(`"name":"${name}"`);
    await started!.handle.terminate();
  }
  expect(threads).toEqual([]);
});

test('an ungranted file is refused in the first message, as on a thread', async () => {
  const handle = workers.start(program('three'), { workerData: {} } as never);
  expect(JSON.stringify(await heard(handle, 1))).toContain('not granted to this worker');
});

test('a terminated database says so once and answers nothing more', async () => {
  const handle = workers.start(program('four'), granted('four') as never);
  await heard(handle, 1);
  const exits: unknown[] = [];
  const late: unknown[] = [];
  handle.onExit(exit => exits.push(exit));
  handle.onMessage(message => late.push(message));
  handle.post({ ...asked, ...tables });
  await handle.terminate();
  await handle.terminate();
  for (let turn = 0; turn < 5; turn += 1) await new Promise(done => setImmediate(done));
  expect(exits).toEqual([{ code: 0 }]);
  expect(late).toEqual([]);
});

test('any other worker is left to a real thread and never loaded here', () => {
  const url = program('five', `throw new Error('loaded on the main thread');\n`);
  workers.start(url);
  expect(threads).toEqual([String(url)]);
});
