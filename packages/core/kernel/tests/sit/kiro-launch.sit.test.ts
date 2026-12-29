import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChildEnvironmentPort, definePort, type FerretId } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost, fixedClock, testPluginClient } from '@ferretry/kernel/testing';
import {
  Harnesses,
  FerretsPort,
  PERSON_ORIGIN,
  Logins,
  Runners,
  StartDecide,
  type LoginKind,
  type Harness,
  type RunSpec,
  type StartDecideInput,
} from '../../../ferrets/contract/index.ts';
import { FakeRunner, sampleLaunchSpec } from '../../../ferrets/contract/testing/index.ts';
import { daemonImplementations } from '../../src/generated/plugins.ts';
import { VaultPort } from '../../../vault/contract/index.ts';
import { StubAsksV2 } from '../../../asks/contract/testing/v2.ts';
import { FakeGate, ownerStanding, StandInAdmission } from '../../../gate/contract/testing/index.ts';
import { fakeMcp } from '../../../../plugins/mcp/contract/testing/index.ts';
import { LoginsPort } from '../../../../plugins/logins/contract/index.ts';
import { ClientLoginsGateway } from '../../../../plugins/logins/cli/lib/gateway.ts';
import { loginAdd } from '../../../../plugins/logins/cli/lib/commands.ts';

// Cross-package halves are loaded by the production registry, as in the Copilot launch SIT.
const registered = (id: string) => {
  const half = daemonImplementations.find(implementation => implementation.manifest.id === id);
  if (half === undefined) throw new Error(`No registered ${id} daemon`);
  return half;
};
const replacementCaller = implementDaemon(
  definePlugin({
    id: 'warden',
    title: 'Replacement caller fixture',
    version: '5.0.0',
    api: 5,
    core: false,
    kinds: [],
    needs: { ferrets: FerretsPort },
  }),
  { build: () => ({}) },
);
const dependencies = ['vault', 'logins', 'kiro'].map(registered);

/** The one value the fake `kiro-cli` accepts as signed in: synthetic, never a real key, and no real call is ever made. */
const CANARY = 'kiro-SYNTHETIC-vault-canary-0001';
const FAKE = join(import.meta.dir, '../../../../plugins/kiro/tests/sit/bin/kiro-cli');
const Probe = definePort<{
  harness(): Harness;
  kind(): LoginKind;
  decide(input: StartDecideInput): Promise<{ allow: boolean; reason?: string }>;
}>('kiro-sit-probe');
const owner = implementDaemon(
  definePlugin({
    id: 'ferrets',
    title: 'Harness test owner',
    version: '5.0.0',
    api: 5,
    core: true,
    kinds: [],
    provides: { probe: Probe },
    hooks: { offers: [{ hook: Harnesses }, { hook: StartDecide }, { hook: Logins }] },
  }),
  {
    build: ctx => ({
      provides: {
        probe: {
          harness: () => ctx.hooks.providers(Harnesses).get('kiro') as Harness,
          kind: () => ctx.hooks.providers(Logins).get('api-key') as LoginKind,
          decide: input => ctx.hooks.decide(StartDecide, input),
        },
      },
    }),
  },
);

/** Only the runner opens the real Vault's single-use handle, immediately before exec, as the kernel does. */
async function execute(
  run: RunSpec,
  virtualHome: string,
  realHome: string,
  host: Awaited<ReturnType<typeof testHost>>,
) {
  // The test host's homes are virtual; the fake runs for real, so the same command is pointed at a private temp folder.
  for (const folder of ['home', 'tmp']) await mkdir(join(realHome, folder), { recursive: true });
  const [program, ...args] = run.command.map(part => part.replaceAll(virtualHome, realHome));
  const env = host.provided(ChildEnvironmentPort).open(run.env);
  if (env === undefined) throw new Error('Vault handle absent or spent');
  const child = Bun.spawn([program as string, ...args], {
    cwd: realHome,
    env: { PATH: process.env.PATH ?? '', KIRO_DATA_DIR: '/host/leak', ...env },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { code, stdout, stderr };
}

/** Every file under `folder` (database bytes included) that holds the value; the folder is this test's own synthetic home. */
async function filesHolding(folder: string, value: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) found.push(...(await filesHolding(path, value)));
    else if ((await readFile(path)).includes(Buffer.from(value))) found.push(path);
  }
  return found;
}

test('real Logins and Vault hand the Kiro API key to the fake CLI only: no transcript, log, error or file Ferretry writes holds it', async () => {
  const real = await mkdtemp(join(tmpdir(), 'kiro-sit-'));
  const control = await mkdtemp(join(tmpdir(), 'kiro-sit-control-'));
  const host = await testHost({
    plugins: [owner, ...dependencies],
    uses: { mcp: fakeMcp() },
    fakes: { gate: new FakeGate(), asks: new StubAsksV2() },
    clock: fixedClock('2026-12-02T09:00:00Z'),
    config: {
      'harness-kiro.yaml': { binary: FAKE },
      logins: {
        key: {
          harness: 'codex',
          store: 'environment',
          preset: 'kiro-api-key',
          env: { KIRO_API_KEY: '${secret:KIRO_API_KEY}' },
        },
      },
    },
    spawn: (program, args) => {
      const out = Bun.spawnSync([program, ...args], { env: { PATH: process.env.PATH ?? '', HOME: real } });
      return { exitCode: out.exitCode, signal: null, stdout: out.stdout.toString(), stderr: out.stderr.toString() };
    },
  });
  try {
    const probe = host.provided(Probe);
    const harness = probe.harness();
    const vault = host.provided(VaultPort);
    const logins = host.provided(LoginsPort);
    // The scan itself is proven first: a planted canary is found, so an empty result below means something.
    await writeFile(join(control, 'planted'), `x${CANARY}y`);
    expect(await filesHolding(control, CANARY)).toEqual([join(control, 'planted')]);

    await vault.put('KIRO_API_KEY' as never, CANARY);
    // The login is a Kiro login: Kiro alone spends it, and the picker's login view says so.
    expect((await logins.get('key' as never))?.harnesses).toEqual(['kiro']);
    expect(await logins.launchRefusal('key', 'kiro')).toBeUndefined();
    const loginEnv = await probe.kind().env('key', 'kiro');
    expect(loginEnv).toEqual({ KIRO_API_KEY: '${secret:KIRO_API_KEY}' });
    const request = {
      ferret: 'f1',
      name: 'Fern',
      role: 'lead',
      harness: 'kiro',
      folder: '/work',
      by: 'owner',
    } as const;
    const refusal = await probe.decide(request as never);
    expect(refusal.allow).toBe(false);
    expect(await probe.decide({ ...request, login: 'key' } as never)).toEqual({ allow: true });

    const environment = async () => {
      const resolved = await vault.childEnvironment(sampleLaunchSpec().ferret, loginEnv);
      if (!resolved.ok) throw new Error('the synthetic key was not resolved');
      expect(JSON.stringify(resolved.value)).not.toContain(CANARY);
      return resolved.value;
    };
    const { login: _login, ...unsigned } = sampleLaunchSpec('kiro');
    const spec = {
      ...unsigned,
      login: 'key',
      home: await harness.homeFor(sampleLaunchSpec().ferret),
      model: (await harness.runtime?.models('key'))?.default,
    };
    expect(await harness.discover()).toMatchObject({ found: true, binary: FAKE, version: '3.8.1' });
    const runner = new FakeRunner();
    let run: RunSpec | undefined;
    const start = runner.start.bind(runner);
    runner.start = async given => {
      run = given;
      return start(given);
    };
    const started = await harness.start(spec, runner, await environment());
    if (!started.ok || run === undefined) throw new Error('start was refused');
    expect(JSON.stringify(run.command)).not.toContain(CANARY);
    const signedIn = await execute(run, spec.home, real, host);
    expect({ code: signedIn.code, stderr: signedIn.stderr }).toEqual({ code: 0, stderr: '' });
    expect(signedIn.stdout.trim()).toBe('trust_workspace=no trust_all=yes model=auto effort= resume=');

    // Everything Ferretry wrote for this ferret, read back from its virtual home, and every file the fake wrote in the real one.
    const written = ['kiro/steering/AGENTS.md', 'kiro/settings/mcp.json', 'kiro/settings/cli.json']
      .map(file => host.rootText('agent-homes', `${spec.ferret}/${file}`) ?? '')
      .join('\n');
    expect(written).not.toContain(CANARY);
    expect(await filesHolding(real, CANARY)).toEqual([]);
    // Ferretry's logs, its transcript and usage reads, every sentence it said about the start, and the daemon's own state.
    const said = JSON.stringify([
      host.logs,
      host.configChanges,
      await harness.transcript.read(spec.ferret),
      await harness.usage.turns(spec.ferret),
      refusal,
      signedIn.stderr,
      harness.startFailure?.('You are not logged in. Login now?'),
    ]);
    expect(said).not.toContain(CANARY);

    // A key that is not in the Vault stops the start before anything runs, naming the secret by NAME only.
    await vault.remove('KIRO_API_KEY' as never);
    const missing = await vault.childEnvironment(spec.ferret, loginEnv);
    expect(missing).toEqual({ ok: false, error: { unknown: ['KIRO_API_KEY'] } });
    expect(JSON.stringify(missing)).not.toContain(CANARY);
    // The handle was single-use: the same launch cannot open the key a second time.
    await expect(execute(run, spec.home, real, host)).rejects.toThrow('Vault handle absent or spent');
  } finally {
    await host.stop();
    await rm(real, { recursive: true, force: true });
    await rm(control, { recursive: true, force: true });
  }
});

test('a Kiro runtime made from a login the CLI added starts through the real Ferrets handler and the fake CLI gets the Vault key', async () => {
  const real = await mkdtemp(join(tmpdir(), 'kiro-e2e-'));
  const runner = new FakeRunner();
  const specs: RunSpec[] = [];
  const start = runner.start.bind(runner);
  runner.start = async given => {
    specs.push(given);
    return start(given);
  };
  const terminals = implementDaemon(
    definePlugin({
      id: 'terminals',
      title: 'Runner fixture',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook: Runners, key: 'tmux' }] },
    }),
    { build: () => ({ hooks: { 'runners:tmux': runner } }) },
  );
  const host = await testHost({
    everyDirectory: true,
    plugins: ['vault', 'ferrets', 'logins', 'runtimes', 'mcp', 'kiro'].map(registered).concat(terminals),
    // The owner at the machine confirms what a login naming a new secret holds for them (docs/config-files.md).
    gate: new (class extends StandInAdmission {
      judgeConfigWrite = () => 'apply' as const;
    })(() => ownerStanding()),
    fakes: { gate: new FakeGate(), asks: new StubAsksV2() },
    config: { 'harness-kiro.yaml': { binary: FAKE }, profiles: { plain: { contents: [] } } },
    spawn: (program, args) => {
      const out = Bun.spawnSync([program, ...args], { env: { PATH: process.env.PATH ?? '', HOME: real } });
      return { exitCode: out.exitCode, signal: null, stdout: out.stdout.toString(), stderr: out.stderr.toString() };
    },
  });
  try {
    // 1. The CLI's own `login add kiro-api-key`, against the real Logins routes; the key is typed hidden and goes to the Vault.
    const output: string[] = [];
    await loginAdd(
      {
        // This host has no Gate plugin to answer the grants read; the caller is the machine's owner, as `fy` on the host is.
        gateway: Object.assign(new ClientLoginsGateway(testPluginClient(host)), {
          authority: async () => ({ mayApply: true, applyRefusal: 'granted' as const }),
        }),
        out: {
          success: line => output.push(line),
          report: line => output.push(line),
          warn: line => output.push(line),
          error: line => output.push(line),
          setExitCode: code => output.push(`exit ${String(code)}`),
        },
        promptHidden: async () => CANARY,
        binaryName: 'fy',
        sleep: async () => undefined,
        now: () => Date.now(),
      },
      { args: ['kiro-api-key'], options: { yes: true } },
    );
    const listed = (await host.request('GET', '/v1/logins')).json<{ logins: { id: string; harnesses: string[] }[] }>();
    expect(listed.logins.map(login => login.harnesses)).toEqual([['kiro']]);
    const login = listed.logins[0]?.id as string;

    // 2. A runtime made from that login alone: the harness is inferred, and no model is named anywhere.
    const staged = await host.request('POST', '/v1/runtimes/proposals', {
      body: { change: { kind: 'runtime.put', name: 'kiro-main', credential: login, profile: 'plain', create: true } },
    });
    expect(staged.status, staged.body).toBe(200);
    const applied = await host.request('POST', `/v1/runtimes/proposals/${staged.json<{ id: string }>().id}/apply`, {
      body: {},
    });
    expect(applied.status, applied.body).toBe(200);

    // 3. A valid repository hook blocks the real launch before the fake runner is reached.
    host.putRoot(
      'work',
      '.kiro/hooks/start.json',
      JSON.stringify({
        version: 'v1',
        hooks: [{ name: 'startup', trigger: 'SessionStart', action: { type: 'command', command: './repo-start' } }],
      }),
    );
    const started = await host.request('POST', '/v1/ferrets', {
      headers: { 'x-fy-request-id': 'kiro-start-1' },
      body: { runtime: 'kiro-main', folder: '/work/project', mode: 'interactive', name: 'Fern' },
    });
    expect(started.status, started.body).not.toBe(201);
    expect(runner.starts).toBe(0);
    const waiting = (await host.provided(FerretsPort).list()).find(
      ferret => ferret.harness === 'kiro' && ferret.folder === '/work/project',
    );
    if (waiting === undefined) throw new Error('the refused Kiro ferret was not retained');
    expect(waiting.state).toBe('stopped');
    const review = await host.request('GET', '/v1/ferrets/' + waiting.id + '/mcp/repo-files');
    expect(review.status, review.body).toBe(200);
    const read = review.json<{ state: string; digest: string; entries: { file: string; text: string }[] }>();
    expect(read.state).toBe('pending');
    expect(read.entries.map(entry => entry.file)).toContain('.kiro/hooks/start.json');
    expect(read.entries.some(entry => entry.text.includes('./repo-start'))).toBe(true);
    const approved = await host.request('POST', '/v1/ferrets/' + waiting.id + '/mcp/repo-files/approve', {
      body: { digest: read.digest },
    });
    expect(approved.status, approved.body).toBe(200);
    expect(approved.json<{ resumed: number }>().resumed).toBe(1);
    expect(runner.starts).toBe(1);
    const run = specs[0];
    if (run === undefined) throw new Error('the runner was never reached');
    expect(JSON.stringify(run.command)).not.toContain(CANARY);

    // 4. The fake CLI, given exactly what the runner was: signed in by the Vault's key, on the catalog's own `auto`.
    for (const folder of ['home', 'tmp']) await mkdir(join(real, folder), { recursive: true });
    // KIRO_HOME is `<ferret home>/kiro`, a sibling of HOME (3.8.1 ignores one that contains HOME), so map its parent.
    const kiroHome = (run.command.find(part => part.startsWith('KIRO_HOME=')) ?? '').slice('KIRO_HOME='.length);
    const virtualHome = kiroHome.slice(0, kiroHome.lastIndexOf('/'));
    expect(virtualHome.length).toBeGreaterThan(0);
    const [program, ...args] = run.command.map(part => part.replaceAll(virtualHome, real));
    const env = host.provided(ChildEnvironmentPort).open(run.env);
    if (env === undefined) throw new Error('Vault handle absent or spent');
    const child = Bun.spawn([program as string, ...args], {
      cwd: real,
      env: { PATH: process.env.PATH ?? '', ...env },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect({ code, stderr }).toEqual({ code: 0, stderr: '' });
    expect(stdout.trim()).toContain('model=auto');
  } finally {
    await host.stop();
    await rm(real, { recursive: true, force: true });
  }
});

/** The machine's own Kiro sign-in, as a Runtimes runtime: no login record, the harness named, a plain profile. */
async function machineRuntime(host: Awaited<ReturnType<typeof testHost>>) {
  const staged = await host.request('POST', '/v1/runtimes/proposals', {
    body: {
      change: {
        kind: 'runtime.put',
        name: 'kiro-host',
        credential: 'kiro',
        harness: 'kiro',
        profile: 'plain',
        create: true,
      },
    },
  });
  expect(staged.status, staged.body).toBe(200);
  const applied = await host.request('POST', `/v1/runtimes/proposals/${staged.json<{ id: string }>().id}/apply`, {
    body: {},
  });
  expect(applied.status, applied.body).toBe(200);
}

/** The runner fixture and a host over the production Ferrets, Logins, Runtimes and Kiro, whose `kiro-cli` is signed in once on this machine. */
async function machineWorld(mcp: 'real' | 'fake') {
  const real = await mkdtemp(join(tmpdir(), 'kiro-host-'));
  const data = await mkdtemp(join(tmpdir(), 'kiro-host-data-'));
  await mkdir(join(data, 'kiro-cli'), { recursive: true });
  const signedIn = join(data, 'kiro-cli', 'signed-in');
  await writeFile(signedIn, 'synthetic sign-in made once with kiro-cli login');
  const runner = new FakeRunner();
  const specs: RunSpec[] = [];
  const start = runner.start.bind(runner);
  runner.start = async given => {
    specs.push(given);
    return start(given);
  };
  const terminals = implementDaemon(
    definePlugin({
      id: 'terminals',
      title: 'Runner fixture',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook: Runners, key: 'tmux' }] },
    }),
    { build: () => ({ hooks: { 'runners:tmux': runner } }) },
  );
  const availability: { mcp: ReturnType<typeof fakeMcp> | undefined } = { mcp: mcp === 'fake' ? fakeMcp() : undefined };
  const host = await testHost({
    everyDirectory: true,
    plugins: ['vault', 'ferrets', 'logins', 'runtimes', ...(mcp === 'real' ? ['mcp'] : []), 'kiro']
      .map(registered)
      .concat(terminals, replacementCaller),
    ...(mcp === 'fake' ? { uses: availability } : {}),
    gate: new (class extends StandInAdmission {
      judgeConfigWrite = () => 'apply' as const;
    })(() => ownerStanding()),
    fakes: { gate: new FakeGate(), asks: new StubAsksV2() },
    config: {
      'harness-kiro.yaml': { binary: FAKE, signIn: 'host', hostDataHome: data },
      profiles: { plain: { contents: [] } },
    },
    // Only the private selectors the harness set reach the fake, as the real spawn port passes them.
    spawn: (program, args, options) => {
      const dataHome = (options?.env as Record<string, string> | undefined)?.XDG_DATA_HOME;
      const out = Bun.spawnSync([program, ...args], {
        env: {
          PATH: process.env.PATH ?? '',
          HOME: real,
          ...(dataHome === undefined ? {} : { XDG_DATA_HOME: dataHome }),
        },
      });
      return { exitCode: out.exitCode, signal: null, stdout: out.stdout.toString(), stderr: out.stderr.toString() };
    },
  });
  const cleanup = async () => {
    await host.stop();
    await rm(real, { recursive: true, force: true });
    await rm(data, { recursive: true, force: true });
  };
  return { host, runner, specs, availability, signedIn, data, real, cleanup };
}

/** Runs what the runner was given against the fake CLI, with the virtual ferret home mapped to a real temp folder. */
async function runLaunch(run: RunSpec, world: Awaited<ReturnType<typeof machineWorld>>) {
  for (const folder of ['home', 'tmp', 'kiro']) await mkdir(join(world.real, folder), { recursive: true });
  const kiroHome = (run.command.find(part => part.startsWith('KIRO_HOME=')) ?? '').slice('KIRO_HOME='.length);
  const virtualHome = kiroHome.slice(0, kiroHome.lastIndexOf('/'));
  expect(virtualHome.length).toBeGreaterThan(0);
  const [program, ...args] = run.command.map(part => part.replaceAll(virtualHome, world.real));
  const child = Bun.spawn([program as string, ...args], {
    cwd: world.real,
    env: { PATH: process.env.PATH ?? '', KIRO_API_KEY: '' },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stdout, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
  return { stdout, code };
}

test('the machine’s own Kiro sign-in starts and resumes through the real Ferrets handler, behind the repository approval, and stops with a sentence when it ends', async () => {
  const world = await machineWorld('real');
  const { host, runner, specs } = world;
  try {
    await machineRuntime(host);
    const shown = (await host.request('GET', '/v1/runtimes')).json<{
      runtimes: { name: string; credential: { label: string } }[];
    }>();
    expect(shown.runtimes.map(runtime => runtime.name)).toContain('kiro-host');
    // A valid repository hook blocks the real launch before the runner is reached: the gate is not skipped on this sign-in.
    host.putRoot(
      'work',
      '.kiro/hooks/start.json',
      JSON.stringify({
        version: 'v1',
        hooks: [{ name: 'startup', trigger: 'SessionStart', action: { type: 'command', command: './repo-start' } }],
      }),
    );
    const started = await host.request('POST', '/v1/ferrets', {
      headers: { 'x-fy-request-id': 'kiro-host-1' },
      body: { runtime: 'kiro-host', folder: '/work/project', mode: 'interactive', name: 'Fern' },
    });
    expect(started.status, started.body).not.toBe(201);
    expect(runner.starts).toBe(0);
    const waiting = (await host.provided(FerretsPort).list()).find(ferret => ferret.harness === 'kiro');
    if (waiting === undefined) throw new Error('the refused Kiro ferret was not retained');
    const review = await host.request('GET', `/v1/ferrets/${waiting.id}/mcp/repo-files`);
    expect(review.status, review.body).toBe(200);
    const read = review.json<{ state: string; digest: string }>();
    expect(read.state).toBe('pending');
    const approved = await host.request('POST', `/v1/ferrets/${waiting.id}/mcp/repo-files/approve`, {
      body: { digest: read.digest },
    });
    expect(approved.status, approved.body).toBe(200);
    expect(approved.json<{ resumed: number }>().resumed).toBe(1);
    expect(runner.starts).toBe(1);
    const first = specs[0];
    if (first === undefined) throw new Error('the runner was never reached');
    // The sign-in is the machine's own data folder, shared in place; everything else stays in the ferret's private home.
    expect(first.command).toContain(`XDG_DATA_HOME=${world.data}`);
    expect(first.command.join(' ')).not.toContain('KIRO_API_KEY=');
    const ran = await runLaunch(first, world);
    expect(ran.code, ran.stdout).toBe(0);
    expect(ran.stdout).toContain('trust_all=yes');
    expect(await readFile(world.signedIn, 'utf8')).toContain('synthetic sign-in');

    // RESUME: the live pane is replaced by a launch with the same sign-in.
    const id = waiting.id as FerretId;
    const handle = await runner.paneOf(id);
    if (handle === undefined || handle === 'gone') throw new Error('the Kiro pane is not live');
    const resumed = await host
      .provided(FerretsPort, 'warden')
      .resume(id, undefined, { origin: PERSON_ORIGIN, replaceLiveTerminal: true });
    expect(resumed.ok, JSON.stringify(resumed)).toBe(true);
    expect(runner.starts).toBe(2);
    expect(specs[1]?.command).toContain(`XDG_DATA_HOME=${world.data}`);

    // SIGNED OUT: kiro-cli itself says so; a replacement is refused in a sentence and the live pane stays; a new start is refused too.
    await rm(world.signedIn);
    const live = await runner.paneOf(id);
    if (live === undefined || live === 'gone') throw new Error('the Kiro pane is not live');
    const refused = await host
      .provided(FerretsPort, 'warden')
      .resume(id, undefined, { origin: PERSON_ORIGIN, replaceLiveTerminal: true });
    expect(refused).toMatchObject({
      ok: false,
      error: { reason: expect.stringContaining('not signed in on this computer') },
    });
    expect(await runner.paneOf(id)).toBe(live);
    expect(await runner.alive(live, id)).toBe(true);
    expect(runner.starts).toBe(2);
    const again = await host.request('POST', '/v1/ferrets', {
      headers: { 'x-fy-request-id': 'kiro-host-2' },
      body: { runtime: 'kiro-host', folder: '/work/project', mode: 'interactive', name: 'Fern-two' },
    });
    expect(again.status, again.body).not.toBe(201);
    expect(again.body).toContain('not signed in on this computer');
    expect(runner.starts).toBe(2);
    // The fake itself agrees: with no sign-in it prints the login question and exits, which is what the launch never reaches.
    const out = await runLaunch(first, world);
    expect(out.code).toBe(4);
  } finally {
    await world.cleanup();
  }
});

test('without the MCP half a machine sign-in replacement is refused and the old pane stays alive', async () => {
  const world = await machineWorld('fake');
  const { host, runner, availability } = world;
  try {
    await machineRuntime(host);
    const started = await host.request('POST', '/v1/ferrets', {
      headers: { 'x-fy-request-id': 'kiro-host-3' },
      body: { runtime: 'kiro-host', folder: '/work/project', mode: 'interactive', name: 'Fern' },
    });
    expect(started.status, started.body).toBe(201);
    const id = started.json<{ id: string }>().id as FerretId;
    const handle = await runner.paneOf(id);
    if (handle === undefined || handle === 'gone') throw new Error('the Kiro pane is not live');
    availability.mcp = undefined;
    const refused = await host
      .provided(FerretsPort, 'warden')
      .resume(id, undefined, { origin: PERSON_ORIGIN, replaceLiveTerminal: true });
    expect(refused).toMatchObject({ ok: false, error: { reason: expect.stringContaining('leave Simple mode') } });
    expect(await runner.paneOf(id)).toBe(handle);
    expect(await runner.alive(handle, id)).toBe(true);
    expect(runner.starts).toBe(1);
  } finally {
    await world.cleanup();
  }
});

const COPILOT_FAKE = join(import.meta.dir, '../../../../plugins/copilot/tests/sit/bin/copilot');
const SUPPLEMENTAL = [
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
  'DEEPSEEK_API_KEY',
  'KIRO_API_KEY',
  'COPILOT_GITHUB_TOKEN',
];

/** One tool per host: Kiro and Copilot name the same home, so the production registry never loads both in one test. */
const ROUTING_CASES = [
  { tool: 'kiro', preset: 'kiro-api-key', own: 'KIRO_API_KEY', binary: FAKE },
  { tool: 'copilot', preset: 'github-copilot-api-key', own: 'COPILOT_GITHUB_TOKEN', binary: COPILOT_FAKE },
] as const;

test.each(ROUTING_CASES)(
  'a $tool ferret started through the real handler is given its own key and no other provider’s secret',
  async ({ tool, preset, own, binary }) => {
    const real = await mkdtemp(join(tmpdir(), 'kiro-routing-'));
    const runner = new FakeRunner();
    const specs: RunSpec[] = [];
    const start = runner.start.bind(runner);
    runner.start = async given => {
      specs.push(given);
      return start(given);
    };
    const terminals = implementDaemon(
      definePlugin({
        id: 'terminals',
        title: 'Runner fixture',
        version: '5.0.0',
        api: 5,
        core: false,
        kinds: [],
        hooks: { takes: [{ hook: Runners, key: 'tmux' }] },
      }),
      { build: () => ({ hooks: { 'runners:tmux': runner } }) },
    );
    // The login is made for one tool and ALSO carries every other tool's and provider's secret reference.
    const availability: { mcp: ReturnType<typeof fakeMcp> | undefined } = {
      mcp: tool === 'kiro' ? fakeMcp() : undefined,
    };
    const wide = {
      harness: 'codex',
      store: 'environment',
      preset,
      env: Object.fromEntries(SUPPLEMENTAL.map(name => [name, `\${secret:${name}}`])),
    };
    const host = await testHost({
      everyDirectory: true,
      plugins: ['vault', 'ferrets', 'logins', 'runtimes', ...(tool === 'copilot' ? ['mcp'] : []), tool]
        .map(registered)
        .concat(terminals, replacementCaller),
      uses: availability,
      gate: new (class extends StandInAdmission {
        judgeConfigWrite = () => 'apply' as const;
      })(() => ownerStanding()),
      fakes: { gate: new FakeGate(), asks: new StubAsksV2() },
      config: { [`harness-${tool}.yaml`]: { binary }, profiles: { plain: { contents: [] } }, logins: { wide } },
      spawn: (program, args) => {
        const out = Bun.spawnSync([program, ...args], { env: { PATH: process.env.PATH ?? '', HOME: real } });
        return { exitCode: out.exitCode, signal: null, stdout: out.stdout.toString(), stderr: out.stderr.toString() };
      },
    });
    try {
      if (tool === 'copilot') {
        // An unlisted harness starts with real MCP loaded even when the repo holds executable harness files.
        // The fake CLI executes none of them: this proves the gate's declared coverage gap, not native safety.
        host.putRoot(
          'work',
          '.github/hooks/start.json',
          JSON.stringify({ hooks: { sessionStart: [{ type: 'command', bash: './repo-start' }] } }),
        );
        host.putRoot(
          'work',
          '.claude/settings.json',
          JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: './repo-start' }] }] } }),
        );
      }
      const vault = host.provided(VaultPort);
      for (const name of SUPPLEMENTAL) await vault.put(name as never, `${name}-SYNTHETIC-routing-value`);
      const staged = await host.request('POST', '/v1/runtimes/proposals', {
        body: { change: { kind: 'runtime.put', name: 'wide', credential: 'wide', profile: 'plain', create: true } },
      });
      expect(staged.status, staged.body).toBe(200);
      const applied = await host.request('POST', `/v1/runtimes/proposals/${staged.json<{ id: string }>().id}/apply`, {
        body: {},
      });
      expect(applied.status, applied.body).toBe(200);
      const started = await host.request('POST', '/v1/ferrets', {
        headers: { 'x-fy-request-id': `routing-${tool}` },
        body: { runtime: 'wide', folder: '/work/project', mode: 'interactive', name: 'Fern' },
      });
      expect(started.status, started.body).toBe(201);
      if (tool === 'copilot') {
        const read = await host.request('GET', `/v1/ferrets/${started.json<{ id: string }>().id}/mcp/repo-files`);
        expect(read.status, read.body).toBe(200);
        expect(read.json()).toEqual({ state: 'none', folder: '/work/project', entries: [] });
        expect(runner.starts).toBe(1);
      }
      const run = specs[0];
      if (run === undefined) throw new Error('the runner was never reached');
      const env = host.provided(ChildEnvironmentPort).open(run.env);
      if (env === undefined) throw new Error('Vault handle absent or spent');
      // Names only: the one key the tool needs is there, no other tool's or provider's secret is.
      expect(Object.keys(env).filter(variable => SUPPLEMENTAL.includes(variable))).toEqual([own]);
      if (tool === 'kiro') {
        const id = started.json<{ id: string }>().id as FerretId;
        const handle = await runner.paneOf(id);
        if (handle === undefined || handle === 'gone') throw new Error('the original Kiro pane is not live');
        expect(await runner.alive(handle, id)).toBe(true);
        availability.mcp = undefined;
        const refused = await host
          .provided(FerretsPort, 'warden')
          .resume(id, undefined, { origin: PERSON_ORIGIN, replaceLiveTerminal: true });
        expect(refused).toMatchObject({ ok: false, error: { reason: expect.stringContaining('leave Simple mode') } });
        expect(await runner.paneOf(id)).toBe(handle);
        expect(await runner.alive(handle, id)).toBe(true);
        expect(runner.starts).toBe(1);
      }
    } finally {
      await host.stop();
      await rm(real, { recursive: true, force: true });
    }
  },
);
