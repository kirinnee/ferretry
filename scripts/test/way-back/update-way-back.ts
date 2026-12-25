/**
 * `fy update`'s own updater (DaemonUpdater, the real way-back adapter on the real home) between two builds of the real kernel
 * host on ONE home: build 100 is the installed 1.2.3, build 200 is 1.3.0. The package manager and the process supervisor are
 * the suite's fakes; the daemons, the copy, the request file, the put-back and the health measure are all real.
 *
 *   good: the new build serves and reports no refused store: the update succeeds and says where the copy of the data is.
 *   bad:  the new build changes the home (a new table, a rewritten document, a file of its own) and never reports 1.3.0:
 *         the programs go back, the OLD daemon puts its own data back before it opens anything, serves, and the update says
 *         "rolled back to 1.2.3, which is serving, and your data from before the update is back (...)".
 *
 * Usage (devshell entered): bun scripts/test/way-back/update-way-back.ts. Fake values only; the home is a temp folder.
 */
import { Database } from 'bun:sqlite';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { HomeWayBack } from '../../../packages/cli/src/adapters/update/way-back.ts';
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
import { request } from '../../../packages/core/kernel/tests/unit/host/fixtures.ts';

const results: { name: string; ok: boolean; detail: string }[] = [];
const check = (name: string, ok: boolean, detail = ''): void => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  ${detail}`}`);
};

const BUILD: Record<string, number> = { '1.2.3': 100, '1.3.0': 200 };

/** The suite's lifecycle, with a REAL kernel host behind every restart: the daemon of whichever version the install now names. */
class RealLifecycle extends FakeLifecycle {
  current: RunningHost | undefined;
  /** What the new build does to the home once it serves (it is "ended" by the updater's rollback). */
  onNewBuild: (() => void) | undefined;
  /** How many stores the new build says it refuses (on top of what the real host says). */
  newBuildRefuses = 0;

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
    const version = this.fake.running;
    if (version !== undefined) {
      if (!(await this.start(version))) this.fake.running = undefined;
      else if (version === '1.3.0') {
        // what the new build does to the home while it runs: the update will judge it and leave
        await this.stopCurrent();
        this.onNewBuild?.();
        await this.start(version);
      }
    }
    return handle;
  }

  override async probe(launched?: Parameters<FakeLifecycle['probe']>[0], at?: Parameters<FakeLifecycle['probe']>[1]) {
    const seen = await super.probe(launched, at);
    if (seen === undefined || this.current === undefined) return seen;
    const answer = await this.current.dispatch(request('GET', '/healthz'));
    const refused = (JSON.parse(answer.body) as { refusedStores?: number }).refusedStores;
    const said = seen.version === '1.3.0' ? (refused ?? 0) + this.newBuildRefuses : refused;
    return { ...seen, ...(said === undefined ? {} : { refusedStores: said }) };
  }
}

async function scenario(name: string, bad: boolean): Promise<void> {
  console.log(`\n== ${name}`);
  const root = await mkdtemp(`${tmpdir()}/fy-way-back-`);
  const home = `${root}/home`;
  try {
    const options = (buildTime: number): HostOptions => ({
      home,
      version: buildTime === 100 ? '1.2.3' : '1.3.0',
      buildTime,
      implementations: [],
      adapters: realAdapters(home, () => {}, { binary: 'fy' }),
    });
    const daemonPath = `${USER_HOME}/.nix-profile/bin/fyd`;
    const host = new FakeHost(daemonPath, '1.2.3', true);
    const lifecycle = new RealLifecycle(host, daemonPath, options);
    // build 100 starts, serves, and the owner has data: a document, and a database whose rows lie in its file
    if (!(await lifecycle.start('1.2.3'))) throw new Error('the first daemon would not start');
    await lifecycle.stopCurrent();
    await mkdir(`${home}/state/notes`, { recursive: true });
    writeFileSync(`${home}/state/notes/mine.json`, '{"keep":"me"}', { mode: 0o600 });
    const made = new Database(`${home}/state/notes/busy.sqlite`);
    made.run('CREATE TABLE t (n INTEGER)');
    for (let n = 0; n < 30; n += 1) made.run('INSERT INTO t VALUES (?)', [n]);
    made.close();
    await lifecycle.start('1.2.3');
    if (bad) {
      lifecycle.newBuildRefuses = 2; // the new daemon serves but cannot read two stores the old one read
      lifecycle.onNewBuild = () => {
        writeFileSync(`${home}/state/notes/mine.json`, '{"keep":"me","and":"written by 1.3.0"}');
        writeFileSync(`${home}/state/notes/new-store.json`, '{"added":"by 1.3.0"}');
        const changed = new Database(`${home}/state/notes/busy.sqlite`);
        changed.run('CREATE TABLE added_by_new (x TEXT)');
        changed.run('INSERT INTO t VALUES (1000)');
        changed.close();
      };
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
      wayBack: new HomeWayBack(),
    });
    await updater.update({ yes: true, report: '/r.json' });
    const report = JSON.parse(reports.written.get('/r.json') ?? '{}') as { outcome?: string; message?: string };
    console.log(`  outcome: ${report.outcome}\n  message: ${report.message}`);
    const copies = existsSync(`${home}/backups`) ? readdirSync(`${home}/backups`) : [];
    console.log(`  backups/: ${copies.join(' ') || '(nothing)'}`);
    if (!bad) {
      check('good: the update succeeded', report.outcome === 'succeeded', String(report.outcome));
      check('good: the message says where the copy of the data is', /backups\/\d{8}T/u.test(report.message ?? ''), String(report.message));
      check('good: one copy was made before the new daemon opened the home', copies.filter(n => /^\d{8}T/u.test(n)).length === 1, copies.join(','));
    } else {
      check('bad: the update says it rolled back', report.outcome === 'rolled-back', String(report.outcome));
      check(
        'bad: the sentence says the programs, the data and the serving all proved',
        /rolled back to 1\.2\.3, which is serving, and your data from before the update is back/u.test(report.message ?? ''),
        String(report.message),
      );
      check('bad: the document is what build 100 wrote', readFileSync(`${home}/state/notes/mine.json`, 'utf8') === '{"keep":"me"}');
      check('bad: what build 200 added is not in state/', !existsSync(`${home}/state/notes/new-store.json`));
      const db = new Database(`${home}/state/notes/busy.sqlite`, { readonly: true });
      const names = db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name);
      const rows = db.query<{ c: number }, []>('SELECT count(*) AS c FROM t').get()?.c;
      db.close();
      check('bad: the database is as build 100 left it (no new table, 30 rows)', names.join() === 't' && rows === 30, `${names.join()} ${rows}`);
      const aside = copies.find(n => n.startsWith('undone-'));
      check('bad: what build 200 wrote is kept aside, not deleted', aside !== undefined && existsSync(`${home}/backups/${aside}/state/notes/new-store.json`), copies.join(','));
      check('bad: the request and the journal are gone', !existsSync(`${home}/backups/put-back-request.json`) && !existsSync(`${home}/backups/put-back-journal.json`));
    }
    await lifecycle.stopCurrent();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

await scenario('good update', false);
await scenario('bad update with the way back', true);
const failed = results.filter(r => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length === 0 ? 0 : 1);
