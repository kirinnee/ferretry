import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { definePort, type FerretId, type KernelPorts, type Redaction } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost, fixedClock } from '@ferretry/kernel/testing';
import {
  Harnesses,
  StartDecide,
  type Harness,
  type StartDecideInput,
  type RunSpec,
} from '@ferretry/core-ferrets/contract';
import {
  FakeRunner,
  sampleLaunchSpec,
  emptyChildEnvironment,
  harnessConformance,
} from '@ferretry/core-ferrets/contract/testing';
import { MASKED, SECRET, standIn } from '../support/masking-stand-in.ts';
import daemon from '../../daemon/index.ts';
import { kiroHarness } from '../../daemon/harness.ts';
import { KIRO_CONFIG } from '../../contract/index.ts';

const FAKE_KIRO = new URL('../sit/bin/kiro-cli', import.meta.url).pathname;
const CANARY = 'kiro-SYNTHETIC-vault-canary-0001';

const Probe = definePort<{
  harness(): Harness;
  decide(input: StartDecideInput): Promise<{ allow: boolean; reason?: string }>;
  kernel(): KernelPorts;
}>('harness-probe');
const harnessOwner = implementDaemon(
  definePlugin({
    id: 'ferrets',
    title: 'Harness test owner',
    version: '5.0.0',
    api: 5,
    core: true,
    kinds: [],
    provides: { probe: Probe },
    hooks: { offers: [{ hook: Harnesses }, { hook: StartDecide }] },
  }),
  {
    build(ctx) {
      return {
        provides: {
          probe: {
            harness() {
              const harness = ctx.hooks.providers(Harnesses).get('kiro');
              if (harness === undefined) throw new Error('Kiro is not registered');
              return harness;
            },
            decide: input => ctx.hooks.decide(StartDecide, input),
            kernel: () => ctx.kernel,
          },
        },
      };
    },
  },
);

/** `binary: null` searches: the program is on PATH, or ONLY in `~/.local/bin` (`local`, never on the daemon PATH), or `nowhere`. */
const LOCAL_KIRO = '/home/owner/.local/bin/kiro-cli';

async function fixture(
  options: {
    binary?: string | null;
    refusal?: string;
    local?: boolean;
    nowhere?: boolean;
    redaction?: Redaction;
    signIn?: 'host';
    hostDataHome?: string;
    whoami?: 'signed-in' | 'signed-out' | 'throws';
  } = {},
) {
  const clock = fixedClock('2026-12-02T08:00:00Z');
  const calls: { program: string; args: readonly string[]; env: unknown; discardOutput: boolean }[] = [];
  const host = await testHost({
    plugins: [harnessOwner, daemon],
    clock,
    ...(options.redaction === undefined ? {} : { redaction: options.redaction }),
    uses: { logins: { launchRefusal: async () => options.refusal } },
    ...(options.binary === null && options.local !== true && options.nowhere !== true
      ? { executables: [FAKE_KIRO], searchPath: dirname(FAKE_KIRO) }
      : {}),
    ...(options.local === true ? { executables: [LOCAL_KIRO] } : {}),
    config: {
      'harness-kiro.yaml': {
        ...(options.binary === null ? {} : { binary: options.binary ?? FAKE_KIRO }),
        ...(options.signIn === undefined ? {} : { signIn: options.signIn }),
        ...(options.hostDataHome === undefined ? {} : { hostDataHome: options.hostDataHome }),
      },
    },
    spawn(program, args, spawnOptions) {
      calls.push({ program, args, env: spawnOptions?.env, discardOutput: spawnOptions?.discardOutput === true });
      // The machine facts the install-folder search reads, fixed so the test does not depend on this machine.
      if (program === 'uname') return { exitCode: 0, signal: null, stdout: 'Linux\n', stderr: '' };
      if (args[0] === 'whoami') {
        if (options.whoami === 'throws') throw new Error('spawn kiro-cli ENOENT');
        // What the real `kiro-cli whoami` prints names the account; nothing here may ever read it.
        return options.whoami === 'signed-out'
          ? { exitCode: 1, signal: null, stdout: '', stderr: 'Not logged in' }
          : { exitCode: 0, signal: null, stdout: 'Logged in as someone@example.com', stderr: '' };
      }
      if (program === 'printenv') return { exitCode: 1, signal: null, stdout: '', stderr: '' };
      if (program === LOCAL_KIRO) return { exitCode: 0, signal: null, stdout: 'kiro-cli 3.8.1\n', stderr: '' };
      const ran = spawnSync(program, [...args], { encoding: 'utf8' });
      // The real spawn port throws when the program does not exist; so does this stand-in.
      if (ran.error !== undefined) throw ran.error;
      return { exitCode: ran.status ?? 1, signal: null, stdout: ran.stdout, stderr: ran.stderr };
    },
  });
  const probe = host.provided(Probe);
  const harness = probe.harness();
  const { login: _none, ...base } = sampleLaunchSpec('kiro');
  const spec = { ...base, home: await harness.homeFor(sampleLaunchSpec().ferret), model: 'auto' };
  return { host, probe, harness, spec, calls, clock, runner: new FakeRunner() };
}

harnessConformance('registered Kiro', async () => {
  const f = await fixture();
  return { harness: f.harness, runner: f.runner, spec: f.spec, deliveredCount: () => 0, deliversElsewhere: true };
});

async function launched(f: Awaited<ReturnType<typeof fixture>>, how: 'start' | 'resume', conversation = 'c-1') {
  let run: RunSpec | undefined;
  const wrap = (method: 'start' | 'resume') => {
    const original = f.runner[method].bind(f.runner) as (spec: RunSpec, ...rest: string[]) => Promise<never>;
    f.runner[method] = (async (spec: RunSpec, ...rest: string[]) => {
      run = spec;
      return original(spec, ...rest);
    }) as never;
  };
  wrap('start');
  wrap('resume');
  const answer =
    how === 'start'
      ? await f.harness.start(f.spec, f.runner, emptyChildEnvironment())
      : await f.harness.resume(f.spec, f.runner, emptyChildEnvironment(), conversation);
  if (!answer.ok || run === undefined) throw new Error('launch did not run');
  return { answer, run };
}

describe('Kiro on the harness kit', () => {
  test('it discovers the binary by its version line and accepts the API-key login only', async () => {
    const f = await fixture();
    expect(f.harness.accepts).toEqual(['api-key']);
    expect(f.harness.runtime?.signIn).toBeUndefined();
    expect(f.harness.runtime?.binary).toBe(FAKE_KIRO);
    expect(await f.harness.discover()).toEqual({ found: true, binary: FAKE_KIRO, version: '3.8.1' });
    await f.host.stop();
  });
  test('it offers NO package-manager install: the npm package named kiro-cli is a squatter', async () => {
    const f = await fixture();
    expect(f.harness.runtime?.install).toBeUndefined();
    await f.host.stop();
  });
  test('setup can install it: the descriptor carries the pinned installer, and it reports installed or not', async () => {
    const f = await fixture();
    expect(await f.harness.runtime?.models('any')).toEqual({
      choices: [{ id: 'auto', label: 'Auto' }],
      default: 'auto',
    });
    expect(f.harness.runtime?.installer?.command).toContain('3.11.1');
    const installed = kiroHarness(
      f.probe.kernel(),
      () => ({ permissionMode: 'skip', trustWorkspace: false, signIn: 'api-key' }),
      async () => ({ installed: true, binary: '/b' }),
    );
    expect(await installed.runtime?.installer?.run()).toMatchObject({ installed: true });
    const refused = kiroHarness(
      f.probe.kernel(),
      () => ({ permissionMode: 'skip', trustWorkspace: false, signIn: 'api-key' }),
      async () => ({ installed: false, sentence: 'nope' }),
    );
    expect(await refused.runtime?.installer?.run()).toMatchObject({ installed: false });
    await f.host.stop();
  });
  test('an MCP server that still names a Vault secret is refused; one bound to a launch variable is written as that variable only', async () => {
    const f = await fixture();
    await expect(
      f.harness.prepareHome({
        ...f.spec,
        parts: [{ kind: 'mcp', name: 'vaulted', config: { command: 'bun', env: { TOKEN: '${secret:WORK_TOKEN}' } } }],
      }),
    ).rejects.toThrow('names a Vault secret');
    await f.harness.prepareHome({
      ...f.spec,
      parts: [
        { kind: 'mcp', name: 'vaulted', config: { command: 'bun', env: { TOKEN: '${FY_MCPENV_0A1B2C3D_TOKEN}' } } },
      ],
    });
    const file = f.host.rootText('agent-homes', 'f1/kiro/settings/mcp.json') ?? '';
    expect(file).toContain('${FY_MCPENV_0A1B2C3D_TOKEN}');
    expect(file).not.toContain('secret:');
    await f.host.stop();
  });
  test('a program that is not Kiro (a placeholder that prints another line) is not found', async () => {
    const f = await fixture({ binary: '/bin/echo' });
    expect(await f.harness.discover()).toMatchObject({ found: false });
    await f.host.stop();
  });
  test('a configured binary that no longer exists is "not installed", a start is unavailable and nothing runs', async () => {
    const f = await fixture({ binary: '/nonexistent/kiro-cli' });
    expect(await f.harness.discover()).toEqual({
      found: false,
      reason: expect.stringContaining('Install the Kiro CLI'),
    });
    expect(await f.harness.runtime?.detect()).toMatchObject({ found: false });
    expect(await f.harness.start(f.spec, f.runner, emptyChildEnvironment())).toEqual({
      ok: false,
      error: 'unavailable',
    });
    expect(f.runner.starts).toBe(0);
    await f.host.stop();
  });
  test('with no configured binary it is found on the PATH by name', async () => {
    const f = await fixture({ binary: null });
    expect(await f.harness.discover()).toEqual({ found: true, binary: FAKE_KIRO, version: '3.8.1' });
    expect(f.harness.runtime?.binary).toBe('kiro-cli');
    await f.host.stop();
  });
  test('a copy a person put in ~/.local/bin is found though the daemon PATH never lists it', async () => {
    const f = await fixture({ binary: null, local: true });
    expect(await f.harness.discover()).toEqual({ found: true, binary: LOCAL_KIRO, version: '3.8.1' });
    expect(f.calls.map(call => call.program)).not.toContain('which');
    await f.host.stop();
  });
  test('found nowhere is "not installed", never a throw', async () => {
    const f = await fixture({ binary: null, nowhere: true });
    expect(await f.harness.discover()).toMatchObject({ found: false });
    expect(f.calls.map(call => call.program)).not.toContain('which');
    await f.host.stop();
  });
  test('a ferret id that is not plain, an unsupported MCP server and a sign-in file are refused', async () => {
    const f = await fixture();
    await expect(f.harness.homeFor('../escape' as never)).rejects.toThrow('plain ferret ID');
    await expect(
      f.harness.prepareHome({
        ...f.spec,
        parts: [{ kind: 'mcp', name: 'bad', config: { command: 'bun', args: [1] } }],
      }),
    ).rejects.toThrow('unsupported MCP command');
    await expect(
      f.harness.prepareHome({ ...f.spec, parts: [{ kind: 'mcp', name: 'bad', config: 'text' }] }),
    ).rejects.toThrow('unsupported MCP server');
    await expect(f.harness.prepareHome({ ...f.spec, credential: {} as never })).rejects.toThrow(
      'takes no sign-in file',
    );
    await f.host.stop();
  });
  test('prepareHome writes steering, MCP and quiet settings under KIRO_HOME, and nothing outside the ferret’s own home', async () => {
    const f = await fixture();
    const plan = await f.harness.prepareHome({
      ...f.spec,
      instructions: [{ id: 'base', text: 'Be brief.' } as never],
      parts: [
        { kind: 'instruction', id: 'test', text: 'Finish the task.' },
        { kind: 'mcp', name: 'local', config: { command: 'bun', args: ['server.ts'], env: { TEST: 'yes' } } },
        {
          kind: 'mcp',
          name: 'remote',
          config: { type: 'http', url: 'http://127.0.0.1:7488/mcp', headers: { A: 'b' } },
        },
      ],
    });
    const steering = f.host.rootText('agent-homes', 'f1/kiro/steering/AGENTS.md') ?? '';
    expect(steering).toContain('Be brief.');
    expect(steering).toContain('Finish the task.');
    const mcp = JSON.parse(f.host.rootText('agent-homes', 'f1/kiro/settings/mcp.json') ?? 'null');
    expect(mcp.mcpServers.local).toEqual({ command: 'bun', args: ['server.ts'], env: { TEST: 'yes' } });
    expect(mcp.mcpServers.remote).toEqual({ url: 'http://127.0.0.1:7488/mcp', headers: { A: 'b' } });
    const settings = JSON.parse(f.host.rootText('agent-homes', 'f1/kiro/settings/cli.json') ?? 'null');
    expect(settings).toEqual({
      'app.disableAutoupdates': true,
      'chat.greeting.enabled': false,
      'chat.enableNotifications': false,
      'chat.disableTrustAllConfirmation': true,
    });
    expect(plan.files.every(file => file.startsWith(f.spec.home))).toBe(true);
    expect(plan.args).toEqual([]);
    await f.host.stop();
  });
  test('skills are kept in KIRO_HOME’s own skills folder (where Kiro reads them), not beside it', async () => {
    const f = await fixture();
    // A skill no longer chosen is pruned from the folder Kiro reads; the ferret home's top level is never swept.
    f.host.putRoot('agent-homes', 'f1/kiro/skills/dropped/SKILL.md', '# dropped');
    f.host.putRoot('agent-homes', 'f1/skills/other/SKILL.md', '# not Kiro’s');
    await f.harness.prepareHome({ ...f.spec, parts: [] });
    expect(f.host.rootText('agent-homes', 'f1/kiro/skills/dropped/SKILL.md')).toBeUndefined();
    expect(f.host.rootText('agent-homes', 'f1/skills/other/SKILL.md')).toBe('# not Kiro’s');
    await f.host.stop();
  });
  test('a start skips approvals, names the model, relocates every Kiro path into the ferret home and records no conversation', async () => {
    const f = await fixture();
    f.spec = { ...f.spec, effort: 'high' } as typeof f.spec;
    const { answer, run } = await launched(f, 'start');
    expect(run.harness).toBe('kiro');
    expect(run.command.slice(run.command.indexOf(FAKE_KIRO))).toEqual([
      FAKE_KIRO,
      'chat',
      '--trust-all-tools',
      '--model',
      'auto',
      '--effort',
      'high',
    ]);
    for (const name of ['KIRO_HOME', 'XDG_DATA_HOME', 'XDG_RUNTIME_DIR', 'HOME', 'TMPDIR'])
      expect(run.command.some(part => part.startsWith(`${name}=${f.spec.home}`))).toBe(true);
    expect(run.command).not.toContain('--cloud');
    expect(answer.ok && answer.value.harnessConversation).toBeUndefined();
    await f.host.stop();
  });
  test('a resume names the recorded session; auto permission mode keeps Kiro’s approvals', async () => {
    const f = await fixture();
    f.host.setConfig('harness-kiro.yaml', { binary: FAKE_KIRO, permissionMode: 'auto' });
    const { run } = await launched(f, 'resume', 'c0ffee00-0000-4000-8000-000000000002');
    expect(run.command.join(' ')).toContain('--resume-id c0ffee00-0000-4000-8000-000000000002');
    expect(run.command).not.toContain('--trust-all-tools');
    expect(run.command).not.toContain('--trust-workspace');
    await f.host.stop();
  });
  test('auto mode never trusts the workspace, so a fresh clone cannot run its own hooks unasked; the owner switch does', async () => {
    const f = await fixture();
    f.host.setConfig('harness-kiro.yaml', { binary: FAKE_KIRO, permissionMode: 'auto' });
    expect((await launched(f, 'start')).run.command).not.toContain('--trust-workspace');
    f.host.setConfig('harness-kiro.yaml', { binary: FAKE_KIRO, permissionMode: 'auto', trustWorkspace: true });
    const trusted = (await launched(f, 'start')).run.command;
    expect(trusted).toContain('--trust-workspace');
    expect(trusted).not.toContain('--trust-all-tools');
    await f.host.stop();
  });
  test('a resume id that could read as a flag is refused before anything runs', async () => {
    const f = await fixture();
    await expect(f.harness.resume(f.spec, f.runner, emptyChildEnvironment(), '--cloud')).rejects.toThrow(
      'valid session ID',
    );
    expect(f.runner.starts).toBe(0);
    await f.host.stop();
  });
  test('fast mode is refused before anything launches; other harnesses are untouched', async () => {
    const f = await fixture();
    const input = {
      ferret: f.spec.ferret,
      name: 'Fern',
      role: 'lead',
      harness: 'kiro',
      login: 'key',
      folder: '/work',
      by: 'owner',
    } as const;
    expect((await f.probe.decide({ ...input, fast: true })).reason).toContain('fast mode');
    expect(await f.probe.decide(input)).toEqual({ allow: true });
    expect(await f.probe.decide({ ...input, harness: 'codex', fast: true })).toEqual({ allow: true });
    await f.host.stop();
  });
  test('without a captured conversation store it answers empty, not a guess, and delivery goes through Conversation', async () => {
    const f = await fixture();
    expect(await f.harness.transcript.read(f.spec.ferret)).toEqual([]);
    expect(await f.harness.usage.turns(f.spec.ferret)).toEqual([]);
    expect(await f.harness.conversations.list()).toEqual([]);
    expect((await f.harness.deliver(f.spec.ferret, {} as never, { id: 'm1', text: 'hi' })).status).toBe('refused');
    await f.host.stop();
  });
  test('loosening the binary, the permission mode or workspace trust is held; tightening is not', () => {
    const config = (over: { permissionMode?: 'auto' | 'skip'; trustWorkspace?: boolean; binary?: string }) => ({
      permissionMode: 'skip' as const,
      trustWorkspace: false,
      signIn: 'api-key' as const,
      ...over,
    });
    expect(KIRO_CONFIG.loosens(config({ permissionMode: 'auto' }), config({ permissionMode: 'skip' }))).toHaveLength(1);
    expect(KIRO_CONFIG.loosens(config({ permissionMode: 'skip' }), config({ permissionMode: 'auto' }))).toHaveLength(0);
    expect(KIRO_CONFIG.loosens(config({}), config({ trustWorkspace: true }))).toHaveLength(1);
    expect(KIRO_CONFIG.loosens(config({ trustWorkspace: true }), config({}))).toHaveLength(0);
    expect(KIRO_CONFIG.loosens(config({}), config({ binary: '/other' }))).toHaveLength(1);
  });
});

describe('the command the harness builds, run against the strict fake Kiro (no network, no sign-in)', () => {
  async function runFake(
    env: Record<string, string>,
    over: { permissionMode?: 'auto' | 'skip'; trustWorkspace?: boolean } = {},
  ) {
    const f = await fixture();
    if (over.permissionMode !== undefined || over.trustWorkspace !== undefined)
      f.host.setConfig('harness-kiro.yaml', { binary: FAKE_KIRO, ...over });
    const { run } = await launched(f, 'start');
    // The test host's homes are virtual; the fake runs for real, so the same command is pointed at a private temp folder.
    const home = mkdtempSync(join(tmpdir(), 'kiro-fake-'));
    for (const dir of ['home', 'tmp']) mkdirSync(join(home, dir), { recursive: true });
    const [program, ...args] = run.command.map(part => part.replaceAll(f.spec.home, home));
    const ran = spawnSync(program as string, args, {
      encoding: 'utf8',
      cwd: home,
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin', ...env, KIRO_DATA_DIR: '/host/leak', CODEX_HOME: '/host/leak' },
    });
    await f.host.stop();
    return { ran, home, done: () => rmSync(home, { recursive: true, force: true }) };
  }
  test('signed out, it shows the login question and exits non-zero, having written only inside the ferret home', async () => {
    const { ran, home, done } = await runFake({});
    expect(ran.status).toBe(4);
    expect(ran.stdout).toContain('You are not logged in');
    expect(await Bun.file(`${home}/xdg-data/kiro-cli/data.sqlite3`).exists()).toBe(true);
    done();
  });
  test('with the synthetic key it runs, sees the host pointers unset, and the flags map as documented', async () => {
    const { ran, done } = await runFake({ KIRO_API_KEY: CANARY });
    done();
    expect(ran.stderr).toBe('');
    expect(ran.status).toBe(0);
    expect(ran.stdout.trim()).toBe('trust_workspace=no trust_all=yes model=auto effort= resume=');
  });
  test('the owner’s trust switch reaches the fake as the workspace flag', async () => {
    const { ran, done } = await runFake({ KIRO_API_KEY: CANARY }, { trustWorkspace: true });
    done();
    expect(ran.stdout.trim()).toBe('trust_workspace=yes trust_all=yes model=auto effort= resume=');
  });
  test('auto mode reaches the fake without the trust-all flag', async () => {
    const { ran, done } = await runFake({ KIRO_API_KEY: CANARY }, { permissionMode: 'auto' });
    done();
    expect(ran.stdout.trim()).toBe('trust_workspace=no trust_all=no model=auto effort= resume=');
  });
});

describe('Kiro’s start decision: a Kiro API-key login, or one plain sentence', () => {
  const ask = (login: string | undefined) =>
    ({
      ferret: sampleLaunchSpec().ferret,
      name: 'Fern',
      role: 'lead',
      harness: 'kiro',
      folder: '/work',
      by: 'owner',
      login,
    }) as const;
  test('no login is refused in one sentence and nothing is started to print "Not logged in"', async () => {
    const f = await fixture();
    const answer = await f.probe.decide(ask(undefined));
    expect(answer.allow).toBe(false);
    expect(answer.reason).toBe(
      'Kiro needs a sign-in: choose a Kiro API-key login for it, or sign in once on this machine with `kiro-cli login` and set `signIn: host` in harness-kiro.yaml',
    );
    expect(f.runner.starts).toBe(0);
    await f.host.stop();
  });
  test('a login Kiro cannot spend is refused with Logins’ own sentence; one it can is allowed', async () => {
    const refused = await fixture({ refusal: 'Login key cannot be spent by kiro' });
    expect(await refused.probe.decide(ask('key'))).toMatchObject({
      allow: false,
      reason: 'Login key cannot be spent by kiro',
    });
    await refused.host.stop();
    const allowed = await fixture();
    expect(await allowed.probe.decide(ask('key'))).toEqual({ allow: true });
    await allowed.host.stop();
  });
  test('without a Logins half at all it is refused the same way, and another harness is nobody’s business', async () => {
    const host = await testHost({ plugins: [harnessOwner, daemon], clock: fixedClock('2026-12-02T08:00:00Z') });
    const probe = host.provided(Probe);
    expect((await probe.decide(ask('key'))).allow).toBe(false);
    expect(await probe.decide({ ...ask(undefined), harness: 'claude-code' })).toEqual({ allow: true });
    await host.stop();
  });
});

describe('the Kiro transcript is Kiro’s own saved conversation in the ferret’s private KIRO_HOME', () => {
  const MESSAGES = readFileSync(new URL('../fixtures/session/messages.jsonl', import.meta.url), 'utf8');
  const SESSION_JSON = readFileSync(new URL('../fixtures/session/session.json', import.meta.url), 'utf8');
  const session = (changed: string, id = 'sess_4ea5c042-addd-4581-a6b1-6e63bc6c953c') =>
    SESSION_JSON.replace(/"id": ?"[^"]+"/u, `"id": "${id}"`)
      .replace(/"createdAt": ?"[^"]+"/u, `"createdAt": "${changed}"`)
      .replace(/"lastModifiedAt": ?"[^"]+"/u, `"lastModifiedAt": "${changed}"`);
  /** Plants what `kiro-cli` writes: `<KIRO_HOME>/sessions/<workspace hash>/sess_<uuid>/{session.json,messages.jsonl}`. */
  const plant = (
    f: Awaited<ReturnType<typeof fixture>>,
    id: string,
    changed: string,
    body = MESSAGES,
    hash = 'd99a65eea9039456',
  ) => {
    const at = `${f.spec.ferret}/kiro/sessions/${hash}/${id}`;
    f.host.putRoot('agent-homes', `${at}/session.json`, session(changed, id));
    f.host.putRoot('agent-homes', `${at}/messages.jsonl`, body);
  };

  /** The pane's launch: Kiro's TUI never reports its session id, so the harness records what was already saved (and any id it was told to resume). */
  const launch = async (f: Awaited<ReturnType<typeof fixture>>, resume?: string) => {
    await launched(f, resume === undefined ? 'start' : 'resume', resume);
  };

  test('before any launch the id of the pane\u2019s conversation is unknown, so nothing is read (never the newest file)', async () => {
    const f = await fixture();
    plant(f, 'sess_a', '2026-12-17T08:24:55.312Z');
    expect(await f.harness.transcript.read(f.spec.ferret)).toEqual([]);
    expect(await f.harness.transcript.find(f.spec.ferret, 'x')).toBeUndefined();
    await f.host.stop();
  });

  test('a FRESH launch never returns the previous chat: what was saved before it is passed over until the pane saves its own', async () => {
    const f = await fixture();
    const reply = (text: string) =>
      `${JSON.stringify({ id: `r-${text}`, timestamp: '2026-12-17T09:00:00.000Z', payload: { type: 'assistant', operationType: 'Say', content: text } })}\n`;
    plant(f, 'sess_previous', '2026-12-17T08:00:00.000Z', reply('previous'));
    await launch(f);
    // The pane has not saved anything yet: empty, not the previous chat.
    expect(await f.harness.transcript.read(f.spec.ferret)).toEqual([]);
    expect(await f.harness.transcript.find(f.spec.ferret, 'r-previous')).toBeUndefined();
    plant(f, 'sess_fresh', '2026-12-17T09:30:00.000Z', reply('fresh'), 'bbbbbbbbbbbbbbbb');
    expect((await f.harness.transcript.read(f.spec.ferret)).map(entry => entry.text)).toEqual(['fresh']);
    // The previous chat is edited later (another pane, a tool): it is still not this launch's.
    plant(f, 'sess_previous', '2026-12-17T10:00:00.000Z', reply('previous again'));
    expect((await f.harness.transcript.read(f.spec.ferret)).map(entry => entry.text)).toEqual(['fresh']);
    await f.host.stop();
  });

  test('RESUMING an older session returns that one, not the newer chat; an id nothing saved reads as empty', async () => {
    const f = await fixture();
    const reply = (text: string) =>
      `${JSON.stringify({ id: `r-${text}`, timestamp: '2026-12-17T09:00:00.000Z', payload: { type: 'assistant', operationType: 'Say', content: text } })}\n`;
    plant(f, 'sess_older', '2026-12-17T08:00:00.000Z', reply('older'), 'aaaaaaaaaaaaaaaa');
    plant(f, 'sess_newer', '2026-12-17T09:30:00.000Z', reply('newer'), 'bbbbbbbbbbbbbbbb');
    await launch(f, 'sess_older');
    expect((await f.harness.transcript.read(f.spec.ferret)).map(entry => entry.text)).toEqual(['older']);
    // A bare id is how a person may have recorded it: Kiro's folder carries the `sess_` prefix.
    await launch(f, 'newer');
    expect((await f.harness.transcript.read(f.spec.ferret)).map(entry => entry.text)).toEqual(['newer']);
    await launch(f, 'sess_missing');
    expect(await f.harness.transcript.read(f.spec.ferret)).toEqual([]);
    await f.host.stop();
  });

  test('a launch record that is not one this reader wrote is "unknown", never a guess', async () => {
    const f = await fixture();
    plant(f, 'sess_a', '2026-12-17T08:24:55.312Z');
    for (const bad of ['not json', '{"known":"x"}', '{"resume":"has space","known":[]}', '[]']) {
      f.host.putRoot('agent-homes', `${f.spec.ferret}/launch.json`, bad);
      expect(await f.harness.transcript.read(f.spec.ferret)).toEqual([]);
    }
    await f.host.stop();
  });

  test('the reply and the prompt that asked for it come back, newest last, and can be paged and found by id', async () => {
    const f = await fixture();
    await launch(f);
    plant(f, 'sess_a', '2026-12-17T08:24:55.312Z');
    const entries = await f.harness.transcript.read(f.spec.ferret);
    expect(entries.map(entry => [entry.role, entry.text?.slice(0, 20)])).toEqual([
      ['user', 'reply with ok'],
      ['assistant', 'Ok'],
      ['user', 'line one\nrun the she'],
      ['tool', 'Run Command: touch /'],
      ['tool', 'Output:\nThe user rej'],
      ['assistant', 'The command was reje'],
    ]);
    const second = entries[1]?.id as string;
    expect((await f.harness.transcript.read(f.spec.ferret, second, 2)).map(entry => entry.role)).toEqual([
      'user',
      'tool',
    ]);
    expect(await f.harness.transcript.read(f.spec.ferret, second)).toHaveLength(4);
    expect(await f.harness.transcript.read(f.spec.ferret, 'nope')).toEqual([]);
    expect((await f.harness.transcript.find(f.spec.ferret, second))?.text).toBe('Ok');
    expect(await f.harness.transcript.find(f.spec.ferret, 'nope')).toBeUndefined();
    await f.host.stop();
  });

  test('with several conversations saved since the launch the first one it saved is the pane\u2019s', async () => {
    const f = await fixture();
    await launch(f);
    const reply = (text: string) =>
      `${JSON.stringify({ id: `r-${text}`, timestamp: '2026-12-17T09:00:00.000Z', payload: { type: 'assistant', operationType: 'Say', content: text } })}\n`;
    plant(f, 'sess_old', '2026-12-17T08:00:00.000Z', reply('old'), 'aaaaaaaaaaaaaaaa');
    plant(f, 'sess_new', '2026-12-17T09:30:00.000Z', reply('new'), 'bbbbbbbbbbbbbbbb');
    plant(f, 'sess_mid', '2026-12-17T08:30:00.000Z', reply('mid'), 'aaaaaaaaaaaaaaaa');
    expect((await f.harness.transcript.read(f.spec.ferret)).map(entry => entry.text)).toEqual(['old']);
    await f.host.stop();
  });

  test('a session folder that is half-written at launch is still "already there": its messages arriving later never become the pane’s', async () => {
    const f = await fixture();
    const at = `${f.spec.ferret}/kiro/sessions/aaaaaaaaaaaaaaaa/sess_previous`;
    // At launch only session.json exists (the previous chat's messages.jsonl is not on disk yet), and an empty folder too.
    f.host.putRoot('agent-homes', `${at}/session.json`, session('2026-12-17T08:00:00.000Z', 'sess_previous'));
    f.host.putRoot('agent-homes', `${f.spec.ferret}/kiro/sessions/aaaaaaaaaaaaaaaa/sess_unwritten/notes.txt`, 'x');
    await launch(f);
    f.host.putRoot('agent-homes', `${at}/messages.jsonl`, MESSAGES);
    f.host.putRoot(
      'agent-homes',
      `${f.spec.ferret}/kiro/sessions/aaaaaaaaaaaaaaaa/sess_unwritten/session.json`,
      session('2026-12-17T08:30:00.000Z', 'sess_unwritten'),
    );
    f.host.putRoot(
      'agent-homes',
      `${f.spec.ferret}/kiro/sessions/aaaaaaaaaaaaaaaa/sess_unwritten/messages.jsonl`,
      MESSAGES,
    );
    // Neither is the pane's: the new session cannot be identified, so the transcript is empty.
    expect(await f.harness.transcript.read(f.spec.ferret)).toEqual([]);
    expect(await f.harness.transcript.find(f.spec.ferret, 'x')).toBeUndefined();
    // The pane's own, saved after the launch, is the one that is read.
    plant(f, 'sess_fresh', '2026-12-17T09:30:00.000Z', MESSAGES, 'bbbbbbbbbbbbbbbb');
    expect((await f.harness.transcript.read(f.spec.ferret)).length).toBeGreaterThan(0);
    await f.host.stop();
  });

  test('a folder with nothing readable in it, a history file and an unreadable session are passed over, never guessed from', async () => {
    const f = await fixture();
    await launch(f);
    expect(await f.harness.transcript.read(f.spec.ferret)).toEqual([]);
    const at = `${f.spec.ferret}/kiro/sessions`;
    f.host.putRoot('agent-homes', `${at}/cli/sess_a.history`, 'reply with ok\n');
    f.host.putRoot('agent-homes', `${at}/hashhashhashhash/sess_broken/session.json`, 'not json');
    f.host.putRoot('agent-homes', `${at}/hashhashhashhash/sess_broken/messages.jsonl`, MESSAGES);
    f.host.putRoot(
      'agent-homes',
      `${at}/hashhashhashhash/sess_nomessages/session.json`,
      session('2026-12-17T10:00:00.000Z', 'sess_nomessages'),
    );
    f.host.putRoot('agent-homes', `${at}/hashhashhashhash/notes.txt`, 'a file where a session folder would be');
    expect(await f.harness.transcript.read(f.spec.ferret)).toEqual([]);
    expect(await f.harness.transcript.find(f.spec.ferret, 'x')).toBeUndefined();
    await f.host.stop();
  });

  test('another ferret’s conversation is never reached', async () => {
    const f = await fixture();
    await launch(f);
    plant(f, 'sess_a', '2026-12-17T08:24:55.312Z');
    expect(await f.harness.transcript.read('someone-else' as FerretId)).toEqual([]);
    await f.host.stop();
  });

  test('a planted secret in the conversation is masked, through the sliced scan when the Vault has one', async () => {
    for (const sliced of [false, true]) {
      const gauge = { sliced: 0 };
      const f = await fixture({ redaction: standIn(gauge, sliced) });
      await launch(f);
      const leaked = `${JSON.stringify({ id: 'u9', timestamp: '2026-12-17T09:00:00.000Z', payload: { type: 'user', content: `key ${SECRET} end` } })}\n`;
      plant(f, 'sess_a', '2026-12-17T08:24:55.312Z', leaked);
      const text = JSON.stringify(await f.harness.transcript.read(f.spec.ferret));
      expect(text).not.toContain(SECRET);
      expect(text).toContain(MASKED);
      expect(gauge.sliced > 0).toBe(sliced);
      await f.host.stop();
    }
  });

  test('following yields each entry once as the file grows, and ends when it is told to stop', async () => {
    const f = await fixture();
    await launch(f);
    plant(f, 'sess_a', '2026-12-17T08:24:55.312Z');
    const stop = new AbortController();
    const seen: string[] = [];
    const done = (async () => {
      for await (const entry of f.harness.transcript.follow(f.spec.ferret, stop.signal)) {
        seen.push(entry.text?.slice(0, 5) ?? '');
        if (seen.length === 6) {
          // The file grows: a new reply is written; the next poll yields only it.
          plant(
            f,
            'sess_a',
            '2026-12-17T08:25:00.000Z',
            `${MESSAGES}${JSON.stringify({ id: 'late', timestamp: '2026-12-17T08:25:00.000Z', payload: { type: 'assistant', operationType: 'Say', content: 'later' } })}\n`,
          );
        }
        if (seen.length === 7) stop.abort();
      }
    })();
    while (seen.length < 7) {
      await f.clock.advance(1000);
      await Bun.sleep(0);
    }
    await done;
    expect(seen.at(-1)).toBe('later');
    await f.host.stop();
  });

  test('stopping before the first read or between polls ends the follow quietly', async () => {
    const f = await fixture();
    const before = new AbortController();
    before.abort();
    for await (const _entry of f.harness.transcript.follow(f.spec.ferret, before.signal))
      throw new Error('nothing to yield');
    const stop = new AbortController();
    const run = (async () => {
      for await (const _entry of f.harness.transcript.follow(f.spec.ferret, stop.signal))
        throw new Error('nothing to yield');
    })();
    await Bun.sleep(0);
    stop.abort();
    await f.clock.advance(2000);
    await run;
    await f.host.stop();
  });
});

describe('Kiro on this machine’s own sign-in (a Google or other browser login made once with `kiro-cli login`)', () => {
  const ask = (login?: string, fast?: boolean) =>
    ({
      ferret: sampleLaunchSpec().ferret,
      name: 'Fern',
      role: 'lead',
      harness: 'kiro',
      folder: '/work',
      by: 'owner',
      ...(login === undefined ? {} : { login }),
      ...(fast === undefined ? {} : { fast }),
    }) as const;
  const whoamiCalls = (f: Awaited<ReturnType<typeof fixture>>) => f.calls.filter(call => call.args[0] === 'whoami');

  test('it is off unless the owner turns it on: the API-key login stays the one sign-in, and no machine sign-in runtime exists', async () => {
    const f = await fixture();
    expect(f.harness.accepts).toEqual(['api-key']);
    expect(f.harness.runtime?.signIn).toBeUndefined();
    await f.host.stop();
  });

  test('turned on, Kiro holds no login record: it is a machine sign-in runtime that accepts no Logins kind', async () => {
    const f = await fixture({ signIn: 'host' });
    expect(f.harness.accepts).toEqual([]);
    expect(f.harness.runtime?.signIn).toBe('machine');
    await f.host.stop();
  });

  test('a start is allowed when kiro-cli itself says the machine is signed in, asked with the ferret’s own isolation and the host data folder', async () => {
    const f = await fixture({ signIn: 'host' });
    expect(await f.probe.decide(ask())).toEqual({ allow: true });
    const [call] = whoamiCalls(f);
    expect(call?.program).toBe(FAKE_KIRO);
    expect(call?.args).toEqual(['whoami']);
    const env = call?.env as Record<string, string>;
    // Where Linux kiro-cli keeps its sign-in (`<XDG data home>/kiro-cli/data.sqlite3`, measured): the owner's, never a copy of it.
    expect(env.XDG_DATA_HOME).toBe('/home/owner/.local/share');
    expect(env.HOME?.endsWith('/probe/home')).toBe(true);
    expect(env.KIRO_HOME?.endsWith('/probe/kiro')).toBe(true);
    expect(env.KIRO_API_KEY).toBeUndefined();
    expect(Object.keys(env).sort()).toEqual([
      'HOME',
      'KIRO_DISABLE_TELEMETRY',
      'KIRO_HOME',
      'KIRO_NO_AUTO_UPDATE',
      'TMPDIR',
      'XDG_CACHE_HOME',
      'XDG_CONFIG_HOME',
      'XDG_DATA_HOME',
      'XDG_RUNTIME_DIR',
      'XDG_STATE_HOME',
    ]);
    await f.host.stop();
  });

  test('whoami is an exit-only probe: its streams are ignored at spawn, so the account it prints never enters this process', async () => {
    const f = await fixture({ signIn: 'host' });
    expect(await f.probe.decide(ask())).toEqual({ allow: true });
    const [call] = whoamiCalls(f);
    expect(call?.discardOutput).toBe(true);
    await f.host.stop();
  });

  test('the answer is a fixed sentence: the account kiro-cli names is never read, logged or returned', async () => {
    const f = await fixture({ signIn: 'host' });
    const answer = await f.probe.decide(ask());
    expect(JSON.stringify(answer)).not.toContain('someone@example.com');
    const out = await fixture({ signIn: 'host', whoami: 'signed-out' });
    const refused = await out.probe.decide(ask());
    expect(refused).toEqual({
      allow: false,
      reason:
        'Kiro is not signed in on this machine: sign in once with `kiro-cli login` in a terminal (Ferretry never drives that sign-in), then start again',
    });
    for (const world of [f, out]) await world.host.stop();
  });

  test('a start with a login record, a fast start, or a Kiro that cannot run at all is refused plainly', async () => {
    const f = await fixture({ signIn: 'host' });
    expect(await f.probe.decide(ask('key'))).toEqual({
      allow: false,
      reason: 'Kiro uses this machine’s own sign-in; start it from its runtime, not a login',
    });
    expect(await f.probe.decide(ask(undefined, true))).toMatchObject({ allow: false, code: 'unservable_model' });
    const throws = await fixture({ signIn: 'host', whoami: 'throws' });
    expect(await throws.probe.decide(ask())).toMatchObject({
      allow: false,
      reason: expect.stringContaining('not signed in'),
    });
    const missing = await fixture({ signIn: 'host', binary: '/nonexistent/kiro-cli' });
    expect(await missing.probe.decide(ask())).toMatchObject({
      allow: false,
      reason: expect.stringContaining('not signed in'),
    });
    for (const world of [f, throws, missing]) await world.host.stop();
  });

  test('a launch keeps every private path private, except the data folder that holds the sign-in, which is the host’s', async () => {
    const f = await fixture({ signIn: 'host' });
    const { run } = await launched(f, 'start');
    const env = Object.fromEntries(
      run.command
        .filter(part => /^[A-Z_]+=/u.test(part))
        .map(part => [part.slice(0, part.indexOf('=')), part.slice(part.indexOf('=') + 1)]),
    );
    expect(env.XDG_DATA_HOME).toBe('/home/owner/.local/share');
    for (const name of [
      'KIRO_HOME',
      'HOME',
      'XDG_CONFIG_HOME',
      'XDG_STATE_HOME',
      'XDG_CACHE_HOME',
      'XDG_RUNTIME_DIR',
      'TMPDIR',
    ])
      expect(env[name]?.startsWith(f.spec.home)).toBe(true);
    expect(run.command.join(' ')).not.toContain('KIRO_API_KEY');
    await f.host.stop();
  });

  test('a launch is refused before anything starts when the machine is not signed in', async () => {
    const f = await fixture({ signIn: 'host', whoami: 'signed-out' });
    await expect(f.harness.start(f.spec, f.runner, emptyChildEnvironment())).rejects.toThrow(
      'not signed in on this machine',
    );
    expect(f.runner.starts).toBe(0);
    await f.host.stop();
  });

  test('the host data folder is where the owner says, when the sign-in is not under ~/.local/share', async () => {
    const f = await fixture({ signIn: 'host', hostDataHome: '/data/owner/xdg' });
    await f.probe.decide(ask());
    expect((whoamiCalls(f)[0]?.env as Record<string, string> | undefined)?.XDG_DATA_HOME).toBe('/data/owner/xdg');
    const { run } = await launched(f, 'start');
    expect(run.command).toContain('XDG_DATA_HOME=/data/owner/xdg');
    await f.host.stop();
  });

  test('an API-key start is unchanged: private data folder, and no whoami is ever run', async () => {
    const f = await fixture();
    const { run } = await launched(f, 'start');
    expect(run.command.some(part => part.startsWith(`XDG_DATA_HOME=${f.spec.home}/`))).toBe(true);
    expect(whoamiCalls(f)).toEqual([]);
    await f.host.stop();
  });
});
