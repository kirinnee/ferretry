import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FERRET_SESSIONS_FOLDER, type LaunchSpec, type Runner, type RunSpec } from '@ferretry/core-ferrets/contract';
import type { FencedPath, FerretId, KernelPorts, RootHandle } from '@ferretry/kernel/contract';
import { ok } from '@ferretry/std';
import { codexHarness } from '../../daemon/adapters/codex-harness.ts';
import { launchText } from './launch-text.ts';
import { realClock } from './ports.ts';
import { selectEverything } from './selected.ts';

export const until = async (what: string, met: () => boolean, seen: () => string): Promise<void> => {
  for (let waited = 0; waited < 30_000; waited += 100) {
    if (met()) return;
    await Bun.sleep(100);
  }
  throw new Error(`timed out waiting for ${what}; the pane showed:\n${seen()}`);
};

/** What the ferret's pane holds as its credential: a stand-in, only ever sent to the socket below. */
const SIT_TOKEN = 'fys_sit-token-not-a-real-credential';

/** Ask the model for this and it first wants a command only a person may allow (never allowed here, so it never runs). */
export const ASKS_PERMISSION = 'PLEASE_ESCALATE_SYNTHETIC';
const escalation = {
  type: 'function_call',
  id: 'fc-1',
  call_id: 'call-1',
  name: 'exec_command',
  arguments: JSON.stringify({ cmd: 'true', sandbox_permissions: 'require_escalated', justification: 'synthetic' }),
};

/** A Responses endpoint that answers one word and keeps what it was asked. */
export function loopbackModel(shellCommand?: string) {
  const asked: string[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const body = await request.text();
      asked.push(body);
      const said = {
        type: 'message',
        id: `msg-${asked.length}`,
        role: 'assistant',
        status: 'completed',
        content: [{ type: 'output_text', text: 'hi', annotations: [] }],
      };
      const item =
        shellCommand !== undefined && !body.includes('call-task')
          ? {
              type: 'function_call',
              id: 'fc-task',
              call_id: 'call-task',
              name: 'exec_command',
              arguments: JSON.stringify({ cmd: shellCommand, max_output_tokens: 1000 }),
            }
          : body.includes(ASKS_PERMISSION)
            ? escalation
            : said;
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

/** The `config.toml` that sends Codex to that endpoint. */
export const loopbackConfig = (port: number): string => `model = "fake-model"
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

export interface LaunchWorldOptions {
  /** The real Codex under test. */
  readonly binary: string;
  readonly channel: 'typed' | 'protocol';
  /** What the pane's `sh` is. */
  readonly shell?: string;
  /** Whether a launch carries Ferretry's own report hooks (absent: nobody said yes). */
  readonly signalHooksTrusted?: () => boolean;
  /** Files written into the ferret's home before the first launch, beside its `config.toml`; told the world's root. */
  readonly homeFiles?: (root: string) => Readonly<Record<string, string>>;
  /** `skip` (absent) never asks. */
  readonly permissionMode?: 'skip' | 'auto';
  readonly modelCommand?: string;
  readonly taskHooks?: { readonly prompt: string; readonly deny?: string };
}

/**
 * One Codex ferret launched as the daemon launches it: the real harness builds the pane command and a private tmux runs it, with a
 * throwaway home, no login and a loopback model. `close` ends all of it.
 */
export function launchWorld({
  binary,
  channel,
  shell = '/bin/sh',
  signalHooksTrusted,
  homeFiles = () => ({}),
  permissionMode = 'skip',
  modelCommand,
  taskHooks,
}: LaunchWorldOptions) {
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
  const { asked, server } = loopbackModel(modelCommand);
  writeFileSync(join(home, 'config.toml'), loopbackConfig(server.port ?? 0));
  // What `prepareHome` leaves: with it the launch names the file, and a window that stopped on that would never reach the model.
  writeFileSync(join(home, 'fy-compact-prompt.md'), 'summarise');
  for (const [name, text] of Object.entries(homeFiles(root))) writeFileSync(join(home, name), text);
  // The daemon's own socket, as the report hooks find it: what each report said, and whether it came with the credential.
  const reports: string[] = [];
  const taskAsks: unknown[] = [];
  mkdirSync(join(root, 'fy-home', 'run'), { recursive: true });
  mkdirSync(join(root, 'fy-home', FERRET_SESSIONS_FOLDER, 'first'), { recursive: true });
  const daemon = Bun.serve({
    unix: join(root, 'fy-home', 'run', 'fyd.sock'),
    async fetch(request) {
      const known = request.headers.get('authorization') === `Bearer ${SIT_TOKEN}`;
      if (known && new URL(request.url).pathname === '/v1/ferrets/hook-ask') {
        const body = (await request.json()) as { event?: string };
        taskAsks.push(body);
        if (body.event === 'prompt' && taskHooks !== undefined)
          return Response.json({
            hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: taskHooks.prompt },
          });
        if (body.event === 'hand-over' && taskHooks?.deny !== undefined)
          return Response.json({
            hookSpecificOutput: {
              hookEventName: 'PreToolUse',
              permissionDecision: 'deny',
              permissionDecisionReason: taskHooks.deny,
            },
          });
        return new Response('{}');
      }
      const { kind } = (await request.json()) as { kind: string };
      reports.push(known && new URL(request.url).pathname === '/v1/ferrets/hook-event' ? kind : `refused: ${kind}`);
      return new Response('{}');
    },
  });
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
    lstat: async (path: string) => (existsSync(path) ? { kind: 'file' } : undefined),
    makeDirectory: async () => undefined,
    entries: async () => [],
    stat: async () => undefined,
    // A protocol start runs the script it writes here, so a write that does nothing would start nothing.
    writeText: async (path: string, text: string, options?: { mode?: number }) =>
      writeFileSync(path, text, { mode: options?.mode ?? 0o600 }),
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
    permissionMode: () => permissionMode,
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
    ...(signalHooksTrusted === undefined ? {} : { signalHooksTrusted }),
  });
  /** The command line of each launch, as everybody on the computer can read it. */
  const commands: (readonly string[])[] = [];
  const open = async (spec: RunSpec) => {
    launches += 1;
    commands.push(spec.command);
    if (!launchText(spec.command).includes('experimental_compact_prompt_file='))
      throw new Error('the launch does not name the compaction prompt file');
    const made = tmux(
      ...['new-session', '-d', '-s', 'first', '-x', '180', '-y', '50', '-c', work],
      ...['-e', 'FAKE_KEY=x', '-e', 'OTEL_SDK_DISABLED=true', '-e', 'DO_NOT_TRACK=1'],
      ...[
        '-e',
        `HOME=${root}`,
        '-e',
        `FY_HOME=${join(root, 'fy-home')}`,
        '-e',
        `FY_SESSION_TOKEN=${SIT_TOKEN}`,
        '-e',
        'FY_SESSION_ID=first',
      ],
      ...spec.command,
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
    instructions: [],
    parts: [],
  } as unknown as LaunchSpec;
  const send = (...keys: string[]) => tmux('send-keys', '-t', 'first', ...keys);
  /** Types one line and sends it. */
  const type = async (words: string): Promise<void> => {
    send('-l', words);
    await Bun.sleep(700);
    send('Enter');
  };
  const conversation = (): string | undefined =>
    (readdirSync(join(home, 'sessions'), { recursive: true }) as string[])
      .map(file => /rollout-.*-([0-9a-f-]{36})\.jsonl$/u.exec(file)?.[1])
      .find(id => id !== undefined);
  return {
    root,
    home,
    work,
    version,
    asked,
    commands,
    reports,
    taskAsks,
    daemonAway: () => daemon.stop(true),
    pane,
    send,
    type,
    start: async () => (await harness.start(spec, runner, {} as never)).ok,
    /** Ends the pane, then resumes its conversation in a new one. */
    resume: async () => {
      const id = conversation();
      if (id === undefined) throw new Error('Codex wrote no rollout for the first turn');
      tmux('kill-server');
      return (await harness.resume(spec, runner, {} as never, id)).ok;
    },
    close: async () => {
      tmux('kill-server');
      server.stop(true);
      daemon.stop(true);
      await Bun.sleep(1_500);
      rmSync(root, { recursive: true, force: true });
    },
  };
}
