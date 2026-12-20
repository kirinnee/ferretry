import { afterAll, describe, expect, test } from 'bun:test';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { McpWrapperEvent } from '../../contract/index.ts';
import { childWrapperSpawner } from '../../tail/adapters/wrapper-child.ts';

const SECRET = 'invented-secret-value-42';
const folders: string[] = [];
afterAll(async () => {
  for (const folder of folders) await rm(folder, { recursive: true, force: true });
});

async function program(body: string): Promise<{ program: string; folder: string }> {
  const folder = await mkdtemp(join(tmpdir(), 'ferretry-tail-wrapper-'));
  folders.push(folder);
  const file = join(folder, 'fake-wrapper');
  await writeFile(file, `#!/bin/sh\n${body}\n`);
  await chmod(file, 0o755);
  return { program: file, folder };
}

const until = async (check: () => Promise<boolean> | boolean, what: string): Promise<void> => {
  for (let at = 0; at < 100; at += 1) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error(`timed out waiting for ${what}`);
};

const READY = `echo '{"type":"ready","port":77}'`;
const alive = async (pid: number): Promise<boolean> => await Bun.file(`/proc/${String(pid)}/stat`).exists();

describe('the wrapper as a child of the Tail host', () => {
  test('reads its events by line, feeds its stdin, and gives it only a short environment', async () => {
    const { program: fake, folder } = await program(
      `echo $$ > "$TMPDIR/pid"\nenv > "$TMPDIR/env"\n${READY}\necho 'not json'\necho '{"type":"nope"}'\nexec cat > "$TMPDIR/stdin"`,
    );
    const events: McpWrapperEvent[] = [];
    const child = childWrapperSpawner(fake, { TMPDIR: folder, PATH: process.env.PATH, FY_SECRET: SECRET }).start(
      event => events.push(event),
    );
    await until(() => events.length > 0, 'the ready event');
    expect(events).toEqual([{ type: 'ready', port: 77 }]);
    expect(child.write(`${JSON.stringify({ type: 'token', token: SECRET })}\n`)).toBe(true);
    child.kill();
    expect(await child.exited).toBeNull();
    const environment = await readFile(join(folder, 'env'), 'utf8');
    expect(environment).toContain('TMPDIR=');
    expect(environment).not.toContain('FY_SECRET');
    expect(environment).not.toContain(SECRET);
  });

  test('a wrapper that ends by itself says its exit code', async () => {
    const { program: fake, folder } = await program('exit 7');
    const child = childWrapperSpawner(fake, { TMPDIR: folder }).start(() => undefined);
    expect(await child.exited).toBe(7);
  });

  test('a program that is not there is a wrapper that exited, never a throw', async () => {
    const child = childWrapperSpawner('/nonexistent/fyd', {}).start(() => undefined);
    expect(await child.exited).toBeNull();
    expect(() => child.write('{}\n')).not.toThrow();
  });

  test('a pipe that is full says so, and the wait ends when the wrapper is gone', async () => {
    const { program: fake, folder } = await program('exec sleep 60');
    const child = childWrapperSpawner(fake, { TMPDIR: folder }).start(() => undefined);
    expect(child.write('x'.repeat(2_000_000))).toBe(false);
    const drained = child.drained();
    child.kill();
    await drained;
    expect(await child.exited).toBeNull();
  });

  test('a wrapper started by a host that is killed hard leaves with it: no orphan', async () => {
    const { program: fake, folder } = await program(`echo $$ > "$TMPDIR/pid"\n${READY}\nexec cat > "$TMPDIR/stdin"`);
    // A stand-in for the Tail host: starts one wrapper through the real spawner, says `ready` once the wrapper does, and waits to be killed.
    const adapter = join(import.meta.dir, '../../tail/adapters/wrapper-child.ts');
    const script = `const { childWrapperSpawner } = await import(${JSON.stringify(adapter)});
      childWrapperSpawner(${JSON.stringify(fake)}, { TMPDIR: ${JSON.stringify(folder)}, PATH: process.env.PATH }).start(() => process.stdout.write('ready\\n'));
      await new Promise(() => undefined);`;
    const host = Bun.spawn([process.execPath, '-e', script], {
      stdout: 'pipe',
      stderr: 'inherit',
    });
    const reader = host.stdout.getReader();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toContain('ready');
    const pid = Number((await readFile(join(folder, 'pid'), 'utf8')).trim());
    expect(await alive(pid)).toBe(true);
    host.kill('SIGKILL');
    await host.exited;
    await until(async () => !(await alive(pid)), 'the wrapper to leave with its host');
  });
});
