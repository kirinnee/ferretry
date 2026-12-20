import { afterEach, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bunSpawn, systemClock } from '@ferretry/kernel/host';
import { diskRoot } from '@ferretry/kernel/testing';
import { BunLauncher } from '../../daemon/adapters/bun-launcher.ts';
import { RuntimePrograms } from '../../daemon/adapters/programs.ts';
import { RunningVersion } from '../../daemon/lib/running.ts';
import { removeTree } from '../unit/support.ts';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

test.each(['bunfig', 'env', 'tsconfig', 'runner', 'entry-link', 'entry-spelling', 'ancestor-config'] as const)(
  'the real launch ignores a planted %s and executes only the checked entry snapshot',
  async planted => {
    const parent = await mkdtemp(join(tmpdir(), 'plugin-startup-isolation-'));
    cleanups.push(async () => await removeTree(parent));
    const { root, folder } = await diskRoot(parent, undefined, { setMode: true });
    const programs = new RuntimePrograms(root);
    await programs.paths();
    const cwd = join(folder, 'plugin');
    await mkdir(cwd);
    await writeFile(join(cwd, 'package.json'), '{"type":"module"}');
    const marker = join(folder, 'unapproved-ran');
    const unapproved = `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'unapproved'); export default {};`;
    const entry = join(cwd, 'entry.mjs');
    await writeFile(entry, unapproved);
    let launchEntry = entry;
    if (planted === 'bunfig' || planted === 'ancestor-config') {
      const target = planted === 'bunfig' ? cwd : join(folder, 'runtime');
      await mkdir(target, { recursive: true });
      await writeFile(join(target, 'package.json'), '{"type":"module"}');
      await writeFile(join(target, 'preload.mjs'), unapproved);
      await writeFile(join(target, 'bunfig.toml'), `preload = [${JSON.stringify(join(target, 'preload.mjs'))}]\n`);
      if (planted === 'ancestor-config')
        await writeFile(join(target, 'tsconfig.json'), 'invalid tsconfig that must never be parsed');
    }
    if (planted === 'tsconfig')
      await writeFile(join(cwd, 'tsconfig.json'), 'invalid tsconfig that must never be parsed');
    if (planted === 'env') await writeFile(join(cwd, '.env'), 'FERRETRY_PLANTED_VALUE=unapproved\n');
    if (planted === 'runner') await writeFile(join(folder, 'runtime/child-main.mjs'), unapproved);
    if (planted === 'entry-link') {
      launchEntry = join(cwd, 'linked.mjs');
      await symlink(entry, launchEntry);
    }
    if (planted === 'entry-spelling') launchEntry = `${cwd}/./entry.mjs`;
    const source = new TextEncoder().encode(`export default { routes: {
      'GET /v1/test/snapshot': () => ({ json: { source: 'approved', planted: process.env.FERRETRY_PLANTED_VALUE ?? null, cwd: process.cwd() } })
    } };`);
    const spec = {
      id: 'test',
      version: '1',
      hash: 'approved',
      entry: launchEntry,
      cwd: cwd as never,
      load: async () => source,
    };
    const channel = await new BunLauncher(
      bunSpawn({}, undefined, {}, { PATH: process.env.PATH ?? '' }),
      programs,
      systemClock(),
    ).start(spec, spec.load);
    const running = new RunningVersion(channel, systemClock(), {
      startMs: 2000,
      requestMs: 2000,
      stopMs: 500,
      logLines: 10,
    });
    cleanups.push(async () => {
      running.kill();
      await running.ended;
    });
    await running.ready();
    expect(await readFile(marker, 'utf8').catch(() => undefined)).toBeUndefined();
    const response = JSON.parse(
      (await running.request({ method: 'GET', path: '/v1/test/snapshot', query: '', headers: {} })).body,
    );
    expect(response).toMatchObject({ source: 'approved', planted: null });
    expect(response.cwd).not.toBe(cwd);
    await running.stop();
  },
);
