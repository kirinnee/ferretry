import { describe, expect, test } from 'bun:test';
import { UpdateReportSchema, type PreviewWay } from '@ferretry/plugin-updates/contract';
import {
  copiesSentence,
  type PreviewJob,
  type PreviewUpdateDeps,
  previewWayFor,
  updatePreview,
} from '../../../src/lib/update/preview.ts';
import type { DaemonUpdateOptions } from '../../../src/lib/update/updater.ts';

const INSTALLER: PreviewWay = { kind: 'installer', bin: '/home/anna/.local/bin' };

function machine(
  over: Partial<PreviewUpdateDeps> & {
    readonly script?: { code: number; lines: string[] };
    readonly answer?: string;
  } = {},
) {
  const said: string[] = [];
  const jobs: PreviewJob[] = [];
  const reports: { path: string; body: string }[] = [];
  const script = over.script ?? {
    code: 0,
    lines: [
      '⬇️  Downloading',
      '✅ Ferretry is updated. The copy from before is at /home/anna/.ferretry-before-20261226-080000.',
    ],
  };
  const deps: PreviewUpdateDeps = {
    own: { stamp: 100, version: '5.0.0' },
    clientName: 'fy',
    macLine: 'curl the installer',
    newest: async () => ({ commit: 'a'.repeat(40), stamp: 200 }),
    run: async (job, say) => {
      jobs.push(job);
      for (const line of script.lines) say(line);
      return script.code;
    },
    copies: async () => ({ count: 2, kilobytes: 3 * 1024 * 1024 }),
    mayRemoveOldCopies: async () => false,
    writeReport: async (path, body) => void reports.push({ path, body }),
    ask: async () => over.answer ?? 'y',
    interactive: true,
    out: line => void said.push(line),
    err: line => void said.push(line),
    nowMs: () => Date.parse('2026-12-26T16:00:00.000Z'),
    ...over,
  };
  const run = async (options: DaemonUpdateOptions, way: PreviewWay = INSTALLER) =>
    await updatePreview(way, options, deps);
  return {
    run,
    said,
    jobs,
    reports,
    report: () => {
      const { format: _format, ...rest } = JSON.parse(reports[0]?.body ?? '{}') as Record<string, unknown>;
      return UpdateReportSchema.parse(rest);
    },
  };
}

describe('fy update on a preview build', () => {
  test('from the app: the script for this install, with the stamp of this build, and its last line in the report', async () => {
    const it = machine({ interactive: false });
    expect(await it.run({ yes: true, report: '/r.json' })).toBe(0);
    expect(it.jobs).toEqual([
      { script: 'update.sh', args: [], bin: '/home/anna/.local/bin', variables: { FY_UPDATE_STAMP: '100' } },
    ]);
    expect(it.report()).toMatchObject({
      outcome: 'succeeded',
      message:
        'Ferretry is updated. The copy from before is at /home/anna/.ferretry-before-20261226-080000. There are 2 copies of your data now, 3.0 GB together. Nothing deletes them.',
    });
  });

  test('the owner lets old copies go: said to the script and in the last line, and the clean-up runs after a good update', async () => {
    const it = machine({ mayRemoveOldCopies: async () => true });
    expect(await it.run({ yes: true, report: '/r.json' })).toBe(0);
    const words = 'Old copies are deleted after an update: the newest 3 stay, and one at least a day old.';
    expect(it.jobs).toEqual([
      {
        script: 'update.sh',
        args: [],
        bin: '/home/anna/.local/bin',
        variables: { FY_UPDATE_STAMP: '100', FY_UPDATE_OLD_COPIES: words },
      },
      { script: 'old-copies.sh', args: [], bin: '/home/anna/.local/bin', variables: {} },
    ]);
    expect(it.report().message).toEndWith(`There are 2 copies of your data now, 3.0 GB together. ${words}`);
  });

  test('no clean-up after an update that failed, nor when nobody could say whether the owner wants it', async () => {
    const failed = machine({ mayRemoveOldCopies: async () => true, script: { code: 1, lines: ['❌ NOT done.'] } });
    expect(await failed.run({ yes: true })).toBe(1);
    const unknown = machine({ mayRemoveOldCopies: async () => Promise.reject(new Error('no daemon')) });
    expect(await unknown.run({ yes: true })).toBe(0);
    for (const it of [failed, unknown]) expect(it.jobs.map(job => job.script)).toEqual(['update.sh']);
    expect(unknown.said.at(-1)).toEndWith('Nothing deletes them.');
  });

  test('a clean-up that fails or cannot start changes nothing about the update: one line more', async () => {
    for (const ends of [async () => 1, async () => Promise.reject(new Error('no bash'))]) {
      const it = machine({
        mayRemoveOldCopies: async () => true,
        run: async (job, say) => {
          if (job.script === 'old-copies.sh') return await ends();
          say('✅ Ferretry is updated.');
          return 0;
        },
      });
      expect(await it.run({ yes: true, report: '/r.json' })).toBe(0);
      expect(it.report().outcome).toBe('succeeded');
      expect(it.said.join('\n')).toContain('The next update tries again.');
    }
  });

  test('a script that failed is a failed report with its own reason', async () => {
    const it = machine({
      script: {
        code: 1,
        lines: ['❌ not enough free disk space: 9 MB needed', '', '❌ NOT done. Nothing was changed.'],
      },
      copies: async () => ({ count: 0, kilobytes: 0 }),
    });
    expect(await it.run({ yes: true, report: '/r.json' })).toBe(1);
    expect(it.report()).toMatchObject({
      outcome: 'failed',
      message: 'not enough free disk space: 9 MB needed. Nothing was changed.',
    });
  });

  test('a last line without its full stop gets one before the copies are counted', async () => {
    const it = machine({
      script: { code: 0, lines: ['✅ Ferretry is updated. The copy is at /home/anna/.ferretry-before-1'] },
    });
    await it.run({ yes: true, report: '/r.json' });
    expect(it.report().message).toStartWith(
      'Ferretry is updated. The copy is at /home/anna/.ferretry-before-1. There are 2 copies',
    );
  });

  test('a script that cannot be started is said and reported', async () => {
    const it = machine({ run: async () => Promise.reject(new Error('no bash')) });
    expect(await it.run({ yes: true, report: '/r.json' })).toBe(1);
    expect(it.report().message).toBe('The update could not start: no bash');
  });

  test('nobody confirmed: nothing runs', async () => {
    const no = machine({ answer: 'n' });
    expect(await no.run({})).toBe(1);
    const quiet = machine({ interactive: false });
    expect(await quiet.run({})).toBe(1);
    expect([...no.jobs, ...quiet.jobs]).toEqual([]);
  });

  test('--check says behind, newest or not known, and never that all is well when it could not look', async () => {
    const words = async (stamp: number | undefined): Promise<string> => {
      const it = machine({ newest: async () => (stamp === undefined ? undefined : { commit: 'a'.repeat(40), stamp }) });
      expect(await it.run({ check: true })).toBe(0);
      expect(it.jobs).toEqual([]);
      return it.said.join('\n');
    };
    expect(await words(200)).toBe('A newer preview is there. fy update puts it in.');
    expect(await words(100)).toBe('You have the newest preview.');
    expect(await words(undefined)).toBe('Could not read which preview is the newest one. Try again in a few minutes.');
  });

  test('--check for a program, and on a computer that is updated by hand', async () => {
    const json = machine();
    await json.run({ check: true, json: true });
    expect(JSON.parse(json.said[0] ?? '')).toEqual({ preview: true, behind: true, way: 'installer' });
    for (const [on, words] of [
      ['mac-nix', 'On a Mac with Nix: stop the daemon with fy daemon stop'],
      ['other', 'the way it was installed'],
    ] as const) {
      const it = machine();
      await it.run({ check: true }, { kind: 'line', on });
      expect(it.said.join('\n')).toContain(words);
    }
  });

  test('a script that says nothing at its end is not called an update that worked without saying so', async () => {
    const none = { count: 0, kilobytes: 0 };
    const quiet = machine({ script: { code: 7, lines: ['…'] }, copies: async () => none });
    await quiet.run({ yes: true, report: '/r.json' });
    expect(quiet.report().message).toBe('The update ended without saying how.');
    const good = machine({ script: { code: 0, lines: [] }, copies: async () => Promise.reject(new Error('gone')) });
    await good.run({ yes: true, report: '/r.json' });
    expect(good.report().message).toBe('Ferretry is updated.');
  });

  test('a Nix entry runs the other script, for that entry', async () => {
    const it = machine();
    await it.run({ yes: true }, { kind: 'nix', bin: '/home/anna/.nix-profile/bin', entry: 'v5' });
    expect(it.jobs[0]).toMatchObject({ script: 'nix-update.sh', args: ['update', 'v5'] });
  });

  test('a Mac is told its line, and nothing runs', async () => {
    const it = machine();
    expect(await it.run({ yes: true }, { kind: 'line', on: 'mac' })).toBe(69);
    expect(it.said.join('\n')).toContain('curl the installer');
    expect(it.jobs).toEqual([]);
  });

  test('a release, and a person who names a version, go on to the updater of releases', () => {
    const facts = {
      product: 'ferretry',
      compiled: true,
      launchedPath: '/home/anna/.local/bin/fyd',
      resolvedPath: '/home/anna/.local/bin/fyd',
      homeDirectory: '/home/anna',
      platform: 'linux',
    };
    const method = { kind: 'standalone', directory: '/home/anna/.local/bin' } as const;
    expect(previewWayFor({}, facts, method, true)).toEqual(INSTALLER);
    expect(previewWayFor({}, facts, method, false)).toBeUndefined();
    expect(previewWayFor({ to: '5.1.0' }, facts, method, true)).toBeUndefined();
  });

  test('copies of an older version are named with their size when the others go: nothing deletes them', () => {
    const all = { count: 5, kilobytes: 5 * 1024 };
    expect(copiesSentence({ ...all, unmarked: { count: 2, kilobytes: 2 * 1024 } }, true)).toEndWith(
      'one at least a day old. 2 copies, 2 MB together, are from an older version: they stay until you delete them.',
    );
    expect(copiesSentence({ ...all, unmarked: { count: 1, kilobytes: 1024 } }, true)).toEndWith(
      '1 copy, 1 MB, is from an older version: it stays until you delete it.',
    );
    expect(copiesSentence({ ...all, unmarked: { count: 0, kilobytes: 0 } }, true)).toEndWith('one at least a day old.');
  });

  test('the copies are counted in words', () => {
    expect(copiesSentence({ count: 1, kilobytes: 5 * 1024 })).toBe(
      'There is 1 copy of your data now, 5 MB. Nothing deletes it.',
    );
    expect(copiesSentence({ count: 0, kilobytes: 0 })).toBeUndefined();
  });
});
