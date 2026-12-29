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
import { AdmissionPort, LIMITED_DEVICE_GRANTS } from '@ferretry/core-gate/contract';
import {
  ferretStanding,
  governedDeviceStanding,
  ownerStanding,
  StandInAdmission,
} from '@ferretry/core-gate/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { type ApiRequest, headersFrom, queryFrom } from '@ferretry/kernel/contract';
import { bootHost, realAdapters, type RunningHost } from '@ferretry/kernel/host';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { owner, testArrival } from '@ferretry/kernel/testing';
import { ProjectsPort } from '@ferretry/plugin-projects/contract';
import toolsDaemon from '../../daemon/index.ts';
import { manifest, skill } from '../unit/support.ts';
import { asksStandIn, ferretsStandIn, optionsRaised, vaultStandIn } from './stand-ins.ts';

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

async function prepare() {
  root = await mkdtemp(join(tmpdir(), 'fy-tool-acts-'));
  project = { id: '11111111-1111-4111-8111-111111111111', name: 'ferretry', path: join(root, 'work', 'ferretry') };
  await mkdir(project.path, { recursive: true });
  ran = join(root, 'ran.log');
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
}

async function boot(store: StubAsksV2Store, again = false) {
  if (!again) await prepare();
  const home = join(root, 'home');
  const bin = join(root, 'bin');
  const outcome = await bootHost({
    home,
    version: '5.0.0',
    implementations: [
      implementDaemon(gate, {
        build: () => ({
          provides: {
            admission: Object.assign(
              new StandInAdmission(request => callerStanding(request.headers.get('x-test-caller') ?? null)),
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
    adapters: realAdapters(home, entry => void logs.push(entry), {
      binary: 'fy',
      sealedEnv: { PATH: `${bin}:/usr/bin:/bin`, HOME: root },
    }),
  });
  if (outcome.kind !== 'running') throw new Error(outcome.sentence);
  hosts.push(outcome.host);
  return outcome.host;
}

/** What the host's log sink was given (a red row prints the last of it). */
const logs: unknown[] = [];

/** Who the request is from: the owner at the machine, a ferret's own token, or a paired device that holds the fleet to use and nothing else. */
const callerStanding = (caller: string | null) =>
  caller === 'ferret'
    ? ferretStanding(ferretId('f1'))
    : caller === 'limited'
      ? governedDeviceStanding('phone', { grants: LIMITED_DEVICE_GRANTS })
      : ownerStanding();

async function call(
  host: RunningHost,
  method: string,
  path: string,
  caller: 'ferret' | 'owner' | 'limited',
  body?: unknown,
  query: readonly (readonly [string, string])[] = [],
) {
  const response = await host.dispatch({
    method,
    path,
    query: queryFrom(query),
    headers: headersFrom({ 'x-test-caller': caller, 'x-fy-request-id': crypto.randomUUID() }),
    arrival: testArrival(owner()),
    text: async () => (body === undefined ? '' : JSON.stringify(body)),
  } as ApiRequest);
  return { status: response.status, json: response.body === '' ? undefined : (JSON.parse(response.body) as any) };
}

async function install(host: RunningHost) {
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
}

const boot2 = async (store: StubAsksV2Store) => await boot(store, true);

const kubectl = async (host: RunningHost, ...argv: string[]) => {
  const answered = await call(host, 'POST', '/v1/tools/run', 'ferret', { tool: 'kubectl', argv, cwd: project.path });
  // A route that did not answer 200 is told whole here, so a red row says why.
  if (answered.status !== 200)
    throw new Error(
      `HTTP ${String(answered.status)}: ${JSON.stringify(answered.json)} ${JSON.stringify(logs.slice(-6)).slice(0, 1500)}`,
    );
  // A refusal is shown as the output too, so a row that expected a run says why it did not get one.
  return answered.json?.refused === undefined
    ? answered.json
    : { ...answered.json, stdout: `REFUSED: ${String(answered.json.refused)}` };
};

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
    // (The one notice about the new rules may stand; a question about a look may not.)
    expect([...store.asks.values()].filter(ask => String(ask.full.raiseKey ?? '').startsWith('tool-ask:'))).toEqual([]);

    // A change is asked: the command is held until the person presses.
    const change = kubectl(host, 'scale', 'deploy/pump', '--replicas=2');
    const question = await openQuestion(store);
    expect(question.ask.raiseKey).toStartWith('tool-ask:');
    expect(question.ask.title).toContain('change something with kubectl');
    expect(question.ask.why).toContain('`https://prod.example:6443`');
    expect(question.ask.why).toContain('namespace `garden`');
    const options = optionsRaised.get(question.id) ?? [];
    const labels = options.map(option => option.label);
    expect(labels.slice(0, 2)).toEqual(['Allow once', 'No']);
    expect(options.slice(2).every(option => option.group === 'Allow for longer')).toBe(true);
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

  test('two runs of one command wait on one question and one press of Allow once: exactly one of them runs', async () => {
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
    const one = kubectl(host, 'scale', 'deploy/pump', '--replicas=2');
    const other = kubectl(host, 'scale', 'deploy/pump', '--replicas=2');
    const question = await openQuestion(store);
    const both = Promise.all([one, other]);
    // Press only when BOTH runs wait on this one question: a second that came after the press would ask anew and prove nothing.
    await new Promise(resolve => setTimeout(resolve, 1_500));
    const asked = [...store.asks.values()].filter(ask => String(ask.full.raiseKey ?? '').startsWith('tool-ask:'));
    expect(asked).toHaveLength(1);
    await press(store, question.id, 'Allow once');
    // The run that did not get the yes asks anew and would wait on the person for its whole wait: it is answered No, so the row ends.
    const second = await Promise.race([
      openQuestion(store, [question.id]).catch(() => undefined),
      both.then(() => undefined),
    ]);
    if (second !== undefined) await press(store, second.id, 'No');
    const answers = await both;
    expect(answers.filter(answer => answer.stdout === 'ran scale deploy/pump --replicas=2\n')).toHaveLength(1);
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
    const three = (optionsRaised.get(question.id) ?? []).find(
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

  test('the host is stopped while a question stands and started again: the press is taken, nothing runs by itself, and the next try is right', async () => {
    const store = new StubAsksV2Store();
    const host = await boot(store);
    await install(host);
    await whenBuilt(host, 'get', 'pods');
    const waiting = kubectl(host, 'scale', 'deploy/pump', '--replicas=2').catch(() => undefined);
    const question = await openQuestion(store);
    await hosts.pop()?.stop();
    // A host that stopped does not answer the run that was parked on it (its wait ended with the clock): the row does not wait for it.
    waiting.catch(() => undefined);
    const again = await boot2(store);
    await press(store, question.id, 'Allow once');
    // The press ran nothing: the command is the ferret's to try again, and the yes is waiting for exactly it.
    expect(await readFile(ran, 'utf8')).toBe('get pods\n');
    expect((await whenBuilt(again, 'scale', 'deploy/pump', '--replicas=2')).stdout).toBe(
      'ran scale deploy/pump --replicas=2\n',
    );
    expect(await readFile(ran, 'utf8')).toBe('get pods\nscale deploy/pump --replicas=2\n');
  }, 90_000);

  test('a file the command names: its lines stand in the question; changed before the press it runs nothing, unchanged it runs', async () => {
    const store = new StubAsksV2Store();
    const host = await boot(store);
    await install(host);
    await whenBuilt(host, 'get', 'pods');
    await writeFile(join(project.path, 'app.yaml'), 'kind: ConfigMap\ndata:\n  colour: green\n');
    const unchanged = kubectl(host, 'apply', '-f', 'app.yaml');
    const first = await openQuestion(store);
    const shown = JSON.stringify(store.asks.get(first.id));
    expect(first.ask.why).toContain('app.yaml');
    expect(first.ask.why).toContain('which namespace it acts in is written in the file');
    expect(shown).toContain('1. app.yaml, 3 lines');
    expect(shown).toContain('colour: green');
    await press(store, first.id, 'Allow once');
    expect((await unchanged).stdout).toBe('ran apply -f app.yaml\n');

    const changed = kubectl(host, 'apply', '-f', 'app.yaml');
    const second = await openQuestion(store, [first.id]);
    await writeFile(join(project.path, 'app.yaml'), 'kind: ConfigMap\ndata:\n  colour: red\n');
    await press(store, second.id, 'Allow once');
    expect((await changed).refused).toContain('changed while you were asked');
    expect(await readFile(ran, 'utf8')).toBe('get pods\napply -f app.yaml\n');
  }, 90_000);

  test('a Secret in a file: the value stands nowhere in the question, and the yes still runs the real file', async () => {
    const store = new StubAsksV2Store();
    const host = await boot(store);
    await install(host);
    await whenBuilt(host, 'get', 'pods');
    const word = `made-up-${Date.now().toString(36)}`;
    await writeFile(
      join(project.path, 'key.yaml'),
      `kind: Secret\nmetadata:\n  name: pump\n  annotations:\n    note: ${word}\n# was ${word}\ndata:\n  token: ${word}\n`,
    );
    const run = kubectl(host, 'apply', '-f', 'key.yaml', `--from-literal=password=${word}`);
    const question = await openQuestion(store);
    expect(JSON.stringify(store.asks.get(question.id))).not.toContain(word);
    expect(question.ask.why).toContain('it holds a Secret');
    await press(store, question.id, 'Allow once');
    expect((await run).stdout).toContain('apply -f key.yaml');
  }, 90_000);

  test('the rules and the take-back are for a person with the right to change them: a ferret and a limited device are refused by the Gate', async () => {
    const store = new StubAsksV2Store();
    const host = await boot(store);
    await install(host);
    const rule = { project: 'ferretry', tool: 'kubectl', install: 'work', kind: 'change', setting: 'on' };
    for (const caller of ['ferret', 'limited'] as const) {
      const set = await call(host, 'POST', '/v1/tools/acts', caller, rule);
      expect([caller, set.status]).toEqual([caller, 403]);
      const back = await call(host, 'POST', '/v1/tools/acts/take-back', caller, { id: 'any' });
      expect([caller, back.status]).toEqual([caller, 403]);
    }
    // A ferret never reads the page; a limited device (fleet use) may read it.
    expect((await call(host, 'GET', '/v1/tools/acts', 'ferret')).status).toBe(403);
    const read = await call(host, 'GET', '/v1/tools/acts', 'limited', undefined, [['project', 'ferretry']]);
    expect(read.status, JSON.stringify(read.json)).toBe(200);
    expect(read.json?.installs?.[0]?.rows?.length).toBe(5);
  }, 90_000);
});
