import { expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openLocalWorkerDb } from '../../../worker-db/local.ts';

// A named pipe can be opened for writing and reading without blocking, and it is no plain file: the one case of
// `tests/unit/worker-db-local.test.ts` that needs a process (`mkfifo`) to set up.
test('something that is not a plain file at the path is refused', () => {
  const dir = mkdtempSync(join(tmpdir(), 'local-db-'));
  const made = Bun.spawnSync(['mkfifo', join(dir, 'pipe.sqlite')]);
  expect(made.exitCode).toBe(0);
  const opened = openLocalWorkerDb({
    file: join(dir, 'pipe.sqlite'),
    schema: ['CREATE TABLE t (a INTEGER)'],
    clock: { nowMs: () => 1_000 },
  });
  expect(opened.ok).toBe(false);
  expect(!opened.ok && opened.error.kind === 'failed' ? opened.error.message : '').toContain('not a plain file');
});
