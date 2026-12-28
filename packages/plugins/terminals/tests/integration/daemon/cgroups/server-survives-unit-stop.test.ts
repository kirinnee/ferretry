import { afterAll, describe, it } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';

/**
 * FT-15a ON A REAL USER MANAGER: stopping the unit the terminal server was born in must not stop its panes.
 *
 * A throwaway SERVICE with the production unit's `KillMode=process` runs the daemon's terminal path
 * (`support/server-scope-fixture.ts`: the production adapters, a private tmux socket, the port that secures the
 * server before the first pane). The test then stops that service, as `systemctl --user stop fyd` does, and looks at
 * the pids. On the base this repository had (busctl not declared, no bus address, the server left in the daemon's
 * unit until a timer moved it) the pane's scope was `PartOf=` the service, the stop stopped it, and tmux went with it.
 * Where there is no user manager (a container, macOS) it says so and passes: nothing can be stopped there.
 *
 * ═══ FAITHFUL TO THE DAEMON ═══
 *
 * A service the manager starts gets the MANAGER's PATH, not this process's. On a host whose distro ships its own `tmux`
 * (Ubuntu 3.4) that is the one the fixture would run, and it moves a pane into a scope with no `PartOf=` at all: the pane
 * survived the stop whatever the daemon did, and the test passed with the server never moved and with the pane born before
 * the move (measured). So the unit is started with THIS process's PATH — the tmux the repository pins, as the daemon's own
 * unit names its PATH — and a CONTROL pane, on a server nobody moves, must be `PartOf=` the unit before anything else is
 * believed: a tmux that cannot tie a pane to its unit fails here, loudly, instead of passing blind.
 */
const unit = `fytest${randomBytes(4).toString('hex')}-scope.service`;
const run = (argv: readonly string[]) => Bun.spawnSync([...argv], { stdout: 'pipe', stderr: 'pipe' });
const manager = process.platform === 'linux' && run(['systemctl', '--user', 'show-environment']).exitCode === 0;
let root: string | undefined;
let socket = '';

/** What the manager says of a scope: whether it has it loaded and what it is `PartOf=`. */
const scopeFacts = (scope: string): { loadState: string; partOf: string } => {
  const lines = run(['systemctl', '--user', 'show', scope, '-p', 'LoadState', '-p', 'PartOf'])
    .stdout.toString()
    .trim()
    .split('\n');
  return {
    loadState: lines.find(l => l.startsWith('LoadState='))?.slice(10) ?? '',
    partOf: lines.find(l => l.startsWith('PartOf='))?.slice(7) ?? 'unread',
  };
};
const scopeOf = (pid: number): string =>
  readFileSync(`/proc/${String(pid)}/cgroup`, 'utf8')
    .trim()
    .split('/')
    .at(-1) ?? '';

/** The host's user manager may say NeedDaemonReload (the reaper's `revert --no-reload` sets it for every unit); any other stderr line still fails. */
const withoutReloadWarning = (stderr: string): string =>
  stderr
    .split('\n')
    .filter(
      line => !/^Warning: The unit file, source configuration file or drop-ins of .* changed on disk\./u.test(line),
    )
    .join('\n')
    .trim();

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const until = async (done: () => boolean, ms: number): Promise<boolean> => {
  for (const deadline = Date.now() + ms; Date.now() < deadline; ) {
    if (done()) return true;
    await Bun.sleep(100);
  }
  return done();
};

afterAll(async () => {
  if (!manager) return;
  run(['systemctl', '--user', 'stop', unit]);
  if (socket !== '') run(['tmux', '-S', socket, 'kill-server']);
  if (socket !== '') run(['tmux', '-S', `${socket}.control`, 'kill-server']);
  if (root !== undefined) await rm(root, { recursive: true, force: true });
});

describe('stopping the unit the terminal server was born in', () => {
  it('should leave the server, its pane and the pane process running, with the pane scope tied to the server scope', async () => {
    if (!manager) return console.warn('skipped: no systemd --user manager on this host');
    // Arrange
    root = await mkdtemp(join(tmpdir(), 'fytest-scope-'));
    socket = join(root, 'tmux.sock');
    const result = join(root, 'result.json');
    const fixture = new URL('./support/server-scope-fixture.ts', import.meta.url).pathname;
    const started = run([
      'systemd-run',
      '--user',
      `--unit=${unit}`,
      '--collect',
      '--quiet',
      '-p',
      'KillMode=process',
      `--setenv=PATH=${process.env.PATH ?? '/usr/bin:/bin'}`,
      process.execPath,
      fixture,
      socket,
      result,
    ]);
    should(started.exitCode).equal(0);
    should(await until(() => existsSync(result), 20_000)).be.true();
    const seen = JSON.parse(readFileSync(result, 'utf8')) as {
      server: number;
      pane: number;
      code: number;
      control: number;
      controlCode: number;
    };
    should({ pane: seen.code, control: seen.controlCode }).deepEqual({ pane: 0, control: 0 });
    const serverScope = scopeOf(seen.server);
    const paneScope = scopeOf(seen.pane);
    // The control first: a pane on a server that was never moved must be tied to the unit, or this tmux cannot show the
    // regression and nothing below means anything.
    const control = scopeFacts(scopeOf(seen.control));
    // One program ended for lack of memory must not stop the scope that holds every ferret. A systemd before 253 has no such
    // property on a scope and answers nothing.
    const policy = run(['systemctl', '--user', 'show', serverScope, '-p', 'OOMPolicy', '--value'])
      .stdout.toString()
      .trim();
    const systemd = Number(/^systemd (\d+)/u.exec(run(['systemctl', '--version']).stdout.toString())?.[1]);
    should(policy).equal(systemd >= 253 ? 'continue' : '');
    should(control).deepEqual({ loadState: 'loaded', partOf: unit });
    // What a stop of the unit would reach through the pane's scope: tmux names the unit its SERVER sits in. The scope has to
    // be loaded for its answer to count, so a scope the manager never read cannot pass for "tied to nothing".
    const { loadState, partOf } = scopeFacts(paneScope);

    // Act: the stop a daemon restart does.
    // The stop itself must have happened: a manager that times out answers non-zero and leaves the unit active, and the
    // pids below would then be alive for the wrong reason.
    const stopped = run(['systemctl', '--user', 'stop', unit]);
    const state = run(['systemctl', '--user', 'is-active', unit]).stdout.toString().trim();
    await Bun.sleep(1500);

    // Assert
    should({ stop: stopped.exitCode, stderr: withoutReloadWarning(stopped.stderr.toString()) }).deepEqual({
      stop: 0,
      stderr: '',
    });
    should(state).equal('inactive');
    should(alive(seen.pane)).be.true();
    should(alive(seen.server)).be.true();
    should(serverScope).match(/-tmux-[0-9a-f]+\.scope$/u);
    // A pane left directly in the unit's own cgroup (no scope of its own) is stopped with the unit.
    should(paneScope).not.equal(unit);
    // tmux sometimes leaves the pane in the server's own scope, which is safe (the stop never reaches it). Otherwise the
    // pane has a scope of its own, and that scope must be tied to the server's.
    if (paneScope !== serverScope) {
      should(paneScope).match(/^tmux-spawn-[0-9a-f-]+\.scope$/u);
      should(loadState).equal('loaded');
      should(partOf).equal(serverScope);
    }
  }, 60_000);
});
