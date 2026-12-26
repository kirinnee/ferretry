import { describe, expect, test } from 'bun:test';
import type { ApiRequest, CallContext, FetchPort, PreviewRun } from '@ferretry/kernel/contract';
import { deviceStanding, ferretStanding, ownerStanding } from '@ferretry/core-gate/contract/testing';
import {
  classifyInstallMethod,
  followsPreviewBranch,
  type InstallFacts,
  parsePreviewText,
  previewTextUrl,
  type PreviewWay,
  previewWay,
  type UpdateReport,
} from '../../contract/index.ts';
import { newestPreview } from '../../daemon/adapters/preview-text.ts';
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
    for (const text of [
      `commit=${COMMIT}\nversion=5.0.0\n`,
      `commit=${COMMIT}\nstamp=0`,
      'commit=abc\nstamp=1798300000',
      '<html>',
      '',
    ])
      expect(parsePreviewText(text)).toBeUndefined();
  });

  /** GitHub as it answers a download: one redirect to its file host. */
  const github = (location: string, seen: string[] = []): FetchPort => ({
    request: async url => {
      seen.push(String(url));
      return String(url) === previewTextUrl()
        ? new Response(null, { status: 302, headers: { location } })
        : new Response(`commit=${COMMIT}\nstamp=7\n`);
    },
  });

  test('is read through the one redirect GitHub gives, to its own file host and nowhere else', async () => {
    const seen: string[] = [];
    expect(await newestPreview(github('https://release-assets.githubusercontent.com/x?sig=1', seen), 'fyd/5')).toEqual({
      commit: COMMIT,
      stamp: 7,
    });
    expect(seen).toEqual([previewTextUrl(), 'https://release-assets.githubusercontent.com/x?sig=1']);
    for (const place of ['https://elsewhere.example/x', 'http://release-assets.githubusercontent.com/x', 'nonsense']) {
      const asked: string[] = [];
      expect(await newestPreview(github(place, asked), 'fyd/5')).toBeUndefined();
      expect(asked).toHaveLength(1);
    }
  });

  test('is not known when nobody answers', async () => {
    const down: FetchPort = { request: async () => Promise.reject(new Error('down')) };
    expect(await newestPreview(down, 'fyd/5')).toBeUndefined();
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
  over: Partial<PreviewUpdatesOptions> & { readonly facts?: InstallFacts; readonly unitName?: string } = {},
) {
  const world = {
    now: T0,
    newest: { commit: COMMIT, stamp: 200 } as Awaited<ReturnType<PreviewUpdatesOptions['newest']>>,
    asked: 0,
    launched: 0,
    behindHeard: 0,
    run: undefined as PreviewRun | undefined,
    report: undefined as UpdateReport | undefined,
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
    launcher: {
      launch: async () => {
        world.launched += 1;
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

describe('the door of a computer on the preview', () => {
  test('THE FROZEN FORM: an app of any later build reads exactly this', async () => {
    const { it, world } = updates();
    expect(JSON.stringify(await it.door())).toBe(
      '{"door":1,"can":"press","way":"installer","behind":true,"running":false,"last":null}',
    );
    expect(JSON.stringify(await it.start())).toBe(
      '{"door":1,"can":"press","way":"installer","behind":true,"running":true,"last":null}',
    );
    world.run = { at: '2026-12-26T16:00:00.000Z', alive: false };
    world.report = report('succeeded');
    expect(JSON.stringify(await it.door())).toBe(
      '{"door":1,"can":"press","way":"installer","behind":true,"running":false,"last":{"ok":true,"ended":"2026-12-26T16:01:00.000Z"}}',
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
    expect((await it.start()).running).toBe(true);
    expect(world.launched).toBe(1);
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
      request: { text: async () => 'anything at all' } as unknown as ApiRequest,
      params: new Map(),
      ...standing,
    }) as CallContext;

  /** A phone that may update this computer, once it confirms: it has not. */
  const device = {
    ...deviceStanding('phone'),
    governance: { governed: true, decide: () => ({ allowed: true, refusal: 'granted' }) },
    claimFreshStepUp: () => false,
  };

  test('a ferret and a device without a fresh passkey start nothing; the owner does, whatever the body says', async () => {
    const press = routes['POST /v1/update-door'];
    expect(press(call(ferretStanding('F1' as never)))).rejects.toMatchObject({ status: 403 });
    expect((await press(call(device))).status).toBe(403);
    expect(world.launched).toBe(0);
    expect((await press(call(ownerStanding()))).status).toBe(202);
    expect(world.launched).toBe(1);
  });

  test('only the read is answered while the computer is locked', () => {
    const exempt = manifest.actions.routes.filter(route => 'unlockExempt' in route && route.unlockExempt === true);
    expect(exempt.map(route => route.key)).toEqual(['GET /v1/update-door']);
  });
});
