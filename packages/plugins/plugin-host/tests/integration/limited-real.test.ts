import { afterEach, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, realpath, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SpawnPort } from '@ferretry/kernel/contract';
import { bunSpawn, systemClock } from '@ferretry/kernel/host';
import { diskRoot } from '@ferretry/kernel/testing';
import { BunLauncher } from '../../daemon/adapters/bun-launcher.ts';
import { LimitedPluginLauncher } from '../../daemon/adapters/limited-launcher.ts';
import { RuntimePrograms } from '../../daemon/adapters/programs.ts';
import { fenced } from '../../daemon/adapters/roots.ts';
import { ScopeReadback } from '../../daemon/lib/scope-readback.ts';
import { Supervisor, type LaunchSpec } from '../../daemon/lib/supervisor.ts';
import { quietLog, removeTree } from '../unit/support.ts';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
const bubblewrap = Bun.which('bwrap');
const runtime = `/run/user/${String(process.getuid?.() ?? -1)}`;
const bus = join(runtime, 'bus');
const busPresent =
  process.platform === 'linux' &&
  (await stat(bus).then(
    s => s.isSocket(),
    () => false,
  ));
const unavailable =
  process.platform !== 'linux'
    ? 'Linux cgroups required'
    : !bubblewrap
      ? 'bubblewrap missing from test PATH'
      : !busPresent
        ? 'systemd user bus missing'
        : undefined;
if (unavailable !== undefined) console.info(`limited real Linux acceptance/refusal skipped: ${unavailable}`);

for (const effective of [true, false]) {
  const name = effective
    ? 'real Linux launch reads the child scope caps before importing the plugin'
    : 'real Linux launch refuses an uncapped scope before any plugin import';
  (unavailable === undefined ? test : test.skip)(name, async () => {
    const parent = await mkdtemp(join(tmpdir(), 'plugin-real-limits-'));
    cleanups.push(async () => await removeTree(parent));
    const { root, folder } = await diskRoot(parent);
    await mkdir(join(folder, 'copy'));
    await mkdir(join(folder, 'proof'));
    const marker = join(folder, 'proof', 'imported');
    const entry = fenced(root, 'entry.js');
    const cwd = fenced(root, 'copy');
    await root.writeText(entry, 'export default {};');
    const programs = new RuntimePrograms(root);
    const { child } = await programs.paths();
    const actual = bunSpawn(
      {},
      undefined,
      {},
      { PATH: process.env.PATH ?? '' },
      {
        XDG_RUNTIME_DIR: runtime,
        DBUS_SESSION_BUS_ADDRESS: `unix:path=${bus}`,
      },
    );
    const starts: { unit: string | undefined; pid: number }[] = [];
    const spawn: SpawnPort = {
      ...actual,
      start: (program, args, options) => {
        const passed = effective
          ? args
          : args.filter(
              arg => !arg.startsWith('--property=MemoryMax=') && !arg.startsWith('--property=MemorySwapMax='),
            );
        const handle = actual.start(program, passed, options);
        starts.push({ unit: args.find(arg => arg.startsWith('--unit='))?.slice('--unit='.length), pid: handle.pid });
        cleanups.push(async () => {
          handle.kill('SIGKILL');
          await handle.exited;
        });
        return handle;
      },
    };
    const readback = new ScopeReadback({
      procFile: async (pid, file) => await readFile(`/proc/${String(pid)}/${file}`, 'utf8'),
      cgroupFile: async (path, file) => await readFile(join('/sys/fs/cgroup', path, file), 'utf8'),
    });
    let observed: Awaited<ReturnType<ScopeReadback['check']>> | undefined;
    const facts = {
      platform: () => process.platform,
      executable: async () => process.execPath,
      path: () => process.env.PATH ?? '/usr/bin:/bin',
      exists: async (path: string) =>
        await stat(path).then(
          s => s.isDirectory(),
          () => false,
        ),
      directory: async (path: string) => await realpath(path),
      memoryController: async () => true,
      verifyScope: async (target: Parameters<ScopeReadback['check']>[0]) => {
        observed = await readback.check(target);
      },
    };
    const clock = systemClock();
    const launcher = new LimitedPluginLauncher(
      new BunLauncher(spawn, programs, clock),
      spawn,
      programs,
      facts,
      clock,
      bubblewrap!,
    );
    const supervisor = new Supervisor({
      launcher,
      clock,
      log: quietLog,
      changed: () => {},
      parked: () => {},
      running: { startMs: 10_000, requestMs: 2000, stopMs: 1000, logLines: 20 },
    });
    cleanups.push(async () => await supervisor.stopAll());
    const source = new TextEncoder().encode(
      `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(marker)},'approved import'); export default { routes:{} };`,
    );
    const spec: LaunchSpec = {
      id: 'standup',
      version: '1.0.0',
      hash: 'a'.repeat(64),
      entry,
      cwd,
      load: async () => source,
      approved: async () => true,
      limits: { memoryMiB: 128, folders: [{ path: join(folder, 'proof'), write: true }] },
    };
    await supervisor.activate(spec);
    if (effective) {
      expect(supervisor.status('standup').running?.hash).toBe(spec.hash);
      expect(observed?.memoryMax).toBe('134217728');
      expect(observed?.swapMax).toBe('0');
      expect(observed?.path.endsWith(`/${starts[0]!.unit}`)).toBe(true);
      expect((await readFile(`/proc/${String(observed!.pid)}/cmdline`, 'utf8')).split('\0')).toContain(child);
      expect(await readFile(marker, 'utf8')).toBe('approved import');
    } else {
      expect(supervisor.status('standup').running).toBeUndefined();
      expect(supervisor.status('standup').error).toContain('caps are not effective');
      expect(await readFile(marker, 'utf8').catch(() => undefined)).toBeUndefined();
    }
    await supervisor.stopAll();
  });
}
