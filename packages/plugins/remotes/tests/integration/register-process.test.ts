import { afterEach, describe, expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadIdentity } from '../../agent/key-file.ts';
import { workerLink } from '../support/register-worker.ts';
import { servedRelay } from '../support/served-relay.ts';
import { workerMachine } from '../support/worker-machine.ts';

/**
 * THE REAL `fyw register`, AS A PROCESS, and WHEN IT ENDS. A person waits for the prompt after the answer, so an answer with the program
 * still held open by a limit of its own (45 s for reaching the daemon) looks stuck.
 */

const MAIN = fileURLToPath(new URL('../../agent/main.ts', import.meta.url));
const PRELOAD = fileURLToPath(new URL('../support/relay-preload.ts', import.meta.url));
/** Far above what ending takes on a full computer, far below the limit that held the program. */
const PROMPT_BACK_MS = 15_000;

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

/** Runs `fyw register` and tells what it said and whether it ended by itself once it had answered. */
async function registering(machine: Awaited<ReturnType<typeof workerMachine>>, code: string) {
  const relay = servedRelay(machine);
  cleanups.push(relay.stop);
  const root = mkdtempSync(join(tmpdir(), 'fyw-reg-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const keys = join(root, 'worker');
  const child = spawn(process.execPath, ['--preload', PRELOAD, MAIN, 'register', workerLink(machine, code)], {
    env: {
      PATH: process.env.PATH,
      HOME: root,
      FYW_HOME: keys,
      FYW_NAME: 'build box',
      FYW_TEST_RELAY_PORT: String(relay.port),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  cleanups.push(() => void (child.exitCode === null && child.signalCode === null && child.kill('SIGKILL')));
  let said = '';
  const ended = new Promise<number | null>(done => child.once('close', code => done(code)));
  const answered = new Promise<void>(done => {
    for (const stream of [child.stdout, child.stderr])
      stream.on('data', chunk => {
        said += String(chunk);
        if (said.includes('\n')) done();
      });
  });
  await Promise.race([answered, ended]);
  let late: ReturnType<typeof setTimeout> | undefined;
  const held = new Promise<'still running'>(done => {
    late = setTimeout(() => done('still running'), PROMPT_BACK_MS);
  });
  const end = await Promise.race([ended, held]);
  clearTimeout(late);
  return { said, end, identity: loadIdentity(keys) };
}

describe('fyw register gives the prompt back', () => {
  test('registered: the key is kept, and the program ends right after saying so', async () => {
    const machine = await workerMachine();
    const ran = await registering(machine, machine.service.mint('full', undefined, 'worker').code);
    expect(ran.said).toStartWith('Registered with workstation.');
    expect(ran.identity?.daemonId).toBe(machine.daemonId);
    expect(ran.end).toBe(0);
  }, 60_000);

  test('refused: a wrong code is one sentence, and the program ends right after it too', async () => {
    const machine = await workerMachine();
    machine.service.mint('full', undefined, 'worker');
    const ran = await registering(machine, '2222-2222');
    expect(ran.said).toStartWith('That code is wrong, expired or already used.');
    expect(ran.identity).toBeUndefined();
    expect(ran.end).toBe(1);
  }, 60_000);
});
