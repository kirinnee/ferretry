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

const reads = (overrides: Partial<RunningUnitReads> = {}): RunningUnitReads => ({
  runRecord: async () => RUN,
  cgroup: async pid => (pid === 4242 ? IN_UNIT : undefined),
  killMode: async () => 'KillMode=process\n',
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
});

describe('findRunningUnit', () => {
  it('says whether the unit keeps ferrets through a restart, from its KillMode', async () => {
    should(await findRunningUnit(reads())).deepEqual({ unit: 'fy5.service', keepsFerrets: true });
    should(await findRunningUnit(reads({ killMode: async () => 'KillMode=control-group\n' }))).deepEqual({
      unit: 'fy5.service',
      keepsFerrets: false,
    });
    should(await findRunningUnit(reads({ killMode: async () => undefined }))).deepEqual({
      unit: 'fy5.service',
      keepsFerrets: false,
    });
  });

  it('answers nothing when the record, the cgroup or the unit is missing', async () => {
    should(await findRunningUnit(reads({ runRecord: async () => undefined }))).equal(undefined);
    should(await findRunningUnit(reads({ runRecord: async () => 'not json' }))).equal(undefined);
    should(await findRunningUnit(reads({ cgroup: async () => undefined }))).equal(undefined);
    should(await findRunningUnit(reads({ cgroup: async () => CGROUP('/system.slice/fyd.service') }))).equal(undefined);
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
  const run = async (argv: readonly string[]) => {
    ask.push([...argv]);
    return { code: 0, stdout: 'KillMode=control-group\n', stderr: '' };
  };

  it('finds the unit and asks systemctl --user for its KillMode', async () => {
    const { runPath, proc } = home();
    const found = await createRunningUnitReader({ runPath, procDirectory: proc, platform: 'linux', run })();
    should(found).deepEqual({ unit: 'fy5.service', keepsFerrets: false });
    should(ask).deepEqual([['systemctl', '--user', 'show', '-p', 'KillMode', 'fy5.service']]);
  });

  it('answers nothing off Linux, with no run record, or when systemctl cannot run', async () => {
    const { runPath, proc } = home();
    should(await createRunningUnitReader({ runPath, procDirectory: proc, platform: 'darwin', run })()).equal(undefined);
    should(
      await createRunningUnitReader({ runPath: `${runPath}.missing`, procDirectory: proc, platform: 'linux', run })(),
    ).equal(undefined);
    const broken = async (): Promise<never> => {
      throw new Error('boom');
    };
    should(await createRunningUnitReader({ runPath, procDirectory: proc, platform: 'linux', run: broken })()).equal(
      undefined,
    );
    // The default platform and proc directory are the host's own: any answer is fine, it must not throw.
    await createRunningUnitReader({ runPath: `${runPath}.missing`, run })();
  });
});
