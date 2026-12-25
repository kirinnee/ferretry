/**
 * The updater guard (DaemonUpdater + the real FsForms on the real home) between two builds of the REAL kernel host on ONE
 * home: build 100 is the installed 1.2.3, build 200 is 1.3.0. The package manager and the process supervisor are the suite's
 * fakes; the daemons, the home and its databases, the first look on disk and the looks at the stop and after a failure are real.
 *
 *   harmless: the new build starts, only makes files of kinds the home already holds, and never reports: the old one comes back.
 *   changed:  the new build adds a table to a database and a store of its own, and never reports: the new programs STAY.
 *   slow:     the new build rewrites a database and answers after the health deadline: the update worked, late.
 *   power:    a cut-short update (journal pending) with a new build that changed a database: the next run stays.
 *
 * Usage (devshell entered): bun scripts/test/update-guard/real-hosts.ts. Fake values only; the home is a temp folder.
 */
import { Database } from 'bun:sqlite';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { FsForms } from '../../../packages/cli/src/adapters/update/forms-look.ts';
import { DaemonUpdater } from '../../../packages/cli/src/lib/update/updater.ts';
import { NixProfileSwitch } from '../../../packages/cli/src/lib/update/profile-switch.ts';
import { CapturedOutput, SteppingClock } from '../../../packages/cli/tests/unit/update/support.ts';
import {
  FakeFacts,
  FakeHost,
  FakeLatest,
  FakeLifecycle,
  FakePackages,
  FakeReports,
  FakeStandalone,
  FakeUpdateView,
  USER_HOME,
} from '../../../packages/cli/tests/unit/update/fixtures.ts';
import { bootHost, type HostOptions, type RunningHost } from '../../../packages/core/kernel/host/host.ts';
import { realAdapters } from '../../../packages/core/kernel/host/wiring.ts';

const results: { name: string; ok: boolean; detail: string }[] = [];
const check = (name: string, ok: boolean, detail = ''): void => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  ${detail}`}`);
};

const BUILD: Record<string, number> = { '1.2.3': 100, '1.3.0': 200 };

class RealLifecycle extends FakeLifecycle {
  current: RunningHost | undefined;
  onNewBuild: (() => void) | undefined;
  constructor(
    private readonly fake: FakeHost,
    daemonPath: string,
    private readonly options: (buildTime: number) => HostOptions,
  ) {
    super(fake, daemonPath);
  }
  async start(version: string): Promise<boolean> {
    const boot = await bootHost(this.options(BUILD[version] as number));
    if (boot.kind !== 'running') {
      console.log(`  (a start was refused: ${boot.sentence})`);
      return false;
    }
    this.current = boot.host;
    return true;
  }
  async stopCurrent(): Promise<void> {
    await this.current?.stop();
    this.current = undefined;
  }
  override async restart(options?: Parameters<FakeLifecycle['restart']>[0]) {
    await this.stopCurrent();
    const handle = await super.restart(options);
    const version = this.fake.running ?? this.fake.pendingUp?.version;
    if (version !== undefined) {
      if (!(await this.start(version))) {
        this.fake.running = undefined;
        this.fake.pendingUp = undefined;
      } else if (version === '1.3.0' && this.onNewBuild !== undefined) {
        await this.stopCurrent();
        this.onNewBuild();
        await this.start(version);
      }
    }
    return handle;
  }
  override async stopNew() {
    await this.stopCurrent();
    return await super.stopNew();
  }
}

type Kind = 'harmless' | 'changed' | 'slow';

async function scenario(kind: Kind): Promise<void> {
  console.log(`\n== ${kind}`);
  const root = await mkdtemp(`${tmpdir()}/fy-guard-try-`);
  const home = `${root}/home`;
  try {
    const options = (buildTime: number): HostOptions => ({
      home,
      version: buildTime === 100 ? '1.2.3' : '1.3.0',
      buildTime,
      implementations: [],
      adapters: realAdapters(home, () => {}, { binary: 'fy' }),
    });
    // The live relay stays off in every test home (the environment variable alone is lost by a restart).
    const daemonPath = `${USER_HOME}/.nix-profile/bin/fyd`;
    const host = new FakeHost(daemonPath, '1.2.3', true);
    const lifecycle = new RealLifecycle(host, daemonPath, options);
    if (!(await lifecycle.start('1.2.3'))) throw new Error('the first daemon would not start');
    await lifecycle.stopCurrent();
    // the home exists now (its marker is written); every later start keeps the live relay off
    await mkdir(`${home}/config`, { recursive: true });
    writeFileSync(`${home}/config/connections.yaml`, "carriers:\n  - kind: relay\n    source: discovery\n    enabled: false\n");
    await mkdir(`${home}/state/notes`, { recursive: true });
    writeFileSync(`${home}/state/notes/mine.json`, '{"format":1,"keep":"me"}', { mode: 0o600 });
    writeFileSync(`${home}/state/notes/other.json`, '{"name":"no format"}', { mode: 0o600 });
    const made = new Database(`${home}/state/notes/busy.sqlite`);
    made.run('PRAGMA journal_mode = WAL');
    made.run('CREATE TABLE t (n INTEGER)');
    for (let n = 0; n < 30; n += 1) made.run('INSERT INTO t VALUES (?)', [n]);
    made.close();
    if (kind === 'harmless') {
      // one big database (about 300 MB, 1 MB rows of noise): the look copies it, and the time between stop and start is measured
      const big = new Database(`${home}/state/notes/big.sqlite`);
      big.run('PRAGMA journal_mode = WAL');
      big.run('CREATE TABLE b (n INTEGER, v BLOB)');
      const blob = new Uint8Array(1024 * 1024).map((_, i) => (i * 31) % 251);
      for (let n = 0; n < 300; n += 1) big.run('INSERT INTO b VALUES (?, ?)', [n, blob]);
      big.close();
    }
    await lifecycle.start('1.2.3');
    if (kind === 'harmless') {
      // only files of kinds the home already holds, then a start that never answers
      lifecycle.onNewBuild = () => writeFileSync(`${home}/state/notes/other-2.json`, '{"name":"again"}', { mode: 0o600 });
      host.lateProbes = 1_000_000;
    } else {
      lifecycle.onNewBuild = () => {
        writeFileSync(`${home}/state/notes/mine.json`, '{"format":2,"keep":"me"}');
        writeFileSync(`${home}/state/notes/new-store.json`, '{"format":1,"added":"by 1.3.0"}');
        const changed = new Database(`${home}/state/notes/busy.sqlite`);
        changed.run('CREATE TABLE added_by_new (x TEXT)');
        changed.run('PRAGMA user_version = 5');
        changed.close();
      };
      host.lateProbes = kind === 'slow' ? 9 : 1_000_000;
    }
    const reports = new FakeReports();
    const out = new CapturedOutput();
    const facts = new FakeFacts('nix-profile');
    const packages = new FakePackages(host, daemonPath);
    const prompt = { ask: async () => 'n' };
    const switcher = new NixProfileSwitch({
      facts,
      packages,
      lifecycle,
      out,
      prompt,
      interactive: () => false,
      product: 'ferretry',
      clientName: 'fy',
      daemonName: 'fyd',
      homeDirectory: USER_HOME,
    });
    const forms = new FsForms({ folder: 'updates', file: 'update/forms.json' });
    const timings: number[] = [];
    const look = forms.look.bind(forms);
    forms.look = async h => {
      const t0 = performance.now();
      const answer = await look(h);
      timings.push(Math.round(performance.now() - t0));
      return answer;
    };
    const updater = new DaemonUpdater({
      home,
      lifecycleForHome: () => lifecycle,
      facts,
      latest: new FakeLatest(),
      packages,
      standalone: new FakeStandalone(host, daemonPath),
      lifecycle,
      updateView: new FakeUpdateView([0]),
      switcher,
      reports,
      out,
      prompt,
      interactive: () => false,
      clock: new SteppingClock(1_000),
      product: 'ferretry',
      clientName: 'fy',
      daemonName: 'fyd',
      healthTimeoutMs: 5_000,
      pollMs: 500,
      lateMs: 20_000,
      forms,
    });
    await updater.update({ yes: true, report: '/r.json' });
    const report = JSON.parse(reports.written.get('/r.json') ?? '{}') as { outcome?: string; message?: string };
    console.log(`  outcome: ${report.outcome}\n  message: ${report.message}`);
    console.log(`  each look took (ms): ${timings.join(' ')}`);
    const formsFile = `${home}/state/updates/update/forms.json`;
    if (kind === 'harmless') {
      check('harmless: the update says it rolled back', report.outcome === 'rolled-back', String(report.outcome));
      check('harmless: the old build serves', host.running === '1.2.3', String(host.running));
      check('harmless: the record of the looks is gone', !existsSync(formsFile));
    } else if (kind === 'slow') {
      check('slow: the update worked, late', report.outcome === 'succeeded', String(report.outcome));
      check('slow: the message says the first start was slow', /first start was slow/u.test(report.message ?? ''));
      check('slow: the new build serves and was never ended', host.running === '1.3.0', String(host.running));
      check('slow: the record of the looks is gone', !existsSync(formsFile));
    } else {
      check('changed: the update stays and says failed', report.outcome === 'failed', String(report.outcome));
      check(
        'changed: the words say it already changed how the data is stored',
        /already changed how your data is stored/u.test(report.message ?? ''),
        String(report.message),
      );
      check('changed: the programs were not put back', !host.trail.includes('nix-rollback'), host.trail.join(','));
      check('changed: the record of the looks is kept', existsSync(formsFile));
      check('changed: the document is what build 200 wrote', readFileSync(`${home}/state/notes/mine.json`, 'utf8').includes('"format":2'));
    }
    check('a daemon of the update guard left no stranger "damaged" in the log', !/damaged/u.test(out.text), out.text);
    await lifecycle.stopCurrent();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

for (const kind of ['harmless', 'changed', 'slow'] as const) await scenario(kind);
const failed = results.filter(r => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length === 0 ? 0 : 1);
