import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type FreshDaemon, startFreshDaemon } from '../support/fresh-daemon.ts';

setDefaultTimeout(240_000);

/**
 * THE FRESH-MACHINE SIT (the release gate for a first run). A REAL `fyd` on an EMPTY `FY_HOME` with every plugin at its default and
 * the repository's fake `claude` harness, driven through the daemon's own setup API: nothing seeded, nothing switched on by hand.
 * A plugin moved out from under another, a hook that hands a plugin its neighbour's value, a built-in that no longer parses — any
 * of them breaks the very first thing a person does, and no test that starts from a seeded home can see it (sweep S-1).
 *
 *   1. list the runtimes: 200, none.            2. onboard: scan, then import this machine's Claude setup (one runtime).
 *   3. add one more runtime on the same login.   4. launch a ferret on it and see it reach ready (`idle`: the prompt is up).
 *
 * Ports the system picks only, loopback only, synthetic sign-in, ferret limits switched off through the daemon's own
 * config path (a held loosening, confirmed as the owner at the machine) so no systemd scope is ever asked for.
 */
let daemon: FreshDaemon;
let ferretId = '';

async function apply(change: unknown): Promise<void> {
  const staged = await daemon.call('POST', '/v1/runtimes/proposals', { change });
  expect(staged.status, `${staged.text}\n${daemon.logs().slice(-3000)}`).toBe(200);
  const applied = await daemon.call('POST', `/v1/runtimes/proposals/${staged.json.id as string}/apply`, {});
  expect(applied.status, applied.text).toBe(200);
  // A setup import runs its own executor (`executed`); a plain runtime change is committed by the fleet (`applied`).
  expect(['executed', 'applied'], applied.text).toContain(applied.json.outcome);
}

beforeAll(async () => {
  daemon = await startFreshDaemon({ signedInToClaude: true });
  // Limits off, the way the owner does it at the machine: the file, then the confirmation a loosening is held for.
  await mkdir(path.join(daemon.home, 'config'), { recursive: true });
  await writeFile(path.join(daemon.home, 'config/limits.yaml'), 'enabled: false\n');
  const until = Date.now() + 30_000;
  for (;;) {
    const status = await daemon.call('GET', '/v1/config/status');
    const held = ((status.json?.pending ?? []) as { path: string; etag: string }[]).filter(item =>
      item.path.startsWith('limits'),
    );
    for (const item of held)
      expect((await daemon.call('POST', '/v1/config/confirm', { path: item.path, etag: item.etag })).status).toBe(200);
    if (held.length > 0 || Date.now() > until) break;
    await Bun.sleep(300);
  }
});

afterAll(async () => {
  await daemon?.stop();
});

describe('a fresh machine, first run, through the daemon’s own setup API (SIT)', () => {
  it('lists its runtimes on an empty home: 200, none', async () => {
    const listed = await daemon.call('GET', '/v1/runtimes');

    expect([listed.status, listed.json]).toEqual([200, { format: 'none', runtimes: [] }]);
  });

  it('scans: Claude Code is installed, and an import would make one runtime', async () => {
    const scan = await daemon.call('GET', '/v1/runtimes/setup/scan');

    expect(scan.status, scan.text).toBe(200);
    expect(scan.json.importing).toEqual({ available: true });
    expect(scan.json.tools.find((tool: { harness: string }) => tool.harness === 'claude-code')).toMatchObject({
      installed: true,
    });
    expect(scan.json.runtimes).toHaveLength(1);
  });

  it('onboards: the import adds the first runtime, on the host’s own sign-in', async () => {
    await apply({ kind: 'setup.import', include: ['claude-code'] });

    const listed = await daemon.call('GET', '/v1/runtimes');
    expect(listed.status, listed.text).toBe(200);
    expect(listed.json.format).toBe('present');
    expect(listed.json.runtimes.map((runtime: { name: string }) => runtime.name)).toEqual(['claude-starter']);
    expect(listed.json.runtimes[0].credential).toMatchObject({ store: 'host', status: 'ready' });
    // What `fy daemon import` reads for its last line: before the import there was no login to ask, now there is.
    const scan = await daemon.call('GET', '/v1/runtimes/setup/scan');
    expect(scan.json.harnesses.find((one: { harness: string }) => one.harness === 'claude-code').account).toMatchObject(
      { state: 'signed-in' },
    );
  });

  it('adds one more runtime on that login', async () => {
    await apply({
      kind: 'runtime.put',
      name: 'second-claude',
      credential: 'claude-you',
      profile: 'claude-starter',
      create: true,
      addAnother: true,
    });

    const listed = await daemon.call('GET', '/v1/runtimes');
    expect(listed.json.runtimes.map((runtime: { name: string }) => runtime.name).toSorted()).toEqual([
      'claude-starter',
      'second-claude',
    ]);
  });

  it('launches a ferret on the new runtime and sees it reach ready', async () => {
    const started = await daemon.call('POST', '/v1/ferrets', {
      folder: daemon.project,
      harness: 'claude-code',
      mode: 'interactive',
      runtime: 'second-claude',
    });
    expect(started.status, started.text).toBe(201);
    ferretId = started.json.id as string;

    let state = '';
    const until = Date.now() + 90_000;
    while (Date.now() < until) {
      const ferret = await daemon.call('GET', `/v1/ferrets/${ferretId}`);
      state = ferret.json?.state ?? '';
      if (state === 'idle' || state === 'stopped') break;
      await Bun.sleep(500);
    }

    const ferret = await daemon.call('GET', `/v1/ferrets/${ferretId}`);
    expect([state, ferret.json.runtime, ferret.json.cause ?? null], daemon.logs().slice(-2000)).toEqual([
      'idle',
      'second-claude',
      null,
    ]);
  });
});
