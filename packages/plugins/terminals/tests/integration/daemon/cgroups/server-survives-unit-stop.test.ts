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
 */
const unit = `fytest${randomBytes(4).toString('hex')}-scope.service`;
const run = (argv: readonly string[]) => Bun.spawnSync([...argv], { stdout: 'pipe', stderr: 'pipe' });
const manager = process.platform === 'linux' && run(['systemctl', '--user', 'show-environment']).exitCode === 0;
let root: string | undefined;
let socket = '';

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
      process.execPath,
      fixture,
      socket,
      result,
    ]);
    should(started.exitCode).equal(0);
    should(await until(() => existsSync(result), 20_000)).be.true();
    const seen = JSON.parse(readFileSync(result, 'utf8')) as { server: number; pane: number; code: number };
    should(seen.code).equal(0);
    const unitOf = (pid: number): string =>
      readFileSync(`/proc/${String(pid)}/cgroup`, 'utf8')
        .trim()
        .split('/')
        .at(-1) ?? '';
    const serverScope = unitOf(seen.server);
    const paneScope = unitOf(seen.pane);
    // What a stop of the unit would reach through the pane's scope: tmux names the unit its SERVER sits in, or none (measured on
    // tmux 3.8 / systemd 255: a pane born after the move has an empty `PartOf=`). An empty answer only counts when the manager
    // really has the scope loaded, so a scope it never read cannot pass for "tied to nothing".
    const shown =
      paneScope === serverScope
        ? undefined
        : run(['systemctl', '--user', 'show', paneScope, '-p', 'LoadState', '-p', 'PartOf'])
            .stdout.toString()
            .trim()
            .split('\n');
    const loadState = shown === undefined ? 'loaded' : (shown.find(l => l.startsWith('LoadState='))?.slice(10) ?? '');
    const partOf = shown === undefined ? serverScope : (shown.find(l => l.startsWith('PartOf='))?.slice(7) ?? 'unread');

    // Act: the stop a daemon restart does.
    // The stop itself must have happened: a manager that times out answers non-zero and leaves the unit active, and the
    // pids below would then be alive for the wrong reason.
    const stopped = run(['systemctl', '--user', 'stop', unit]);
    const state = run(['systemctl', '--user', 'is-active', unit]).stdout.toString().trim();
    await Bun.sleep(1500);

    // Assert
    should({ stop: stopped.exitCode, stderr: stopped.stderr.toString().trim() }).deepEqual({ stop: 0, stderr: '' });
    should(state).equal('inactive');
    should(alive(seen.pane)).be.true();
    should(alive(seen.server)).be.true();
    should(serverScope).match(/-tmux-[0-9a-f]+\.scope$/u);
    should(loadState).equal('loaded');
    should([serverScope, '']).containEql(partOf);
    should(partOf).not.equal(unit);
  }, 60_000);
});
