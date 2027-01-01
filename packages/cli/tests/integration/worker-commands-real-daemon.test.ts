import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { ownerPasskey } from '../../../plugins/remotes/tests/support/owner-passkey.ts';
import { runs } from '../../../plugins/remotes/tests/support/real-command-worker.ts';
import { FY_COMMAND, type RealDaemon } from './support/real-daemon.ts';
import { HELPER, LEAD, STRANGER, WORKER, workerComputer, type WorkerComputer } from './support/worker-computer.ts';

/** COMMANDS ON A WORKER COMPUTER, WHOLE (`support/worker-computer.ts`), with the real `fy` as the ferret types it. */
setDefaultTimeout(120_000);

let it: WorkerComputer;
let daemon: RealDaemon;
let root = '';
const until: WorkerComputer['until'] = async (...args) => await it.until(...args);
const person: WorkerComputer['person'] = async (...args) => await it.person(...args);
const view: WorkerComputer['view'] = async () => await it.view();
const sayYes: WorkerComputer['sayYes'] = async (...args) => await it.sayYes(...args);
const ask: WorkerComputer['ask'] = async ferret => await it.ask(ferret);
const pidIn: WorkerComputer['pidIn'] = async name => await it.pidIn(name);
const inHome = (name: string) => it.inHome(name);
const remote = async (ferret: string, ...command: string[]) =>
  await daemon.fy(ferret, ['remote', 'run', 'office-box', '--', ...command]);

beforeAll(async () => {
  it = await workerComputer();
  ({ daemon, root } = it);
});
afterAll(async () => await it?.dispose());

describe('a ferret, a person and a worker computer', () => {
  test('before the yes nothing runs; the ferret is told how to ask', async () => {
    const [mine, refused] = await Promise.all([daemon.fy(LEAD, ['remote', 'mine']), remote(LEAD, 'touch', 'never')]);
    expect([mine.code, mine.out]).toEqual([0, expect.stringContaining('you: not asked')]);
    expect(mine.out).toContain(`office-box  (${WORKER})\n  calls itself: build-07\n`);
    expect(refused.code).toBe(125);
    expect(refused.err).toContain('Nothing ran on office-box');
    expect(refused.err).toContain('fy remote ask office-box');
    expect(existsSync(inHome('never'))).toBe(false);
  });

  test('one question waits; a passkey the worker does not know, and the machine’s own token, allow nothing', async () => {
    const asked = await ask();
    expect([asked.code, asked.out]).toEqual([0, expect.stringContaining('You are told when they have answered')]);
    await ask();
    const { asks } = await view();
    expect(asks).toHaveLength(1);
    expect(asks[0]).toMatchObject({ ferret: LEAD, connected: true, minutes: 240, why: 'Read why it is slow.' });
    expect(await sayYes(await ownerPasskey())).toMatchObject({ kind: 'refused' });
    const press = 'hostpress0000000';
    const proof = { clientDataJSON: 'AA', authenticatorData: 'AA', signature: 'AA' };
    const host = await daemon.call('POST', `/v1/worker-access/asks/${asks[0]?.ask}/answer`, {
      say: 'yes',
      press,
      minutes: 240,
      proof,
    });
    expect(host.text).not.toContain('allowed');
    expect((await remote(LEAD, 'touch', 'never')).code).toBe(125);
    expect(existsSync(inHome('never'))).toBe(false);
  });

  test('after the yes the ferret and its helper run commands there, and nobody else', async () => {
    expect(await sayYes()).toMatchObject({ kind: 'allowed' });
    const ran = await remote(LEAD, 'sh', '-c', 'echo one; echo two >&2; exit 3');
    expect(ran.code).toBe(3);
    expect(ran.out).toContain('office-box printed this');
    expect(ran.out).toContain('\n> one\n');
    expect(ran.err).toContain("> two\n[fy] office-box: exit 3, the command's own.");
    const [helper, stranger] = await Promise.all([remote(HELPER, 'true'), remote(STRANGER, 'true')]);
    expect([helper.code, stranger.code]).toEqual([0, 125]);
    const json = await daemon.fy(LEAD, ['remote', 'run', 'office-box', '--json', '--', 'printf', '\\377\\000']);
    expect(json.json).toMatchObject({ stdout: { b64: '/wA=' }, code: 0, codeIs: 'the command' });
    // What a ferret may not read: the list of every command, which a person reads.
    const list = await person('GET', `/v1/worker-access/workers/${WORKER}/commands`);
    expect(list.rows.map((row: { ferret: string }) => row.ferret)).toEqual([LEAD, HELPER, LEAD]);
    const closed = await daemon.run(LEAD, [...FY_COMMAND, 'daemon', 'audit', '--json'], root);
    expect(`${closed.out}${closed.err}`).not.toContain('echo one');
  });

  test('a command with a place for a stored secret is not sent', async () => {
    const refused = await remote(LEAD, 'echo', '${secret:DB_PASSWORD}');
    expect(refused.code).toBe(125);
    expect(refused.err).toContain('secret');
  });

  /** `fy remote run` as a process of its own, so it can be ended. */
  const long = (name: string) =>
    Bun.spawn([...FY_COMMAND, 'remote', 'run', 'office-box', '--', 'sh', '-c', `echo $$ > ${name}; exec sleep 300`], {
      env: {
        PATH: process.env.PATH ?? '',
        HOME: root,
        FY_HOME: daemon.home,
        FY_SESSION_ID: LEAD,
        FY_SESSION_TOKEN: daemon.tokenOf(LEAD),
      },
      stdin: 'ignore',
      stdout: 'ignore',
      stderr: 'pipe',
    });

  test('fy told to stop ends the command there at once', async () => {
    const told = long('told');
    const pid = await pidIn('told');
    told.kill('SIGINT');
    await until('it is gone', () => !runs(pid), 10_000);
    await told.exited;
  });

  test('the person ends it: what runs ends, and the next command is refused', async () => {
    const running = long('last');
    const pid = await pidIn('last');
    await person('DELETE', `/v1/worker-access/grants/${WORKER}/${LEAD}`);
    await until('it is gone', () => !runs(pid), 10_000);
    expect(await running.exited).not.toBe(0);
    expect(await new Response(running.stderr).text()).toContain('The owner ended it.');
    expect((await remote(LEAD, 'true')).code).toBe(125);
  });

  test('a No is told, and the person is not asked again at once', async () => {
    await ask(STRANGER);
    const [open] = (await view()).asks;
    expect(await person('POST', `/v1/worker-access/asks/${open?.ask}/answer`, { say: 'no' })).toEqual({ kind: 'no' });
    const again = await ask(STRANGER);
    expect([again.code, again.err]).toEqual([1, expect.stringContaining('said no')]);
    expect((await view()).asks).toEqual([]);
  });
});
