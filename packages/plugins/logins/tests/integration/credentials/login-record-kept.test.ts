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

async function world() {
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
  let answer: unknown = {
    five_hour: { utilization: 96, resets_at: new Date(NOW + HOUR).toISOString() },
    seven_day: { utilization: 41, resets_at: new Date(NOW + 72 * HOUR).toISOString() },
  };
  const posted: HousekeepingRequest[] = [];
  const daemon = buildLoginsDaemon();
  const noChild = (): ChildHandle => {
    throw new Error('no program is started in this row');
  };
  const wired = implementDaemon(daemon.manifest, {
    build: context => {
      if (daemon.build === undefined) throw new Error('missing build');
      const workers = inProcessHousekeeping({ root: roots.root('credentials'), fetch: context.kernel.fetch }, posted);
      const spawn = { ...context.kernel.spawn, start: noChild };
      return daemon.build({ ...context, kernel: { ...context.kernel, roots, workers, spawn } });
    },
  });
  const clock = fixedClock(instantFromEpochMs(NOW));
  const host = await testHost({
    ownerHome: userHome,
    plugins: [wired],
    fakes: { gate: new FakeGate(), vault: emptyVault() },
    config: { logins: { work: { harness: 'claude-code', store: 'ferretry' } } },
    gate: new StandInAdmission(() => ownerStanding('ui')),
    clock,
    fetch: url => {
      if (url.pathname !== '/api/oauth/usage') return new Response('', { status: 404 });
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
    says: (next: unknown) => {
      answer = next;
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
      expect(after?.usage.at).toBe(new Date(NOW).toISOString());
      // The restart asked nobody: the number is the one kept.
      expect(w.asked).toEqual(['/api/oauth/usage']);
    } finally {
      await (again ?? w.host).stop();
    }
  });
});

describe('a window that refilled since the read (case A)', () => {
  test('the page says "reset since, not read again", never "96% used" and never a full bar', async () => {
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
      expect(words[0]).toBe('5h: reset since, not read again');
      expect(words.join(' ')).not.toContain('96% used');
    } finally {
      await (again ?? w.host).stop();
    }
  });
});
