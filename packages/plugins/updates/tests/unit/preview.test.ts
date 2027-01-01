import { describe, expect, test } from 'bun:test';
import type { ApiRequest, CallContext, PreviewRun } from '@ferretry/kernel/contract';
import { deviceStanding, ferretStanding, ownerStanding } from '@ferretry/core-gate/contract/testing';
import {
  classifyInstallMethod,
  followsPreviewBranch,
  type InstallFacts,
  parsePreviewText,
  type PreviewWay,
  previewWay,
  type UpdateReport,
} from '../../contract/index.ts';
import { PreviewUpdates, type PreviewUpdatesOptions } from '../../daemon/lib/preview.ts';
import { previewRoutes } from '../../daemon/lib/routes.ts';
import manifest from '../../manifest.ts';

const HOME = '/home/anna';
const COMMIT = 'a'.repeat(40);
const INSTALLED: InstallFacts = {
  product: 'ferretry',
  compiled: true,
  launchedPath: `${HOME}/.local/bin/fyd`,
  resolvedPath: `${HOME}/.local/bin/fyd`,
  homeDirectory: HOME,
  platform: 'linux',
};
const NIX: InstallFacts = {
  ...INSTALLED,
  launchedPath: `${HOME}/.nix-profile/bin/fyd`,
  resolvedPath: '/nix/store/0123456789abcdfghijklmnpqrsvwxyz-ferretry-5.0.0/bin/fyd',
  nixProfileElement: 'v5',
  nixProfileUrl: 'github:kirinnee/ferretry/rebuild%2Fpreview',
};
const wayOf = (facts: InstallFacts, previewBuild = true): PreviewWay | undefined =>
  previewWay(facts, classifyInstallMethod(facts), previewBuild);

describe('which build is the newest preview', () => {
  test('is said by a whole commit and the stamp beside it', () => {
    expect(parsePreviewText(`commit=${COMMIT}\nstamp=1798300000\nversion=5.0.0\n`)).toEqual({
      commit: COMMIT,
      stamp: 1_798_300_000,
    });
    expect(parsePreviewText(`commit=${COMMIT}\nstamp=1798300000\nversion=5.0.0\nnumber=69.13\n`)?.number).toBe('69.13');
    // A number nobody can read takes nothing else away.
    expect(parsePreviewText(`commit=${COMMIT}\nstamp=1798300000\nnumber=soon\n`)).toEqual({
      commit: COMMIT,
      stamp: 1_798_300_000,
    });
    for (const text of [
      `commit=${COMMIT}\nversion=5.0.0\n`,
      `commit=${COMMIT}\nstamp=0`,
      'commit=abc\nstamp=1798300000',
      '<html>',
      '',
    ])
      expect(parsePreviewText(text)).toBeUndefined();
  });
});

describe('which way this computer is updated', () => {
  test('the installer folder of a preview build, a Nix entry that follows the branch, and a line for the rest', () => {
    expect(wayOf(INSTALLED)).toEqual({ kind: 'installer', bin: `${HOME}/.local/bin` });
    expect(wayOf(NIX, false)).toEqual({ kind: 'nix', bin: `${HOME}/.nix-profile/bin`, entry: 'v5' });
    expect(wayOf({ ...INSTALLED, platform: 'darwin' })).toEqual({ kind: 'line', on: 'mac' });
    expect(wayOf({ ...NIX, platform: 'darwin' })).toEqual({ kind: 'line', on: 'mac-nix' });
    const elsewhere = `${HOME}/.ferretry5-bin/current/fyd`;
    expect(wayOf({ ...INSTALLED, launchedPath: elsewhere, resolvedPath: elsewhere })).toEqual({
      kind: 'line',
      on: 'other',
    });
  });

  test('a release build and a Nix entry that follows anything else never take the unsigned preview', () => {
    expect(wayOf(INSTALLED, false)).toBeUndefined();
    expect(wayOf({ ...NIX, nixProfileUrl: 'github:kirinnee/ferretry' })).toBeUndefined();
    expect(wayOf({ ...NIX, nixProfileUrl: undefined })).toBeUndefined();
  });

  test('an entry follows the branch in every form Nix keeps its address in, and in no other repository', () => {
    for (const url of [
      'github:kirinnee/ferretry/rebuild%2Fpreview',
      'github:kirinnee/ferretry/rebuild/preview',
      'github:kirinnee/ferretry?ref=rebuild/preview',
      'git+https://github.com/kirinnee/ferretry?ref=rebuild/preview',
      'git+https://github.com/kirinnee/ferretry.git?ref=refs/heads/rebuild/preview&shallow=1',
    ])
      expect([url, followsPreviewBranch(url)]).toEqual([url, true]);
    for (const url of [
      undefined,
      'github:kirinnee/ferretry',
      'github:kirinnee/ferretry/main',
      'github:somebody/ferretry/rebuild%2Fpreview',
      'git+https://github.com/somebody/ferretry?ref=rebuild/preview',
      'git+https://github.com/kirinnee/ferretry?ref=main',
      'path:/home/anna/github:kirinnee/ferretry/rebuild/preview',
    ])
      expect([url, followsPreviewBranch(url)]).toEqual([url, false]);
  });
});

const T0 = Date.parse('2026-12-26T16:00:00.000Z');
const report = (outcome: UpdateReport['outcome'], finishedAt = '2026-12-26T16:01:00.000Z'): UpdateReport =>
  ({ from: '5.0.0', target: '5.0.0', outcome, message: 'x', finishedAt }) as UpdateReport;

function updates(
  over: Partial<PreviewUpdatesOptions> & {
    readonly facts?: InstallFacts;
    readonly unitName?: string;
    readonly disk?: { readonly starts: readonly number[] | 'damaged' };
  } = {},
) {
  const world = {
    now: T0,
    newest: { commit: COMMIT, stamp: 200 } as Awaited<ReturnType<PreviewUpdatesOptions['newest']>>,
    asked: 0,
    launched: 0,
    behindHeard: 0,
    run: undefined as PreviewRun | undefined,
    report: undefined as UpdateReport | undefined,
    /** What is on the disk: it outlives a daemon. `'damaged'`: a file that cannot be read. */
    starts: (over.disk?.starts ?? []) as readonly number[] | 'damaged',
    /** How many starts were on the disk at the moment of each launch. */
    keptAtLaunch: [] as number[],
    warned: [] as string[],
  };
  const it = new PreviewUpdates({
    stamp: 100,
    previewBuild: true,
    checks: true,
    install: { facts: async () => over.facts ?? INSTALLED },
    unit: async () => over.unitName ?? 'fyd.service',
    newest: async () => {
      world.asked += 1;
      return world.newest;
    },
    documents: {
      readReport: async () => world.report,
      removeReport: async () => {
        world.report = undefined;
      },
    },
    presses: {
      read: async () => (world.starts === 'damaged' ? undefined : world.starts),
      write: async starts => {
        // As the real state port: a file that cannot be read is never written over.
        if (world.starts === 'damaged') throw new Error('state/updates/update/presses.json is damaged');
        world.starts = starts;
      },
      // As the real adapter: the damaged file is removed, then written whole.
      replaceDamaged: async starts => {
        world.starts = starts;
      },
    },
    log: { warn: (message, fields) => void world.warned.push(`${message} ${JSON.stringify(fields)}`) },
    launcher: {
      launch: async () => {
        world.launched += 1;
        world.keptAtLaunch.push(world.starts.length);
        world.run = { at: new Date(world.now).toISOString(), alive: true };
        return { kind: 'started' };
      },
      run: async () => world.run,
    },
    clock: { now: () => world.now },
    onBehind: () => {
      world.behindHeard += 1;
    },
    ...over,
  });
  return { it, world };
}

/** The version that runs and the newest one, as the door ends with them. */
const BUILDS = '"runs":{"at":"1970-01-01T00:01:40.000Z"},"newest":{"at":"1970-01-01T00:03:20.000Z"}';

describe('the door of a computer on the preview', () => {
  test('it names the version that runs and the newest one, each by its number and when it was made', async () => {
    const { it, world } = updates({ number: '69.12' });
    world.newest = { commit: COMMIT, stamp: 200, number: '69.13' };
    expect(await it.door()).toMatchObject({
      runs: { number: '69.12', at: '1970-01-01T00:01:40.000Z' },
      newest: { number: '69.13', at: '1970-01-01T00:03:20.000Z' },
    });
  });

  test('it names nothing that is not known: GitHub not reached, a run from source, a computer that does not follow the preview', async () => {
    const unreached = updates({ number: '69.12' });
    unreached.world.newest = undefined;
    expect(await unreached.it.door()).not.toHaveProperty('newest');
    expect(await updates({ stamp: 0 }).it.door()).not.toHaveProperty('runs');
    const release = await updates({ number: '69.12', previewBuild: false }).it.door();
    expect(release).not.toHaveProperty('runs');
    expect(release).not.toHaveProperty('newest');
  });

  test('THE FROZEN FORM: an app of any later build reads exactly this', async () => {
    const { it, world } = updates();
    expect(JSON.stringify(await it.door())).toBe(
      `{"door":1,"can":"press","way":"installer","behind":true,"running":false,"last":null,${BUILDS}}`,
    );
    expect(JSON.stringify(await it.start())).toBe(
      `{"door":1,"can":"press","way":"installer","behind":true,"running":true,"last":null,${BUILDS}}`,
    );
    world.run = { at: '2026-12-26T16:00:00.000Z', alive: false };
    world.report = report('succeeded');
    expect(JSON.stringify(await it.door())).toBe(
      `{"door":1,"can":"press","way":"installer","behind":true,"running":false,"last":{"ok":true,"ended":"2026-12-26T16:01:00.000Z"},${BUILDS}}`,
    );
  });

  test('the newest build, an unreachable GitHub and an older preview are three different answers, and none says behind', async () => {
    const same = updates();
    same.world.newest = { commit: COMMIT, stamp: 100 };
    expect((await same.it.door()).behind).toBe(false);
    const older = updates();
    older.world.newest = { commit: COMMIT, stamp: 99 };
    expect((await older.it.door()).behind).toBe(false);
    const unknown = updates();
    unknown.world.newest = undefined;
    expect((await unknown.it.door()).behind).toBeNull();
  });

  test('a daemon that is not the one the scripts replace offers no press, and starts nothing when it is asked to', async () => {
    for (const over of [
      { unitName: 'fy5.service' },
      { unit: async () => undefined },
      { facts: { ...INSTALLED, platform: 'darwin' } },
      { previewBuild: false },
    ]) {
      const { it, world } = updates(over);
      expect((await it.door()).can).toBe('line');
      expect(it.start()).rejects.toThrow('this computer is updated by hand');
      expect(world.launched).toBe(0);
    }
  });

  test('a second press, at the same moment or while it runs, starts nothing', async () => {
    const { it, world } = updates();
    const both = await Promise.all([it.start(), it.start()]);
    expect(both.map(door => door.running)).toEqual([true, true]);
    expect(world.asked).toBe(1);
    expect((await it.start()).running).toBe(true);
    expect(world.launched).toBe(1);
  });

  test('a press starts only a build that is KNOWN to be newer, and a person who has just looked waits for no second look', async () => {
    const seen = updates();
    await seen.it.door();
    await seen.it.start();
    expect([seen.world.asked, seen.world.launched]).toEqual([1, 1]);
    for (const [newest, said] of [
      [{ commit: COMMIT, stamp: 100 }, 'there is no newer version to take yet'],
      [{ commit: COMMIT, stamp: 99 }, 'there is no newer version to take yet'],
      [undefined, 'the computer could not see whether there is a newer version'],
    ] as const) {
      const { it, world } = updates();
      world.newest = newest;
      await expect(it.start()).rejects.toMatchObject({ code: 'update_not_available', message: said });
      expect([world.launched, world.starts]).toEqual([0, []]);
    }
    const off = updates({ checks: false });
    await expect(off.it.start()).rejects.toMatchObject({ code: 'update_not_available' });
    expect(off.world.launched).toBe(0);
  });

  test('three starts in an hour for the whole computer, on the disk before each one, also across the restart of every update', async () => {
    const first = updates();
    /** Each update ends the daemon: a new one, which knows only what is on the disk. */
    let last = first;
    for (const wait of [0, 60_000, 60_000]) {
      last = updates({ disk: { starts: last.world.starts } });
      last.world.now = T0 + (last.world.starts.length === 0 ? 0 : last.world.starts.length * wait);
      await last.it.start();
      expect(last.world.keptAtLaunch).toEqual([last.world.starts.length]);
    }
    expect(last.world.starts).toEqual([T0, T0 + 60_000, T0 + 120_000]);
    const fourth = updates({ disk: { starts: last.world.starts } });
    fourth.world.now = T0 + 5 * 60_000;
    await expect(fourth.it.start()).rejects.toMatchObject({
      code: 'update_too_often',
      message: 'tried 3 times in the last hour. Try again in 55 minutes, or run fy update on the computer',
    });
    expect(fourth.world.launched).toBe(0);
    // An hour after the first one there is room for one, and not for two.
    fourth.world.now = T0 + 3_600_000;
    await fourth.it.start();
    fourth.world.run = undefined;
    await expect(fourth.it.start()).rejects.toMatchObject({ message: expect.stringContaining('in 1 minute,') });
    expect(fourth.world.launched).toBe(1);
  });

  test('a start that ended in a good update does not count: after three good updates in an hour the fourth press goes', async () => {
    let last = updates();
    for (let i = 0; i < 4; i += 1) {
      // Each update ends the daemon: a new one, which knows only the disk and the report the update left.
      last = updates({ disk: { starts: last.world.starts } });
      last.world.now = T0 + i * 5 * 60_000;
      if (i > 0) last.world.report = report('succeeded', new Date(T0 + (i - 1) * 5 * 60_000 + 60_000).toISOString());
      await last.it.start();
      expect(last.world.launched).toBe(1);
    }
    // Only the press that runs now is on the disk: the three that ended well are not.
    expect(last.world.starts).toEqual([T0 + 15 * 60_000]);
  });

  test('a failed or rolled-back start still counts: three of them in an hour, the fourth press is refused with its sentence', async () => {
    let last = updates();
    const outcomes = ['failed', 'rolled-back', 'failed'] as const;
    for (let i = 0; i < 4; i += 1) {
      last = updates({ disk: { starts: last.world.starts } });
      last.world.now = T0 + i * 5 * 60_000;
      if (i > 0)
        last.world.report = report(
          outcomes[i - 1] ?? 'failed',
          new Date(T0 + (i - 1) * 5 * 60_000 + 60_000).toISOString(),
        );
      if (i < 3) {
        await last.it.start();
        expect(last.world.launched).toBe(1);
      } else {
        await expect(last.it.start()).rejects.toMatchObject({
          code: 'update_too_often',
          message: 'tried 3 times in the last hour. Try again in 45 minutes, or run fy update on the computer',
        });
        expect(last.world.launched).toBe(0);
      }
    }
  });

  test('one good update frees ONE start, never two: the report of an update is used once', async () => {
    const full = updates({ disk: { starts: [T0, T0 + 60_000, T0 + 120_000] } });
    full.world.now = T0 + 6 * 60_000;
    // The update the third start began ended well.
    full.world.report = report('succeeded', new Date(T0 + 3 * 60_000).toISOString());
    await full.it.start();
    expect(full.world.launched).toBe(1);
    expect(full.world.starts).toEqual([T0, T0 + 60_000, T0 + 6 * 60_000]);
    const again = updates({ disk: { starts: full.world.starts } });
    again.world.now = T0 + 7 * 60_000;
    await expect(again.it.start()).rejects.toMatchObject({ code: 'update_too_often' });
    expect(again.world.launched).toBe(0);
  });

  test('the report pays for the start it belongs to only: a start that died with no report is counted by the next press', async () => {
    // A good update, its report, and the press that frees its start (the press takes the report away with it).
    const first = updates({ disk: { starts: [T0] } });
    first.world.now = T0 + 5 * 60_000;
    first.world.report = report('succeeded', new Date(T0 + 60_000).toISOString());
    await first.it.start();
    expect(first.world.starts).toEqual([T0 + 5 * 60_000]);
    expect(first.world.report).toBeUndefined();
    // That start died without writing a report: the old good one is gone, so it is counted, as are the ones after it.
    const dead = updates({ disk: { starts: first.world.starts } });
    dead.world.now = T0 + 10 * 60_000;
    await dead.it.start();
    expect(dead.world.starts).toEqual([T0 + 5 * 60_000, T0 + 10 * 60_000]);
    // A report that finished BEFORE every start of the hour frees nothing.
    const early = updates({ disk: { starts: [T0 + 10 * 60_000, T0 + 11 * 60_000, T0 + 12 * 60_000] } });
    early.world.now = T0 + 15 * 60_000;
    early.world.report = report('succeeded', new Date(T0 + 60_000).toISOString());
    await expect(early.it.start()).rejects.toMatchObject({ code: 'update_too_often' });
    expect(early.world.launched).toBe(0);
  });

  test('a count from the future is of now: the hour is full, and it ends', async () => {
    const { it, world } = updates({ disk: { starts: [T0 + 9e9, T0 + 9e9, T0 + 9e9] } });
    await expect(it.start()).rejects.toMatchObject({ message: expect.stringContaining('in 60 minutes') });
    expect([world.launched, world.starts]).toEqual([0, [T0, T0, T0]]);
    world.now = T0 + 3_600_000;
    await it.start();
    expect(world.launched).toBe(1);
  });

  test('a count that cannot be read counts as a full hour ONCE: the file is replaced, nothing starts that hour (also over a restart), then it works again', async () => {
    const { it, world } = updates({ disk: { starts: 'damaged' } });
    await expect(it.start()).rejects.toMatchObject({ code: 'update_too_often' });
    expect([world.launched, world.starts]).toEqual([0, [T0, T0, T0]]);
    // A daemon that comes up later in the hour reads the replacement, not a damaged file.
    const later = updates({ disk: { starts: world.starts } });
    later.world.now = T0 + 59 * 60_000;
    await expect(later.it.start()).rejects.toMatchObject({ code: 'update_too_often' });
    expect(later.world.launched).toBe(0);
    later.world.now = T0 + 3_600_000;
    await later.it.start();
    expect([later.world.launched, later.world.starts]).toEqual([1, [T0 + 3_600_000]]);
  });

  test('a count that cannot be written starts nothing', async () => {
    const { it, world } = updates({
      presses: {
        read: async () => [],
        write: async () => {
          throw new Error('/home/anna/.ferretry is full');
        },
        replaceDamaged: async () => undefined,
      },
    });
    await expect(it.start()).rejects.toMatchObject({ code: 'update_not_started' });
    expect(world.launched).toBe(0);
  });

  test('the daemon that comes up while the script still works says that it runs; one that finds it dead without a report says so', async () => {
    const { it, world } = updates();
    world.run = { at: '2026-12-26T15:59:00.000Z', alive: true };
    expect(await it.door()).toMatchObject({ running: true, last: null });
    world.run = { at: '2026-12-26T15:59:00.000Z', alive: false };
    expect(await it.door()).toMatchObject({ running: false, last: { ok: false, ended: '2026-12-26T15:59:00.000Z' } });
  });

  test('it looks once an hour by itself, and at most once a minute for a person; an ask that failed forgets nothing', async () => {
    const { it, world } = updates();
    await it.tick();
    await it.tick();
    expect([world.asked, world.behindHeard]).toEqual([1, 1]);
    world.now += 61_000;
    world.newest = undefined;
    expect((await it.door()).behind).toBe(true);
    await it.door();
    expect(world.asked).toBe(2);
    world.now += 3_600_000;
    await it.tick();
    expect([world.asked, world.behindHeard]).toEqual([3, 1]);
  });

  test('nothing is asked with checks off, and nothing at all of a release build', async () => {
    const off = updates({ checks: false });
    expect((await off.it.door()).behind).toBeNull();
    const release = updates({ previewBuild: false });
    await release.it.tick();
    expect([off.world.asked, release.world.asked, await release.it.behind()]).toEqual([0, 0, undefined]);
  });

  test('a way that was not found at start (a slow nix profile list) is looked for again', async () => {
    let facts: InstallFacts = { ...NIX, nixProfileElement: undefined, nixProfileUrl: undefined };
    const { it, world } = updates({ previewBuild: false, install: { facts: async () => facts } });
    expect((await it.door()).can).toBe('line');
    facts = NIX;
    world.now += 61_000;
    expect(await it.door()).toMatchObject({ can: 'press', way: 'nix' });
  });
});

describe('who may use the door', () => {
  const { it, world } = updates();
  const routes = previewRoutes(it, async () => true);
  const call = (standing: object): CallContext =>
    ({
      request: {
        text: async () => 'anything at all',
        arrival: { kind: 'local', privileged: false },
      } as unknown as ApiRequest,
      params: new Map(),
      ...standing,
    }) as CallContext;

  /** A phone that may configure this computer, and holds no passkey proof. */
  const device = {
    ...deviceStanding('phone'),
    governance: { governed: true, decide: () => ({ allowed: true, refusal: 'granted' }) },
    claimFreshStepUp: () => {
      claims += 1;
      return false;
    },
  };
  let claims = 0;

  test('a ferret starts nothing; a device the grant let in and the owner do, with no passkey and none taken', async () => {
    const press = routes['POST /v1/update-door'];
    await expect(press(call(ferretStanding('F1' as never)))).rejects.toMatchObject({ status: 403 });
    expect(world.launched).toBe(0);
    expect((await press(call(device))).status).toBe(202);
    expect([world.launched, claims]).toEqual([1, 0]);
    world.run = undefined;
    expect((await press(call(ownerStanding()))).status).toBe(202);
    expect(world.launched).toBe(2);
  });

  test('who presses is read from the credential and the arrival, for the Gate tells such a door nothing of the grants', async () => {
    const one = updates();
    const press = previewRoutes(one.it, async () => true)['POST /v1/update-door'];
    const from = (arrival: object, standing: object): CallContext =>
      ({ request: { arrival } as unknown as ApiRequest, params: new Map(), ...standing }) as unknown as CallContext;
    const grant = 'cg_abcdefghij';
    const connector = {
      actor: `connector:${grant}`,
      credential: { kind: 'authenticated', tokenClass: 'connector', grant },
    };
    const outside = { status: 403, message: 'only a paired device or the computer itself can press this' };
    await expect(press(from({ kind: 'carried', carrier: 'relay' }, ownerStanding()))).rejects.toMatchObject(outside);
    await expect(press(from({ kind: 'delegated', by: 'connector', grant }, connector))).rejects.toMatchObject(outside);
    expect(one.world.launched).toBe(0);
    expect((await press(from({ kind: 'local' }, ownerStanding()))).status).toBe(202);
  });

  test('the body is never read, so no press can name a build, an address or a time', async () => {
    const one = updates();
    const read: string[] = [];
    const body = (text: string): ApiRequest =>
      ({
        text: async () => {
          read.push(text);
          return text;
        },
      }) as unknown as ApiRequest;
    const answer = await previewRoutes(one.it, async () => true)['POST /v1/update-door']({
      ...call(device),
      request: body('{"target":"4.0.0","stamp":1,"url":"https://example.test","version":"v4.0.0"}'),
    });
    expect(answer.status).toBe(202);
    // The start takes no argument at all (`launcher.launch()`): there is nothing a press could have changed in it.
    expect([read, one.world.launched]).toEqual([[], 1]);
  });

  test('a start that failed is answered in a fixed sentence: the reason, which can hold a path, is only in the log', async () => {
    for (const launch of [
      async () => ({ kind: 'failed', reason: 'spawn /home/anna/.local/bin/fy ENOENT' }) as const,
      async () => {
        throw new Error('EACCES /home/anna/.ferretry/state');
      },
    ]) {
      const broken = updates({ launcher: { launch, run: async () => undefined } });
      const answer = await previewRoutes(broken.it, async () => true)['POST /v1/update-door'](call(device));
      expect(answer.status).toBe(409);
      expect(JSON.parse(String(answer.body))).toEqual({
        error: 'it could not be started on the computer. Run fy update there: it says what is wrong',
        code: 'update_not_started',
      });
      expect(broken.world.warned).toHaveLength(1);
      expect(broken.world.warned[0]).toContain('/home/anna/');
    }
  });

  test('a plugin without its host answers that it is not there, and one updated by hand says so', async () => {
    const absent = previewRoutes(it, async () => false);
    expect((await absent['GET /v1/update-door']()).status).toBe(503);
    expect((await absent['POST /v1/update-door'](call(ownerStanding()))).status).toBe(503);
    const byHand = previewRoutes(updates({ previewBuild: false }).it, async () => true);
    expect((await byHand['POST /v1/update-door'](call(ownerStanding()))).status).toBe(409);
  });

  test('only the door is open while the computer is locked, and the press alone asks for the grant and no passkey', () => {
    const exempt = manifest.actions.routes.filter(route => 'unlockExempt' in route && route.unlockExempt === true);
    expect(exempt.map(route => route.key)).toEqual(['GET /v1/update-door', 'POST /v1/update-door']);
    const demands = manifest.actions.routes.map((route): readonly [string, unknown] => [route.key, route.capability]);
    expect(demands.filter(([, demand]) => JSON.stringify(demand)?.includes('grantOnly') === true)).toEqual([
      [
        'POST /v1/update-door',
        {
          capability: 'fleet',
          axis: 'configure',
          grantOnly: true,
          limitedWords: 'This device can read and chat. Update from another one, or at the computer.',
        },
      ],
    ]);
  });
});
