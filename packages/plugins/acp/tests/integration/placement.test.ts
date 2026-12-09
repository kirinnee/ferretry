import { afterEach, describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { err, ok } from '@ferretry/std';
import { FERRET, until, type World, world } from '../support/world.ts';

/**
 * Where an agent child runs. The runner asks Terminals' Placement port for the argv to exec, so EVERY ACP agent (dsh included) is
 * in its ferret's own memory-capped slice on Linux and at a lowered priority on macOS; it composes no wrapper of its own.
 */
const worlds: World[] = [];
afterEach(async () => {
  for (const made of worlds.splice(0)) await made.done();
});
const open = async (place?: Parameters<typeof world>[2]): Promise<World> => {
  const made = await world(undefined, [], place);
  worlds.push(made);
  return made;
};

describe('the agent child is started through the placement', () => {
  test('it execs the argv the placement answers, and the guard has checked the command the placement wrapped', async () => {
    const asked: string[] = [];
    const w = await open(async (ferret, command) => {
      asked.push(`${ferret}: ${command.join(' ')}`);
      return ok(['env', 'FY_PLACED=1', ...command]);
    });
    const spec = await w.spec();
    const started = await w.runner.start(spec);
    expect(started.ok).toBe(true);
    expect(asked).toEqual([`${FERRET}: ${spec.command.join(' ')}`]);
    expect(w.started()[0]).toBe(`env FY_PLACED=1 ${spec.command.join(' ')}`);
    if (started.ok) await w.runner.stop(started.value.handle, 'now');
  });

  test('a command the guard refuses is never offered to the placement', async () => {
    const asked: string[] = [];
    const w = await open(async (_ferret, command) => {
      asked.push(command.join(' '));
      return ok(command);
    });
    expect(await w.runner.start(await w.spec({}, {}, ['env', '/bin/not-registered', 'acp']))).toEqual({
      ok: false,
      error: 'failed',
    });
    expect(asked).toEqual([]);
    expect(w.started()).toEqual([]);
  });

  test('a placement that refuses (limits switched on, host cannot apply them) starts nothing, and its words are not logged', async () => {
    const w = await open(async () =>
      err('limits are switched on in limits.yaml but cannot be applied: no user manager'),
    );
    expect(await w.runner.start(await w.spec())).toEqual({ ok: false, error: 'unavailable' });
    expect(w.started()).toEqual([]);
    expect(w.logLines()).toContain('the ferret limits cannot be applied to the agent');
    expect(w.logLines()).not.toContain('no user manager');
  });

  test('a shutdown that begins while the placement is answering spawns nothing', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const w = await open(async (_ferret, command) => {
      await gate;
      return ok(command);
    });
    const pending = w.runner.start(await w.spec());
    await Bun.sleep(30);
    await w.runner.shutdown();
    release();
    expect(await pending).toEqual({ ok: false, error: 'unavailable' });
    expect(w.started()).toEqual([]);
  });

  test('a placement that answers no argv at all starts nothing', async () => {
    const w = await open(async () => ok([]));
    expect(await w.runner.start(await w.spec())).toEqual({ ok: false, error: 'unavailable' });
    expect(w.started()).toEqual([]);
  });

  test('with no placement the command runs as it was given (a build without Terminals)', async () => {
    const w = await open();
    const spec = await w.spec();
    const started = await w.runner.start(spec);
    expect(started.ok).toBe(true);
    expect(w.started()[0]).toBe(spec.command.join(' '));
    if (started.ok) await w.runner.stop(started.value.handle, 'now');
  });

  test('a resume is placed too', async () => {
    const asked: string[] = [];
    const w = await open(async (_ferret, command) => {
      asked.push('resume');
      return ok(command);
    });
    const resumed = await w.runner.resume(await w.spec({ session: 'sess-old' }), 'sess-old');
    expect(resumed.ok).toBe(true);
    expect(asked).toEqual(['resume']);
    if (resumed.ok) await w.runner.stop(resumed.value.handle, 'now');
  });
});

/**
 * THE REAL SLICE (Linux with a user systemd manager): a scope wrapper that execs in place leaves the agent with the pid and process
 * group the runner holds, and its own `/proc/<pid>/cgroup` names the ferret's slice. The wrapper here is the same `systemd-run --user
 * --scope --slice=…` shape Terminals builds, in a throwaway slice (Terminals' own live test proves its planner's naming); on a host
 * with no user manager the test says so and passes.
 */
async function hasUserManager(): Promise<boolean> {
  if (process.platform !== 'linux') return false;
  const probe = Bun.spawn(['systemctl', '--user', 'show-environment'], { stdout: 'ignore', stderr: 'ignore' });
  return (await probe.exited) === 0;
}

describe('the agent child is in the ferret slice (Linux)', () => {
  test('its /proc/<pid>/cgroup is the slice the placement chose, and a stop still ends it', async () => {
    if (!(await hasUserManager())) return console.warn('skipped: no systemd --user manager on this host');
    const slice = `fytest-acp-${Math.random().toString(16).slice(2, 10)}.slice`;
    const w = await open(async (_ferret, command) =>
      ok([
        'systemd-run',
        '--user',
        '--scope',
        '--quiet',
        '--collect',
        `--slice=${slice}`,
        '--property=MemoryHigh=1G',
        '--',
        ...command,
      ]),
    );
    const cgroup = w.pathIn('cgroup.txt');
    const started = await w.runner.start(await w.spec({ cgroup }));
    if (!started.ok) throw new Error(`start refused: ${started.error}\n${w.logLines()}`);
    try {
      await until(async () => (await readFile(cgroup, 'utf8').catch(() => '')) !== '');
      expect(await readFile(cgroup, 'utf8')).toContain(`/${slice}/`);
      // The pid the runner holds is the agent's own (the wrapper exec'd in place), and it is in that slice too.
      expect(await readFile(`/proc/${started.value.pid}/cgroup`, 'utf8')).toContain(`/${slice}/`);
      await w.runner.stop(started.value.handle, 'now');
      expect(await w.runner.alive(started.value.handle)).toBe(false);
    } finally {
      await w.runner.stop(started.value.handle, 'now').catch(() => undefined);
      Bun.spawnSync(['systemctl', '--user', 'stop', slice]);
    }
  });
});
