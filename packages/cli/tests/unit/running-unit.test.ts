/** Finding the user unit the running daemon lives in: parsed from a faked `/proc/<pid>/cgroup`, a faked run record and a faked `systemctl show`. */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'bun:test';
import should from 'should';
import { createRunningUnitReader } from '../../src/adapters/daemon/running-unit.ts';
import { findRunningUnit, type RunningUnitReads, unitOfCgroup } from '../../src/lib/daemon/running-unit.ts';

const RUN = JSON.stringify({ format: 1, socket: '/s', host: '127.0.0.1', port: 7457, pid: 4242, version: '5.0.0' });
const CGROUP = (path: string): string => `0::${path}\n`;
const IN_UNIT = CGROUP('/user.slice/user-1000.slice/user@1000.service/app.slice/fy5.service');

const HOME = '/home/x/.ferretry5';
/** What `systemctl --user show -p MainPID -p KillMode -p Environment -- <unit>` prints. */
const SHOWN = (killMode = 'process', environment = 'PATH=/bin FY_HOME=/home/x/.ferretry5', mainPid = '4242'): string =>
  `MainPID=${mainPid}\nKillMode=${killMode}\nEnvironment=${environment}\n`;

const reads = (overrides: Partial<RunningUnitReads> = {}): RunningUnitReads => ({
  runRecord: async () => RUN,
  cgroup: async pid => (pid === 4242 ? IN_UNIT : undefined),
  show: async () => SHOWN(),
  ...overrides,
});

describe('unitOfCgroup', () => {
  it('names the service a user manager holds the process in', () => {
    should(unitOfCgroup(IN_UNIT)).equal('fy5.service');
    should(unitOfCgroup(`1:name=systemd:/x\n${IN_UNIT}`)).equal('fy5.service');
  });

  it('names nothing for a scope, a system unit, the manager itself, or no unified entry', () => {
    should(unitOfCgroup(CGROUP('/user.slice/user-1000.slice/user@1000.service/app.slice/app-x.scope'))).equal(
      undefined,
    );
    should(unitOfCgroup(CGROUP('/system.slice/fyd.service'))).equal(undefined);
    should(unitOfCgroup(CGROUP('/user.slice/user-1000.slice/user@1000.service/user@1000.service'))).equal(undefined);
    should(unitOfCgroup('1:name=systemd:/x\n')).equal(undefined);
    should(unitOfCgroup('')).equal(undefined);
  });

  it('names nothing for a unit name that is not plain: a leading dash, odd characters, no .service', () => {
    const under = (name: string): string => CGROUP(`/user.slice/user-1000.slice/user@1000.service/app.slice/${name}`);
    should(unitOfCgroup(under('--host=x.service'))).equal(undefined);
    should(unitOfCgroup(under('-x.service'))).equal(undefined);
    should(unitOfCgroup(under('a b.service'))).equal(undefined);
    should(unitOfCgroup(under('a;b.service'))).equal(undefined);
    should(unitOfCgroup(under('fy5'))).equal(undefined);
    should(unitOfCgroup(under('app-x\\x2dy@1.service'))).equal('app-x\\x2dy@1.service');
  });
});

describe('findRunningUnit', () => {
  it('says whether the unit keeps ferrets through a restart, from its KillMode: process, other, or unknown', async () => {
    should(await findRunningUnit(reads(), HOME)).deepEqual({ unit: 'fy5.service', killMode: 'process', pid: 4242 });
    should(await findRunningUnit(reads({ show: async () => SHOWN('control-group') }), HOME)).deepEqual({
      unit: 'fy5.service',
      killMode: 'other',
      pid: 4242,
    });
    // MainPID matches but systemd printed no KillMode: nobody checked it, so it is unknown and not "missing".
    should(await findRunningUnit(reads({ show: async () => 'MainPID=4242\nKillMode=\n' }), HOME)).deepEqual({
      unit: 'fy5.service',
      killMode: 'unknown',
      pid: 4242,
    });
    should(await findRunningUnit(reads({ show: async () => 'MainPID=4242\n' }), HOME)).deepEqual({
      unit: 'fy5.service',
      killMode: 'unknown',
      pid: 4242,
    });
  });

  it('names no unit when its MainPID is not the run record pid (another process sits in that cgroup)', async () => {
    should(await findRunningUnit(reads({ show: async () => SHOWN('process', 'PATH=/bin', '999') }), HOME)).equal(
      undefined,
    );
    should(await findRunningUnit(reads({ show: async () => SHOWN('process', 'PATH=/bin', '0') }), HOME)).equal(
      undefined,
    );
  });

  it('names no unit when systemctl could not be read at all', async () => {
    should(await findRunningUnit(reads({ show: async () => undefined }), HOME)).equal(undefined);
  });

  it('names no unit when it pins an FY_HOME that is another home, and names it when the pin is this home or absent', async () => {
    should(
      await findRunningUnit(reads({ show: async () => SHOWN('process', 'FY_HOME=/home/x/.ferretry') }), HOME),
    ).equal(undefined);
    should(
      await findRunningUnit(reads({ show: async () => SHOWN('process', 'A=1 "FY_HOME=/home/x/.ferretry"') }), HOME),
    ).equal(undefined);
    should(
      await findRunningUnit(reads({ show: async () => SHOWN('process', 'A=1 "FY_HOME=/home/x/.ferretry5/"') }), HOME),
    ).deepEqual({ unit: 'fy5.service', killMode: 'process', pid: 4242 });
    should(await findRunningUnit(reads({ show: async () => SHOWN('process', 'PATH=/bin') }), HOME)).deepEqual({
      unit: 'fy5.service',
      killMode: 'process',
      pid: 4242,
    });
    // A variable that only ends in FY_HOME is not FY_HOME.
    should(
      await findRunningUnit(reads({ show: async () => SHOWN('process', 'NOT_FY_HOME=/elsewhere') }), HOME),
    ).deepEqual({
      unit: 'fy5.service',
      killMode: 'process',
      pid: 4242,
    });
  });

  it('answers nothing when the record, the cgroup or the unit is missing', async () => {
    should(await findRunningUnit(reads({ runRecord: async () => undefined }), HOME)).equal(undefined);
    should(await findRunningUnit(reads({ runRecord: async () => 'not json' }), HOME)).equal(undefined);
    should(await findRunningUnit(reads({ cgroup: async () => undefined }), HOME)).equal(undefined);
    should(await findRunningUnit(reads({ cgroup: async () => CGROUP('/system.slice/fyd.service') }), HOME)).equal(
      undefined,
    );
  });
});

describe('createRunningUnitReader reads the real files it is pointed at', () => {
  const home = (): { runPath: string; proc: string } => {
    const root = mkdtempSync(join(tmpdir(), 'fy-unit-'));
    mkdirSync(join(root, 'run'));
    mkdirSync(join(root, 'proc', '4242'), { recursive: true });
    writeFileSync(join(root, 'run', 'daemon.json'), RUN);
    writeFileSync(join(root, 'proc', '4242', 'cgroup'), IN_UNIT);
    return { runPath: join(root, 'run', 'daemon.json'), proc: join(root, 'proc') };
  };
  const ask: string[][] = [];
  let exit = 0;
  const run = async (argv: readonly string[]) => {
    ask.push([...argv]);
    return { code: exit, stdout: SHOWN('control-group'), stderr: '' };
  };

  it('finds the unit and asks systemctl --user for its KillMode', async () => {
    const { runPath, proc } = home();
    const found = await createRunningUnitReader({ home: HOME, runPath, procDirectory: proc, platform: 'linux', run })();
    should(found).deepEqual({ unit: 'fy5.service', killMode: 'other', pid: 4242 });
    should(ask).deepEqual([
      ['systemctl', '--user', 'show', '-p', 'MainPID', '-p', 'KillMode', '-p', 'Environment', '--', 'fy5.service'],
    ]);
  });

  it('answers nothing off Linux, with no run record, or when systemctl cannot run', async () => {
    const { runPath, proc } = home();
    should(
      await createRunningUnitReader({ home: HOME, runPath, procDirectory: proc, platform: 'darwin', run })(),
    ).equal(undefined);
    exit = 1;
    should(await createRunningUnitReader({ home: HOME, runPath, procDirectory: proc, platform: 'linux', run })()).equal(
      undefined,
    );
    exit = 0;
    should(
      await createRunningUnitReader({
        home: HOME,
        runPath: `${runPath}.missing`,
        procDirectory: proc,
        platform: 'linux',
        run,
      })(),
    ).equal(undefined);
    const broken = async (): Promise<never> => {
      throw new Error('boom');
    };
    should(
      await createRunningUnitReader({ home: HOME, runPath, procDirectory: proc, platform: 'linux', run: broken })(),
    ).equal(undefined);
    // The default platform and proc directory are the host's own: any answer is fine, it must not throw.
    await createRunningUnitReader({ home: HOME, runPath: `${runPath}.missing`, run })();
  });
});
