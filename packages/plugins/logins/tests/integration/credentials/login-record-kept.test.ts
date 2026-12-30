import { FakeGate, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { ChildHandle, RootsPort } from '@ferretry/kernel/contract';
import { nodeFs, rootsPortFor } from '@ferretry/kernel/host';
import { implementDaemon } from '@ferretry/kernel/manifest';
import { fixedClock, testHost, type TestHost } from '@ferretry/kernel/testing';
import { instantFromEpochMs } from '@ferretry/std';
import { LoginListSchema } from '../../../contract/index.ts';
import { usageBars, usageBarText } from '../../../app/lib/logins-view.ts';
import { buildLoginsDaemon } from '../../../daemon/index.ts';
import type { HousekeepingRequest } from '../../../daemon/lib/credentials/housekeeping-protocol.ts';
import { emptyVault } from '../../support/fake-vault.ts';
import { inProcessHousekeeping } from '../../support/housekeeping.ts';

/**
 * THE LAST READING OF A LOGIN IS KEPT (one record per login, step 1a): the real Logins half over a temporary home, made-up
 * tokens and a scripted maker. Nothing real is read and no network is touched.
 *
 * D: a daemon that starts again lists the numbers its predecessor read (before: every number was empty after a restart).
 * A: one stored number, read 9 hours ago at 96% of the 5 hours, whose window has since refilled: the page never says "96% used".
 */

const NOW = Date.parse('2026-12-30T09:00:00Z');
const HOUR = 3_600_000;
const homes: string[] = [];
afterEach(async () => {
  await Promise.all(homes.splice(0).map(home => rm(home, { recursive: true, force: true })));
});

const CLAUDE = {
  claudeAiOauth: { accessToken: 'a-TESTONLY', refreshToken: 'r-TESTONLY', expiresAt: NOW + 48 * HOUR },
};

const jwt = (claims: unknown) => `fixture.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.fixture`;
const CODEX = {
  tokens: {
    access_token: jwt({ exp: NOW / 1_000 + 3_600 }),
    refresh_token: 'r-TESTONLY',
    id_token: jwt({ email: 'codex@example.test' }),
    account_id: 'fixture-account',
  },
  last_refresh: new Date(NOW).toISOString(),
};
const DEVICE_CODE = [
  '1. Open this link in your browser and sign in to your account',
  '   https://auth.openai.com/codex/device',
  '2. Enter this one-time code (expires in 15 minutes)',
  '   0IER-FFQW6',
  '',
].join('\n');
const CLAUDE_PATH = '/api/oauth/usage';
const CODEX_PATH = '/backend-api/wham/usage';

async function world(options: { readonly signsIn?: () => Promise<void> } = {}) {
  const fyHome = await mkdtemp(join(tmpdir(), 'logins-record-'));
  homes.push(fyHome);
  const base = join(fyHome, 'state', 'logins', 'credentials');
  const userHome = `${fyHome}-person`;
  homes.push(userHome);
  await mkdir(userHome, { recursive: true });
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
  /** What the maker answers for each usage address; no entry is a 404 (a key that may not read usage). */
  const answers = new Map<string, unknown>([
    [
      CLAUDE_PATH,
      {
        five_hour: { utilization: 96, resets_at: new Date(NOW + HOUR).toISOString() },
        seven_day: { utilization: 41, resets_at: new Date(NOW + 72 * HOUR).toISOString() },
      },
    ],
  ]);
  const posted: HousekeepingRequest[] = [];
  const daemon = buildLoginsDaemon();
  const child = (): ChildHandle => {
    if (options.signsIn === undefined) throw new Error('no program is started in this row');
    return {
      pid: 7,
      pipes: [],
      closePipes: () => undefined,
      stdout: new Response(DEVICE_CODE).body,
      stderr: new Response('').body,
      write: () => undefined,
      kill: () => undefined,
      exited: (async () => {
        await options.signsIn?.();
        return 0;
      })(),
    } as unknown as ChildHandle;
  };
  const wired = implementDaemon(daemon.manifest, {
    build: context => {
      if (daemon.build === undefined) throw new Error('missing build');
      const workers = inProcessHousekeeping({ root: roots.root('credentials'), fetch: context.kernel.fetch }, posted);
      const spawn = { ...context.kernel.spawn, start: child };
      return daemon.build({ ...context, kernel: { ...context.kernel, roots, workers, spawn } });
    },
  });
  const clock = fixedClock(instantFromEpochMs(NOW));
  const host = await testHost({
    ownerHome: userHome,
    plugins: [wired],
    fakes: { gate: new FakeGate(), vault: emptyVault() },
    config: {
      logins: {
        work: { harness: 'claude-code', store: 'ferretry' },
        ...(options.signsIn === undefined ? {} : { codex: { harness: 'codex', store: 'ferretry' } }),
      },
    },
    gate: new StandInAdmission(() => ownerStanding('ui')),
    clock,
    fetch: url => {
      const answer = answers.get(url.pathname);
      if (answer === undefined) return new Response('', { status: 404 });
      asked.push(url.pathname);
      return Response.json(answer);
    },
  });
  await host.settle();
  const login = async (on: TestHost, id: string) =>
    LoginListSchema.parse((await on.request('GET', '/v1/logins')).json()).logins.find(candidate => candidate.id === id);
  return {
    host,
    clock,
    put,
    asked,
    login,
    answers,
    until: async (done: () => boolean | Promise<boolean>, what: string) => {
      for (let attempt = 0; attempt < 2_000; attempt += 1) {
        if (await done()) return;
        await Bun.sleep(1);
      }
      throw new Error(`never: ${what}`);
    },
  };
}

describe('the last reading of a login is kept over a restart (case D)', () => {
  test('a daemon that starts again lists the 96% and 41% its predecessor read, with the time of the read', async () => {
    const w = await world();
    await w.put('work/.credentials.json', CLAUDE);
    let again: TestHost | undefined;
    try {
      expect((await w.host.request('POST', '/v1/logins/work/check', { body: {} })).status).toBe(200);
      expect(w.asked).toEqual(['/api/oauth/usage']);
      expect((await w.login(w.host, 'work'))?.usage).toMatchObject({
        fiveHour: { usedPercent: 96 },
        weekly: { usedPercent: 41 },
      });

      again = await w.host.restart();
      await again.settle();
      const after = await w.login(again, 'work');
      expect(after?.usage).toMatchObject({ fiveHour: { usedPercent: 96 }, weekly: { usedPercent: 41 } });
      expect(after?.usage.at).toBe(instantFromEpochMs(NOW));
      // The restart asked nobody: the number is the one kept.
      expect(w.asked).toEqual(['/api/oauth/usage']);
    } finally {
      await (again ?? w.host).stop();
    }
  });
});

describe('a window that refilled since the read (case A)', () => {
  test('the page says "refilled at …, not read since", never "96% used" and never a full bar', async () => {
    const w = await world();
    await w.put('work/.credentials.json', CLAUDE);
    let again: TestHost | undefined;
    try {
      await w.host.request('POST', '/v1/logins/work/check', { body: {} });
      again = await w.host.restart();
      await w.clock.advance(9 * HOUR);
      await again.settle();
      const login = await w.login(again, 'work');
      // The daemon keeps the window as it was read, with the reset that has passed: every reader can see that it is over.
      expect(login?.usage.fiveHour).toMatchObject({ usedPercent: 96 });
      const words = (usageBars(login as never, NOW + 9 * HOUR) ?? []).map(usageBarText);
      expect(words[0]).toMatch(/^5h: refilled at .+, not read since$/u);
      expect(words.join(' ')).not.toContain('96% used');
    } finally {
      await (again ?? w.host).stop();
    }
  });
});

describe('a number is not another account’s (the entry goes with its login)', () => {
  test('a login removed and added again under the same name, by a key that cannot read usage, shows no number, over a restart too', async () => {
    const w = await world();
    await w.put('work/.credentials.json', CLAUDE);
    let again: TestHost | undefined;
    try {
      await w.host.request('POST', '/v1/logins/work/check', { body: {} });
      expect((await w.login(w.host, 'work'))?.usage.fiveHour.usedPercent).toBe(96);

      w.host.setConfig('logins', {});
      await w.host.settle();
      w.answers.delete(CLAUDE_PATH);
      w.host.setConfig('logins', { work: { harness: 'claude-code', store: 'ferretry' } });
      await w.host.settle();
      await Bun.sleep(50);
      expect((await w.login(w.host, 'work'))?.usage).toMatchObject({ fiveHour: {}, weekly: {} });

      again = await w.host.restart();
      await again.settle();
      expect((await w.login(again, 'work'))?.usage).toMatchObject({ fiveHour: {}, weekly: {} });
    } finally {
      await (again ?? w.host).stop();
    }
  });

  test('a sign-in that is finished again, as another account that cannot be read, shows no number, over a restart too', async () => {
    let written: () => Promise<void> = async () => undefined;
    const w = await world({ signsIn: () => written() });
    written = () => w.put('codex/auth.json', CODEX);
    let again: TestHost | undefined;
    try {
      w.answers.set(CODEX_PATH, { rate_limit: { primary_window: { used_percent: 37, limit_window_seconds: 18_000 } } });
      expect((await w.host.request('POST', '/v1/logins/sign-in', { body: { loginId: 'codex' } })).status).toBe(200);
      await w.until(
        async () => (await w.login(w.host, 'codex'))?.usage.fiveHour.usedPercent === 37,
        'the first number',
      );

      w.answers.delete(CODEX_PATH);
      expect((await w.host.request('POST', '/v1/logins/sign-in', { body: { loginId: 'codex' } })).status).toBe(200);
      await w.until(
        async () => (await w.login(w.host, 'codex'))?.usage.fiveHour.usedPercent === undefined,
        'the number of the account before goes',
      );

      again = await w.host.restart();
      await again.settle();
      expect((await w.login(again, 'codex'))?.usage).toMatchObject({ fiveHour: {}, weekly: {} });
    } finally {
      await (again ?? w.host).stop();
    }
  });
});
