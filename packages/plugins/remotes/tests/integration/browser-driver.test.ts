import { spawn } from 'node:child_process';
import { describe, expect, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { serveBrowserChannels } from '../../agent/drivers/browser/driver.ts';
import { machine } from '../support/session-machine.ts';

const FAKE = fileURLToPath(new URL('../support/fake-browser-host.mjs', import.meta.url));
const LAUNCH = '{"v":1,"identity":"work"}';
const until = async (done: () => boolean, pump: () => Promise<void>): Promise<void> => {
  for (let round = 0; round < 80 && !done(); round += 1) {
    await pump();
    await new Promise(resolve => setTimeout(resolve, 10));
  }
};

/**
 * THE WORKER'S BROWSER DRIVER OVER A REAL WORKER LINK: a real kernel session, the real link, registry and channel hub on the
 * daemon's side, the real driver on the worker's, and a real child process standing where `fyd-browser-worker --host` will be.
 */
describe('a browser channel through the real driver', () => {
  test('opens the program, carries a request line and its record, and ends when the program does', async () => {
    const m = await machine();
    const far = await m.dial();
    const started: number[] = [];
    serveBrowserChannels(
      {
        command: () => [process.execPath, FAKE],
        spawn: command => {
          const [program = '', ...args] = command;
          const run = spawn(program, args, { stdio: ['pipe', 'pipe', 'inherit'] });
          started.push(run.pid ?? 0);
          run.stdout.setEncoding('utf8');
          return {
            output: run.stdout as unknown as AsyncIterable<string>,
            write: text => void run.stdin.write(text),
            exited: new Promise(resolve => run.once('close', code => resolve(code))),
            kill: signal => void run.kill(signal),
          };
        },
        after: (delayMs, run) => {
          const handle = setTimeout(run, delayMs);
          return () => clearTimeout(handle);
        },
        say: () => undefined,
      },
      far.pipe,
    );

    const opening = m.hub.open('mac-mini', 'browser', LAUNCH);
    await until(() => false, far.pump).catch(() => undefined);
    const answer = await opening;
    if (!answer.ok) throw new Error(answer.sentence);
    expect(started).toHaveLength(1);

    const heard: string[] = [];
    void (async () => {
      for await (const chunk of answer.process.output) heard.push(new TextDecoder().decode(chunk));
    })();
    await until(() => heard.join('').includes('ready'), far.pump);
    answer.process.write('{"id":1,"method":"location"}\n');
    await until(() => heard.join('').includes('"id":1'), far.pump);
    expect(heard.join('')).toContain('{"type":"ready"}\n');
    expect(heard.join('')).toContain('"result":{"method":"location","identity":"work"}');

    answer.process.write('{"id":2,"method":"close"}\n');
    let end: { code: number | null } | undefined;
    void answer.process.ended.then(value => (end = value));
    await until(() => end !== undefined, far.pump);
    expect(end?.code).toBe(0);
    m.layer.close();
  });

  test('the link dropping stops the program the daemon asked for', async () => {
    const m = await machine();
    const far = await m.dial();
    const signals: string[] = [];
    let exit!: (code: number | null) => void;
    serveBrowserChannels(
      {
        command: () => ['x'],
        spawn: () => ({
          output: (async function* () {})(),
          write: () => undefined,
          exited: new Promise<number | null>(resolve => (exit = resolve)),
          kill: signal => {
            signals.push(signal);
            exit(null);
          },
        }),
        after: () => () => undefined,
        say: () => undefined,
      },
      far.pipe,
    );
    const opening = m.hub.open('mac-mini', 'browser', LAUNCH);
    await until(() => false, far.pump).catch(() => undefined);
    await opening;
    m.mode.revoke(far.worker.deviceId);
    // One pump is not the end of the drop: on a busy box the close code and the kill arrive a few pumps later. Wait (bounded) for both, then the SAME strict expectations.
    await until(() => far.client.end !== undefined && signals.length > 0, far.pump);
    expect(far.client.end?.code).toBe(4403);
    expect(signals).toEqual(['SIGTERM']);
    m.layer.close();
  });
});
