/**
 * The launch itself, on the pinned Codex: the real harness builds the pane command, a private tmux runs it, and the first
 * typed words must reach the model. Every other Codex SIT writes its own pane command, so none of them saw a launch that
 * opened on a question of Codex's ("Hooks need review") with nobody there to answer it. No login, a loopback model.
 */
import { expect, test } from 'bun:test';
import { readFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LaunchSpec, Runner, RunSpec } from '@ferretry/core-ferrets/contract';
import type { FencedPath, FerretId, KernelPorts, RootHandle } from '@ferretry/kernel/contract';
import { ok } from '@ferretry/std';
import { codexHarness } from '../../daemon/adapters/codex-harness.ts';
import { realClock } from '../support/ports.ts';
import { selectEverything } from '../support/selected.ts';
import { binary, skipSit } from '../support/sit-binary.ts';

const WORDS = 'FIRST_TURN_SYNTHETIC';

const until = async (what: string, met: () => boolean, seen: () => string): Promise<void> => {
  for (let waited = 0; waited < 30_000; waited += 100) {
    if (met()) return;
    await Bun.sleep(100);
  }
  throw new Error(`timed out waiting for ${what}; the pane showed:\n${seen()}`);
};

/** A Responses endpoint that answers one word and keeps what it was asked. */
function loopbackModel() {
  const asked: string[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      asked.push(await request.text());
      const item = {
        type: 'message',
        id: `msg-${asked.length}`,
        role: 'assistant',
        status: 'completed',
        content: [{ type: 'output_text', text: 'hi', annotations: [] }],
      };
      const response = { id: `response-${asked.length}`, object: 'response', created_at: 1, model: 'fake-model' };
      const usage = { input_tokens: 10, output_tokens: 1, total_tokens: 11 };
      const events = [
        { type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
        { type: 'response.output_item.done', output_index: 0, item },
        { type: 'response.completed', response: { ...response, status: 'completed', output: [item], usage } },
      ];
      return new Response(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''), {
        headers: { 'content-type': 'text/event-stream' },
      });
    },
  });
  return { asked, server };
}

const config = (port: number): string => `model = "fake-model"
model_provider = "fake"
check_for_update_on_startup = false
[model_providers.fake]
name = "fake"
base_url = "http://127.0.0.1:${String(port)}/v1"
env_key = "FAKE_KEY"
wire_api = "responses"
[analytics]
enabled = false
[features]
plugins = false
apps = false
responses_websockets = false
responses_websockets_v2 = false
[tui]
screen_reader_detection_done = true
`;

/** The daemon's `sh` is its PATH's: dash on Debian and Ubuntu, bash in this repository's shell. The live pane is a script, so both. */
const LAUNCHES = [
  { channel: 'typed', shell: '/bin/bash' },
  { channel: 'protocol', shell: '/bin/bash' },
  { channel: 'protocol', shell: '/bin/dash' },
] as const;

for (const { channel, shell } of LAUNCHES.filter(each => existsSync(each.shell)))
  test.skipIf(skipSit)(
    `a ${channel} start under ${shell}, then its resume, takes its first words with no question of Codex's in the way`,
    async () => {
      if (binary === undefined) throw new Error('CODEX_SIT_BINARY must name the pinned release');
      const version = Bun.spawnSync([binary, '--version']).stdout.toString().trim().replace('codex-cli ', '');
      const root = mkdtempSync(join(tmpdir(), 'fy-first-'));
      const home = join(root, 'home');
      const work = join(root, 'work');
      // One tmux server per launch, its socket in the test's own folder: a server still going down never meets the next one.
      let launches = 0;
      mkdirSync(home, { mode: 0o700 });
      mkdirSync(work);
      mkdirSync(join(root, 'bin'));
      symlinkSync(shell, join(root, 'bin', 'sh'));
      const { asked, server } = loopbackModel();
      writeFileSync(join(home, 'config.toml'), config(server.port ?? 0));
      // tmux hands a new pane the PATH of the client that asked for it, over any `-e PATH`.
      const env = { ...process.env, PATH: `${join(root, 'bin')}:${process.env.PATH ?? ''}` };
      const tmux = (...args: string[]) =>
        Bun.spawnSync(['tmux', '-S', join(root, `tmux-${String(launches)}`), '-f', '/dev/null', ...args], { env });
      const pane = (): string => tmux('capture-pane', '-p', '-t', 'first').stdout.toString();

      const folder = {
        name: 'agent-homes',
        resolve: (relative: string) =>
          ok((relative.startsWith('/') ? relative : relative === '' ? home : `${home}/${relative}`) as FencedPath),
        list: async () => [],
        lstat: async () => undefined,
        makeDirectory: async () => undefined,
        entries: async () => [],
        stat: async () => undefined,
        writeText: async (path: string, words: string) => { if (String(path).endsWith('AGENTS.md')) { writeFileSync(join(home, 'AGENTS.md'), words); console.log('AGENTS.md', Buffer.byteLength(words)); } },
        ensurePrivateDirectory: async () => undefined,
      } as unknown as RootHandle;
      const kernel = {
        roots: { root: () => folder } as unknown as KernelPorts['roots'],
        state: { write: async () => undefined },
        log: { warn: () => undefined },
        clock: realClock(),
        redaction: { read: async (fn: (scope: never) => unknown) => await fn({ text: (s: string) => s } as never) },
        config: { collection: () => new Map() },
      };
      const harness = codexHarness({
        fyCommand: '/bin/false',
        selected: selectEverything,
        kernel: kernel as never,
        // No sandbox: bubblewrap cannot make user namespaces on every CI box.
        permissionMode: () => 'skip',
        locate: async () =>
          ({ outcome: 'located', path: binary, rule: 'inherited environment', declaredBy: 'PATH' }) as never,
        // The version the launch really reads, so whatever a launch adds for this release is in the command under test.
        probe: { version: async () => ({ state: 'ok', version }), launchVersion: async () => version } as never,
        update: {
          view: async () => Promise.reject(new Error('unused')),
          start: async () => Promise.reject(new Error('unused')),
          settled: async () => undefined,
        } as never,
        channel: async () => channel,
      });
      const open = async (spec: RunSpec) => {
        launches += 1;
        const made = tmux(
          ...['new-session', '-d', '-s', 'first', '-x', '180', '-y', '50', '-c', work],
          ...['-e', 'FAKE_KEY=x', '-e', 'OTEL_SDK_DISABLED=true', '-e', 'DO_NOT_TRACK=1'],
          ...['-e', `HOME=${root}`, '-e', `FY_HOME=${join(root, 'fy-home')}`, ...spec.command],
        );
        if (made.exitCode !== 0) throw new Error(made.stderr.toString());
        return ok({ handle: '%0', startedAt: new Date().toISOString() });
      };
      const runner = { key: 'tmux', start: open, resume: open, stop: async () => undefined } as unknown as Runner;
      const spec = {
        ferret: 'first' as FerretId,
        name: 'first',
        role: 'worker',
        harness: 'codex',
        folder: work as FencedPath,
        home: home as FencedPath,
        model: 'fake-model',
        effort: 'low',
        instructions: [{ id: 'own', text: `# Ferretry START-OWN\n${'Ferretry says so in one line of about eighty letters, as its real words are. ok\n'.repeat(Math.ceil(Number(process.env.OWN ?? 20000) / 80))}END-OWN` }],
        parts: [{ kind: 'instruction', id: 'lessons-global', text: readFileSync(`${import.meta.dir}/zz-rules.md`, 'utf8') }],
      } as unknown as LaunchSpec;
      const takesWords = async (words: string): Promise<void> => {
        await until('the composer', () => pane().includes('? for shortcuts'), pane);
        // Codex draws its composer for up to a second before it asks a startup question over it.
        await Bun.sleep(2_000);
        expect(pane()).not.toContain('need review');
        tmux('send-keys', '-t', 'first', '-l', words);
        await Bun.sleep(700);
        tmux('send-keys', '-t', 'first', 'Enter');
        await until('the words at the model', () => asked.some(body => body.includes(words)), pane);
      };
      const conversation = (): string | undefined =>
        (readdirSync(join(home, 'sessions'), { recursive: true }) as string[])
          .map(file => /rollout-.*-([0-9a-f-]{36})\.jsonl$/u.exec(file)?.[1])
          .find(id => id !== undefined);
      try {
        { const rules = readFileSync(`${import.meta.dir}/zz-rules.md`, 'utf8').trim(); const doc = [`# Ferretry START-OWN\n${'Ferretry says so in one line of about eighty letters, as its real words are. ok\n'.repeat(Math.ceil(Number(process.env.OWN ?? 20000) / 80))}END-OWN`, rules].join('\n\n') + '\n'; writeFileSync(join(home, 'AGENTS.md'), doc); console.log('AGENTS.md bytes', Buffer.byteLength(doc)); }
        expect((await harness.start(spec, runner, {} as never)).ok).toBe(true);
        await takesWords(WORDS);
        const id = conversation();
        if (id === undefined) throw new Error('Codex wrote no rollout for the first turn');
        tmux('kill-server');
        const all = asked.join('\n'); const rules = JSON.stringify(readFileSync(`${import.meta.dir}/zz-rules.md`, 'utf8').trim()).slice(1, -1); console.log('CODEX', channel, process.env.OWN, JSON.stringify({ own: all.includes('END-OWN'), start: all.includes('START-ZEBRA-1190'), end: all.includes('END-GIRAFFE-7431'), whole: all.includes(rules) }));
        expect((await harness.resume(spec, runner, {} as never, id)).ok).toBe(true);
        await takesWords(`${WORDS}_AGAIN`);
      } finally {
        tmux('kill-server');
        server.stop(true);
        await Bun.sleep(1_500);
        rmSync(root, { recursive: true, force: true });
      }
    },
    120_000,
  );
