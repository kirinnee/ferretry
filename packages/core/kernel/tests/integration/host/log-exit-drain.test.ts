import { expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** The real process half of the exit drain: which ways a process ends reach its `exit` event (the drain itself is `tests/unit/host/log-exit-drain.test.ts`). */
const MODULE = join(import.meta.dir, '../../../host/log-writer.ts');

/** Runs `body` in a real child process that has a file log writer and the exit drain, and returns what the file holds. */
async function runChild(body: string): Promise<{ readonly file: string; readonly code: number | null }> {
  const dir = await mkdtemp(join(tmpdir(), 'fy-exit-drain-'));
  try {
    const script = join(dir, 'child.ts');
    const logPath = join(dir, 'fyd.log');
    await writeFile(
      script,
      `import { fileLogWriter, drainOnExit } from ${JSON.stringify(MODULE)};
const writer = fileLogWriter(${JSON.stringify(logPath)});
drainOnExit(writer, ${JSON.stringify(logPath)});
writer.append('buffered line\\n');
${body}
`,
    );
    const child = Bun.spawn([process.execPath, script], { stdout: 'ignore', stderr: 'ignore' });
    const code = await child.exited;
    const file = await readFile(logPath, 'utf8').catch(() => '');
    return { file, code };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('an uncaught exception leaves the buffered line in the file', async () => {
  const { file, code } = await runChild(`throw new Error('boom');`);
  expect(code).not.toBe(0);
  expect(file).toBe('buffered line\n');
});

test('an unhandled rejection leaves the buffered line in the file', async () => {
  const { file, code } = await runChild(
    `void Promise.reject(new Error('boom')); await new Promise(r => setTimeout(r, 1000));`,
  );
  expect(code).not.toBe(0);
  expect(file).toBe('buffered line\n');
});

test('process.exit(1) leaves the buffered line in the file', async () => {
  const { file, code } = await runChild(`process.exit(1);`);
  expect(code).toBe(1);
  expect(file).toBe('buffered line\n');
});

test('a refused boot (exitCode 78, loop ends by itself) leaves the buffered line in the file', async () => {
  const { file, code } = await runChild(`process.exitCode = 78;`);
  expect(code).toBe(78);
  expect(file).toBe('buffered line\n');
});

test('a clean flush before exit(0) writes the line once, not twice', async () => {
  const { file } = await runChild(`await writer.flush(); process.exit(0);`);
  expect(file).toBe('buffered line\n');
});
