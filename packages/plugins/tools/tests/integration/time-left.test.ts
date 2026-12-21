/**
 * The time-left runner on a REAL kernel host: a real script, started through the one shared run path (`runToolCommand`) with the
 * install's secret in that child's environment only. The fake `nix` and the Vault stand-ins are the ones the run tests use; every
 * secret value is built at run time.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AdmissionPort } from '@ferretry/core-gate/contract';
import { ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import type { SecretName } from '@ferretry/core-vault/contract';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { type ApiRequest, headersFrom, queryFrom } from '@ferretry/kernel/contract';
import { bootHost, realAdapters, type RunningHost } from '@ferretry/kernel/host';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { owner, testArrival } from '@ferretry/kernel/testing';
import { ProjectsPort } from '@ferretry/plugin-projects/contract';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { type ToolsApi, ToolsPort } from '../../contract/index.ts';
import toolsDaemon from '../../daemon/index.ts';
import { manifest, skill } from '../unit/support.ts';
import { asksStandIn, ferretsStandIn, vaultStandIn } from './stand-ins.ts';

const PROJECT = { id: '11111111-1111-4111-8111-111111111111', name: 'ferretry', path: '/work/ferretry' };
/** Built at run time: no secret-looking literal sits in this file. */
const VALUE = `fake-${'q'.repeat(10)}-${Date.now().toString(36)}`;
const OTHER = `other-${'w'.repeat(9)}-${Date.now().toString(36)}`;
/** What a script prints when it is careless: a token that is not the install's own. */
const STRAY = `tok-${'s'.repeat(16)}`;

const gate = definePlugin({
  id: 'gate',
  title: 'Gate',
  version: '5.0.0',
  api: 5,
  core: true,
  kinds: [],
  provides: { admission: AdmissionPort },
});
const projects = definePlugin({
  id: 'projects',
  title: 'Projects',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: [],
  provides: { projects: ProjectsPort },
});
/** Reads Tools through its port, the way another plugin (the evening list) does. */
const probe = definePlugin({
  id: 'probe',
  title: 'Probe',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: [],
  uses: { tools: ToolsPort },
});

let root: string;
let out: string;
const hosts: RunningHost[] = [];
const vault = new FakeVault();
const logs: string[] = [];
/** The probe's handle on Tools: read at use, because a plugin that is not built yet answers nothing. */
const seen: { handle: { current(): ToolsApi | undefined } | undefined; readonly tools: ToolsApi | undefined } = {
  handle: undefined,
  get tools() {
    return this.handle?.current();
  },
};

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'fy-tool-time-left-'));
  out = join(root, 'store', 'abc-aws');
  const bin = join(root, 'bin');
  await mkdir(bin, { recursive: true });
  await mkdir(join(out, 'bin'), { recursive: true });
  await writeFile(
    join(bin, 'nix'),
    `#!/bin/sh\nif [ "$1" = build ] && [ "$2" = --offline ]; then for selected; do :; done; ln -sfn "$selected" "$4"; echo "$selected"; exit 0; fi\necho ${out}\n`,
  );
  await chmod(join(bin, 'nix'), 0o755);
  logs.length = 0;
  seen.handle = undefined;
});

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop();
  await rm(root, { recursive: true, force: true });
});

const script = async (name: string, body: string) => {
  await writeFile(join(out, 'bin', name), `#!/bin/sh\n${body}\n`);
  await chmod(join(out, 'bin', name), 0o755);
};

async function boot(): Promise<RunningHost> {
  const home = join(root, 'home');
  await vault.put('WORK_PROFILE' as SecretName, VALUE);
  await vault.put('OTHER_TOKEN' as SecretName, OTHER);
  const outcome = await bootHost({
    home,
    version: '5.0.0',
    implementations: [
      implementDaemon(gate, {
        build: () => ({
          provides: {
            admission: Object.assign(new StandInAdmission(() => ownerStanding()), {
              judgeConfigWrite: () => 'apply' as const,
            }),
          },
        }),
      }),
      implementDaemon(projects, {
        build: () => ({ provides: { projects: { list: async () => [PROJECT] } as never } }),
      }),
      implementDaemon(probe, {
        build: ({ uses }) => {
          seen.handle = uses.tools;
          return {};
        },
      }),
      vaultStandIn(
        vault,
        new Map([
          ['WORK_PROFILE' as SecretName, VALUE],
          ['OTHER_TOKEN' as SecretName, OTHER],
        ]),
      ),
      ferretsStandIn(PROJECT.path),
      asksStandIn(new StubAsksV2Store()),
      toolsDaemon,
    ],
    adapters: realAdapters(home, record => logs.push(JSON.stringify(record)), {
      binary: 'fy',
      sealedEnv: { PATH: `${join(root, 'bin')}:/usr/bin:/bin`, HOME: root },
    }),
  });
  if (outcome.kind !== 'running') throw new Error(outcome.sentence);
  hosts.push(outcome.host);
  return outcome.host;
}

const request = (method: string, path: string, body?: unknown): ApiRequest => ({
  method,
  path,
  query: queryFrom([]),
  headers: headersFrom({ 'x-fy-request-id': crypto.randomUUID() }),
  arrival: testArrival(owner()),
  text: async () => (body === undefined ? '' : JSON.stringify(body)),
});

async function call(host: RunningHost, method: string, path: string, body?: unknown) {
  const response = await host.dispatch(request(method, path, body));
  return { status: response.status, json: response.body === '' ? undefined : (JSON.parse(response.body) as any) };
}

const pkg = (over = {}) => ({ manifest: manifest({ bin: 'aws2', setup: { kind: 'none' }, ...over }), skill: skill() });

async function addAws(host: RunningHost, over: Record<string, unknown> = {}, as = 'work') {
  const added = await call(host, 'POST', '/v1/tools/installs', {
    project: 'ferretry',
    as,
    package: pkg(over),
    secrets: { AWS_PROFILE: 'WORK_PROFILE', AWS_SSO_START_URL: 'WORK_PROFILE' },
  });
  expect(added.status, JSON.stringify(added.json)).toBe(200);
}

/** The build runs ahead, in the background: a run is refused until it is done. */
async function built(host: RunningHost) {
  for (let tries = 0; tries < 200; tries += 1) {
    const answer = await call(host, 'POST', '/v1/tools/run', { tool: 'aws', argv: ['x'], cwd: PROJECT.path });
    if (!String(answer.json.refused ?? '').includes('still building')) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error('the build never finished');
}

const tools = (): ToolsApi => {
  const api = seen.tools;
  if (api === undefined) throw new Error('Tools is not provided to the probe');
  return api;
};

const signIns = async (host: RunningHost) => (await call(host, 'GET', '/v1/tools/sign-ins')).json.rows;

describe('the time-left runner on a real host', () => {
  test('a real script runs through the shared path with the install’s secret in its own environment only, and the seconds it prints are the time left', async () => {
    await script('aws2', 'exit 0');
    // It counts the characters of the secret it was given and of one it must NOT have been given.
    await script('aws-time-left', 'echo "${#AWS_PROFILE}${OTHER_TOKEN:+x}"');
    const host = await boot();
    await addAws(host);
    await built(host);
    const before = logs.length;
    await tools().refreshTimeLeft();
    const [row] = await signIns(host);
    expect(row.timeLeft).toMatchObject({ kind: 'left', via: 'script' });
    // The script printed the length of the install's own secret, and no `x`: the other secret never reached that child. The count
    // runs down with the real clock between the read and now.
    expect(row.timeLeft.secondsLeft).toBeLessThanOrEqual(VALUE.length);
    expect(row.timeLeft.secondsLeft).toBeGreaterThan(VALUE.length - 10);
    expect(JSON.stringify(row)).not.toContain(VALUE);
    expect(logs.join('\n')).not.toContain(VALUE);
    // Quiet: a check every minute writes no line per run, and names no ferret.
    expect(logs.slice(before).join('\n')).not.toMatch(/Tools: (ran|ferret) /u);
  }, 60_000);

  test('what a script prints that is not a count of seconds is refused: recorded as "could not read time left" and never echoed, logged or stored', async () => {
    await script('aws2', 'exit 0');
    for (const body of [`echo ${STRAY}`, 'echo "$AWS_PROFILE"', 'echo 12 seconds', 'echo 5; exit 4', 'sleep 0.1']) {
      await script('aws-time-left', body);
      const host = await boot();
      await addAws(host);
      await built(host);
      await tools().refreshTimeLeft();
      const [row] = await signIns(host);
      expect(row.timeLeft.kind, body).toBe('unreadable');
      const everything = `${JSON.stringify(await signIns(host))}${JSON.stringify(await tools().credentialTimes())}${logs.join('\n')}`;
      expect(everything).not.toContain(STRAY);
      expect(everything).not.toContain(VALUE);
      expect(everything).not.toContain('redacted');
      await hosts.pop()?.stop();
      await rm(join(root, 'home'), { recursive: true, force: true });
      logs.length = 0;
    }
  }, 120_000);

  test('a script that exits normally leaves none of its own children running, and what it printed still counts', async () => {
    const pids = join(root, 'pid');
    await script('aws2', 'exit 0');
    // A background child that holds no pipe: it would outlive the script, with the install's secret in its environment.
    await script('aws-time-left', `sleep 60 >/dev/null 2>&1 </dev/null &\necho $! > ${pids}\necho 600`);
    const host = await boot();
    await addAws(host);
    await built(host);
    await tools().refreshTimeLeft();
    const [row] = await signIns(host);
    expect(row.timeLeft).toMatchObject({ kind: 'left', via: 'script' });
    const pid = Number((await Bun.file(pids).text()).trim());
    expect(pid).toBeGreaterThan(1);
    for (let tries = 0; tries < 100; tries += 1) {
      try {
        process.kill(pid, 0);
      } catch {
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    process.kill(pid, 'SIGKILL');
    throw new Error('the script’s child is still running');
  }, 60_000);

  test('an install with no script has no time to count unless a person signed in, and the evening list names nothing for it', async () => {
    await script('aws2', 'exit 0');
    const host = await boot();
    // Nothing to sign in to (setup none), and one that renews itself: neither has a sign-in date to count from, at any hour.
    await addAws(host, { timeLeft: undefined });
    await addAws(host, { name: 'argo', selfMaintaining: true, timeLeft: undefined, flake: manifest().flake }, 'ci');
    await tools().refreshTimeLeft();
    const rows = await signIns(host);
    expect(rows.map((row: { name: string }) => row.name)).toEqual(['argo · ci', 'aws · work']);
    for (const row of rows) expect(row.timeLeft).toEqual({ kind: 'unknown' });
    expect(await tools().credentialTimes()).toEqual([]);
  }, 60_000);

  test('a script that cannot be read reaches the evening list as could not read time left, with no time and nothing it printed', async () => {
    await script('aws2', 'exit 0');
    await script('aws-time-left', `echo ${STRAY}`);
    const host = await boot();
    await addAws(host);
    await built(host);
    await tools().refreshTimeLeft();
    const times = await tools().credentialTimes();
    expect(times).toEqual([{ id: `${PROJECT.id}/aws/work`, name: 'aws · work', renewable: false, unreadable: true }]);
    expect(JSON.stringify(times)).not.toContain(STRAY);
  }, 60_000);
});
