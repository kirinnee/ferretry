/**
 * The updater guard: a failed update puts the old programs back ONLY when no stored form changed under it. Every row
 * drives the real `DaemonUpdater` over fakes; "the data" is a map a test changes, so a new build that rewrites a database is
 * one line (`host.onBringUp`).
 */
import { decodeJson } from '../../../../core/kernel/host/state/format.ts';
import { describe, it } from 'bun:test';
import should from 'should';
import { UPDATES_REPORT } from '@ferretry/plugin-updates/contract';
import type { FormEntry } from '../../../src/lib/update/forms.ts';
import { NixProfileSwitch } from '../../../src/lib/update/profile-switch.ts';
import { type DaemonUpdateOptions, DaemonUpdater } from '../../../src/lib/update/updater.ts';
import type { IDaemonPrompt } from '../../../src/lib/update/machine.ts';
import { CapturedOutput, SteppingClock } from './support.ts';
import {
  FakeFacts,
  FakeForms,
  FakeHost,
  FakeLatest,
  FakeLifecycle,
  FakePackages,
  FakeReports,
  FakeStandalone,
  FakeUpdateView,
  PROFILE_DAEMON,
  USER_HOME,
} from './fixtures.ts';

const PATHS: Readonly<Record<string, string>> = {
  homebrew: '/opt/homebrew/bin/fyd',
  'nix-profile': `${USER_HOME}/.nix-profile/bin/fyd`,
  'nix-shell': '/nix/store/0123456789abcdfghijklmnpqrsvwxyz-ferretry-1.2.3/bin/fyd',
  standalone: '/opt/fy/fyd',
};

const database = (userVersion: number, schema = 'schema-a'): FormEntry => ({ kind: 'database', userVersion, schema });
const doc = (format: number | null, ending: 'json' | 'jsonl' = 'json'): FormEntry => ({
  kind: 'document',
  ending,
  format,
});

/** A home as it really looks: a database, a JSON with a format, and files that never say one. */
const HOME: Record<string, FormEntry> = {
  'conversation/index.sqlite': database(3),
  'ferrets/registry.json': doc(2),
  'kernel/identity.json': doc(null),
  'kernel/fence-departed/a.json': doc(null),
};

class YesPrompt implements IDaemonPrompt {
  ask(): Promise<string> {
    return Promise.resolve('y');
  }
}

function harness(kind: 'standalone' | 'nix-profile' | 'nix-shell' | 'homebrew' = 'standalone', running = true) {
  const daemonPath = PATHS[kind] ?? '/usr/bin/fyd';
  const host = new FakeHost(daemonPath, '1.2.3', running);
  const packages = new FakePackages(host, daemonPath);
  const standalone = new FakeStandalone(host, daemonPath);
  const lifecycle = new FakeLifecycle(host, daemonPath);
  // The journal's phase and daemon, as the real transaction answers them (the suite's other fakes leave these out).
  Object.assign(standalone, {
    pendingState: () => Promise.resolve(standalone.phase),
    recoveryDaemon: () => Promise.resolve(standalone.journalDaemon),
  });
  const forms = new FakeForms();
  forms.disk = { entries: structuredClone(HOME) };
  const write = forms.write.bind(forms);
  forms.write = (home, file) => {
    host.trail.push(file.atStop === undefined ? 'forms:before' : 'forms:atStop');
    return write(home, file);
  };
  const out = new CapturedOutput();
  const reports = new FakeReports();
  const facts = new FakeFacts(kind);
  const prompt = new YesPrompt();
  const clock = new SteppingClock(1_000);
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
  const latest = new FakeLatest();
  const updater = new DaemonUpdater({
    home: USER_HOME,
    lifecycleForHome: () => lifecycle,
    facts,
    latest,
    packages,
    standalone,
    lifecycle,
    updateView: new FakeUpdateView([0]),
    switcher,
    reports,
    out,
    prompt,
    interactive: () => false,
    clock,
    product: 'ferretry',
    clientName: 'fy',
    daemonName: 'fyd',
    healthTimeoutMs: 5_000,
    pollMs: 500,
    lateMs: 20_000,
    forms,
  });
  const run = (flags: DaemonUpdateOptions = { yes: true, report: '/r.json' }) => updater.update(flags);
  const report = () => {
    const decoded = decodeJson(
      UPDATES_REPORT,
      'state/updates/update/report.json',
      reports.written.get('/r.json') ?? 'null',
    );
    if (!decoded.ok) throw new Error(decoded.error.sentence);
    return decoded.value;
  };
  /** What the new build does to the data while it starts. */
  const newBuildChanges = (change: (entries: Record<string, FormEntry>) => void) => {
    host.onBringUp = () => change(forms.disk.entries);
  };
  return { host, packages, standalone, lifecycle, forms, latest, out, run, report, newBuildChanges, clock };
}

const STAYED = /already changed how your data is stored/u;
const ADDED = /because new files were written since the update began/u;

describe('the updater guard — a way back only when no stored form changed', () => {
  it('writes the first look before anything is replaced, and the look at the stop before the new daemon starts', async () => {
    const h = harness();
    await h.run();
    const trail = h.host.trail;
    should(trail.indexOf('forms:before')).be.below(trail.indexOf('swap:fy,fyd'));
    should(trail.indexOf('stopped')).be.below(trail.indexOf('forms:atStop'));
    should(h.report().outcome).equal('succeeded');
    // An update that worked keeps no record of its looks.
    should(h.forms.file).equal(undefined);
  });

  it('a failed update that changed nothing puts the old one back', async () => {
    const h = harness();
    h.host.restartFailures = 1;
    await h.run();
    should(h.report().outcome).equal('rolled-back');
    should(h.host.trail).containEql('rollback:/opt/fy');
    should(h.host.running).equal('1.2.3');
  });

  it('a new build that only STARTS and then fails for another reason (new files of known kinds, files with no format) is put back', async () => {
    const h = harness();
    h.newBuildChanges(entries => {
      entries['kernel/fence-departed/b.json'] = doc(null);
      entries['kernel/fence-departed/c.json'] = doc(null);
      entries['ferrets/other.json'] = doc(2);
    });
    h.host.restartFailures = 1;
    await h.run();
    should(h.report().outcome).equal('rolled-back');
    should(h.host.running).equal('1.2.3');
  });

  it('a new build that comes up and then never answers (a taken port, a crash) is put back', async () => {
    const h = harness();
    h.newBuildChanges(entries => {
      entries['kernel/fence-departed/b.json'] = doc(null);
    });
    h.host.serveOnce = [undefined];
    await h.run();
    should(h.report().outcome).equal('rolled-back');
    should(h.host.trail).containEql('rollback:/opt/fy');
  });

  for (const [name, change, said] of [
    [
      'one database changed',
      (e: Record<string, FormEntry>) => {
        e['conversation/index.sqlite'] = database(4, 'schema-b');
      },
      /conversation\/index\.sqlite has another schema/u,
    ],
    [
      'one JSON format raised',
      (e: Record<string, FormEntry>) => {
        e['ferrets/registry.json'] = doc(3);
      },
      /ferrets\/registry\.json changed from format 2 to 3/u,
    ],
    [
      'a file that said no format now says one',
      (e: Record<string, FormEntry>) => {
        e['kernel/identity.json'] = doc(1);
      },
      /kernel\/identity\.json now says its format/u,
    ],
    [
      'a database that is gone',
      (e: Record<string, FormEntry>) => {
        delete e['conversation/index.sqlite'];
      },
      /the database conversation\/index\.sqlite is gone/u,
    ],
  ] as const) {
    it(`${name}: the new programs stay, and it says so`, async () => {
      const h = harness();
      h.newBuildChanges(change);
      h.host.restartFailures = 1;
      await h.run();
      const report = h.report();
      should(report.outcome).equal('failed');
      should(report.message).match(STAYED).and.match(said);
      should(report.message).not.match(ADDED);
      should(report.message).containEql('Nothing is lost').and.containEql('fy daemon status');
      should(h.host.trail).not.containEql('rollback:/opt/fy');
      // The update's own record is made final, so a later run does not undo it.
      should(h.standalone.calls).containEql('commit:/opt/fy');
      should(h.out.exitCode).equal(1);
    });
  }

  for (const [name, change, said] of [
    [
      'a new database',
      (e: Record<string, FormEntry>) => {
        e['mail/box.sqlite'] = database(1);
      },
      /a new database, mail\/box\.sqlite/u,
    ],
    [
      'a new file that is the first of its kind in its folder',
      (e: Record<string, FormEntry>) => {
        e['vault/keys.json'] = doc(1);
      },
      /a new kind of stored file, vault\/keys\.json in format 1/u,
    ],
  ] as const) {
    it(`${name}: the new programs stay, and it says only that something was ADDED`, async () => {
      const h = harness();
      h.newBuildChanges(change);
      h.host.restartFailures = 1;
      await h.run();
      const report = h.report();
      should(report.outcome).equal('failed');
      should(report.message).match(ADDED).and.match(said);
      should(report.message).not.match(STAYED);
      should(report.message).containEql('Nothing is lost').and.containEql('fy daemon status');
      should(h.host.trail).not.containEql('rollback:/opt/fy');
      should(h.standalone.calls).containEql('commit:/opt/fy');
      should(h.out.exitCode).equal(1);
    });
  }

  it('data changed between the first look and the stop is not hidden by the look at the stop: it stays', async () => {
    // Between the swap and the stop the service started the NEW programs by itself and they changed a database.
    const h = harness();
    const swap = h.standalone.swap.bind(h.standalone);
    h.standalone.swap = async staged => {
      await swap(staged);
      h.forms.disk.entries['conversation/index.sqlite'] = database(4, 'schema-b');
    };
    h.host.restartFailures = 1;
    await h.run();
    should(h.report().outcome).equal('failed');
    should(h.report().message)
      .match(STAYED)
      .and.match(/conversation\/index\.sqlite has another schema/u);
    should(h.host.trail).not.containEql('rollback:/opt/fy');
  });

  it('a first look that fails once and then works goes back as usual', async () => {
    const h = harness();
    h.forms.failNext = 1;
    h.host.restartFailures = 1;
    await h.run();
    should(h.report().outcome).equal('rolled-back');
    should(h.host.trail).containEql('rollback:/opt/fy');
  });

  it('a first look that fails three times is an unreadable first look: it stays', async () => {
    const h = harness();
    h.forms.failNext = 3;
    h.host.restartFailures = 1;
    await h.run();
    should(h.report().outcome).equal('failed');
    should(h.report().message).match(/could not check/u);
    should(h.host.trail).not.containEql('rollback:/opt/fy');
  });

  it('a look that cannot be made stays, and says it could not check', async () => {
    const h = harness();
    h.forms.lookFailure = 'a database would not open';
    h.host.restartFailures = 1;
    await h.run();
    should(h.report().outcome).equal('failed');
    should(h.report().message).match(/could not check whether your data was changed/u);
    should(h.report().message).not.match(ADDED);
    should(h.host.trail).not.containEql('rollback:/opt/fy');
  });

  it('a record of the first look that is damaged when it is needed stays', async () => {
    const h = harness();
    h.host.onBringUp = () => {
      h.forms.file = 'damaged';
    };
    h.host.restartFailures = 1;
    await h.run();
    should(h.report().outcome).equal('failed');
    should(h.report().message).match(/could not check/u);
    should(h.host.trail).not.containEql('rollback:/opt/fy');
  });

  it('a program that still has a database open is a reason to stay, not to guess', async () => {
    const h = harness();
    h.host.restartFailures = 1;
    h.forms.heldBy = 'a worker (process 4242) still has conversation/index.sqlite open';
    await h.run();
    should(h.report().outcome).equal('failed');
    should(h.report().message).containEql('process 4242');
    should(h.host.trail).not.containEql('rollback:/opt/fy');
  });

  it('a first look that could not be written means nothing is changed', async () => {
    const h = harness();
    h.forms.writeFailure = 'disk full';
    await h.run();
    should(h.report().outcome).equal('failed');
    should(h.report().message).match(/nothing was changed: disk full/u);
    should(h.host.trail).not.containEql('swap:fy,fyd');
  });

  it('a home with no stored data is not written into, and a failure goes back as it always did', async () => {
    const h = harness();
    h.forms.untracked = true;
    h.host.restartFailures = 1;
    await h.run();
    should(h.forms.file).equal(undefined);
    should(h.report().outcome).equal('rolled-back');
  });

  it('an old daemon that will not stop is as it was: nothing was started, the programs go back', async () => {
    const h = harness();
    h.lifecycle.stuckStop = new Error('the daemon did not stop; nothing else was started');
    await h.run();
    should(h.report().outcome).equal('rolled-back');
    should(h.forms.file).equal(undefined);
    should(h.host.trail).not.containEql('stopNew');
  });

  describe('a new build that is slow because it rewrites its data', () => {
    it('is waited for, and ends as an update that worked, never as a way back', async () => {
      const h = harness();
      h.newBuildChanges(entries => {
        entries['conversation/index.sqlite'] = database(4, 'schema-b');
      });
      h.host.lateProbes = 9;
      await h.run();
      const report = h.report();
      should(report.outcome).equal('succeeded');
      should(report.message)
        .match(/updated 1\.2\.3 → 1\.3\.0/u)
        .and.match(/first start was slow/u);
      should(h.host.running).equal('1.3.0');
      should(h.host.trail).not.containEql('rollback:/opt/fy');
      should(h.host.trail).not.containEql('stopNew');
      should(h.standalone.calls).containEql('commit:/opt/fy');
      should(report.message).match(/because it changed how your data is stored/u);
    });

    it('with a look that could not be made it says the start was slow and claims no cause: nothing was found changed', async () => {
      const h = harness();
      h.forms.lookFailure = 'a database would not open';
      h.host.lateProbes = 9;
      await h.run();
      const report = h.report();
      should(report.outcome).equal('succeeded');
      should(report.message).match(/first start was slow/u);
      should(report.message).not.match(/changed how your data is stored/u);
      should(h.host.running).equal('1.3.0');
      should(h.host.trail).not.containEql('rollback:/opt/fy');
    });

    it('with only a file ADDED it says the start was slow and claims no cause', async () => {
      const h = harness();
      h.newBuildChanges(entries => {
        entries['mail/box.sqlite'] = database(1);
      });
      h.host.lateProbes = 9;
      await h.run();
      const report = h.report();
      should(report.outcome).equal('succeeded');
      should(report.message).match(/first start was slow/u);
      should(report.message).not.match(/changed how your data is stored/u);
      should(h.host.running).equal('1.3.0');
      should(h.host.trail).not.containEql('rollback:/opt/fy');
    });

    it('never ends a rewrite that is going on, and when nothing ever answers it stays on and says so', async () => {
      const h = harness();
      h.newBuildChanges(entries => {
        entries['conversation/index.sqlite'] = database(4, 'schema-b');
      });
      h.host.lateProbes = 100_000;
      await h.run();
      should(h.report().outcome).equal('failed');
      should(h.report().message).match(STAYED).and.containEql('fy daemon status');
      should(h.host.trail).not.containEql('stopNew');
      should(h.host.trail).not.containEql('rollback:/opt/fy');
    });
  });

  describe('a slow start that has not touched the data yet', () => {
    it('is stopped, looked at once more, and put back when still nothing changed', async () => {
      const h = harness();
      h.host.lateProbes = 100_000;
      await h.run();
      should(h.report().outcome).equal('rolled-back');
      should(h.lifecycle.stopNews).equal(1);
      should(h.host.trail).containEql('rollback:/opt/fy');
    });

    it('starts the new one again and stays when the data changed between the look and the stop', async () => {
      const h = harness();
      h.host.lateProbes = 100_000;
      const stop = h.lifecycle.stopNew.bind(h.lifecycle);
      h.lifecycle.stopNew = () => {
        h.forms.disk.entries['conversation/index.sqlite'] = database(4, 'schema-b');
        return stop();
      };
      await h.run();
      should(h.report().outcome).equal('failed');
      should(h.report().message).match(STAYED);
      should(h.host.trail.filter(step => step === 'restart')).have.length(2);
      should(h.host.trail).not.containEql('rollback:/opt/fy');
    });

    it('stays when the new daemon will not stop', async () => {
      const h = harness();
      h.host.lateProbes = 100_000;
      h.lifecycle.stopFailure = 'it ignored the stop';
      await h.run();
      should(h.report().outcome).equal('failed');
      should(h.report().message)
        .match(/would not stop/u)
        .and.match(/could not check/u);
      should(h.host.trail).not.containEql('rollback:/opt/fy');
    });

    it('is tried once more with the daemon stopped when only the look failed while it ran', async () => {
      const h = harness();
      h.host.lateProbes = 100_000;
      // Two looks fail (a copy torn while a daemon writes), the third works: nothing changed, so it goes back.
      h.host.onBringUp = () => {
        h.forms.failNext = 3;
      };
      await h.run();
      should(h.report().outcome).equal('rolled-back');
      should(h.lifecycle.stopNews).equal(1);
    });
  });

  describe('every other way back keeps the rule', () => {
    it('nix profile: changed data leaves the profile on the new generation', async () => {
      const h = harness('nix-profile');
      h.newBuildChanges(entries => {
        entries['ferrets/registry.json'] = doc(3);
      });
      h.host.restartFailures = 1;
      await h.run();
      should(h.report().outcome).equal('failed');
      should(h.host.trail).not.containEql('nix-rollback');
      should(h.report().message).match(STAYED);
    });

    it('nix profile: unchanged data rolls the profile back', async () => {
      const h = harness('nix-profile');
      h.host.restartFailures = 1;
      await h.run();
      should(h.report().outcome).equal('rolled-back');
      should(h.host.trail).containEql('nix-rollback');
    });

    it('nix shell (the install path): changed data does not point the service back at the old store path', async () => {
      const h = harness('nix-shell');
      h.lifecycle.executables.add(PROFILE_DAEMON);
      h.newBuildChanges(entries => {
        entries['conversation/index.sqlite'] = database(4, 'schema-b');
      });
      h.host.restartFailures = 1;
      await h.run({ yes: true, switchToProfile: true, report: '/r.json' });
      should(h.report().outcome).equal('failed');
      should(h.host.trail.filter(step => step.startsWith('install:'))).deepEqual([`install:${PROFILE_DAEMON}`]);
    });

    it('Homebrew: changed data says the new version stays instead of sending a person to recover by hand', async () => {
      const h = harness('homebrew');
      h.newBuildChanges(entries => {
        entries['conversation/index.sqlite'] = database(4, 'schema-b');
      });
      h.host.restartFailures = 1;
      await h.run();
      should(h.report().outcome).equal('failed');
      should(h.report().message)
        .match(STAYED)
        .and.not.match(/recover by hand/u);
    });
  });

  describe('an update that was cut short is put back by the same rule', () => {
    /** The first update ran; a power cut left its journal, and the home's daemon may have been started by the service since. */
    async function cutShort(options: { changed: boolean; file: 'kept' | 'missing' | 'damaged' }) {
      const h = harness();
      await h.run();
      h.host.trail.length = 0;
      h.standalone.calls.length = 0;
      h.standalone.phase = 'activated';
      h.standalone.recovers = true;
      h.forms.file =
        options.file === 'missing'
          ? undefined
          : options.file === 'damaged'
            ? 'damaged'
            : { format: 1, before: { entries: structuredClone(HOME) } };
      h.forms.disk = { entries: structuredClone(HOME) };
      if (options.changed) h.forms.disk.entries['conversation/index.sqlite'] = database(4, 'schema-b');
      // The service started the NEW programs after the boot, with no look: the new daemon serves.
      h.host.running = '1.3.0';
      return h;
    }

    it('(a) cut before the new one started: nothing changed, the old programs go back', async () => {
      const h = await cutShort({ changed: false, file: 'kept' });
      await h.run();
      should(h.standalone.calls).containEql('recover:/opt/fy');
      should(h.standalone.calls).not.containEql('settle:/opt/fy');
    });

    it('(b) cut after the new one started and changed a database: the new programs stay, and it says so', async () => {
      const h = await cutShort({ changed: true, file: 'kept' });
      await h.run();
      should(h.standalone.calls).containEql('settle:/opt/fy');
      should(h.standalone.calls).not.containEql('recover:/opt/fy');
      should(h.report().outcome).equal('failed');
      should(h.report().message)
        .match(/earlier update/u)
        .and.match(STAYED);
      // The daemon this run stopped to look at the data serves again, on the programs that stay.
      should(h.host.running).equal('1.3.0');
    });

    it('with no record of the first look, it stays', async () => {
      const h = await cutShort({ changed: false, file: 'missing' });
      await h.run();
      should(h.standalone.calls).not.containEql('recover:/opt/fy');
      should(h.report().message).match(/no record of how your data was stored/u);
    });

    it('with a record that cannot be read, it stays', async () => {
      const h = await cutShort({ changed: false, file: 'damaged' });
      await h.run();
      should(h.standalone.calls).not.containEql('recover:/opt/fy');
      should(h.report().outcome).equal('failed');
    });

    it('a daemon that will not stop stays, and does not guess', async () => {
      const h = await cutShort({ changed: false, file: 'kept' });
      h.lifecycle.stopFailure = 'it ignored the stop';
      await h.run();
      should(h.standalone.calls).not.containEql('recover:/opt/fy');
      should(h.report().message).match(/would not stop/u);
    });

    it('a half-swapped set whose staged files are gone says so and names the installer line', async () => {
      const h = await cutShort({ changed: true, file: 'kept' });
      h.standalone.settleAnswer = { ok: false, why: 'the staged fyd is gone and fyd is still the old one' };
      await h.run();
      should(h.standalone.calls).not.containEql('recover:/opt/fy');
      const message = h.report().message;
      should(message)
        .match(/a mix of old and new/u)
        .and.match(/staged fyd is gone/u);
      should(message).containEql('curl -fsSL').and.containEql('install.sh');
    });

    it('a half-swapped set when the newest release cannot be found names where to find the installer', async () => {
      const h = await cutShort({ changed: true, file: 'kept' });
      h.standalone.settleAnswer = { ok: false, why: 'the staged fyd is gone and fyd is still the old one' };
      h.latest.latest = () => Promise.reject(new Error('offline'));
      await h.run();
      should(h.report().message).match(/the installer from https:\/\/github\.com\/.+\/releases/u);
    });

    it('the daemon stopped to look is told when it will not start again, and the new programs still stay', async () => {
      const h = await cutShort({ changed: true, file: 'kept' });
      h.lifecycle.restart = () => Promise.reject(new Error('it would not start'));
      await h.run();
      should(h.report().outcome).equal('failed');
      should(h.report().message)
        .match(/earlier update/u)
        .and.containEql('It did not start again: it would not start');
      should(h.standalone.calls).not.containEql('recover:/opt/fy');
    });
  });

  describe('records the guard keeps beside an update', () => {
    it('a record of the looks that cannot be removed after an update that worked does not change the answer', async () => {
      const h = harness();
      h.forms.clear = () => Promise.reject(new Error('read-only file system'));
      await h.run();
      should(h.report().outcome).equal('succeeded');
    });

    it('a record of the first look that is gone when the old daemon is stopped is never taken for a clean one: it stays', async () => {
      const h = harness();
      h.forms.read = () => Promise.resolve(undefined);
      h.host.restartFailures = 1;
      await h.run();
      should(h.report().outcome).equal('failed');
      should(h.report().message).match(/could not check/u);
      should(h.host.trail).not.containEql('rollback:/opt/fy');
    });

    it('the new daemon that changed data and will not start again says so, and stays', async () => {
      const h = harness();
      h.host.lateProbes = 100_000;
      const stop = h.lifecycle.stopNew.bind(h.lifecycle);
      h.lifecycle.stopNew = () => {
        h.forms.disk.entries['conversation/index.sqlite'] = database(4, 'schema-b');
        return stop();
      };
      const restart = h.lifecycle.restart.bind(h.lifecycle);
      let starts = 0;
      h.lifecycle.restart = options => {
        starts += 1;
        return starts > 1 ? Promise.reject(new Error('it would not start')) : restart(options);
      };
      await h.run();
      should(h.report().outcome).equal('failed');
      should(h.report().message).match(STAYED).and.containEql('It did not start again: it would not start');
      should(h.host.trail).not.containEql('rollback:/opt/fy');
    });

    it('when it cannot be written down that the new version stays, it says that too', async () => {
      const h = harness();
      h.newBuildChanges(entries => {
        entries['ferrets/registry.json'] = doc(3);
      });
      h.host.restartFailures = 1;
      h.standalone.commit = () => Promise.reject(new Error('disk full'));
      await h.run();
      should(h.report().outcome).equal('failed');
      should(h.report().message)
        .match(STAYED)
        .and.containEql('It could not be written down that the new version stays: disk full');
    });
  });
});
