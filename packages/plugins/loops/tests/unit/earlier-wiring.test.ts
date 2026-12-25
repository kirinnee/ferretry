import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inThreadDatabases } from '@ferretry/kernel/testing';
import { installSchema } from '@ferretry/kernel/worker-db';
import { LOOPS_STORE } from '../../contract/index.ts';
import { LOOPS_EARLIER } from '../../daemon/lib/schema.ts';

test('the real loops worker opens a file the old build made', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'fy-loops-'));
  const path = join(folder, 'loops.sqlite');
  const d = new Database(path);
  installSchema(
    {
      query: (s: string, p: readonly unknown[] = []) => d.query(s).all(...(p as never[])) as never,
      run: (s, p = []) => ({ changes: d.run(s, p as never[]).changes }),
      transaction: fn => d.transaction(fn)(),
      close: () => d.close(),
    },
    LOOPS_EARLIER[0]?.list ?? [],
    'f',
  );
  d.run(`PRAGMA user_version = ${LOOPS_STORE.format}`);
  d.close();
  const worker = inThreadDatabases({
    start: () => {
      throw new Error('no threads');
    },
  } as never).start(new URL('../../daemon/worker/loops-db.worker.ts', import.meta.url), {
    workerData: { ferretryState: [{ file: LOOPS_STORE, path, label: 'loops.sqlite' }] },
  } as never);
  const ready = await new Promise(resolve => worker.onMessage(resolve));
  await worker.terminate();
  rmSync(folder, { recursive: true, force: true });
  expect(ready).toEqual({ kind: 'ready', tail: true });
});
