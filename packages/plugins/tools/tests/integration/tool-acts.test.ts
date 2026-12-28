/**
 * `fy tool need` on a REAL kernel host: a ferret (on its own credential) raises one ask on the owner's agenda, the owner allows it
 * with an answer that reaches Tools before Asks marks it answered, the install lands through `fy tool add`'s own path, and the
 * ferret can run the tool at once. The agenda is the contract's stub store (the real authority rules); everything else is real.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import { AdmissionPort } from '@ferretry/core-gate/contract';
import { ferretStanding, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { type ApiRequest, headersFrom, queryFrom } from '@ferretry/kernel/contract';
import { bootHost, realAdapters, type RunningHost } from '@ferretry/kernel/host';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { owner, testArrival } from '@ferretry/kernel/testing';
import { ProjectsPort } from '@ferretry/plugin-projects/contract';
import toolsDaemon from '../../daemon/index.ts';
import { manifest, skill } from '../unit/support.ts';
import { asksStandIn, ferretsStandIn, vaultStandIn } from './stand-ins.ts';

/**
 * The check of a ferret's command of a tool with a login, ALL THE WAY on a REAL kernel host (real state folder with its declared files, real
 * config writer, real spawn guard, real roots): the command, the question on the agenda (the contract's stub store, the real authority
 * rules), the press of a paired device, and the run. Only `nix` and the program are stand-ins.
 */
let root: string;
let project: { id: string; name: string; path: string };
let ran: string;
const hosts: RunningHost[] = [];
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop();
  await rm(root, { recursive: true, force: true });
});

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

async function boot(store: StubAsksV2Store) {
  root = await mkdtemp(join(tmpdir(), 'fy-tool-acts-'));
  project = { id: '11111111-1111-4111-8111-111111111111', name: 'ferretry', path: join(root, 'work', 'ferretry') };
  await mkdir(project.path, { recursive: true });
  ran = join(root, 'ran.log');
  const home = join(root, 'home');
  const bin = join(root, 'bin');
  const out = join(root, 'store', 'abc-kubectl');
  await mkdir(bin, { recursive: true });
  await mkdir(join(out, 'bin'), { recursive: true });
  // The stand-in program: answers the daemon's own read of where it acts, and writes down every other command it was started with.
  await writeFile(
    join(out, 'bin', 'kubectl'),
    `#!/bin/sh\ncase "$*" in *"config view"*) printf 'https://prod.example:6443\\tgarden'; exit 0;; esac\necho "$*" >> ${ran}\necho "ran $*"\n`,
  );
  await chmod(join(out, 'bin', 'kubectl'), 0o755);
  await writeFile(
    join(bin, 'nix'),
    `#!/bin/sh\nif [ "$1" = build ] && [ "$2" = --offline ]; then for selected; do :; done; ln -sfn "$selected" "$4"; echo "$selected"; exit 0; fi\necho ${out}\n`,
  );
  await chmod(join(bin, 'nix'), 0o755);
  const outcome = await bootHost({
    home,
    version: '5.0.0',
    implementations: [
      implementDaemon(gate, {
        build: () => ({
          provides: {
            admission: Object.assign(
              new StandInAdmission(request =>
                request.headers.get('x-test-caller') === 'ferret' ? ferretStanding(ferretId('f1')) : ownerStanding(),
              ),
              { judgeConfigWrite: () => 'apply' as const },
            ),
          },
        }),
      }),
      implementDaemon(projects, {
        build: () => ({
          provides: {
            projects: {
              list: async () => [project],
              ownershipOfFolder: async (folder: string) => ({
                project: folder === project.path || folder.startsWith(`${project.path}/`) ? project : undefined,
                commonDirectory: undefined,
              }),
            } as never,
          },
        }),
      }),
      vaultStandIn(new FakeVault(), new Map()),
      ferretsStandIn(project.path),
      asksStandIn(store),
      toolsDaemon,
    ],
    adapters: realAdapters(home, () => {}, { binary: 'fy', sealedEnv: { PATH: `${bin}:/usr/bin:/bin`, HOME: root } }),
  });
  if (outcome.kind !== 'running') throw new Error(outcome.sentence);
  hosts.push(outcome.host);
  return outcome.host;
}

async function call(host: RunningHost, method: string, path: string, caller: 'ferret' | 'owner', body?: unknown) {
  const response = await host.dispatch({
    method,
    path,
    query: queryFrom([]),
    headers: headersFrom({ 'x-test-caller': caller, 'x-fy-request-id': crypto.randomUUID() }),
    arrival: testArrival(owner()),
    text: async () => (body === undefined ? '' : JSON.stringify(body)),
  } as ApiRequest);
  return { status: response.status, json: response.body === '' ? undefined : (JSON.parse(response.body) as any) };
}

const kubectl = async (host: RunningHost, ...argv: string[]) =>
  (await call(host, 'POST', '/v1/tools/run', 'ferret', { tool: 'kubectl', argv, cwd: project.path })).json;

/** The first answer that is not "still building": the build runs ahead, in the background. */
async function whenBuilt(host: RunningHost, ...argv: string[]) {
  for (let tries = 0; tries < 200; tries += 1) {
    const answer = await kubectl(host, ...argv);
    if (!String(answer.refused ?? '').includes('still building')) return answer;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error('the build never finished');
}

/** The next open question of the tools on the agenda. */
async function openQuestion(store: StubAsksV2Store, after: readonly string[] = []) {
  for (let tries = 0; tries < 400; tries += 1) {
    for (const [id, ask] of store.asks) {
      if (after.includes(id) || ask.full.state !== 'open' || !String(ask.full.raiseKey ?? '').startsWith('tool-ask:'))
        continue;
      return { id, ask: ask.full };
    }
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error('no question stood on the agenda');
}

const press = async (store: StubAsksV2Store, id: string, choice: string, by = 'device:phone') => {
  const full = store.asks.get(id)?.full;
  await store
    .view('agenda')
    .answer(
      id as never,
      { effect: 'choose', choice, ...(full === undefined ? {} : { version: full.version }) } as never,
      { requestId: crypto.randomUUID(), by },
    );
};

describe('a ferret runs kubectl on a real host', () => {
  test('a look runs; a change is asked, the press of a device lets exactly it through, and the same command is asked again', async () => {
    const store = new StubAsksV2Store();
    const host = await boot(store);
    const added = await call(host, 'POST', '/v1/tools/installs', 'owner', {
      project: 'ferretry',
      as: 'work',
      package: {
        manifest: manifest({ name: 'kubectl', bin: 'kubectl', secrets: [], setup: { kind: 'none' } }),
        skill: skill(),
      },
      skipSignIn: true,
    });
    expect(added.status, JSON.stringify(added.json)).toBe(200);

    // A look goes without a question.
    expect((await whenBuilt(host, 'get', 'pods')).stdout).toBe('ran get pods\n');
    expect([...store.asks.keys()]).toEqual([]);

    // A change is asked: the command is held until the person presses.
    const change = kubectl(host, 'scale', 'deploy/pump', '--replicas=2');
    const question = await openQuestion(store);
    expect(question.ask.raiseKey).toStartWith('tool-ask:');
    expect(question.ask.title).toContain('change something with kubectl');
    expect(question.ask.why).toContain('`https://prod.example:6443`');
    expect(question.ask.why).toContain('namespace `garden`');
    const labels = (question.ask.options ?? []).map(option => option.label);
    expect(labels.slice(0, 2)).toEqual(['Allow once', 'No']);
    expect((question.ask.options ?? []).slice(2).every(option => option.group === 'Allow for longer')).toBe(true);
    expect(await readFile(ran, 'utf8')).toBe('get pods\n');
    await press(store, question.id, 'Allow once');
    expect((await change).stdout).toBe('ran scale deploy/pump --replicas=2\n');
    expect(await readFile(ran, 'utf8')).toBe('get pods\nscale deploy/pump --replicas=2\n');

    // The yes was spent by the run: the same command is asked anew, and a no refuses it.
    const again = kubectl(host, 'scale', 'deploy/pump', '--replicas=2');
    const second = await openQuestion(store, [question.id]);
    await press(store, second.id, 'No');
    expect((await again).refused).toContain('said no');
    expect(await readFile(ran, 'utf8')).toBe('get pods\nscale deploy/pump --replicas=2\n');
  }, 90_000);

  test('a yes for 3 times lets exactly three runs through without a question, the fourth is asked', async () => {
    const store = new StubAsksV2Store();
    const host = await boot(store);
    await call(host, 'POST', '/v1/tools/installs', 'owner', {
      project: 'ferretry',
      as: 'work',
      package: {
        manifest: manifest({ name: 'kubectl', bin: 'kubectl', secrets: [], setup: { kind: 'none' } }),
        skill: skill(),
      },
      skipSignIn: true,
    });
    await whenBuilt(host, 'get', 'pods');
    const first = kubectl(host, 'scale', 'deploy/pump', '--replicas=2');
    const question = await openQuestion(store);
    const three = (question.ask.options ?? []).find(
      option => option.pick?.[0] === 'this ferret' && option.pick?.[1] === '3 times',
    );
    expect(three?.label).toBe('Allow kubectl changes on garden (prod.example:6443) for 3 times, this ferret');
    await press(store, question.id, three?.label as string);
    expect((await first).stdout).toBe('ran scale deploy/pump --replicas=2\n');
    // The press counted as the first use: two are left.
    expect((await kubectl(host, 'scale', 'deploy/pump', '--replicas=3')).stdout).toBe(
      'ran scale deploy/pump --replicas=3\n',
    );
    expect((await kubectl(host, 'scale', 'deploy/pump', '--replicas=4')).stdout).toBe(
      'ran scale deploy/pump --replicas=4\n',
    );
    const fourth = kubectl(host, 'scale', 'deploy/pump', '--replicas=5');
    const asked = await openQuestion(store, [question.id]);
    await press(store, asked.id, 'No');
    expect((await fourth).refused).toContain('said no');
  }, 90_000);
});
