import { expect, test } from 'bun:test';
import { registry as generated } from '../../../src/generated/commands.ts';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { updateHostFor } from '../../../../core/kernel/host/adapters/update-host.ts';
import { decodeJson } from '../../../../core/kernel/host/state/format.ts';
import { UPDATES_REPORT } from '@ferretry/plugin-updates/contract';
import { runFy } from '../../../src/lib/run.ts';
import { buildVerbTable, resolveVerb } from '../../../src/lib/verbs.ts';
import { NixProfileSwitch } from '../../../src/lib/update/profile-switch.ts';
import { DaemonUpdater } from '../../../src/lib/update/updater.ts';
import { entry, fakeWorld, inventoryOf, registryOf } from '../fakes.ts';
import { CapturedOutput, FakePrompt, SteppingClock } from './support.ts';
import {
  FakeFacts,
  FakeHost,
  FakeLatest,
  FakeLifecycle,
  FakePackages,
  FakeReports,
  FakeStandalone,
} from './fixtures.ts';

/** Updates' manifest as the generated registry carries it: a test reaches another package only through generated code or a contract. */
const updatesManifest = await (async () => {
  const found = generated.plugins.find(plugin => plugin.id === 'updates');
  if (found === undefined) throw new Error('the generated registry has no updates entry');
  return await found.manifest();
})();

/** What the daemon starts when a person presses Update in the app, word for word: only the start itself is held back. */
const launchedByTheApp = async (): Promise<readonly string[]> => {
  const home = await mkdtemp(join(tmpdir(), 'fy-app-update-'));
  try {
    const started: (readonly string[])[] = [];
    const port = updateHostFor({
      home,
      binary: 'fy',
      release: '1.2.3',
      process: {
        argv0: '/fake/bin/fyd',
        execPath: '/fake/bin/fyd',
        main: '/$bunfs/root/fyd',
        workingDirectory: '/',
        platform: 'linux',
      },
      environment: {},
      spawn: argv => started.push(argv),
    })('updates', { report: 'update/report.json', log: 'update.log' });
    expect(await port.launchUpdate('1.3.0')).toEqual({ kind: 'started' });
    return (started[0] ?? []).slice(1);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
};

const TYPED = ['--yes', '--to', '1.3.0', '--report', '/report.json'];

// No row has a terminal (`interactive` is false): a launch without `--yes` ends refused.
test.each<[string, () => Promise<readonly string[]>]>([
  ['typed', async () => ['update', ...TYPED]],
  ['typed with --run', async () => ['update', '--run', ...TYPED]],
  ['started by the Update button', launchedByTheApp],
])('V-0250 fy update resolves and completes the shell transaction with Updates off (%s)', async (_name, words) => {
  const argv = await words();
  const report = argv[argv.indexOf('--report') + 1] ?? '';
  const registry = registryOf(
    entry(updatesManifest, 'updates-hash', async () => {
      throw new Error('plugin must stay off');
    }),
  );
  const f = fakeWorld({ registry, inventory: inventoryOf({ id: 'updates', on: false, contract: 'updates-hash' }) });
  expect(resolveVerb(buildVerbTable(registry), ['update', '--run']).kind).toBe('verb');
  const path = '/fake/bin/fyd';
  const host = new FakeHost(path, '1.2.3', true);
  const lifecycle = new FakeLifecycle(host, path);
  const facts = new FakeFacts('standalone');
  const packages = new FakePackages(host, path);
  const out = new CapturedOutput();
  const prompt = new FakePrompt('yes');
  const reports = new FakeReports();
  const options = {
    facts,
    packages,
    lifecycle,
    out,
    prompt,
    product: 'ferretry',
    clientName: 'fy',
    daemonName: 'fyd',
    homeDirectory: '/fake',
    interactive: () => false,
  };
  let flags: unknown;
  const world = {
    ...f.world,
    update: async (
      received: Parameters<DaemonUpdater['update']>[0],
      view: { view: () => Promise<undefined | import('@ferretry/plugin-updates/contract').DaemonUpdateView> },
    ) => {
      flags = received;
      await new DaemonUpdater({
        home: '/fake',
        lifecycleForHome: () => lifecycle,
        ...options,
        latest: new FakeLatest(),
        standalone: new FakeStandalone(host, path),
        updateView: view,
        switcher: new NixProfileSwitch(options),
        reports,
        clock: new SteppingClock(),
      }).update(received);
      return out.exitCode ?? 0;
    },
  };
  expect(await runFy([...argv], world)).toBe(0);
  expect(flags).toMatchObject({ yes: true, to: '1.3.0', report });
  expect(host.running).toBe('1.3.0');
  expect(f.transport.sent).toEqual([]);
  const decoded = decodeJson(UPDATES_REPORT, 'state/updates/update/report.json', reports.written.get(report) ?? '');
  expect(decoded.ok).toBe(true);
  if (decoded.ok) expect(decoded.value.outcome).toBe('succeeded');
});

test('V-0250 manual update remains a shell verb when Updates is absent from the registry', async () => {
  const f = fakeWorld();
  let called = false;
  expect(
    await runFy(['update', '--yes'], {
      ...f.world,
      update: async () => {
        called = true;
        return 0;
      },
    }),
  ).toBe(0);
  expect(called).toBe(true);
  expect(f.connects).toEqual([]);
});

test.each<{ argv: string[]; major: boolean }>([
  { argv: ['update', '--yes', '--to', '6.0.0'], major: false },
  { argv: ['update', '--yes'], major: false },
  { argv: ['update', '--major', '--to', '6.0.0'], major: true },
])('V-0250 fy update reads --major as a plain boolean and --yes never implies it: $argv', async ({ argv, major }) => {
  const f = fakeWorld();
  let flags: Record<string, unknown> | undefined;
  expect(
    await runFy(argv, {
      ...f.world,
      update: async received => {
        flags = { ...received };
        return 0;
      },
    }),
  ).toBe(0);
  expect(flags?.major).toBe(major);
  expect(flags?.yes === true).toBe(argv.includes('--yes'));
  expect(flags?.to).toBe(argv.includes('--to') ? '6.0.0' : undefined);
});
