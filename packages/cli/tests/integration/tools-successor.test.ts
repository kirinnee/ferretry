import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startSuccessor } from '../../src/adapters/tools/successor-process.ts';

// The child a hand-over starts, as a real process: what it writes to standard output reaches the listener line by line,
// and a line it was killed in the middle of never does (a harness would be handed broken JSON).
let scratch: string;
beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), 'fy-successor-'));
});
afterEach(async () => {
  await rm(scratch, { recursive: true, force: true });
});

test('a big answer arrives whole, the line cut by a kill never does, and writing to the ended child is harmless', async () => {
  await writeFile(
    join(scratch, 'child.ts'),
    `const big = JSON.stringify({ jsonrpc: '2.0', id: 1, result: { picture: 'x'.repeat(1_500_000) } }) + '\\n';
await new Promise<void>(done => process.stdout.write(big, () => done()));
await new Promise<void>(done => process.stdout.write('{"jsonrpc":"2.0","id":2,"res', () => done()));
await new Promise<void>(done => process.stderr.write('last words without a newline', () => done()));
process.kill(process.pid, 'SIGKILL');
`,
  );
  const launcher = join(scratch, 'fy');
  await writeFile(launcher, `#!/bin/sh\nexec ${process.execPath} ${join(scratch, 'child.ts')}\n`);
  await chmod(launcher, 0o755);

  const child = startSuccessor({ command: launcher, rest: [], environment: { PATH: process.env.PATH } });
  const heard: string[] = [];
  const notes: string[] = [];
  child.onLine(line => void heard.push(line));
  child.onNote(line => void notes.push(line));
  const code = await child.exited;

  expect(code).not.toBe(0);
  expect(heard).toHaveLength(1);
  expect(heard[0]?.length).toBeGreaterThan(1_500_000);
  expect(JSON.parse(heard[0] ?? '')).toMatchObject({ id: 1 });
  expect(notes).toEqual(['last words without a newline']);
  child.write('{"jsonrpc":"2.0","id":3,"method":"ping"}');
  child.closeInput();
  await Bun.sleep(50);
});

/** A launcher named `fy` that runs `script` with Bun, as the PATH of a pane would find it. */
async function launcherOf(script: string): Promise<string> {
  await writeFile(join(scratch, 'child.ts'), script);
  const launcher = join(scratch, 'fy');
  await writeFile(launcher, `#!/bin/sh\nexec ${process.execPath} ${join(scratch, 'child.ts')}\n`);
  await chmod(launcher, 0o755);
  return launcher;
}

const SITS = "process.stderr.write('up\\n');\nawait new Promise<never>(() => undefined);\n";

test.each([
  ['SIGTERM', 143],
  ['SIGINT', 130],
] as const)('a %s to this process ends the child with it, and this process ends with %d', async (signal, exitCode) => {
  const child = startSuccessor({
    command: await launcherOf(SITS),
    rest: [],
    environment: { PATH: process.env.PATH },
  });
  const up = new Promise<void>(resolve => child.onNote(() => resolve()));
  await up;
  const exit = spyOn(process, 'exit').mockImplementation((() => undefined) as never);
  try {
    process.emit(signal);
    expect(exit).toHaveBeenCalledWith(exitCode);
  } finally {
    exit.mockRestore();
  }
  expect(await child.exited).not.toBe(0);
});

test('a child that ignores the request to end is ended anyway, and writing to a child whose input is closed is harmless', async () => {
  const child = startSuccessor({
    command: await launcherOf(`process.on('SIGTERM', () => undefined);\n${SITS}`),
    rest: [],
    environment: { PATH: process.env.PATH },
  });
  await new Promise<void>(resolve => child.onNote(() => resolve()));
  child.closeInput();
  child.write('{"jsonrpc":"2.0","id":4,"method":"ping"}');
  const started = performance.now();
  child.kill();
  expect(await child.exited).not.toBe(0);
  expect(performance.now() - started).toBeGreaterThan(1_500);
});
