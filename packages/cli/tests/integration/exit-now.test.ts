import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ConsoleIo } from '../../src/adapters/terminal/console-io.ts';
import { exitNow } from '../../src/adapters/terminal/exit-now.ts';

// The exit path itself, in a real process: a line of 1.5 MB written to standard output straight before `exitNow` (the test
// child does not wait for the write, as the successor does not when it leaves) must arrive whole, and the code must be kept.
const EXIT_NOW = resolve(import.meta.dir, '../../src/adapters/terminal/exit-now.ts');
const CONSOLE_IO = resolve(import.meta.dir, '../../src/adapters/terminal/console-io.ts');
let scratch: string;
beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), 'fy-exit-now-'));
});
afterEach(async () => {
  await rm(scratch, { recursive: true, force: true });
});

test('a big answer written just before the process ends is delivered whole, and the exit code is kept', async () => {
  await writeFile(
    join(scratch, 'child.ts'),
    `import { ConsoleIo } from ${JSON.stringify(CONSOLE_IO)};
import { exitNow } from ${JSON.stringify(EXIT_NOW)};
const io = new ConsoleIo();
io.out(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { picture: 'x'.repeat(1_500_000) } }) + '\\n');
io.err('handed back\\n');
await exitNow(76);
`,
  );
  const child = Bun.spawn([process.execPath, join(scratch, 'child.ts')], { stdout: 'pipe', stderr: 'pipe' });
  // The reader is slow to start, as a harness busy elsewhere is: the pipe is full and the child has to wait for it.
  await Bun.sleep(300);
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);

  expect(code).toBe(76);
  expect(err).toBe('handed back\n');
  expect(out.endsWith('\n')).toBe(true);
  expect(JSON.parse(out)).toMatchObject({ id: 1 });
  expect(out.length).toBeGreaterThan(1_500_000);
});

// The same path in this process, with the exit itself replaced: it waits for the write the port made, and for no longer than the limit.
test('exits only once the write the port made has finished, and gives up on a reader that never reads', async () => {
  const done: (() => void)[] = [];
  const out = spyOn(process.stdout, 'write').mockImplementation(((_text: string, callback: () => void) => {
    done.push(callback);
    return true;
  }) as never);
  const exit = spyOn(process, 'exit').mockImplementation((() => undefined) as never);
  try {
    new ConsoleIo().out('a big answer');
    const leaving = exitNow(76);
    await Bun.sleep(50);
    expect(exit).not.toHaveBeenCalled();
    done[0]?.();
    await leaving;
    expect(exit).toHaveBeenCalledWith(76);

    exit.mockClear();
    new ConsoleIo().out('an answer nobody reads');
    const started = performance.now();
    await exitNow(75);
    expect(exit).toHaveBeenCalledWith(75);
    expect(performance.now() - started).toBeGreaterThan(1_500);
  } finally {
    out.mockRestore();
    exit.mockRestore();
    for (const callback of done) callback();
  }
});
