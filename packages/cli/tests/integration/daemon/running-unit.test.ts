/**
 * The running-unit reader against a real run record and a real proc directory on disk: the adapter's `run` port is
 * the only fake (no real systemctl). Every miss answers `undefined`; a hit names the unit and its KillMode.
 */
import { afterEach, describe, it } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import { createRunningUnitReader } from '../../../src/adapters/daemon/running-unit.ts';
import type { CommandOutcome } from '../../../src/lib/daemon/ports.ts';

const PID = 4242;
const HOME = '/home/x/.ferretry5';
const RUN = JSON.stringify({ format: 1, socket: '/s', host: '127.0.0.1', port: 1, pid: PID, version: '5.0.0' });
const UNIT_CGROUP = (name: string): string => `0::/user.slice/user-1000.slice/user@1000.service/app.slice/${name}\n`;
const SHOWN = (killMode = 'process', environment = 'PATH=/bin FY_HOME=/home/x/.ferretry5', mainPid = String(PID)) =>
  `MainPID=${mainPid}\nKillMode=${killMode}\nEnvironment=${environment}\n`;

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map(async dir => await rm(dir, { recursive: true, force: true })));
});

/** A temp state home: a run record, and a proc directory holding the daemon pid's cgroup file. */
async function fixture(cgroup = UNIT_CGROUP('fy5.service')): Promise<{ runPath: string; proc: string }> {
  const root = await mkdtemp(join(tmpdir(), 'fy-running-unit-'));
  dirs.push(root);
  await mkdir(join(root, 'run'));
  await mkdir(join(root, 'proc', String(PID)), { recursive: true });
  await writeFile(join(root, 'run', 'daemon.json'), RUN);
  await writeFile(join(root, 'proc', String(PID), 'cgroup'), cgroup);
  return { runPath: join(root, 'run', 'daemon.json'), proc: join(root, 'proc') };
}

const answering =
  (outcome: CommandOutcome, asked: string[][] = []) =>
  async (argv: readonly string[]): Promise<CommandOutcome> => {
    asked.push([...argv]);
    return outcome;
  };
const shown = (stdout: string): CommandOutcome => ({ code: 0, stdout, stderr: '' });

describe('createRunningUnitReader (real run record and proc files)', () => {
  it('should name the unit and ask systemctl --user for MainPID, KillMode and Environment, option-proof', async () => {
    const { runPath, proc } = await fixture();
    const asked: string[][] = [];
    const found = await createRunningUnitReader({
      home: HOME,
      runPath,
      procDirectory: proc,
      platform: 'linux',
      run: answering(shown(SHOWN('process')), asked),
    })();
    should(found).deepEqual({ unit: 'fy5.service', killMode: 'process', pid: PID });
    should(asked).deepEqual([
      ['systemctl', '--user', 'show', '-p', 'MainPID', '-p', 'KillMode', '-p', 'Environment', '--', 'fy5.service'],
    ]);
  });

  it('should report KillMode other, and unknown when systemd printed none', async () => {
    const { runPath, proc } = await fixture();
    const read = async (stdout: string) =>
      await createRunningUnitReader({
        home: HOME,
        runPath,
        procDirectory: proc,
        platform: 'linux',
        run: answering(shown(stdout)),
      })();
    should(await read(SHOWN('control-group'))).deepEqual({ unit: 'fy5.service', killMode: 'other', pid: PID });
    should(await read(`MainPID=${String(PID)}\nKillMode=\n`)).deepEqual({
      unit: 'fy5.service',
      killMode: 'unknown',
      pid: PID,
    });
    should(await read(`MainPID=${String(PID)}\n`)).deepEqual({ unit: 'fy5.service', killMode: 'unknown', pid: PID });
  });

  it('should answer nothing off Linux, without asking systemctl', async () => {
    const { runPath, proc } = await fixture();
    const asked: string[][] = [];
    should(
      await createRunningUnitReader({
        home: HOME,
        runPath,
        procDirectory: proc,
        platform: 'darwin',
        run: answering(shown(SHOWN()), asked),
      })(),
    ).equal(undefined);
    should(asked).deepEqual([]);
  });

  it('should answer nothing when systemctl show fails, or its MainPID is another process', async () => {
    const { runPath, proc } = await fixture();
    const read = async (outcome: CommandOutcome) =>
      await createRunningUnitReader({
        home: HOME,
        runPath,
        procDirectory: proc,
        platform: 'linux',
        run: answering(outcome),
      })();
    should(await read({ code: 1, stdout: SHOWN(), stderr: 'no bus' })).equal(undefined);
    should(await read(shown(SHOWN('process', 'PATH=/bin', '999')))).equal(undefined);
  });

  it('should answer nothing when the unit pins another FY_HOME, and names it for this home or none', async () => {
    const { runPath, proc } = await fixture();
    const read = async (environment: string) =>
      await createRunningUnitReader({
        home: HOME,
        runPath,
        procDirectory: proc,
        platform: 'linux',
        run: answering(shown(SHOWN('process', environment))),
      })();
    should(await read('FY_HOME=/home/x/.ferretry')).equal(undefined);
    should(await read('A=1 "FY_HOME=/home/x/.ferretry"')).equal(undefined);
    should(await read('A=1 "FY_HOME=/home/x/.ferretry5/"')).deepEqual({
      unit: 'fy5.service',
      killMode: 'process',
      pid: PID,
    });
    should(await read('PATH=/bin')).deepEqual({ unit: 'fy5.service', killMode: 'process', pid: PID });
  });

  it('should answer nothing for a missing run record, a missing cgroup file, or an unsafe or foreign unit name', async () => {
    const { runPath, proc } = await fixture();
    const reader = (path: string, procDirectory: string) =>
      createRunningUnitReader({
        home: HOME,
        runPath: path,
        procDirectory,
        platform: 'linux',
        run: answering(shown(SHOWN())),
      });
    should(await reader(`${runPath}.missing`, proc)()).equal(undefined);
    should(await reader(runPath, join(proc, 'elsewhere'))()).equal(undefined);
    for (const cgroup of [
      UNIT_CGROUP('--host=x.service'),
      UNIT_CGROUP('app-x.scope'),
      '0::/system.slice/fyd.service\n',
      '',
    ]) {
      const other = await fixture(cgroup);
      should(await reader(other.runPath, other.proc)()).equal(undefined);
    }
  });

  it('should never throw: a run port that rejects answers nothing, and the host defaults work', async () => {
    const { runPath, proc } = await fixture();
    const broken = async (): Promise<never> => {
      throw new Error('boom');
    };
    should(
      await createRunningUnitReader({ home: HOME, runPath, procDirectory: proc, platform: 'linux', run: broken })(),
    ).equal(undefined);
    // Default platform and /proc are the host's own: any answer is fine, it must not throw.
    await createRunningUnitReader({ home: HOME, runPath: `${runPath}.missing`, run: broken })();
  });
});
