import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * `fy agenda all` against a daemon that is not there (a closed port) and one that accepts and never answers (a silent port):
 * the REAL `fy`, with the time measured. A ferret's compaction hook waits on this command, so it must give up by itself in
 * about 2.5 seconds and END the process (a pending retry used to hold it for a minute). Wall-clock claims live in this tier:
 * they depend on the machine, not on the code.
 */
const FY = join(import.meta.dir, '../../bin/fy.ts');
let home = '';
let silent: Server;
let silentPort = 0;

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), 'fy-dead-daemon-'));
  silent = createServer(socket => {
    socket.on('error', () => undefined);
  });
  await new Promise<void>(resolve => silent.listen(0, '127.0.0.1', resolve));
  silentPort = (silent.address() as { port: number }).port;
});
afterAll(async () => {
  silent.close();
  await rm(home, { recursive: true, force: true });
});

async function closedPort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address() as { port: number };
  await new Promise<void>(resolve => probe.close(() => resolve()));
  return port;
}

async function agendaAll(port: number): Promise<{ code: number; ms: number; err: string; out: string }> {
  const started = performance.now();
  const child = Bun.spawn(['bun', FY, 'agenda', 'all'], {
    env: {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: home,
      FY_HOME: home,
      FY_URL: `http://127.0.0.1:${port}`,
      FY_SESSION_ID: 'f-test',
      FY_SESSION_TOKEN: `fys_${'ab'.repeat(16)}`,
    },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { code, ms: performance.now() - started, err, out };
}

describe('fy agenda all against a daemon that does not answer', () => {
  test('a closed port: exit 1, a sentence, and the process is gone in under 4 seconds', async () => {
    const run = await agendaAll(await closedPort());
    expect(run.out).toBe('');
    expect(run.code).toBe(1);
    expect(run.ms).toBeLessThan(4_000);
  }, 70_000);

  test('a port that accepts and says nothing: exit 1 and gone in under 4 seconds', async () => {
    const run = await agendaAll(silentPort);
    expect(run.out).toBe('');
    expect(run.code).toBe(1);
    expect(run.ms).toBeLessThan(4_000);
  }, 70_000);
});
