import { describe, expect, it } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { ferretSliceName } from '../../../../daemon/lib/cgroups/index.ts';

/**
 * THE STOP ROWS THAT NEED A FERRET'S OWN GROUP, RUN IN ONE. They skip wherever the test runner does not stand in a per-ferret slice, so no
 * server and no CI job ever ran them, and a Stop that left a program behind went unseen. This row starts them in such a slice, with
 * a hard memory limit from the first instant, and takes a skip for a failure. Where there is no user manager it says so and passes.
 */
const manager =
  process.platform === 'linux' &&
  Bun.spawnSync(['systemctl', '--user', 'show-environment'], { stdout: 'ignore', stderr: 'ignore' }).exitCode === 0;
const FILES = ['runner-stop-owned-scope.test.ts', 'runner-stop-ends-tree-real-tmux.test.ts'];

describe('stopping a ferret that stands in its own group', () => {
  it('should run every one of its rows, and none skipped', async () => {
    if (!manager) return console.warn('skipped: no systemd --user manager on this host');
    // Arrange
    const id = `fytest${randomBytes(4).toString('hex')}`;
    const slice = ferretSliceName(id);

    // Act
    const run = Bun.spawn(
      [
        ...['systemd-run', '--user', '--scope', '--quiet', '--collect', `--slice=${slice}`, `--unit=${id}.scope`],
        ...['--property=MemoryMax=3G', '--', process.execPath, 'test', '--timeout', '60000'],
        ...FILES.map(file => fileURLToPath(new URL(file, import.meta.url))),
      ],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    const [out, said, code] = await Promise.all([
      new Response(run.stdout).text(),
      new Response(run.stderr).text(),
      run.exited,
    ]);
    Bun.spawnSync(['systemctl', '--user', 'stop', slice], { stdout: 'ignore', stderr: 'ignore' });

    // Assert
    const words = `${out}${said}`;
    if (code !== 0) console.error(words);
    expect(code).toBe(0);
    expect(words).toContain(' 7 pass');
    expect(words).not.toMatch(/[1-9][0-9]* skip/);
    console.info(`run for real in ${slice}: 7 rows`);
  }, 100_000);
});
