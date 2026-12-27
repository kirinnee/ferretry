/** A preview update's script on a real bash: which file it is, what it is told, and that nothing of it stays. */
import { afterAll, describe, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TerminalIo } from '@ferretry/kernel/manifest';
import { homeCopies, previewUpdate, runPreviewScript } from '../../src/adapters/update/preview.ts';
import type { DaemonUpdateOptions, DaemonUpdaterDeps } from '../../src/lib/update/updater.ts';

const directories: string[] = [];
afterAll(async () => {
  for (const directory of directories) await rm(directory, { recursive: true, force: true });
});
async function scratch(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'fy-preview-run-'));
  directories.push(directory);
  return directory;
}

describe('runPreviewScript', () => {
  test('runs the script of this program with the listed variables only, says each line, and leaves no file behind', async () => {
    const home = await scratch();
    const bin = await scratch();
    // The first program both scripts ask is `uname`: this one notes how it was called, and says another system, so nothing more runs.
    await writeFile(
      join(bin, 'uname'),
      `#!/bin/bash\nenv >'${home}/env'\ntr '\\0' ' ' </proc/$PPID/cmdline >'${home}/called'\nstat -c %a "$(tr '\\0' '\\n' </proc/$PPID/cmdline | sed -n 3p)" >'${home}/mode'\necho Plan9\n`,
    );
    await chmod(join(bin, 'uname'), 0o755);
    const said: string[] = [];
    const code = await runPreviewScript(
      { script: 'update.sh', args: [], bin, variables: { FY_UPDATE_STAMP: '7' } },
      {
        HOME: home,
        PATH: `/usr/bin:${bin}:/bin:${bin}`,
        BASH_ENV: '/tmp/other',
        FY_INSTALL_RELEASES_URL: 'https://elsewhere.example',
        FY_DAEMON_BIN: '/tmp/other',
      },
      line => said.push(line),
    );
    expect(code).toBe(1);
    expect(said).toContain('❌ this line is for Linux');
    expect(said.at(-1)).toBe('❌ NOT done. Nothing was changed.');
    // `uname` runs in a subshell of the script, whose command line is the script's own.
    const called = (await readFile(join(home, 'called'), 'utf8')).trim().split(' ');
    expect(called.slice(0, 2)).toEqual(['bash', '-p']);
    expect((await readFile(join(home, 'mode'), 'utf8')).trim()).toBe('600');
    const file = called[2] ?? '';
    expect(file).toEndWith('/update.sh');
    expect(await Bun.file(file).exists()).toBe(false);
    const environment = await readFile(join(home, 'env'), 'utf8');
    expect(environment).toContain('FY_UPDATE_STAMP=7');
    expect(environment).toContain(`PATH=${bin}:/usr/bin:/bin`);
    expect(environment).not.toMatch(/elsewhere|FY_DAEMON_BIN|BASH_ENV/u);
  });
});

describe('previewUpdate', () => {
  const COMMIT = 'a'.repeat(40);
  /** A computer whose installed programs stand in a folder of this test, and a GitHub that answers what the case says. */
  async function computer(answer: () => Promise<Response>, platform = 'linux', daemon: DaemonAnswer = {}) {
    const home = await scratch();
    const bin = join(home, '.local/bin');
    await mkdir(bin, { recursive: true });
    // Its `uname` says another system, so the script ends at its first step.
    await writeFile(join(bin, 'uname'), '#!/bin/bash\necho Plan9\n');
    await chmod(join(bin, 'uname'), 0o755);
    const said: string[] = [];
    const reports: string[] = [];
    const asked: string[] = [];
    const facts = {
      product: 'ferretry',
      compiled: true,
      launchedPath: join(bin, 'fyd'),
      resolvedPath: join(bin, 'fyd'),
      homeDirectory: home,
      platform,
    };
    const machine = {
      clientName: 'fy',
      prompt: { ask: async () => 'y' },
      interactive: () => true,
      reports: { writePrivate: async (_path: string, body: string) => void reports.push(body) },
      clock: { now: () => Date.parse('2026-12-26T16:00:00.000Z') },
      facts: { facts: async () => facts },
      lifecycle: {
        installed: () => ({}),
        probe: async () => (daemon.runs === true ? { version: '5.0.0' } : undefined),
      },
      updateView: {
        view: async () => {
          asked.push('view');
          return daemon.view;
        },
      },
    } as unknown as DaemonUpdaterDeps;
    const io = {
      out: (text: string) => said.push(text),
      err: (text: string) => said.push(text),
    } as unknown as TerminalIo;
    const inputs = {
      environment: { HOME: home, PATH: '/usr/bin:/bin' },
      home: join(home, '.ferretry'),
      version: '5.0.0',
      io,
    };
    const update = async (options: DaemonUpdateOptions, previewBuild = true) =>
      await previewUpdate(options, machine, { ...inputs, fetcher: answer }, previewBuild);
    return { update, said, reports, asked, bin, home };
  }
  /** The daemon that runs before the update, and its view; none runs when absent. */
  interface DaemonAnswer {
    readonly runs?: boolean;
    readonly view?: { readonly removeOldCopies?: boolean; readonly settled?: boolean };
  }
  const there = async () => new Response(`commit=${COMMIT}\nstamp=9999999999\n`);

  test('a release build is not the preview: the updater of releases goes on', async () => {
    const it = await computer(there);
    expect(await it.update({ check: true }, false)).toBeUndefined();
    expect(it.said).toEqual([]);
  });

  test('looks at preview.txt, and says so when it cannot', async () => {
    const words = async (answer: () => Promise<Response>) => {
      const it = await computer(answer);
      expect(await it.update({ check: true })).toBe(0);
      return it.said.join('');
    };
    expect(await words(there)).toBe('A newer preview is there. fy update puts it in.\n');
    const unknown = 'Could not read which preview is the newest one. Try again in a few minutes.\n';
    expect(await words(async () => new Response('gone', { status: 404 }))).toBe(unknown);
    expect(await words(async () => Promise.reject(new Error('offline')))).toBe(unknown);
  });

  test('asks, runs the script of this program on this computer, and writes what it said into the report', async () => {
    const it = await computer(there);
    expect(await it.update({ report: '/r.json' })).toBe(1);
    expect(JSON.parse(it.reports[0] ?? '{}')).toMatchObject({
      outcome: 'failed',
      message: 'this line is for Linux. Nothing was changed.',
      finishedAt: '2026-12-26T16:00:00.000Z',
    });
  });

  test('old copies go only when the daemon that runs says so and has run for ten minutes; one that is off is not asked', async () => {
    const wants = { removeOldCopies: true, settled: true };
    const announced = async (daemon: DaemonAnswer) => {
      // This `uname` lets the script say its steps' variable before it ends.
      const it = await computer(there, 'linux', daemon);
      await writeFile(join(it.bin, 'uname'), '#!/bin/bash\necho "$FY_UPDATE_OLD_COPIES" >"$HOME/told"\necho Plan9\n');
      expect(await it.update({ yes: true })).toBe(1);
      return [(await readFile(join(it.home, 'told'), 'utf8')).trim() !== '', it.asked.length];
    };
    expect(await announced({ runs: true, view: wants })).toEqual([true, 1]);
    expect(await announced({ runs: true, view: { ...wants, settled: false } })).toEqual([false, 1]);
    expect(await announced({ runs: true, view: { ...wants, removeOldCopies: false } })).toEqual([false, 1]);
    expect(await announced({ runs: true, view: { settled: true } })).toEqual([false, 1]);
    expect(await announced({ runs: true })).toEqual([false, 1]);
    expect(await announced({ view: wants })).toEqual([false, 0]);
  });

  test('a Mac gets its line on the error side', async () => {
    const it = await computer(there, 'darwin');
    expect(await it.update({ yes: true })).toBe(69);
    expect(it.said.join('')).toContain('On a Mac, update with this line.');
  });
});

describe('homeCopies', () => {
  test('counts the copies the scripts made beside this home, and nothing else', async () => {
    const parent = await scratch();
    const home = join(parent, '.ferretry');
    for (const name of [
      '.ferretry',
      '.ferretry-before-20261226-080000',
      '.ferretry-before-20261227-080000',
      '.ferretry-before-20261227-080000.part',
      '.ferretry5-before-20261227-080000',
    ]) {
      await mkdir(join(parent, name));
      await writeFile(join(parent, name, 'data'), 'x'.repeat(300_000));
    }
    const copies = await homeCopies(home);
    expect(copies.count).toBe(2);
    expect(copies.kilobytes).toBeGreaterThanOrEqual(580);
    expect(copies.kilobytes).toBeLessThan(700);
    expect(copies.unmarked).toEqual({ count: copies.count, kilobytes: copies.kilobytes });
    expect((await readdir(parent)).length).toBe(5);
    // The mark a newer update writes beside its copy: only the other one is from an older version.
    await writeFile(join(parent, '.ferretry-before-20261227-080000.update-copy'), '1\n1\n1\n');
    const marked = await homeCopies(home);
    expect([marked.count, marked.unmarked?.count]).toEqual([2, 1]);
    const none = { count: 0, kilobytes: 0 };
    expect(await homeCopies(join(await scratch(), '.ferretry'))).toEqual({ ...none, unmarked: none });
  });
});
