import { FakeGate, ferretStanding, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { ChildHandle, FerretId, RootsPort } from '@ferretry/kernel/contract';
import { nodeFs, rootsPortFor } from '@ferretry/kernel/host';
import { implementDaemon } from '@ferretry/kernel/manifest';
import { fixedClock, testHost } from '@ferretry/kernel/testing';
import { instantFromEpochMs } from '@ferretry/std';
import { LoginChanged, LoginListSchema } from '../../../contract/index.ts';
import { buildLoginsDaemon } from '../../../daemon/index.ts';
import type { HousekeepingRequest } from '../../../daemon/lib/credentials/housekeeping-protocol.ts';
import { emptyVault } from '../../support/fake-vault.ts';
import { inProcessHousekeeping } from '../../support/housekeeping.ts';

/**
 * The quota of a Claude or Codex sign-in is read once when the sign-in arrives, with nobody looking: the real Logins half,
 * the real sign-in flow and the real job code over a temporary home, fake tokens and a scripted provider. No network.
 */

const NOW = Date.parse('2026-10-16T09:00:00Z');
const homes: string[] = [];
afterEach(async () => {
  await Promise.all(homes.splice(0).map(home => rm(home, { recursive: true, force: true })));
});

const jwt = (claims: unknown) => `fixture.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.fixture`;
const CLAUDE = {
  claudeAiOauth: { accessToken: 'a-TESTONLY', refreshToken: 'r-TESTONLY', expiresAt: NOW + 3_600_000 },
};
const CODEX = {
  tokens: {
    access_token: jwt({ exp: NOW / 1_000 + 3_600 }),
    refresh_token: 'r-TESTONLY',
    id_token: jwt({ email: 'codex@example.test' }),
    account_id: 'fixture-account',
  },
  last_refresh: new Date(NOW).toISOString(),
};
const ANSWERS: Record<string, unknown> = {
  '/api/oauth/usage': { five_hour: { utilization: 42 }, seven_day: { utilization: 11 } },
  '/backend-api/wham/usage': { rate_limit: { primary_window: { used_percent: 37, limit_window_seconds: 18_000 } } },
};
const DEVICE_CODE = [
  '1. Open this link in your browser and sign in to your account',
  '   https://auth.openai.com/codex/device',
  '2. Enter this one-time code (expires in 15 minutes)',
  '   0IER-FFQW6',
  '',
].join('\n');

/** Each `logins.changed` that says a login's status moved, which is also the word that its numbers are in. */
const statusWords = (published: readonly { readonly event: string; readonly payload: unknown }[]) =>
  published
    .filter(({ event }) => event === LoginChanged.name)
    .map(({ payload }) => payload as { readonly loginId: string; readonly change: string })
    .filter(({ change }) => change === 'status');

async function world(logins: Record<string, unknown>, signsIn?: () => Promise<void>) {
  const fyHome = await mkdtemp(join(tmpdir(), 'logins-new-usage-'));
  homes.push(fyHome);
  const base = join(fyHome, 'state', 'logins', 'credentials');
  const userHome = `${fyHome}-person`;
  homes.push(userHome);
  await mkdir(userHome, { recursive: true });
  const putAtHome = async (path: string, value: unknown) => {
    await mkdir(dirname(join(userHome, path)), { recursive: true, mode: 0o700 });
    await writeFile(join(userHome, path), JSON.stringify(value), { mode: 0o600 });
  };
  await mkdir(base, { recursive: true, mode: 0o700 });
  const put = async (path: string, value: unknown) => {
    await mkdir(dirname(join(base, path)), { recursive: true, mode: 0o700 });
    await writeFile(join(base, path), JSON.stringify(value), { mode: 0o600 });
  };
  const roots: RootsPort = rootsPortFor(
    nodeFs(() => 'fixture'),
    { home: fyHome, plugin: 'logins', worktrees: `${fyHome}-worktrees` },
    ['credentials'],
    () => undefined,
    { harnessFiles: ['.credentials.json', 'auth.json'], ownerHome: () => userHome },
  );
  const asked: string[] = [];
  const hosts = new Set<string>();
  let said = 0;
  const posted: HousekeepingRequest[] = [];
  const daemon = buildLoginsDaemon();
  const child = (): ChildHandle =>
    ({
      pid: 7,
      pipes: [],
      closePipes: () => undefined,
      stdout: new Response(DEVICE_CODE).body,
      stderr: new Response('').body,
      write: () => undefined,
      kill: () => undefined,
      exited: (async () => {
        await signsIn?.();
        return 0;
      })(),
    }) as unknown as ChildHandle;
  const wired = implementDaemon(daemon.manifest, {
    build: context => {
      if (daemon.build === undefined) throw new Error('missing build');
      const workers = inProcessHousekeeping({ root: roots.root('credentials'), fetch: context.kernel.fetch }, posted);
      const spawn = { ...context.kernel.spawn, start: child };
      return daemon.build({ ...context, kernel: { ...context.kernel, roots, workers, spawn } });
    },
  });
  const clock = fixedClock(instantFromEpochMs(NOW));
  let standing = ownerStanding('ui');
  const host = await testHost({
    ownerHome: userHome,
    plugins: [wired],
    fakes: { gate: new FakeGate(), vault: emptyVault() },
    config: { logins },
    gate: new StandInAdmission(() => standing),
    clock,
    fetch: url => {
      hosts.add(url.host);
      const answer = ANSWERS[url.pathname];
      if (answer === undefined) return new Response('', { status: 404 });
      asked.push(url.pathname);
      said = statusWords(host.published).length;
      return Response.json(answer);
    },
  });
  await host.settle();
  const until = async (done: () => boolean | Promise<boolean>, what: string) => {
    for (let attempt = 0; attempt < 2_000; attempt += 1) {
      if (await done()) return;
      await Bun.sleep(1);
    }
    throw new Error(`never: ${what}`);
  };
  const usage = async (id: string) =>
    LoginListSchema.parse((await host.request('GET', '/v1/logins')).json()).logins.find(login => login.id === id)
      ?.usage;
  const announced = (id: string) => statusWords(host.published).filter(word => word.loginId === id).length;
  const callAs = (next: typeof standing) => {
    standing = next;
  };
  return { host, clock, callAs, put, putAtHome, asked, hosts, saidBefore: () => said, until, usage, announced };
}

describe('the quota of a new sign-in', () => {
  test('a Codex sign-in that ends reads it once, and says so when the numbers are in', async () => {
    let written: () => Promise<void> = async () => undefined;
    const w = await world({ codex: { harness: 'codex', store: 'ferretry' } }, () => written());
    written = () => w.put('codex/auth.json', CODEX);
    try {
      const started = await w.host.request('POST', '/v1/logins/sign-in', { body: { loginId: 'codex' } });
      expect(started.status).toBe(200);
      await w.until(() => w.asked.length > 0, 'the free read');
      // The words said before the read was asked for: a page that is open reads the list again on one said after it.
      await w.until(() => w.announced('codex') > w.saidBefore(), 'a word that the numbers are in');
      await Bun.sleep(50);
      expect(w.asked).toEqual(['/backend-api/wham/usage']);
      expect((await w.usage('codex'))?.fiveHour.usedPercent).toBe(37);
    } finally {
      await w.host.stop();
    }
  });

  test('a Claude login that arrives signed in is read once', async () => {
    const w = await world({});
    try {
      await w.put('work/.credentials.json', CLAUDE);
      w.host.setConfig('logins', { work: { harness: 'claude-code', store: 'ferretry' } });
      await w.until(() => w.announced('work') === 1, 'the word that the numbers are in');
      expect(w.asked).toEqual(['/api/oauth/usage']);
      expect(await w.usage('work')).toMatchObject({ fiveHour: { usedPercent: 42 }, weekly: { usedPercent: 11 } });
    } finally {
      await w.host.stop();
    }
  });

  test('a login that names an address of its own is still read, and renewed, at its maker', async () => {
    const w = await world({});
    const address = 'https://gateway.example';
    try {
      await w.put('work/.credentials.json', { claudeAiOauth: { ...CLAUDE.claudeAiOauth, expiresAt: NOW - 1_000 } });
      await w.put('codex/auth.json', CODEX);
      w.host.setConfig('logins', {
        work: { harness: 'claude-code', store: 'ferretry', address },
        codex: { harness: 'codex', store: 'ferretry', address },
      });
      await w.until(() => w.announced('codex') === 1, 'the word that the numbers are in');
      await w.host.request('POST', '/v1/logins/work/check', { body: {} });
      await w.until(() => w.hosts.size > 1, 'both makers');
      expect([...w.hosts].filter(host => host.includes('gateway.example'))).toEqual([]);
      expect([...w.hosts].every(host => /(?:^|\.)(?:anthropic|claude|chatgpt|openai)\.com$/u.test(host))).toBe(true);
    } finally {
      await w.host.stop();
    }
  });

  test('an empty slot and a login that is switched off ask nobody, a sign-in shared with the terminal included', async () => {
    const w = await world({});
    try {
      await w.put('off/.credentials.json', CLAUDE);
      await w.putAtHome('.claude/.credentials.json', CLAUDE);
      w.host.setConfig('logins', {
        empty: { harness: 'claude-code', store: 'ferretry' },
        off: { harness: 'claude-code', store: 'ferretry', disabled: {} },
        terminal: { harness: 'claude-code', store: 'host', disabled: {} },
        'terminal-codex': { harness: 'codex', store: 'host' },
      });
      await w.host.settle();
      await Bun.sleep(50);
      expect(w.asked).toEqual([]);
      expect([w.announced('empty'), w.announced('off'), w.announced('terminal')]).toEqual([0, 0, 0]);
    } finally {
      await w.host.stop();
    }
  });
});

/**
 * A sign-in shared with the person's terminal: the owner allowed its token for this read only ("Yes, only for that"), when
 * the login is added and on a person's Check now.
 */
describe('what is left on a sign-in shared with the terminal', () => {
  const HOST = {
    terminal: { harness: 'claude-code', store: 'host' },
    'terminal-codex': { harness: 'codex', store: 'host' },
  };
  const both = async () => {
    const w = await world({});
    await w.putAtHome('.claude/.credentials.json', CLAUDE);
    await w.putAtHome('.codex/auth.json', CODEX);
    w.host.setConfig('logins', HOST);
    await w.until(() => w.announced('terminal') === 1 && w.announced('terminal-codex') === 1, 'both numbers');
    return w;
  };

  test('is read once when the login is added, for Claude and for Codex, and nothing but numbers is said', async () => {
    const w = await both();
    try {
      expect(w.asked.toSorted()).toEqual(['/api/oauth/usage', '/backend-api/wham/usage']);
      expect(await w.usage('terminal')).toMatchObject({ fiveHour: { usedPercent: 42 }, weekly: { usedPercent: 11 } });
      expect((await w.usage('terminal-codex'))?.fiveHour.usedPercent).toBe(37);
      const said = JSON.stringify([
        (await w.host.request('GET', '/v1/logins')).json(),
        w.host.logs,
        w.host.published.map(({ event, payload }) => [event, payload]),
      ]);
      for (const secret of ['a-TESTONLY', 'r-TESTONLY', CODEX.tokens.access_token, 'fixture-account'])
        expect(said.includes(secret)).toBe(false);
    } finally {
      await w.host.stop();
    }
  });

  test('is not read again by an open list, by time passing or by an edit: only by a person’s Check now', async () => {
    const w = await both();
    try {
      for (let hour = 0; hour < 24; hour += 1) {
        await w.usage('terminal');
        await w.clock.advance(3_600_000);
      }
      w.host.setConfig('logins', { ...HOST, terminal: { ...HOST.terminal, label: 'Mine' } });
      await w.host.settle();
      await Bun.sleep(50);
      expect(w.asked).toHaveLength(2);

      // A day later the sign-in has run out (an hour of life in the fixture): Check now sends nothing and renews nothing.
      expect((await w.host.request('POST', '/v1/logins/terminal/check', { body: {} })).status).toBe(200);
      expect(w.asked).toHaveLength(2);

      const fresh = { ...CLAUDE.claudeAiOauth, expiresAt: NOW + 48 * 3_600_000 };
      await w.putAtHome('.claude/.credentials.json', { claudeAiOauth: fresh });
      // A ferret may call the route, but the owner allowed this for a person's press: refused, and nothing is sent.
      // The second is a ferret on the machine's own access, which Gate lets through to Logins.
      const byFerret = ferretStanding('f1' as FerretId);
      for (const standing of [byFerret, { ...ownerStanding(), actor: byFerret.actor }]) {
        w.callAs(standing);
        const refused = await w.host.request('POST', '/v1/logins/terminal/check', { body: {} });
        expect(refused.status).toBe(409);
        expect(w.asked).toHaveLength(2);
      }
      w.callAs(ownerStanding('ui'));

      const checked = await w.host.request('POST', '/v1/logins/terminal/check', { body: {} });
      expect(checked.status).toBe(200);
      expect(w.asked.slice(2)).toEqual(['/api/oauth/usage']);
      expect(JSON.stringify(checked.json()).includes('TESTONLY')).toBe(false);
    } finally {
      await w.host.stop();
    }
  });

  test('login files that come and go ask once in ten minutes: a ferret can write them', async () => {
    const w = await both();
    const quiet = async () => {
      await w.host.settle();
      await Bun.sleep(50);
    };
    try {
      for (const id of ['terminal', 'again', 'terminal', 'other', 'terminal']) {
        w.host.setConfig('logins', {});
        await quiet();
        w.host.setConfig('logins', { [id]: HOST.terminal });
        await quiet();
      }
      expect(w.asked).toHaveLength(2);

      // The person is not held back by it.
      expect((await w.host.request('POST', '/v1/logins/terminal/check', { body: {} })).status).toBe(200);
      expect(w.asked.slice(2)).toEqual(['/api/oauth/usage']);
    } finally {
      await w.host.stop();
    }
  });

  test('a start of the daemon asks nobody, with the logins already there (so neither does an update)', async () => {
    const w = await both();
    const again = await w.host.restart();
    try {
      await again.settle();
      await Bun.sleep(100);
      const list = LoginListSchema.parse((await again.request('GET', '/v1/logins')).json());
      expect(list.logins.map(login => String(login.id)).toSorted()).toEqual(['terminal', 'terminal-codex']);
      expect(w.asked).toHaveLength(2);
      expect((await again.request('POST', '/v1/logins/terminal/check', { body: {} })).status).toBe(200);
      expect(w.asked).toHaveLength(3);
    } finally {
      await again.stop();
    }
  });

  test('a number whose window has reset is not shown any more, so an old "100%" never says the login is at its limit', async () => {
    const w = await both();
    try {
      await w.clock.advance(5 * 3_600_000);
      expect(await w.usage('terminal')).toMatchObject({ fiveHour: {}, weekly: { usedPercent: 11 } });
      expect((await w.usage('terminal'))?.fiveHour.usedPercent).toBeUndefined();
      await w.clock.advance(7 * 24 * 3_600_000);
      expect((await w.usage('terminal'))?.weekly.usedPercent).toBeUndefined();
    } finally {
      await w.host.stop();
    }
  });
});

describe('a number that changes while pages are open', () => {
  /** What `fy statusline` leaves for a working Claude ferret: written from another program, without a word to the daemon. */
  const statusLine = (percent: number, at: number) => ({
    version: 1,
    source: 'claude-statusline',
    at,
    weekly: { usedPercent: percent, resetAt: NOW + 86_400_000 },
  });
  const signedIn = async () => {
    const w = await world({ work: { harness: 'claude-code', store: 'ferretry' } });
    await w.put('work/.credentials.json', CLAUDE);
    return w;
  };

  test('the first list that carries a working ferret’s new number makes one word, and a list after it none', async () => {
    const w = await signedIn();
    try {
      await w.put('work/usage.json', statusLine(40, NOW));
      expect((await w.usage('work'))?.weekly.usedPercent).toBe(40);
      await w.host.settle();
      const before = w.announced('work');
      await w.clock.advance(60_000 as never);
      await w.put('work/usage.json', statusLine(52, NOW + 60_000));
      await w.host.settle();
      expect(w.announced('work')).toBe(before);
      expect((await w.usage('work'))?.weekly.usedPercent).toBe(52);
      await w.until(() => w.announced('work') === before + 1, 'the word that the number is new');
      await w.clock.advance(60_000 as never);
      await w.usage('work');
      await w.host.settle();
      expect(w.announced('work')).toBe(before + 1);
      expect(w.asked).toEqual([]);
    } finally {
      await w.host.stop();
    }
  });

  test('the clock’s own read makes the word by itself, with nobody listing the logins', async () => {
    const w = await signedIn();
    try {
      await w.put('work/usage.json', statusLine(5, NOW));
      expect((await w.usage('work'))?.weekly.usedPercent).toBe(5);
      // A first pass says what the health of the sign-in is, which has a word of its own; the number is young, so nobody is asked.
      await w.host.runJob('logins.health');
      await w.host.settle();
      expect(w.asked).toEqual([]);
      const before = w.announced('work');
      await w.clock.advance((16 * 60_000) as never);
      if (w.asked.length === 0) await w.host.runJob('logins.health');
      await w.until(() => w.asked.length === 1, 'the free read');
      await w.host.settle();
      expect(w.announced('work')).toBe(before + 1);
      expect((await w.usage('work'))?.weekly.usedPercent).toBe(11);
      await w.host.settle();
      expect(w.announced('work')).toBe(before + 1);
    } finally {
      await w.host.stop();
    }
  });
});
