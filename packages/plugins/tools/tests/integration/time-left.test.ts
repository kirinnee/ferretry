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
    await tools().refreshTimeLeft();
    const [row] = await signIns(host);
    expect(row.timeLeft).toMatchObject({ kind: 'left', via: 'script' });
    // The script printed the length of the install's own secret, and no `x`: the other secret never reached that child. The count
    // runs down with the real clock between the read and now.
    expect(row.timeLeft.secondsLeft).toBeLessThanOrEqual(VALUE.length);
    expect(row.timeLeft.secondsLeft).toBeGreaterThan(VALUE.length - 10);
    expect(JSON.stringify(row)).not.toContain(VALUE);
    expect(logs.join('\n')).not.toContain(VALUE);
    // Quiet: it names no ferret, only the tool and install.
    expect(logs.join('\n')).toContain('Tools: ran aws · work (exit 0)');
    expect(logs.join('\n')).not.toMatch(/Tools: ferret /u);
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

  test('an install whose package has no script is counted from its sign-in and its rule, and the evening list reads what ends before morning', async () => {
    await script('aws2', 'exit 0');
    const host = await boot();
    await addAws(host, { timeLeft: undefined });
    await addAws(host, { name: 'argo', selfMaintaining: true, timeLeft: undefined, flake: manifest().flake }, 'ci');
    await tools().refreshTimeLeft();
    const rows = await signIns(host);
    expect(rows.map((row: { name: string }) => row.name)).toEqual(['argo · ci', 'aws · work']);
    for (const row of rows) {
      expect(row.timeLeft).toMatchObject({ kind: 'left', via: 'rule' });
      // Signed in just now, every 12 h.
      expect(row.timeLeft.secondsLeft).toBeGreaterThan(12 * 3600 - 120);
      expect(row.timeLeft.secondsLeft).toBeLessThanOrEqual(12 * 3600);
    }
    const times = (await tools().credentialTimes()) ?? [];
    expect(times.map(time => [time.name, time.renewable])).toEqual([
      ['argo · ci', true],
      ['aws · work', false],
    ]);
    expect(JSON.stringify(times)).not.toContain('$');
  }, 60_000);
});
