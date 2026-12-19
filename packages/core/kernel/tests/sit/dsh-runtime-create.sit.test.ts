import { afterEach, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChildHandle, SpawnOptions } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { fixedClock, testHost } from '@ferretry/kernel/testing';
import { StubAsksV2 } from '../../../asks/contract/testing/v2.ts';
import { FakeGate, ownerStanding, StandInAdmission } from '../../../gate/contract/testing/index.ts';
import type { ChildEnvironment } from '../../../vault/contract/index.ts';
import { FakeSealedDocuments, FakeVault, fakeChildEnvironmentValues } from '../../../vault/contract/testing/index.ts';
import { AutoResumeDecide, RUNTIME_START_KEY, RuntimeStart } from '../../../ferrets/contract/index.ts';
import { fakeRuntimes } from '../../../../plugins/runtimes/contract/testing/index.ts';
import { FerretsPort } from '../../../ferrets/contract/index.ts';
import { LoginsPort } from '../../../../plugins/logins/contract/index.ts';
import { DEEPSEEK_LOGIN_AS_PERSISTED } from '../../../../plugins/logins/contract/testing/index.ts';
import { daemonImplementations } from '../../src/generated/plugins.ts';

/**
 * A DEEPSEEK LOGIN TO A RUNNING dsh FERRET, END TO END (D3). The login is the file the daemon PERSISTS for `fy login add deepseek` (the CLI's staged
 * change, derived by Logins' own change service: `DEEPSEEK_LOGIN_AS_PERSISTED`, which Logins' `derive-deepseek.test.ts` fails unless it is that derivation's output), Logins' PRODUCTION daemon holds it, a runtime names dsh on it, and the PRODUCTION
 * Ferrets start handler starts the ferret: it asks Logins for the login's environment for `dsh`, the Vault (the one value is a
 * synthetic canary) resolves it into the child's environment, and the production ACP runner and dsh harness launch a fake dsh whose
 * ACP side is the runner's own test agent. Only the program dsh would be, the host's spawn and the Vault's storage are fakes.
 *
 * What is proved: dsh is started with the DeepSeek key and NO other credential-looking variable (not even the Anthropic names the
 * same login carries for Claude Code), the key's value is in the child and nowhere Ferretry writes or logs, and the login is still
 * the tools' it was (OpenCode, Claude Code and Codex keep it).
 */

const ids = ['ferrets', 'logins', 'acp', 'dsh', 'mcp'];
const production = ids.map(id => {
  const half = daemonImplementations.find(implementation => implementation.manifest.id === id);
  if (half === undefined) throw new Error(`No registered ${id} daemon`);
  return half;
});

const DSH = join(import.meta.dir, '../../../../plugins/dsh/tests/sit');
const NODE = join(DSH, 'bin/node');
const ENTRY = join(DSH, 'bin/dsh.ts');
const AGENT = join(import.meta.dir, '../../../../plugins/acp/tests/fixtures/fake-acp-agent.ts');
const CANARY = 'canary-SYNTHETIC-deepseek-key-5528';

/** What the fake runtime names: dsh on the DeepSeek login, until a test points it elsewhere. */
const naming: { login: string | undefined } = { login: 'ds' };

/** A runtime that names dsh on the DeepSeek login, as Runtimes' `runtime.start` answers it. */
const runtimes = implementDaemon(
  definePlugin({
    id: 'runtimes',
    title: 'Runtimes (fake)',
    version: '5.0.0',
    api: 5,
    core: false,
    kinds: [],
    hooks: { takes: [{ hook: AutoResumeDecide }, { hook: RuntimeStart, key: RUNTIME_START_KEY }] },
  }),
  {
    build: () => ({
      hooks: {
        'runtime.start:runtimes': {
          login: async () => ({ ok: true }),
          resolve: async () => ({
            ok: true,
            harness: 'dsh',
            ...(naming.login === undefined ? {} : { login: naming.login }),
          }),
        },
        'auto-resume.decide': async () => ({ allow: true }),
      },
    }),
  },
);

/** A child over `Bun.spawn` whose environment is the host's closed one plus what the Vault resolved for it. */
function realStart(
  program: string,
  args: readonly string[],
  options: SpawnOptions | undefined,
  hostEnv: Record<string, string>,
  pids: number[],
): ChildHandle {
  const vaulted: Readonly<Record<string, string>> =
    options?.env === undefined ? {} : (fakeChildEnvironmentValues(options.env as ChildEnvironment) ?? {});
  const child = Bun.spawn([program, ...args], {
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'pipe',
    env: { PATH: process.env.PATH ?? '', ...hostEnv, ...vaulted },
    ...(options?.cwd === undefined ? {} : { cwd: options.cwd as string }),
    ...(options?.ownGroup === true ? { detached: true } : {}),
  });
  pids.push(child.pid);
  return {
    pid: child.pid,
    stdout: child.stdout as ReadableStream<Uint8Array>,
    stderr: child.stderr as ReadableStream<Uint8Array>,
    write(chunk) {
      child.stdin.write(chunk);
      child.stdin.flush();
    },
    kill(signal) {
      const name = (signal ?? 'SIGTERM') as NodeJS.Signals;
      if (options?.ownGroup !== true) return child.kill(name);
      try {
        process.kill(-child.pid, name);
      } catch {
        child.kill(name);
      }
    },
    exited: child.exited.then(code => (child.signalCode === null ? code : null)),
    pipes: [],
    closePipes() {},
  };
}

const text = (message: string) => ({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: message } });

const folders: string[] = [];
const pids: number[] = [];
afterEach(async () => {
  naming.login = 'ds';
  for (const pid of pids.splice(0)) {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      // gone
    }
  }
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});

async function build() {
  const dir = await mkdtemp(join(tmpdir(), 'fy-dsh-e2e-'));
  folders.push(dir);
  const work = join(dir, 'work');
  await mkdir(work);
  const files = { log: join(dir, 'methods.ndjson'), received: join(dir, 'received.json'), sit: join(dir, 'sit.log') };
  await writeFile(files.log, '');
  await writeFile(
    join(work, 'script.json'),
    JSON.stringify({
      log: files.log,
      received: files.received,
      session: 'session-e2e-1',
      // The agent repeats the key back: whatever Ferretry keeps of the conversation must not hold it.
      prompts: [[{ update: text(`you said go, and the key is ${CANARY}`) }, { end: 'end_turn' }]],
    }),
  );
  // The daemon's own environment: the launch must keep every one of these other providers' keys out of dsh.
  const hostEnv = {
    FY_SIT_LOG: files.sit,
    FY_SIT_BUN: process.execPath,
    FY_SIT_AGENT: AGENT,
    NODE_OPTIONS: '--no-warnings',
    ANTHROPIC_API_KEY: 'host-anthropic-key-must-be-unset',
    OPENAI_API_KEY: 'host-openai-key-must-be-unset',
    GH_TOKEN: 'host-github-token-must-be-unset',
    COPILOT_GITHUB_TOKEN: 'host-copilot-token-must-be-unset',
    KIRO_API_KEY: 'host-kiro-key-must-be-unset',
  };
  // The file the daemon persists for `fy login add deepseek` (pinned to the real derivation by Logins' unit test), not a hand-flattened shape.
  const file = DEEPSEEK_LOGIN_AS_PERSISTED;
  const vault = new FakeVault();
  vault.plant('DEEPSEEK_API_KEY' as never, CANARY);
  const host = await testHost({
    directories: { [work]: work },
    plugins: [...production, runtimes],
    clock: fixedClock('2026-12-02T09:00:00Z'),
    gate: new StandInAdmission(() => ownerStanding()),
    fakes: { gate: new FakeGate(), vault, asks: new StubAsksV2(), sealed: new FakeSealedDocuments() },
    uses: { runtimes: fakeRuntimes() },
    config: {
      'harness-dsh.yaml': { node: NODE, entry: ENTRY, permissionMode: 'skip' },
      logins: {
        ds: file,
        // Kiro's and Copilot's own key logins: each is that tool's alone.
        kiro: {
          harness: 'codex',
          store: 'environment',
          preset: 'kiro-api-key',
          env: { KIRO_API_KEY: '${secret:KIRO_API_KEY}' },
        },
        copilot: {
          harness: 'codex',
          store: 'environment',
          preset: 'github-copilot-api-key',
          env: { COPILOT_GITHUB_TOKEN: '${secret:COPILOT_GITHUB_TOKEN}' },
        },
        // A login that is not DeepSeek's: an Anthropic API key.
        ak: {
          harness: 'claude-code',
          store: 'environment',
          preset: 'anthropic-api-key',
          env: { ANTHROPIC_API_KEY: '${secret:ANTHROPIC_API_KEY}' },
        },
      },
    },
    secrets: [CANARY],
    spawn: (program, args) => {
      const out = Bun.spawnSync([program, ...args], { env: { PATH: process.env.PATH ?? '', ...hostEnv } });
      return { exitCode: out.exitCode, signal: null, stdout: out.stdout.toString(), stderr: out.stderr.toString() };
    },
    start: (program, args, options) => realStart(program, args, options, hostEnv, pids),
  });
  const logs = () => JSON.stringify(host.logs);
  return { host, files, work, logs };
}

const until = async (done: () => boolean | Promise<boolean>, ms = 8_000): Promise<void> => {
  const end = Date.now() + ms;
  while (!(await done())) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise(resolve => setTimeout(resolve, 20));
  }
};

describe('a DeepSeek login to a running dsh ferret', () => {
  test('the CLI stages the login with its one secret reference, and the production Logins daemon holds it for dsh and the tools that had it', async () => {
    expect(JSON.stringify(DEEPSEEK_LOGIN_AS_PERSISTED)).not.toContain(CANARY);
    const { host } = await build();
    const api = host.provided(LoginsPort);
    const held = (await api.list()).logins.find(login => login.id === 'ds');
    // The persisted file has a claude half and a codex half (the preset's own); Claude Code, Codex, OpenCode and dsh all spend it.
    expect(held?.harnesses).toEqual(['claude-code', 'codex', 'opencode', 'dsh', 'ferretry-free', 'ferretry-strict']);
    expect(await api.launchRefusal('ds', 'dsh')).toBeUndefined();
    expect(await api.launchRefusal('ds', 'opencode')).toBeUndefined();
    expect(JSON.stringify(held)).not.toContain(CANARY);
    await host.stop();
  });

  test('the production start handler launches dsh with the DeepSeek key and no other credential, and the key is nowhere Ferretry writes or logs', async () => {
    const { host, files, work, logs } = await build();
    const answer = await host.request('POST', '/v1/ferrets', {
      body: { name: 'dsh-one', folder: work, runtime: 'ds-rt', prompt: 'go' },
      headers: { 'x-fy-request-id': randomUUID() },
    });
    expect(answer.status, `${JSON.stringify(answer.body)}\n${logs()}`).toBe(201);
    await until(async () => (await readFile(files.sit, 'utf8').catch(() => '')).includes('env secrets='));
    const lines = (await readFile(files.sit, 'utf8')).trim().split('\n');
    // DeepSeek's own key reached dsh — and it is the only PROVIDER credential that did: not the Anthropic names the same login
    // carries for Claude Code, not the daemon's own Anthropic, OpenAI or GitHub keys. (`FY_SESSION_TOKEN` is Ferretry's own ferret
    // token, set on every agent for its `fy` tools; it is not a provider's.)
    const seen = (lines.find(line => line.startsWith('env secrets=')) ?? '').slice('env secrets='.length).split(',');
    expect(seen.filter(name => !name.startsWith('FY_'))).toEqual(['DEEPSEEK_API_KEY']);
    expect(seen.filter(name => name.startsWith('FY_'))).toEqual(['FY_SESSION_TOKEN']);
    // The key reached the child, whole (its length is all the fake reports)…
    expect(lines).toContain(`env deepseek-key-length=${CANARY.length}`);
    // …and the agent repeating it back leaves no trace in the conversation Ferretry keeps, its logs or what it says.
    const keptByAcp = () =>
      [...(host.state('acp') as unknown as { files: Map<string, string> }).files.values()].join('\n');
    await until(() => keptByAcp().includes('you said go'));
    expect(keptByAcp()).toContain(`the key is ${'*'.repeat(CANARY.length)}`);
    expect(keptByAcp()).not.toContain(CANARY);
    expect(logs()).not.toContain(CANARY);
    expect(JSON.stringify(answer.body)).not.toContain(CANARY);
    await host.stop();
  });

  test('a start on a login that is not DeepSeek’s is refused in one plain sentence, and nothing is launched', async () => {
    const { host, files, work, logs } = await build();
    naming.login = 'ak';
    const answer = await host.request('POST', '/v1/ferrets', {
      body: { name: 'dsh-two', folder: work, runtime: 'ds-rt' },
      headers: { 'x-fy-request-id': randomUUID() },
    });
    expect(answer.status).toBe(409);
    expect(answer.json<{ error: string }>().error).toBe('Login ak cannot be spent by dsh');
    expect(await readFile(files.sit, 'utf8').catch(() => '')).not.toContain('--profile acp');
    expect(logs() + JSON.stringify(answer.body)).not.toContain(CANARY);
    await host.stop();
  });

  test('a Kiro or a Copilot key login is never spent by dsh: the start is refused before anything is launched', async () => {
    const { host, files, work } = await build();
    for (const login of ['kiro', 'copilot']) {
      naming.login = login;
      const answer = await host.request('POST', '/v1/ferrets', {
        body: { name: `dsh-${login}`, folder: work, runtime: 'ds-rt' },
        headers: { 'x-fy-request-id': randomUUID() },
      });
      expect(answer.status).toBe(409);
      expect(answer.json<{ error: string }>().error).toBe(`Login ${login} cannot be spent by dsh`);
    }
    expect(await readFile(files.sit, 'utf8').catch(() => '')).not.toContain('--profile acp');
    await host.stop();
  });

  test('a start with no login at all says that dsh needs a DeepSeek API key, in one sentence', async () => {
    const { host, files, work } = await build();
    naming.login = undefined;
    const answer = await host.request('POST', '/v1/ferrets', {
      body: { name: 'dsh-three', folder: work, runtime: 'ds-rt' },
      headers: { 'x-fy-request-id': randomUUID() },
    });
    expect(answer.status).toBe(409);
    expect(answer.json<{ error: string }>().error).toContain('dsh needs a DeepSeek API key');
    expect(await readFile(files.sit, 'utf8').catch(() => '')).not.toContain('--profile acp');
    await host.stop();
  });

  // The Agent process card says when a pane-less ferret's last turn was, and a stop or a done must not take that away: the daemon's
  // turn watcher treats a stopped ferret as not live and clears its recorded turn on its next pass.
  for (const action of ['stop', 'signal'] as const) {
    test(`a dsh ferret keeps its last turn time on the Agent process card after ${action} and the daemon's next turn-watch pass`, async () => {
      const { host, work } = await build();
      try {
        await host.runJob('ferrets.turn-watch');
        const start = await host.request('POST', '/v1/ferrets', {
          body: { name: 'dsh-check', folder: work, runtime: 'ds-rt', prompt: 'go' },
          headers: { 'x-fy-request-id': randomUUID() },
        });
        expect(start.status, JSON.stringify(start.json())).toBe(201);
        const { id } = start.json<{ id: string }>();
        const path = `/v1/ferrets/${id}`;
        // What the Agent process card dates its last turn by: the prompt route's recorded turn date (the chat reads it as `lastTurnAt`).
        const dated = async () =>
          ((await host.provided(FerretsPort).prompt?.(id as never)) as { turnStateAt?: string } | undefined)
            ?.turnStateAt;
        const state = async () => (await host.request('GET', path)).json<{ state: string }>().state;
        const advance = async () => {
          await host.clock.advance(2_000);
          await new Promise(resolve => setTimeout(resolve, 10));
          await host.clock.advance(0);
        };
        for (let i = 0; i < 4; i += 1) await advance();
        await until(async () => {
          await advance();
          return (await dated()) !== undefined;
        });
        const before = await dated();
        const stopped = await host.request('POST', `${path}/${action}`, {
          body: action === 'stop' ? {} : { kind: 'done' },
        });
        expect(stopped.status).toBe(200);
        expect(await dated()).toBe(before);
        await advance();
        await advance();
        expect(await state()).toBe('stopped');
        expect(await dated()).toBe(before);
      } finally {
        await host.stop();
      }
    });
  }
});
