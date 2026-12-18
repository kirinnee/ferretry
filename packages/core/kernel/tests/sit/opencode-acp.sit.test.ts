import { afterEach, describe, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { definePort, type ChildHandle, type SpawnOptions } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { fixedClock, testHost } from '@ferretry/kernel/testing';
import { Harnesses, Runners, type Harness, type Runner } from '../../../ferrets/contract/index.ts';
import {
  emptyChildEnvironment,
  FakeFerrets,
  fenced,
  sampleLaunchSpec,
} from '../../../ferrets/contract/testing/index.ts';
import { FakeSealedDocuments, FakeVault } from '../../../vault/contract/testing/index.ts';
import { fakeRuntimes } from '../../../../plugins/runtimes/contract/testing/index.ts';
import { daemonImplementations } from '../../src/generated/plugins.ts';

// The production halves of the ACP runner and of OpenCode, loaded the way the daemon loads them. The only fakes are the program
// OpenCode would be (a shell stand-in that answers `--version` and otherwise speaks the ACP runner's own test agent), the host's
// spawn, and the ports the harness owner provides. No OpenCode, no login, no model.
const dependencies = ['acp', 'opencode'].map(id => {
  const half = daemonImplementations.find(implementation => implementation.manifest.id === id);
  if (half === undefined) throw new Error(`No registered ${id} daemon`);
  return half;
});
const AGENT = join(import.meta.dir, '../../../../plugins/acp/tests/fixtures/fake-acp-agent.ts');

const Probe = definePort<{ harness(): Harness; runner(): Runner }>('opencode-sit-probe');
const owner = implementDaemon(
  definePlugin({
    id: 'ferrets',
    title: 'Harness test owner',
    version: '5.0.0',
    api: 5,
    core: true,
    kinds: [],
    provides: { probe: Probe },
    hooks: { offers: [{ hook: Harnesses }, { hook: Runners }] },
  }),
  {
    build: ctx => ({
      provides: {
        probe: {
          harness: () => ctx.hooks.providers(Harnesses).get('opencode') as Harness,
          runner: () => ctx.hooks.providers(Runners).get('acp') as Runner,
        },
      },
    }),
  },
);

const chunk = (text: string) => ({ update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } });

/** A child over `Bun.spawn`, the way the real host's spawn port hands one back. */
function realStart(program: string, args: readonly string[], options: SpawnOptions | undefined, pids: number[]) {
  const child = Bun.spawn([program, ...args], {
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'pipe',
    ...(options?.cwd === undefined ? {} : { cwd: options.cwd as string }),
    ...(options?.ownGroup === true ? { detached: true } : {}),
  });
  pids.push(child.pid);
  return {
    pid: child.pid,
    stdout: child.stdout as ReadableStream<Uint8Array>,
    stderr: child.stderr as ReadableStream<Uint8Array>,
    write(bytes) {
      child.stdin.write(bytes);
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
  } as ChildHandle;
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

async function build(script: Record<string, unknown>) {
  const dir = await mkdtemp(join(tmpdir(), 'fy-opencode-sit-'));
  folders.push(dir);
  const work = join(dir, 'work');
  await mkdir(work);
  const files = { log: join(dir, 'methods.ndjson'), received: join(dir, 'received.json') };
  await writeFile(files.log, '');
  await writeFile(
    join(work, 'script.json'),
    JSON.stringify({ log: files.log, received: files.received, prompts: [], ...script }),
  );
  // `opencode --version` answers a V2 version; `opencode acp` speaks ACP like the runner's own test agent.
  const program = join(dir, 'opencode');
  await writeFile(
    program,
    `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "opencode v2.4.5"; exit 0; fi\nexec ${process.execPath} ${AGENT}\n`,
  );
  await chmod(program, 0o755);
  const started: string[] = [];
  const host = await testHost({
    plugins: [owner, ...dependencies],
    clock: fixedClock('2026-12-18T09:00:00Z'),
    fakes: { ferrets: new FakeFerrets(), vault: new FakeVault(), sealed: new FakeSealedDocuments() },
    uses: { logins: { launchRefusal: async () => undefined }, runtimes: fakeRuntimes() },
    config: { 'harness-opencode.yaml': { binary: program, permissionMode: 'skip' } },
    spawn: (bin, args) => {
      const out = Bun.spawnSync([bin, ...args]);
      return { exitCode: out.exitCode, signal: null, stdout: out.stdout.toString(), stderr: out.stderr.toString() };
    },
    start: (bin, args, options) => {
      started.push([bin, ...args].join(' '));
      return realStart(bin, args, options, pids);
    },
  });
  const probe = host.provided(Probe);
  const harness = probe.harness();
  const spec = {
    ...sampleLaunchSpec('opencode'),
    home: await harness.homeFor(sampleLaunchSpec().ferret),
    folder: fenced(work),
    login: 'key',
    model: 'deepseek/deepseek-flash',
  };
  return { host, harness, runner: probe.runner(), spec, program, started, files };
}

const until = async (done: () => boolean | Promise<boolean>, ms = 8_000): Promise<void> => {
  const end = Date.now() + ms;
  while (!(await done())) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
};

describe('an OpenCode ferret on the ACP route, through the real ACP runner and the real OpenCode harness', () => {
  test('a streamed reply reaches replyDraft as a growing draft, then lands in the transcript', async () => {
    const { host, harness, runner, spec, program, started } = await build({
      session: 'ses_sitfixture0001',
      prompts: [
        [chunk('Hel'), { wait: 60 }, chunk('lo, '), { wait: 60 }, chunk('world'), { wait: 120 }, { end: 'end_turn' }],
      ],
    });
    const launched = await harness.start(spec, runner, emptyChildEnvironment());
    if (!launched.ok) throw new Error(`start refused: ${launched.error}\n${JSON.stringify(host.logs)}`);
    expect(launched.value.harnessConversation).toBe('ses_sitfixture0001');
    // The runner accepted the harness's launch shape and started the program as `opencode acp`, nothing after it.
    const child = started.find(line => line.includes(program));
    expect(child?.endsWith(`${program} acp`)).toBe(true);
    expect(child).not.toContain('--standalone');
    const seen: string[] = [];
    let sampling = true;
    const sampler = (async () => {
      while (sampling) {
        const draft = await harness.replyDraft?.(spec.ferret, new AbortController().signal);
        if (draft !== undefined && seen.at(-1) !== draft.text) seen.push(draft.text);
        await new Promise(resolve => setTimeout(resolve, 5));
      }
    })();
    await runner.deliver(launched.value.running.handle, { text: 'say hello' });
    await until(() => seen.at(-1) === 'Hello, world');
    sampling = false;
    await sampler;
    expect(seen.length).toBeGreaterThanOrEqual(2);
    expect(seen.every((text, index) => index === 0 || text.startsWith(seen[index - 1] as string))).toBe(true);
    await until(async () => (await harness.transcript.read(spec.ferret)).some(entry => entry.role === 'assistant'));
    const entries = await harness.transcript.read(spec.ferret);
    expect(entries.map(entry => `${entry.role}: ${entry.text ?? ''}`)).toEqual([
      'user: say hello',
      'assistant: Hello, world',
    ]);
    await harness.stop(spec.ferret, launched.value.running.handle, runner, 'now');
    await host.stop();
  }, 30_000);

  test('a resume reopens the recorded session through session/resume, on the same shape', async () => {
    const { host, harness, runner, spec, files } = await build({ session: 'ses_sitfixture0002' });
    const first = await harness.start(spec, runner, emptyChildEnvironment());
    if (!first.ok) throw new Error('start refused');
    await harness.stop(spec.ferret, first.value.running.handle, runner, 'now');
    const again = await harness.resume(spec, runner, emptyChildEnvironment(), 'ses_sitfixture0002');
    if (!again.ok) throw new Error('resume refused');
    expect(again.value.harnessConversation).toBe('ses_sitfixture0002');
    const log = await Bun.file(files.log).text();
    expect(log).toContain('session/resume');
    await harness.stop(spec.ferret, again.value.running.handle, runner, 'now');
    await host.stop();
  }, 30_000);
});
