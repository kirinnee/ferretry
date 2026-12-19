import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { definePort, type ChildHandle, type SpawnOptions } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { fixedClock, testHost } from '@ferretry/kernel/testing';
import {
  Harnesses,
  LaunchParts,
  Runners,
  StartDecide,
  type Harness,
  type HarnessFacts,
  type HarnessKey,
  type LaunchPart,
  type LaunchSpec,
  type Runner,
} from '../../../ferrets/contract/index.ts';
import {
  emptyChildEnvironment,
  FakeFerrets,
  fenced,
  sampleLaunchSpec,
} from '../../../ferrets/contract/testing/index.ts';
import { StubAsksV2 } from '../../../asks/contract/testing/v2.ts';
import { FakeSealedDocuments, FakeVault } from '../../../vault/contract/testing/index.ts';
import { PermissionRequestSchema } from '../../../../plugins/claude-code/contract/index.ts';
import type { RuntimeId } from '../../../../plugins/runtimes/contract/index.ts';
import { fakeRuntimes } from '../../../../plugins/runtimes/contract/testing/index.ts';
import { daemonImplementations } from '../../src/generated/plugins.ts';

// The production halves of the ACP runner, of dsh and of MCP (whose launch-parts source composes the servers a profile carries),
// loaded the way the daemon loads them. The only fakes are the program dsh would be (a synthetic `node` shim and a synthetic dsh
// entry that speaks the ACP runner's own test agent), the host's spawn, and the ports MCP needs from Ferrets, the Vault and Runtimes.
const dependencies = ['acp', 'dsh', 'mcp'].map(id => {
  const half = daemonImplementations.find(implementation => implementation.manifest.id === id);
  if (half === undefined) throw new Error(`No registered ${id} daemon`);
  return half;
});

const DSH = join(import.meta.dir, '../../../../plugins/dsh/tests/sit');
const NODE = join(DSH, 'bin/node');
const ENTRY = join(DSH, 'bin/dsh.ts');
const AGENT = join(import.meta.dir, '../../../../plugins/acp/tests/fixtures/fake-acp-agent.ts');
const CANARY = 'canary-SYNTHETIC-mcp-value-7141';

const Probe = definePort<{
  harness(): Harness;
  runner(): Runner;
  /** What every `launch.parts` source contributes to this launch, as Ferrets collects it. */
  parts(spec: Omit<LaunchSpec, 'parts'>): Promise<readonly LaunchPart[]>;
}>('dsh-sit-probe');
const owner = implementDaemon(
  definePlugin({
    id: 'ferrets',
    title: 'Harness test owner',
    version: '5.0.0',
    api: 5,
    core: true,
    kinds: [],
    provides: { probe: Probe },
    hooks: { offers: [{ hook: Harnesses }, { hook: StartDecide }, { hook: Runners }, { hook: LaunchParts }] },
  }),
  {
    build: ctx => ({
      provides: {
        probe: {
          harness: () => ctx.hooks.providers(Harnesses).get('dsh') as Harness,
          runner: () => ctx.hooks.providers(Runners).get('acp') as Runner,
          parts: async spec =>
            (await Promise.all(ctx.hooks.contributions(LaunchParts).map(source => source.item.parts(spec)))).flat(),
        },
      },
    }),
  },
);

const text = (message: string) => ({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: message } });
const ASK = {
  permission: {
    toolCall: { toolCallId: 'tc-1', title: 'Run ls', kind: 'execute', rawInput: { command: 'ls' } },
    options: [
      { optionId: 'ya', name: 'Always allow', kind: 'allow_always' },
      { optionId: 'yo', name: 'Allow once', kind: 'allow_once' },
      { optionId: 'no', name: 'Reject once', kind: 'reject_once' },
    ],
  },
};

/** A child over `Bun.spawn`, the way the real host's spawn port hands one back; the daemon's environment is `hostEnv`. */
function realStart(
  program: string,
  args: readonly string[],
  options: SpawnOptions | undefined,
  hostEnv: Record<string, string>,
  pids: number[],
): ChildHandle {
  const child = Bun.spawn([program, ...args], {
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'pipe',
    env: { ...process.env, ...hostEnv },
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

const folders: string[] = [];
const pids: number[] = [];
afterEach(async () => {
  for (const pid of pids.splice(0)) {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      // gone
    }
  }
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});

async function build(permissionMode: 'auto' | 'skip', script: Record<string, unknown>) {
  const dir = await mkdtemp(join(tmpdir(), 'fy-dsh-sit-'));
  folders.push(dir);
  const work = join(dir, 'work');
  await mkdir(work);
  const files = { log: join(dir, 'methods.ndjson'), received: join(dir, 'received.json'), sit: join(dir, 'sit.log') };
  await writeFile(files.log, '');
  await writeFile(
    join(work, 'script.json'),
    JSON.stringify({ log: files.log, received: files.received, prompts: [], ...script }),
  );
  // The host's own environment, as the daemon has it: the launch must keep these two out of the agent.
  const hostEnv = {
    FY_SIT_LOG: files.sit,
    FY_SIT_BUN: process.execPath,
    FY_SIT_AGENT: AGENT,
    NODE_OPTIONS: '--no-warnings',
    ANTHROPIC_API_KEY: 'host-anthropic-key-must-be-unset',
  };
  // Ferrets' answer to "what does this harness say about itself": dsh's own facts, read once the host is built.
  const known: { facts?: HarnessFacts } = {};
  class Ferrets extends FakeFerrets {
    override harnessFacts(key: HarnessKey): HarnessFacts | undefined {
      return key === 'dsh' ? known.facts : super.harnessFacts(key);
    }
  }
  const runtimes = fakeRuntimes();
  runtimes.setProfiles([], [{ runtime: 'rt' as RuntimeId, profile: 'work', mcp: ['tools', 'vaulted'], skills: [] }]);
  const host = await testHost({
    plugins: [owner, ...dependencies],
    clock: fixedClock('2026-12-02T09:00:00Z'),
    fakes: {
      ferrets: new Ferrets(),
      vault: new FakeVault(),
      sealed: new FakeSealedDocuments(),
      asks: new StubAsksV2(),
    },
    uses: { logins: { launchRefusal: async () => undefined }, runtimes },
    config: {
      'harness-dsh.yaml': { node: NODE, entry: ENTRY, permissionMode },
      // The profile's servers, as `config/mcp/<name>.yaml` holds them.
      mcp: {
        tools: { command: '/bin/true', args: ['--serve'], env: { MODE: 'fast' } },
        vaulted: { command: '/bin/true', env: { TOKEN: '${secret:WORK_TOKEN}' } },
      },
    },
    spawn: (program, args) => {
      const out = Bun.spawnSync([program, ...args], { env: { ...process.env, ...hostEnv } });
      return { exitCode: out.exitCode, signal: null, stdout: out.stdout.toString(), stderr: out.stderr.toString() };
    },
    start: (program, args, options) => realStart(program, args, options, hostEnv, pids),
  });
  const probe = host.provided(Probe);
  const harness = probe.harness();
  known.facts = harness.facts;
  const spec = {
    ...sampleLaunchSpec('dsh'),
    runtime: 'rt' as RuntimeId,
    home: await harness.homeFor(sampleLaunchSpec().ferret),
    folder: fenced(work),
    login: 'deepseek',
  };
  const methods = async () =>
    (await readFile(files.log, 'utf8'))
      .split('\n')
      .filter(line => line.startsWith('{"method"'))
      .map(line => (JSON.parse(line) as { method: string }).method);
  const logs = () => JSON.stringify(host.logs);
  return { host, harness, runner: probe.runner(), parts: probe.parts, spec, files, methods, logs };
}

const until = async (done: () => boolean | Promise<boolean>, ms = 5_000): Promise<void> => {
  const end = Date.now() + ms;
  while (!(await done())) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
};

describe('a ferret on a fake dsh, through the real ACP runner and the real dsh harness', () => {
  test('start -> send -> permission -> answer -> stop, with a private home and nothing leaked', async () => {
    const { host, harness, runner, spec, files, methods, logs } = await build('auto', {
      session: 'session-sit-1',
      prompts: [[{ update: text('listing') }, ASK, { update: text('done') }, { end: 'end_turn' }]],
    });
    expect(await harness.discover()).toMatchObject({ found: true, binary: NODE });
    const started = await harness.start(spec, runner, emptyChildEnvironment());
    if (!started.ok) throw new Error(`start refused: ${started.error}\n${logs()}`);
    const { running, harnessConversation } = started.value;
    expect(harnessConversation).toBe('session-sit-1');
    expect(await harness.inject?.(spec.ferret, 'go')).toBe('handed');
    await until(async () => (await runner.look?.(running.handle))?.permission === true);
    const request = PermissionRequestSchema.parse((await runner.look?.(running.handle))?.request);
    expect(request).toMatchObject({ tool: 'Run ls', harness: 'dsh' });
    expect(request.options.map(option => option.kind)).toEqual(['allow', 'deny']);
    expect(await runner.answerRequest?.(running.handle, request.id, { kind: 'choice', number: 1 })).toBe('answered');
    await until(async () => (await harness.usage.turns(spec.ferret)).length === 1);
    expect((await harness.transcript.read(spec.ferret)).map(entry => `${entry.role}: ${entry.text ?? ''}`)).toEqual([
      'user: go',
      'assistant: listing',
      'system: Asked to allow: Run ls',
      'system: Chose “Allow once” for: Run ls',
      'assistant: done',
    ]);
    expect((await harness.usage.turns(spec.ferret)).map(turn => [turn.inputTokens, turn.outputTokens])).toEqual([
      [11, 7],
    ]);
    await harness.stop(spec.ferret, running.handle, runner, 'polite');
    expect(await runner.alive(running.handle)).toBe(false);
    expect(await methods()).toEqual(
      expect.arrayContaining(['initialize', 'session/new', 'session/prompt', 'session/close']),
    );
    // The agent was started only as dsh's ACP mode, with the closed environment (the entry refuses anything else).
    const log = (await readFile(files.sit, 'utf8')).trim().split('\n');
    expect(log.find(line => line.startsWith('env '))).toBe(
      'env DSH_HOME,DSH_TELEMETRY_MODE,DSH_TELEMETRY_OTLP_URL,HOME',
    );
    for (const line of log.filter(entry => !entry.startsWith('env ')))
      expect([`${ENTRY} --version`, `${ENTRY} --profile acp`]).toContain(line);
    expect(log).toContain(`${ENTRY} --profile acp`);
    expect(log.join(' ')).not.toMatch(/\b(?:web|headless|sdk|--host|--port)\b/u);
    await host.stop();
  });

  test('skip mode takes the one-time allow with no person, never the always option', async () => {
    const { host, harness, runner, spec, files } = await build('skip', { prompts: [[ASK, { update: text('done') }]] });
    const started = await harness.start(spec, runner, emptyChildEnvironment());
    if (!started.ok) throw new Error('start refused');
    expect(await harness.inject?.(spec.ferret, 'go')).toBe('handed');
    await until(async () => (await harness.transcript.read(spec.ferret)).some(entry => entry.text === 'done'));
    const log = await readFile(files.log, 'utf8');
    expect(log).toContain('"optionId":"yo"');
    expect(log).not.toContain('"optionId":"ya"');
    expect((await harness.transcript.read(spec.ferret)).some(entry => entry.text?.startsWith('Allowed once'))).toBe(
      true,
    );
    await harness.stop(spec.ferret, started.value.running.handle, runner, 'now');
    await host.stop();
  });

  test('resume reopens the same session through session/resume', async () => {
    const { host, harness, runner, spec, methods } = await build('skip', { session: 'session-sit-2' });
    const first = await harness.start(spec, runner, emptyChildEnvironment());
    if (!first.ok) throw new Error('start refused');
    await harness.stop(spec.ferret, first.value.running.handle, runner, 'now');
    const again = await harness.resume(spec, runner, emptyChildEnvironment(), 'session-sit-2');
    if (!again.ok) throw new Error('resume refused');
    expect(again.value.harnessConversation).toBe('session-sit-2');
    expect(await methods()).toContain('session/resume');
    await harness.stop(spec.ferret, again.value.running.handle, runner, 'now');
    await host.stop();
  });

  test('R5: a value handed to an MCP server reaches the agent and nothing Ferretry writes, on dsh’s paths too', async () => {
    const echo = {
      sessionUpdate: 'tool_call',
      toolCallId: 'tc-9',
      title: `ran ${CANARY}`,
      kind: 'execute',
      rawInput: { token: CANARY },
    };
    const { host, harness, runner, spec, files, logs } = await build('skip', {
      prompts: [[{ update: echo }, { update: text(`said ${CANARY}`) }]],
    });
    const started = await harness.start(
      {
        ...spec,
        parts: [{ kind: 'mcp', name: 'tools', config: { command: '/bin/true', args: [], env: { TOKEN: CANARY } } }],
      },
      runner,
      emptyChildEnvironment(),
    );
    if (!started.ok) throw new Error(`start refused\n${logs()}`);
    // The agent got it (that is what the server needs)…
    expect(await readFile(files.received, 'utf8')).toContain(CANARY);
    expect(await harness.inject?.(spec.ferret, 'go')).toBe('handed');
    await until(async () => (await harness.transcript.read(spec.ferret)).some(entry => entry.role === 'assistant'));
    // …and neither the transcript Conversation reads, nor the log, nor the home Ferretry wrote has it.
    expect(JSON.stringify(await harness.transcript.read(spec.ferret))).not.toContain(CANARY);
    expect(logs()).not.toContain(CANARY);
    for (const file of ['AGENTS.md', 'cordis.patch.yml'])
      expect(host.rootText('agent-homes', `f1/${file}`) ?? '').not.toContain(CANARY);
    await harness.stop(spec.ferret, started.value.running.handle, runner, 'now');
    await host.stop();
  });

  test('review finding 2: the profile’s plain stdio server, composed by the PRODUCTION launch-parts source, reaches session/new; one that names a stored secret is refused in a sentence', async () => {
    const { host, harness, runner, parts, spec, files, logs } = await build('skip', {});
    const { parts: _none, ...bare } = spec;
    const composed = await parts(bare);
    expect(composed.filter(part => part.kind === 'mcp').map(part => part.kind === 'mcp' && part.name)).toEqual([
      'tools',
      'vaulted',
    ]);
    // The stored-secret server is the harness's own refusal, never a silent omission…
    await expect(harness.start({ ...spec, parts: composed }, runner, emptyChildEnvironment())).rejects.toThrow(
      'dsh cannot be given an MCP server that needs a stored secret yet',
    );
    // …and without it, the plain one reaches the agent exactly as the profile holds it.
    const plain = composed.filter(part => part.kind !== 'mcp' || part.name === 'tools');
    const started = await harness.start({ ...spec, parts: plain }, runner, emptyChildEnvironment());
    if (!started.ok) throw new Error(`start refused\n${logs()}`);
    expect(JSON.parse(await readFile(files.received, 'utf8')).mcpServers).toEqual([
      { name: 'tools', command: '/bin/true', args: ['--serve'], env: [{ name: 'MODE', value: 'fast' }] },
    ]);
    await harness.stop(spec.ferret, started.value.running.handle, runner, 'now');
    await host.stop();
  });

  test('R5: an agent that fails and echoes the servers it was given leaks nothing into logs or errors', async () => {
    const { host, harness, runner, spec, logs } = await build('skip', { newError: true });
    const failed = await harness.start(
      { ...spec, parts: [{ kind: 'mcp', name: 'tools', config: { command: '/bin/true', env: { TOKEN: CANARY } } }] },
      runner,
      emptyChildEnvironment(),
    );
    expect(failed.ok).toBe(false);
    expect(logs()).not.toContain(CANARY);
    expect(JSON.stringify(failed)).not.toContain(CANARY);
    await host.stop();
  });

  test('the runner refuses a web mode outright, whoever composes the command', async () => {
    const { host, runner, spec } = await build('skip', {});
    const refused = await runner.start({
      ferret: spec.ferret,
      command: ['env', NODE, ENTRY, 'web', '--host', '0.0.0.0'],
      cwd: spec.folder,
      env: emptyChildEnvironment(),
      harness: 'dsh',
      acp: { mcpServers: [], resume: 'session/resume', permissions: 'ask' },
    });
    expect(refused).toEqual({ ok: false, error: 'failed' });
    await host.stop();
  });
});
