import { FakeGate, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { ChildHandle, RootsPort } from '@ferretry/kernel/contract';
import { nodeFs, rootsPortFor } from '@ferretry/kernel/host';
import { implementDaemon } from '@ferretry/kernel/manifest';
import { fixedClock, testHost, type TestHost } from '@ferretry/kernel/testing';
import { instantFromEpochMs } from '@ferretry/std';
import { LoginListSchema } from '../../contract/index.ts';
import { buildLoginsDaemon } from '../../daemon/index.ts';
import type { HousekeepingRequest } from '../../daemon/lib/credentials/housekeeping-protocol.ts';
import { emptyVault } from './fake-vault.ts';
import { inProcessHousekeeping } from './housekeeping.ts';

export const NOW = Date.parse('2026-12-30T09:00:00Z');
export const HOUR = 3_600_000;
const homes: string[] = [];
/** Takes the made-up homes away: each file's `afterEach`. */
export const clearHomes = async (): Promise<void> => {
  await Promise.all(homes.splice(0).map(home => rm(home, { recursive: true, force: true })));
};

export const CLAUDE = {
  claudeAiOauth: { accessToken: 'a-TESTONLY', refreshToken: 'r-TESTONLY', expiresAt: NOW + 48 * HOUR },
};

const jwt = (claims: unknown) => `fixture.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.fixture`;
export const CODEX = {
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
export const CLAUDE_PATH = '/api/oauth/usage';
export const CODEX_PATH = '/backend-api/wham/usage';

/**
 * The real Logins half over a temporary home, with made-up tokens and a scripted maker. `asked` is every address the maker was asked
 * at, `bearers` the key of each, and `started` every program the daemon tried to start: no renewal can hide from the two.
 */
export async function recordWorld(
  options: { readonly signsIn?: () => Promise<void>; readonly logins?: Readonly<Record<string, unknown>> } = {},
) {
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
  /** The sign-in of the person's own terminal, as Claude Code writes it in their home. */
  const putOwn = async (value: unknown) => {
    await mkdir(join(userHome, '.claude'), { recursive: true, mode: 0o700 });
    await writeFile(join(userHome, '.claude', '.credentials.json'), JSON.stringify(value), { mode: 0o600 });
  };
  /** A login of Ferretry's whose sign-in file is only a link to the one of the person's own terminal. */
  const linkToOwn = async (id: string) => {
    await mkdir(join(base, id), { recursive: true, mode: 0o700 });
    await symlink(join(userHome, '.claude', '.credentials.json'), join(base, id, '.credentials.json'));
  };
  const roots: RootsPort = rootsPortFor(
    nodeFs(() => 'fixture'),
    { home: fyHome, plugin: 'logins', worktrees: `${fyHome}-worktrees` },
    ['credentials'],
    () => undefined,
    { harnessFiles: ['.credentials.json', 'auth.json'], ownerHome: () => userHome },
  );
  const asked: string[] = [];
  const bearers: string[] = [];
  const started: string[] = [];
  /** What the maker answers for each usage address, or a function that makes the answer; no entry is a 404 (a key that may not read usage). */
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
    started.push('a program');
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
      logins: options.logins ?? {
        work: { harness: 'claude-code', store: 'ferretry' },
        ...(options.signsIn === undefined ? {} : { codex: { harness: 'codex', store: 'ferretry' } }),
      },
    },
    gate: new StandInAdmission(() => ownerStanding('ui')),
    clock,
    fetch: (url, init) => {
      const answer = answers.get(url.pathname);
      bearers.push(new Headers(init?.headers).get('authorization') ?? '');
      if (answer === undefined) return new Response('', { status: 404 });
      asked.push(url.pathname);
      return typeof answer === 'function' ? (answer as () => Response)() : Response.json(answer);
    },
  });
  await host.settle();
  const login = async (on: TestHost, id: string) =>
    LoginListSchema.parse((await on.request('GET', '/v1/logins')).json()).logins.find(candidate => candidate.id === id);
  return {
    host,
    clock,
    put,
    putOwn,
    linkToOwn,
    asked,
    bearers,
    started,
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
