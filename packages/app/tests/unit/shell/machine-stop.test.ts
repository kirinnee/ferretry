import { afterEach, describe, expect, test } from 'bun:test';
import { DaemonReplacedError } from '../../../src/session/session-error.ts';
import { DaemonList } from '../../../src/daemons/daemon-list.ts';
import { RelaySessionError } from '../../../src/session/session-client.ts';
import { RELAY_CLOSE_CODES } from '../../../src/session/wire/index.ts';
import { nixUpdateWithCopy, PREVIEW_INSTALLER } from '@ferretry/std';
import { describeStop, nixWay, type StopKind, type StopWay, stopOf } from '../../../src/shell/machine-stop.ts';
import { ShellRuntime } from '../../../src/shell/runtime.ts';
import { memoryStore } from '../../../src/storage/records.ts';
import { CORE, FakeTransport, inventoryOf, json } from '../client/fixtures.ts';

/**
 * THE STATE MAPPING of the full-page "cannot use this machine" screen: every end state the runtime can be in for a machine
 * maps to exactly one page, and a machine that works (or only has one plugin blocked) maps to none.
 */

const wayOf = (stop: { readonly ways?: readonly StopWay[] }, id: StopWay['id']): StopWay => {
  const way = stop.ways?.find(candidate => candidate.id === id);
  if (way === undefined) throw new Error(`no ${id} way on the page`);
  return way;
};

const settle = async (): Promise<void> => {
  for (let i = 0; i < 10; i += 1) await new Promise(resolve => setTimeout(resolve, 0));
};

// A failed or refused read is asked again on a timer, so every pairing is removed after its test.
const openedLists: DaemonList[] = [];
afterEach(() => {
  for (const daemons of openedLists.splice(0)) daemons.remove('d1');
});

async function runtimeOf(options: {
  readonly plugins?: (request: { path: string }) => ReturnType<typeof json> | Promise<never>;
  readonly everything?: () => never;
  readonly appVersion?: string;
  /** The stamps of the two sides; the app's default is this build's own (0 in a test), the daemon's is none. */
  readonly appBuild?: number;
  readonly daemonBuild?: number;
  readonly noTransport?: boolean;
}): Promise<ShellRuntime> {
  const transport = new FakeTransport(request => {
    if (options.everything !== undefined) return options.everything();
    return request.path === '/v1/plugins' && options.plugins !== undefined
      ? options.plugins(request)
      : request.path === '/v1/plugins'
        ? json(inventoryOf(CORE))
        : json({
            protocol: 1,
            version: '5.0.0',
            ...(options.daemonBuild === undefined ? {} : { build: options.daemonBuild }),
          });
  });
  const daemons = new DaemonList({ storage: memoryStore(), now: () => 1 });
  openedLists.push(daemons);
  daemons.add({ daemon: 'd1', machine: 'laptop', deviceId: 'dev', address: 'http://127.0.0.1:40245' });
  const runtime = new ShellRuntime({
    appVersion: options.appVersion ?? '5.0.0',
    ...(options.appBuild === undefined ? {} : { appBuild: options.appBuild }),
    surfaces: CORE,
    daemons,
    connect: async () => (options.noTransport === true ? undefined : transport),
    openingGraceMs: 0,
  });
  runtime.connection('d1');
  await settle();
  return runtime;
}

describe('which end state a machine is in', () => {
  test('a session closed with 4403 is "refused", and the pairing is untouched', async () => {
    const runtime = await runtimeOf({
      everything: () => {
        throw new RelaySessionError('unknown device credential', RELAY_CLOSE_CODES.authRejected);
      },
    });
    expect(stopOf(runtime, 'd1')).toEqual({ kind: 'refused', machine: 'laptop' });
    expect(runtime.daemons.get('d1')).toBeDefined();
  });

  test('C-80 a session the walk ended with 4405 is "replaced", the pairing is untouched, and it is not "refused"', async () => {
    const runtime = await runtimeOf({
      everything: () => {
        throw new DaemonReplacedError('replaced');
      },
    });
    expect(stopOf(runtime, 'd1')).toEqual({ kind: 'replaced', machine: 'laptop' });
    expect(runtime.isReplaced('d1')).toBe(true);
    expect(runtime.daemons.get('d1')).toBeDefined();
  });

  test('a plugin list answered 403 is "turned away", with the machine’s own reason and status', async () => {
    const runtime = await runtimeOf({
      plugins: () => json({ error: 'this device is revoked.', code: 'revoked' }, 403),
    });
    expect(stopOf(runtime, 'd1')).toEqual({
      kind: 'turned-away',
      machine: 'laptop',
      status: 403,
      reason: 'this device is revoked.',
    });
  });

  test('a 401 with no reason is still "turned away", not an unreadable list', async () => {
    const runtime = await runtimeOf({ plugins: () => json({}, 401) });
    expect(stopOf(runtime, 'd1')).toEqual({ kind: 'turned-away', machine: 'laptop', status: 401 });
  });

  test('a read that failed on the way is "unreadable" and names why', async () => {
    const runtime = await runtimeOf({ plugins: () => Promise.reject(new Error('the carrier dropped')) });
    expect(stopOf(runtime, 'd1')).toEqual({ kind: 'unreadable', machine: 'laptop', detail: 'the carrier dropped' });
  });

  for (const [how, error] of [
    ['alone', new RelaySessionError('too many connections (4429)', RELAY_CLOSE_CODES.rendezvousBusy)],
    [
      'before another carrier',
      new RelaySessionError('relay: too many connections (4429); direct: no answer (1006)', 1006),
    ],
  ] as const)
    test(`a list the relay's count of dials refused (${how}) says that it passes, not to check the machine`, async () => {
      const runtime = await runtimeOf({ plugins: () => Promise.reject(error) });
      const facts = stopOf(runtime, 'd1');
      if (facts === undefined) throw new Error('no stop');
      const page = describeStop(facts);
      expect(page.why).toContain('passes within a minute');
      expect(page.why).not.toContain('reachable');
      expect(page.headline).not.toContain('Too many pages');
    });

  const walked = `${'the tunnel did not answer; '.repeat(12)}relay: session limit reached (4429)`;
  for (const said of ['session limit reached', 'the relay has no place left for this page', walked])
    test(`a list no place was left to read (${said.slice(-40)}) says to close a page, not to check the machine`, async () => {
      const runtime = await runtimeOf({
        plugins: () => Promise.reject(new RelaySessionError(said, RELAY_CLOSE_CODES.rendezvousBusy)),
      });
      const facts = stopOf(runtime, 'd1');
      if (facts === undefined) throw new Error('no stop');
      const page = describeStop(facts);
      expect(page.headline).toBe('Too many pages of laptop are open');
      expect(page.why).toContain('Close Ferretry in another tab');
      expect(page.why).not.toContain('reachable');
    });

  test('the machine’s own "update this app" (4426) is "needs-reload", not an unreadable list with a Reload button', async () => {
    const message = 'this app speaks a version the daemon does not';
    const runtime = await runtimeOf({
      plugins: () => Promise.reject(new RelaySessionError(message, RELAY_CLOSE_CODES.versionUnsupported)),
    });
    expect(stopOf(runtime, 'd1')).toEqual({ kind: 'needs-reload', machine: 'laptop', detail: message });
  });

  test('a 200 that is not a plugin list is "unreadable" too', async () => {
    const runtime = await runtimeOf({ plugins: () => json({ protocol: 1, plugins: 'nope' }) });
    expect(stopOf(runtime, 'd1')?.kind).toBe('unreadable');
  });

  test('a core piece of another build on a machine NEWER than the app is "needs-reload"', async () => {
    const runtime = await runtimeOf({
      appVersion: '4.9.0',
      plugins: () => json(inventoryOf(CORE, { gate: { contract: 'another' } })),
    });
    expect(stopOf(runtime, 'd1')).toEqual({
      kind: 'needs-reload',
      machine: 'laptop',
      detail: 'gate has a different contract',
    });
  });

  test('two builds with no stamp on either side (stamp 0) are "needs-reload" that names the version (direction unknown)', async () => {
    const runtime = await runtimeOf({
      daemonBuild: 0,
      plugins: () => json(inventoryOf(CORE, { gate: { contract: 'another' } })),
    });
    expect(stopOf(runtime, 'd1')).toEqual({
      kind: 'needs-reload',
      machine: 'laptop',
      detail: 'gate has a different contract',
      sameVersion: '5.0.0',
    });
  });

  describe('one version, told apart by the build stamp', () => {
    const another = () => json(inventoryOf(CORE, { gate: { contract: 'another' } }));

    test('a machine built EARLIER than the app is "needs-update"', async () => {
      const runtime = await runtimeOf({ appBuild: 200, daemonBuild: 100, plugins: another });
      expect(stopOf(runtime, 'd1')).toEqual({
        kind: 'needs-update',
        machine: 'laptop',
        detail: 'gate has a different contract',
        sameVersion: '5.0.0',
      });
    });

    test('a machine that says no stamp predates it: "needs-update"', async () => {
      const runtime = await runtimeOf({ appBuild: 200, plugins: another });
      expect(stopOf(runtime, 'd1')?.kind).toBe('needs-update');
    });

    test('a machine built LATER than the app is a plain "needs-reload"', async () => {
      const runtime = await runtimeOf({ appBuild: 100, daemonBuild: 200, plugins: another });
      expect(stopOf(runtime, 'd1')).toEqual({
        kind: 'needs-reload',
        machine: 'laptop',
        detail: 'gate has a different contract',
      });
    });

    test('an app with no stamp against a machine with one is a plain "needs-reload"', async () => {
      const runtime = await runtimeOf({ daemonBuild: 200, plugins: another });
      expect(stopOf(runtime, 'd1')?.kind).toBe('needs-reload');
      expect(stopOf(runtime, 'd1')).not.toHaveProperty('sameVersion');
    });

    test('an EMPTY list from the same build is a list that said nothing, never "a bug to report"', async () => {
      const runtime = await runtimeOf({
        plugins: () => json({ protocol: 1, plugins: [] }),
        appBuild: 100,
        daemonBuild: 100,
      });
      expect(stopOf(runtime, 'd1')).toEqual({
        kind: 'unreadable',
        machine: 'laptop',
        detail: 'this machine sent an empty plugin list',
        empty: true,
      });
      const page = describeStop(stopOf(runtime, 'd1') ?? { kind: 'unreadable', machine: 'laptop' });
      expect(page.command).toBe('fy config status');
      expect(page.why).toContain('laptop answered');
      expect([page.headline, page.why, page.next].join(' ')).not.toContain('bug');
    });

    test('equal stamps are ONE build: "needs-reload" marked sameBuild, so the page never says reload or update', async () => {
      const runtime = await runtimeOf({ appBuild: 100, daemonBuild: 100, plugins: another });
      expect(stopOf(runtime, 'd1')).toEqual({
        kind: 'needs-reload',
        machine: 'laptop',
        detail: 'gate has a different contract',
        sameBuild: true,
      });
    });
  });

  test('the same piece on a machine OLDER than the app is "needs-update"', async () => {
    const runtime = await runtimeOf({
      appVersion: '5.1.0',
      plugins: () => json(inventoryOf(CORE, { gate: { contract: 'another' } })),
    });
    expect(stopOf(runtime, 'd1')?.kind).toBe('needs-update');
  });

  test('a pairing this browser cannot open any session for is "no-key"', async () => {
    const runtime = await runtimeOf({ noTransport: true });
    // `since` (when the silence began) rides along on a machine that does not answer; the kind and the name are the point here.
    expect(stopOf(runtime, 'd1')).toMatchObject({ kind: 'no-key', machine: 'laptop' });
  });

  test('a machine this browser holds no pairing for is "not-paired", with no name to give', async () => {
    const runtime = await runtimeOf({});
    expect(stopOf(runtime, 'somebody-else')).toEqual({ kind: 'not-paired', machine: undefined });
  });

  test('a machine that works has no stop page', async () => {
    const runtime = await runtimeOf({});
    expect(stopOf(runtime, 'd1')).toBeUndefined();
  });
});

describe('the words of each page', () => {
  const kinds: readonly StopKind[] = [
    'refused',
    'turned-away',
    'no-key',
    'unreadable',
    'needs-update',
    'needs-reload',
    'not-paired',
  ];

  test.each(kinds)('%s: a plain headline with no code in it, a reason, one main button and a reference line', kind => {
    const stop = describeStop({
      kind,
      machine: kind === 'not-paired' ? undefined : 'laptop',
      status: 403,
      reason: 'x',
    });
    expect(stop.headline).not.toMatch(/\d/u);
    expect(stop.why.length).toBeGreaterThan(20);
    expect(stop.primary.label.length).toBeGreaterThan(0);
    expect(stop.reference.startsWith('Reference: ')).toBe(true);
  });

  // Its headline names the version ("laptop runs Ferretry 4"), which is the point of the page: the digit the list above
  // forbids is the one fact the person needs, so it has its own case.
  test('ferretry-4: names the version in the headline, says 5.0 starts fresh, and its button opens the install steps', () => {
    const stop = describeStop({ kind: 'ferretry-4', machine: 'laptop' });
    expect(stop.headline).toBe('laptop runs Ferretry 4');
    expect(stop.why).toContain('This app needs Ferretry 5.0.');
    expect(stop.why).toContain('starts fresh');
    expect(stop.why.length).toBeGreaterThan(20);
    expect(stop.primary).toEqual({ action: 'pair-new', label: 'See how to install 5.0' });
    expect(stop.reference.startsWith('Reference: ')).toBe(true);
  });

  test('the refused page says what the owner asked: not connected any more, removed or unused too long, Pair again', () => {
    const stop = describeStop({ kind: 'refused', machine: 'laptop' });
    expect(stop.headline).toBe("This browser isn't connected to laptop any more");
    expect(stop.why).toContain('removed');
    expect(stop.why).toContain('unused for too long');
    expect(stop.primary).toEqual({ action: 'pair-again', label: 'Pair again' });
  });

  test('the replaced page says the machine was reinstalled or replaced, offers Pair again, and shows no number in its headline', () => {
    const stop = describeStop({ kind: 'replaced', machine: 'laptop' });
    expect(stop.headline).toBe('laptop was reinstalled or replaced');
    expect(stop.why).toContain('not the same laptop any more');
    expect(stop.primary).toEqual({ action: 'pair-again', label: 'Pair again' });
    expect(stop.headline).not.toMatch(/\d/u);
    expect(stop.why).not.toContain('removed');
  });

  test('the no-key sentence fits all three causes: key gone, key unreadable, no route to the machine', () => {
    const why = describeStop({ kind: 'no-key', machine: 'laptop' }).why;
    expect(why).toContain('gone (site data cleared) or unreadable');
    expect(why).toContain('no route to it is available');
  });

  test('a machine’s own sentence ends in exactly one full stop', () => {
    expect(describeStop({ kind: 'turned-away', machine: 'laptop', reason: 'revoked. ' }).why).toContain(
      'It said: revoked. Pairing',
    );
    expect(describeStop({ kind: 'turned-away', machine: 'laptop' }).why).toContain('It did not say why.');
  });

  test('only the update page shows a command, and it is the one the sentences own', () => {
    expect(describeStop({ kind: 'needs-update', machine: 'laptop' }).command).toBe('fy update');
    expect(describeStop({ kind: 'needs-reload', machine: 'laptop' }).command).toBeUndefined();
  });

  test('same version, different build: never claims the machine is newer, and names the update for an older machine', () => {
    const stop = describeStop({
      kind: 'needs-reload',
      machine: 'Orbstack machine',
      sameVersion: '5.0.0',
      detail:
        'asks has a different contract; vault has a different contract; ferrets has a different contract; mailbox has a different contract',
    });
    expect(stop.headline).toBe('This app and Orbstack machine are different builds');
    expect(stop.why).not.toContain('newer than this app');
    expect(stop.why).toContain('Both say version 5.0.0');
    // `fy update` says "already up to date" on equal versions, so the page shows the two lines that really move it.
    expect(stop.command).toBeUndefined();
    expect(wayOf(stop, 'nix').command).toBe(nixUpdateWithCopy('v5'));
    expect(wayOf(stop, 'installer').command).toBe(PREVIEW_INSTALLER);
    expect(stop.ways?.map(way => way.command)).not.toContain('fy update');
    expect(stop.why).toBe(
      'Both say version 5.0.0, so the app cannot tell which is older. Reload once. If this page comes back, update Orbstack machine.',
    );
    expect(stop.next).toBeUndefined();
    expect(wayOf(stop, 'nix').note).toBe(
      'This keeps a copy of your data first. Run this in a terminal on Orbstack machine:',
    );
    expect(stop.primary.action).toBe('reload');
    // The name hint is small, below the command, in front of the reference line, and only beside the nix command.
    expect(stop.reference).toBe(
      'Is the Nix entry called something else in nix profile list? Use that name in place of v5. Your data is in another folder? Run export FY_HOME=<that folder> in that terminal first. Installed another way? Stop the daemon (fy daemon stop), copy the folder ~/.ferretry, update it the way you installed it, then run fy daemon restart. Reference: asks, vault, ferrets and mailbox were built differently in this app and on that machine.',
    );
  });

  test('same build, contracts still differ: says it is a bug, offers no command, and is not the "different builds" page', () => {
    const stop = describeStop({
      kind: 'needs-reload',
      machine: 'laptop',
      sameBuild: true,
      detail: 'gate has a different contract',
    });
    expect(stop.headline).toBe('This app and laptop are the same build, but disagree');
    expect(stop.why).toContain('it is a bug to report');
    expect(stop.command).toBeUndefined();
  });

  test('a machine older on the same version is told the nix upgrade, because `fy update` says it is up to date', () => {
    const older = describeStop({ kind: 'needs-update', machine: 'laptop', sameVersion: '5.0.0' });
    expect(wayOf(older, 'nix').command).toBe(nixUpdateWithCopy('v5'));
    expect(wayOf(older, 'nix').note).toBe('This keeps a copy of your data first. Run this in a terminal on laptop:');
    expect(older.reference).toContain(
      'Is the Nix entry called something else in nix profile list? Use that name in place of v5. Your data is in another folder? Run export FY_HOME=<that folder> in that terminal first. Installed another way? Stop the daemon (fy daemon stop), copy the folder ~/.ferretry, update it the way you installed it, then run fy daemon restart.',
    );
    const plain = describeStop({ kind: 'needs-update', machine: 'laptop' });
    expect(plain.command).toBe('fy update');
    // `fy update` is the right command there: no nix hint, but the machine is named all the same.
    expect(plain.next).toBe('Run this in a terminal on laptop:');
    expect(plain.reference).not.toContain('nix profile');
  });

  test('the update page makes no promise that it opens by itself, and says to press Reload if it is still here', () => {
    for (const sameVersion of [undefined, '5.0.0'] as const) {
      const stop = describeStop({
        kind: 'needs-update',
        machine: 'laptop',
        ...(sameVersion === undefined ? {} : { sameVersion }),
      });
      expect(stop.why).toBe('This app is newer than laptop. Update it, then press Reload if this page is still here.');
      expect(stop.why).not.toMatch(/by itself|\d+ seconds|then reload here/u);
    }
  });

  test('no page words carry a backtick', () => {
    for (const facts of [
      { kind: 'needs-update', machine: 'laptop' },
      { kind: 'needs-update', machine: 'laptop', sameVersion: '5.0.0' },
      { kind: 'needs-reload', machine: 'laptop', sameVersion: '5.0.0' },
    ] as const) {
      const stop = describeStop(facts);
      expect(
        [
          stop.headline,
          stop.why,
          stop.next ?? '',
          stop.check ?? '',
          stop.reference,
          ...(stop.ways ?? []).flatMap(way => [way.heading, way.note]),
        ].join(' '),
      ).not.toContain('`');
    }
  });

  test('the nix update is always the one short line: the script at a fixed 40-character commit, the word update and the entry, never a bare upgrade', () => {
    for (const stop of [
      describeStop({ kind: 'needs-update', machine: 'laptop', sameVersion: '5.0.0' }),
      describeStop({ kind: 'needs-reload', machine: 'laptop', sameVersion: '5.0.0' }),
    ]) {
      const line = wayOf(stop, 'nix').command ?? '';
      expect(line).toBe(nixUpdateWithCopy('v5'));
      expect(line).toMatch(
        /^bash <\(curl [^)]*\/kirinnee\/ferretry\/[0-9a-f]{40}\/scripts\/release\/nix-update\.sh\) update v5$/u,
      );
      expect(line).not.toContain('nix profile upgrade');
    }
  });

  test('an entry name the line cannot hold gives the steps in words and no ready line, never a broken page', () => {
    for (const entry of ['-x', '', 'a b', 'v5; rm -rf ~', 'v5\n']) {
      const way = nixWay('laptop', entry);
      expect(way.command, entry).toBeUndefined();
      expect(way.heading).toBe('You installed with Nix');
      expect(way.note).toContain('fy daemon stop');
      expect(way.note).toContain('copy the folder');
      expect(way.note).toContain('fy daemon restart');
    }
    expect(nixWay('laptop', 'v5').command).toBe(nixUpdateWithCopy('v5'));
  });

  test('the update page names BOTH ways: the install line (the one spelling, no copy) and the Nix line (with the copy), and says how to tell them apart', () => {
    for (const facts of [
      { kind: 'needs-update', machine: 'laptop', sameVersion: '5.0.0' },
      { kind: 'needs-reload', machine: 'laptop', sameVersion: '5.0.0' },
    ] as const) {
      const stop = describeStop(facts);
      expect(stop.check).toBe(
        'Not sure? Run command -v fy there. A path with nix in it means Nix, one with .local/bin means the install line.',
      );
      expect(stop.ways?.map(way => way.heading)).toEqual([
        'You installed with Nix',
        'You installed with the install line (curl or wget)',
      ]);
      const installer = wayOf(stop, 'installer');
      expect(installer.command).toBe(PREVIEW_INSTALLER);
      expect(installer.note).toBe(
        'Not for a Nix install: it would put a second Ferretry beside it, and the Nix line would stop working. This makes no copy of your data. To keep one, first run fy daemon stop and copy the folder ~/.ferretry. The line restarts the daemon; running ferrets go on. The pairing link at the end is not needed: press Ctrl+C. Run this in a terminal on laptop:',
      );
      expect(installer.after).toBe('If this page is still here afterwards, wait two minutes and run the line again.');
      // The copy comes before anything the line does.
      expect(installer.note.indexOf('To keep one')).toBeLessThan(
        installer.note.indexOf('The line restarts the daemon'),
      );
      // "keeps a copy" belongs to the Nix line only, wherever it is said on the page.
      const said = (text: string): boolean => text.includes('keeps a copy');
      expect(said(installer.note)).toBe(false);
      expect(said(wayOf(stop, 'nix').note)).toBe(true);
      expect(said([stop.why, stop.next ?? '', stop.check ?? '', stop.reference].join(' '))).toBe(false);
      // The small print keeps the other entry name and the other folder; the installer is no longer its business.
      expect(stop.reference).toContain('Is the Nix entry called something else');
      expect(stop.reference).toContain('FY_HOME');
      expect(stop.reference).not.toContain('with the installer');
    }
  });

  test('the update page with different version numbers keeps only `fy update`: no ways, no check line', () => {
    const stop = describeStop({ kind: 'needs-update', machine: 'laptop' });
    expect(stop.command).toBe('fy update');
    expect(stop.ways).toBeUndefined();
    expect(stop.check).toBeUndefined();
  });

  test('a reference with any other cause keeps its own words', () => {
    expect(
      describeStop({
        kind: 'needs-update',
        machine: 'laptop',
        detail: 'vault has a different contract; asks is not in the list',
      }).reference,
    ).toBe('Reference: vault has a different contract; asks is not in the list.');
    expect(
      describeStop({ kind: 'needs-update', machine: 'laptop', detail: 'gate has a different contract' }).reference,
    ).toBe('Reference: gate was built differently in this app and on that machine.');
  });
});

describe('how this app stands against a machine (what Settings › Updates reads)', () => {
  const standingOf = async (appBuild: number | undefined, daemonBuild: number | undefined) =>
    (await runtimeOf({ appBuild, daemonBuild })).buildStanding('d1');

  test('it is the stop page’s compare: same version, a newer app stamp is "update-daemon"', async () => {
    expect(await standingOf(200, 100)).toEqual({ remedy: 'update-daemon', unstamped: false });
    expect(await standingOf(100, 200)).toEqual({ remedy: 'reload-app', unstamped: false });
    expect(await standingOf(100, 100)).toEqual({ remedy: 'same-build', unstamped: false });
  });
  test('only two unstamped sides are marked "unstamped"', async () => {
    expect(await standingOf(undefined, 0)).toEqual({ remedy: 'reload-app', unstamped: true });
    expect(await standingOf(undefined, undefined)).toMatchObject({ unstamped: false });
    expect(await standingOf(200, undefined)).toMatchObject({ remedy: 'update-daemon', unstamped: false });
  });
});
