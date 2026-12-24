import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type FreshDaemon, startFreshDaemon } from '../support/fresh-daemon.ts';

setDefaultTimeout(240_000);

/**
 * MANY STARTS AT THE SAME MOMENT (SIT). A REAL `fyd` on an EMPTY `FY_HOME` with NO client beside it, so the daemon trusts no `fy`
 * (and so no `gh` shim can be written): every launch then closes the pane's `gh` config instead, and each close used to empty ONE
 * shared folder in several unlocked steps. Ten starts at the same moment broke each other (seen on a server: 7 of 10 refused with
 * HTTP 503 "a part of this launch that must be checked could not be read"). Ten starts, ten started.
 *
 * Ports the system picks only, loopback only, synthetic sign-in, ferret limits switched off through the daemon's own config path.
 */
const STARTS = 10;
let daemon: FreshDaemon;

async function apply(change: unknown): Promise<void> {
  const staged = await daemon.call('POST', '/v1/runtimes/proposals', { change });
  expect(staged.status, `${staged.text}\n${daemon.logs().slice(-3000)}`).toBe(200);
  const applied = await daemon.call('POST', `/v1/runtimes/proposals/${staged.json.id as string}/apply`, {});
  expect(applied.status, applied.text).toBe(200);
}

beforeAll(async () => {
  daemon = await startFreshDaemon({ signedInToClaude: true });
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
  await apply({ kind: 'setup.import', include: ['claude-code'] });
});

afterAll(async () => {
  await daemon?.stop();
});

describe('ten starts at the same moment on a machine with no trusted client (SIT)', () => {
  it('starts all ten, and each one reaches ready', async () => {
    const answers = await Promise.all(
      Array.from({ length: STARTS }, () =>
        daemon.call('POST', '/v1/ferrets', {
          folder: daemon.project,
          harness: 'claude-code',
          mode: 'interactive',
          runtime: 'claude-starter',
        }),
      ),
    );
    expect(
      answers.map(answer => [answer.status, answer.json?.reason ?? null]),
      daemon.logs().slice(-3000),
    ).toEqual(Array.from({ length: STARTS }, () => [201, null]));

    // The row must reach the path it is about: the daemon found no trusted client, so the launches closed the `gh` config.
    // The daemon writes its log lines to its own file a moment after the fact: wait for the line, never assume it.
    const note = 'git-accounts: GitHub client unavailable; ferret launch will be refused';
    let written = '';
    for (const until = Date.now() + 20_000; Date.now() < until && !written.includes(note); await Bun.sleep(200))
      written = await readFile(path.join(daemon.home, 'logs/fyd.log'), 'utf8').catch(() => '');
    expect(written, daemon.logs()).toContain(note);

    const ids = answers.map(answer => answer.json.id as string);
    const until = Date.now() + 120_000;
    let states: string[] = [];
    while (Date.now() < until) {
      states = await Promise.all(
        ids.map(async id => ((await daemon.call('GET', `/v1/ferrets/${id}`)).json?.state ?? '') as string),
      );
      if (states.every(state => state === 'idle' || state === 'stopped')) break;
      await Bun.sleep(500);
    }
    expect(states, daemon.logs().slice(-3000)).toEqual(Array.from({ length: STARTS }, () => 'idle'));
  });
});
