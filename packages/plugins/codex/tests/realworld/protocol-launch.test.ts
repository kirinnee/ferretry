/**
 * Opt-in SIT of the PROTOCOL launch (`docs/reply-streaming.md`, "The Codex route"): the real harness builds the real pane
 * command, a real pinned `codex` runs it in a PRIVATE tmux server, and the daemon's link joins the ferret's own app-server.
 * Nothing but a loopback model stub is involved: the home is a temp folder, the model is a fake Responses endpoint on
 * 127.0.0.1, no login exists, every word is synthetic, and the binary's telemetry and update check are off.
 *
 *   CODEX_SIT_BINARY=/path/to/codex-0.174.0 bun test tests/realworld/protocol-launch.test.ts
 *
 * Use the PINNED release (`daemon/lib/release.ts`), never the codex on PATH. It needs `tmux`. It measures, and writes down
 * (the test's console output), what the plan left open: M10 (`codex queue` still lands for a `--remote` TUI), M11 (Escape in
 * that TUI interrupts the shared turn), M12 (what the TUI does when its app-server dies and comes back) and M13 (the TUI's
 * `--add-dir`, `--sandbox`, `--ask-for-approval` and `-c` reach the thread).
 */
import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LaunchSpec, Runner, RunSpec } from '@ferretry/core-ferrets/contract';
import type {
  ChildHandle,
  FencedPath,
  FerretId,
  KernelPorts,
  RootHandle,
  SpawnOptions,
} from '@ferretry/kernel/contract';
import { ok } from '@ferretry/std';
import { codexHarness } from '../../daemon/adapters/codex-harness.ts';
import { CodexAppServerLink } from '../../daemon/adapters/app-server-link.ts';
import type { CodexEvent } from '../../daemon/lib/app-server/events.ts';
import { realClock } from '../support/ports.ts';
import { selectEverything } from '../support/selected.ts';
import { CODEX_SETTINGS } from '../../contract/index.ts';

const binary = process.env.CODEX_SIT_BINARY;
const tmux = Bun.spawnSync(['tmux', '-V']).exitCode === 0;
const PORT = 7494;
const WORDS = 'The quick brown fox jumps over the lazy dog'.split(' ');

type Json = Record<string, unknown>;

const USAGE = {
  input_tokens: 20,
  input_tokens_details: { cached_tokens: 0 },
  output_tokens: 5,
  output_tokens_details: { reasoning_tokens: 0 },
  total_tokens: 25,
};

/** The Responses stream for a reply of `count` words, one delta per word, `gapMs` apart. */
function reply(id: string, count: number, gapMs: number): Response {
  const words = Array.from({ length: count }, (_, at) => `${WORDS[at % WORDS.length]}${String(at)}`);
  const message = {
    type: 'message',
    id,
    role: 'assistant',
    status: 'completed',
    content: [{ type: 'output_text', text: words.join(' '), annotations: [] }],
  };
  const response = {
    id: `resp_${id}`,
    object: 'response',
    created_at: 1,
    model: 'fake-model',
    status: 'completed',
    output: [message],
    usage: USAGE,
  };
  const events: Json[] = [
    { type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
    { type: 'response.output_item.added', output_index: 0, item: { ...message, content: [] } },
    ...words.map((word, at) => ({
      type: 'response.output_text.delta',
      item_id: id,
      output_index: 0,
      content_index: 0,
      delta: (at === 0 ? '' : ' ') + word,
    })),
    { type: 'response.output_item.done', output_index: 0, item: message },
    { type: 'response.completed', response },
  ];
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream({
      async start(controller) {
        for (const event of events) {
          controller.enqueue(encoder.encode(`event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`));
          if (event.type === 'response.output_text.delta') await Bun.sleep(gapMs);
        }
        controller.close();
      },
    }),
    { headers: { 'content-type': 'text/event-stream' } },
  );
}

const sh = (args: readonly string[], options: { env?: Record<string, string>; cwd?: string } = {}) =>
  Bun.spawnSync([...args], {
    env: { PATH: process.env.PATH ?? '', ...options.env },
    cwd: options.cwd,
    stdout: 'pipe',
    stderr: 'pipe',
  });

/** Every file under a folder whose name starts with `prefix`, however deep. */
function named(folder: string, prefix: string): string[] {
  const found: string[] = [];
  const walk = (at: string): void => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      if (entry.name.startsWith(prefix)) found.push(join(at, entry.name));
      if (entry.isDirectory()) walk(join(at, entry.name));
    }
  };
  walk(folder);
  return found;
}

const until = async (what: string, condition: () => boolean | Promise<boolean>, ms = 30_000): Promise<void> => {
  for (let waited = 0; waited < ms; waited += 100) {
    if (await condition()) return;
    await Bun.sleep(100);
  }
  throw new Error(`timed out waiting for ${what}`);
};

/** A spawn port that starts a real child with the environment the caller names (the link's proxy needs `CODEX_HOME`). */
function envSpawn(env: Record<string, string>, said: string[] = []) {
  const children: ReturnType<typeof Bun.spawn>[] = [];
  const start = (program: string, args: readonly string[], options?: SpawnOptions): ChildHandle => {
    const child = Bun.spawn([program, ...args], {
      ...(typeof options?.cwd === 'string' ? { cwd: options.cwd } : {}),
      env: { PATH: process.env.PATH ?? '', ...env },
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
    });
    children.push(child);
    const [mine, theirs] = (child.stderr as ReadableStream<Uint8Array>).tee();
    void Promise.all([new Response(mine).text(), child.exited]).then(([text, code]) =>
      said.push(`exit ${String(code)} at ${String(Date.now() % 100000)}: ${text.slice(-300)}`),
    );
    return {
      pid: child.pid,
      stdout: child.stdout as ReadableStream<Uint8Array>,
      stderr: theirs,
      write: chunk => {
        child.stdin.write(chunk);
        child.stdin.flush();
      },
      kill: signal => child.kill(signal as never),
      exited: child.exited.then(code => code),
      pipes: [],
      closePipes: () => undefined,
    };
  };
  return { port: { start } as never, children };
}

test.skipIf(binary === undefined || !tmux)(
  'a protocol ferret: the app-server in the pane, the TUI joined, the link streaming, nothing left behind',
  async () => {
    if (binary === undefined) throw new Error('CODEX_SIT_BINARY names the pinned codex');
    const root = await mkdtemp(join(tmpdir(), 'fy-sit-'));
    const home = join(root, 'home');
    const work = join(root, 'work');
    const socket = `fysit${String(process.pid)}`;
    mkdirSync(home, { recursive: true });
    mkdirSync(work, { recursive: true });
    const writeConfig = (at: string): void =>
      writeFileSync(
        join(at, 'config.toml'),
        `model = "fake-model"
model_provider = "fake"
check_for_update_on_startup = false
[model_providers.fake]
name = "fake"
base_url = "http://127.0.0.1:${String(PORT)}/v1"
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
`,
      );
    writeConfig(home);
    const observed: Record<string, unknown> = { linkLog: [] };
    const prompts: string[] = [];
    let served = 0;
    const model = Bun.serve({
      hostname: '127.0.0.1',
      port: PORT,
      async fetch(request) {
        const body = (await request.json().catch(() => ({}))) as { input?: unknown[] };
        const last = JSON.stringify(body.input?.at(-1) ?? '');
        served += 1;
        prompts.push(last.slice(0, 120));
        if (last.includes('SLOW')) return reply(`msg_${String(served)}`, 400, 100);
        if (last.includes('LONG')) return reply(`msg_${String(served)}`, 160, 20);
        return reply(`msg_${String(served)}`, 9, 20);
      },
    });

    // The real harness builds the command; a runner puts it in a private tmux server.
    const written = new Map<string, string>();
    const harnessFor = (home: string) => {
      const handle = {
        name: 'agent-homes',
        resolve: (relative: string) =>
          ok((relative.startsWith('/') ? relative : relative === '' ? home : `${home}/${relative}`) as FencedPath),
        list: async () => [],
        lstat: async () => undefined,
        makeDirectory: async () => undefined,
        entries: async () => [],
        stat: async () => undefined,
        writeText: async (path: FencedPath, text: string, options?: { mode?: number }) => {
          written.set(path, text);
          // The pane starts the script from its file.
          writeFileSync(path, text, { mode: options?.mode ?? 0o600 });
        },
        ensurePrivateDirectory: async () => undefined,
      } as unknown as RootHandle;
      const kernel = {
        roots: { root: () => handle } as unknown as KernelPorts['roots'],
        state: { write: async () => undefined } as never,
        log: { warn: () => undefined } as never,
        clock: realClock(),
        redaction: {
          read: async (fn: (scope: never) => unknown) => await fn({ text: (s: string) => s } as never),
        } as never,
        config: {
          collection: (definition: unknown) =>
            definition === CODEX_SETTINGS
              ? new Map([
                  [
                    'workspace',
                    {
                      settings: {},
                      flags: [
                        '--add-dir',
                        join(root, 'shared'),
                        '-c',
                        `sandbox_workspace_write.writable_roots=[${JSON.stringify(join(root, 'configured-root'))}]`,
                      ],
                    },
                  ],
                ])
              : new Map(),
        } as never,
      };
      const harness = codexHarness({
        fyCommand: '/bin/false',
        selected: selectEverything,
        kernel: kernel as never,
        // `skip` (no sandbox): bubblewrap cannot make user namespaces on every CI box, and the server refuses to start without them.
        permissionMode: () => 'skip',
        locate: async () =>
          ({ outcome: 'located', path: binary, rule: 'inherited environment', declaredBy: 'PATH' }) as never,
        probe: {
          version: async () => ({ state: 'ok', version: '0.174.0' }),
          startup: async () => ({ ok: true }),
        } as never,
        update: {
          view: async () => Promise.reject(new Error('unused')),
          start: async () => Promise.reject(new Error('unused')),
          settled: async () => undefined,
        } as never,
        channel: async () => 'protocol',
      });
      return harness;
    };
    const harness = harnessFor(home);
    let command: readonly string[] = [];
    const launchPane = async (spec: RunSpec) => {
      command = spec.command;
      if (process.env.CODEX_SIT_OUT !== undefined)
        writeFileSync(`${process.env.CODEX_SIT_OUT}.command.json`, JSON.stringify(spec.command));
      const made = sh([
        'tmux',
        '-L',
        socket,
        '-f',
        '/dev/null',
        'new-session',
        '-d',
        '-s',
        spec.ferret,
        '-x',
        '180',
        '-y',
        '50',
        '-c',
        work,
        '-e',
        'FAKE_KEY=x',
        '-e',
        'OTEL_SDK_DISABLED=true',
        '-e',
        'DO_NOT_TRACK=1',
        '-e',
        `HOME=${root}`,
        '-e',
        `FY_HOME=${join(root, 'fy-home')}`,
        ...spec.command,
      ]);
      if (made.exitCode !== 0) throw new Error(made.stderr.toString());
      return ok({ handle: '%0', startedAt: new Date().toISOString() });
    };
    const runner = {
      key: 'tmux',
      start: launchPane,
      resume: launchPane,
      stop: async () => undefined,
    } as unknown as Runner;
    const pane = (): string => sh(['tmux', '-L', socket, 'capture-pane', '-p', '-t', 'f1']).stdout.toString();
    // Enter a moment AFTER the text: Codex reads text and Enter that arrive together as a paste, and a pasted Enter is a newline.
    const type = async (text: string, target = 'f1'): Promise<void> => {
      sh(['tmux', '-L', socket, 'send-keys', '-t', target, '-l', text]);
      await Bun.sleep(700);
      sh(['tmux', '-L', socket, 'send-keys', '-t', target, 'Enter']);
    };
    const key = (name: string): void => void sh(['tmux', '-L', socket, 'send-keys', '-t', 'f1', name]);
    const specFor = (name: string, at: string): LaunchSpec =>
      ({
        ferret: name as FerretId,
        name,
        role: 'worker',
        harness: 'codex',
        folder: work as FencedPath,
        home: at as FencedPath,
        model: 'fake-model',
        effort: 'low',
        instructions: [],
        parts: [],
      }) as unknown as LaunchSpec;
    const spec = specFor('f1', home);

    const seen: CodexEvent[] = [];
    let link: CodexAppServerLink | undefined;
    let server: ReturnType<typeof Bun.spawn> | undefined;
    try {
      // ── a protocol ferret starts ────────────────────────────────────────────────────────────────────────────────
      const started = await harness.start(spec, runner, {} as never);
      expect(started.ok).toBe(true);
      observed.command = command.map(word => (word.length > 400 ? `${word.slice(0, 400)}…` : word));
      const sock = join(home, 'fy', 'app.sock');
      await until('the app-server socket', () => existsSync(sock));
      const duplicate = sh(command, { cwd: work, env: { HOME: root, FY_HOME: join(root, 'fy-home'), FAKE_KEY: 'x' } });
      expect(duplicate.exitCode).toBe(1);
      expect(duplicate.stderr.toString()).toContain('socket is still live');
      observed.liveSocketPreserved = existsSync(sock);
      expect(observed.liveSocketPreserved).toBe(true);
      await until('the TUI to draw', () => pane().trim() !== '', 60_000);
      await Bun.sleep(4000);
      observed.paneAtStart = pane();
      // A dialog Codex may open first (trust, a model notice): Enter takes its default.
      await type('LONG first prompt');
      const rollout = (): string | undefined => named(join(home, 'sessions'), 'rollout-')[0];
      await until('the rollout', () => existsSync(join(home, 'sessions')) && rollout() !== undefined, 60_000);
      const file = rollout() as string;
      const thread = /rollout-.*-([0-9a-f-]{36})\.jsonl$/u.exec(file)?.[1] as string;
      observed.thread = thread;

      // ── the link joins, and a second prompt through `codex queue` streams to it (M10) ────────────────────────────
      const proxySaid: string[] = [];
      observed.proxySaid = proxySaid;
      const spawned = envSpawn({ CODEX_HOME: home }, proxySaid);
      link = new CodexAppServerLink({
        spawn: spawned.port,
        clock: realClock(),
        binary,
        socketPath: sock,
        threadId: thread,
        clientName: 'ferretry-sit',
        clientVersion: '0',
        env: { CODEX_HOME: home },
        log: entry => (observed.linkLog as unknown[]).push(entry),
      });
      void (async () => {
        for await (const event of (link as CodexAppServerLink).events()) seen.push(event);
      })();
      await until(
        'the first turn to finish',
        () =>
          pane().includes('Worked for') || (existsSync(file) && readFileSync(file, 'utf8').includes('task_complete')),
        90_000,
      );
      link.start();
      await until('the link', () => (link as CodexAppServerLink).state === 'ready', 20_000);
      const before = seen.filter(event => event.type === 'agent-delta').length;
      const queued = sh([binary, 'queue', '--thread', thread, '--message=LONG second prompt, queued'], {
        env: { CODEX_HOME: home, CODEX_SQLITE_HOME: home },
      });
      observed.m10 = { exit: queued.exitCode, stdout: queued.stdout.toString().trim() };
      expect(queued.stdout.toString()).toContain('Queued message');
      await until(
        '100 deltas at the link',
        () => seen.filter(event => event.type === 'agent-delta').length - before >= 100,
        60_000,
      );
      await until(
        'the turn to complete',
        () => seen.filter(event => event.type === 'turn-completed').length >= 1,
        60_000,
      );
      observed.deltasAtLink = seen.filter(event => event.type === 'agent-delta').length - before;
      observed.rolloutHasQueuedReply = readFileSync(file, 'utf8').includes('second prompt');

      // ── M13: what the TUI's flags did to the thread ─────────────────────────────────────────────────────────────
      const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean);
      const context = lines.map(line => JSON.parse(line) as Json).find(entry => entry.type === 'turn_context');
      observed.m13 = {
        correlationTokenInRollout: lines.some(line => line.includes(home) && line.includes('codex-correlation')),
        turnContext: JSON.stringify(context ?? {}).slice(0, 1500),
        sessionMeta: JSON.stringify(
          lines.map(line => JSON.parse(line) as Json).find(entry => entry.type === 'session_meta') ?? {},
        ).slice(0, 800),
      };
      expect(
        lines.some(line => line.includes(join(root, 'shared')) && line.includes(join(root, 'configured-root'))),
      ).toBe(true);

      // ── M11: Escape in the --remote TUI interrupts the shared turn ──────────────────────────────────────────────
      await type('SLOW third prompt');
      const marks = seen.length;
      await until(
        'slow deltas',
        () => seen.slice(marks).filter(event => event.type === 'agent-delta').length >= 5,
        30_000,
      );
      key('Escape');
      await until(
        'the interrupted turn at the link',
        () => seen.slice(marks).some(event => event.type === 'turn-completed'),
        30_000,
      );
      observed.m11 = seen.slice(marks).filter(event => event.type === 'turn-completed');

      // ── M12: the app-server dies; the link notices; the same server comes back on the same socket ───────────────
      const panePid = sh(['tmux', '-L', socket, 'display', '-p', '-t', 'f1', '#{pane_pid}']).stdout.toString().trim();
      const children = sh(['pgrep', '-P', panePid]).stdout.toString().trim().split('\n').filter(Boolean);
      observed.panePid = panePid;
      observed.paneChildren = children;
      const appServer = children.find(pid => readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes('app-server'));
      expect(appServer).toBeDefined();
      const tree = (): string[] =>
        sh(['ps', '-eo', 'pid,ppid,stat,args'])
          .stdout.toString()
          .split('\n')
          .filter(line => line.includes(root))
          .map(line => line.slice(0, 160));
      observed.treeBeforeKill = tree();
      sh(['kill', '-9', appServer as string]);
      await Bun.sleep(1500);
      observed.treeAfterKill = tree();
      await until('the link to notice', () => (link as CodexAppServerLink).state === 'down', 20_000);
      await Bun.sleep(3000);
      observed.m12PaneAfterDeath = pane();
      // The very line the pane ran (its own quoting, its own overrides), run again on the same socket.
      const again =
        (written.get(join(home, 'fy-pane.sh')) ?? '').split('\n').find(line => line.includes(' app-server --listen')) ??
        '';
      server = Bun.spawn(['sh', '-c', `rm -f '${sock}'; exec ${again.replace(/ &$/u, '')}`], {
        cwd: work,
        env: {
          PATH: process.env.PATH ?? '',
          CODEX_HOME: home,
          CODEX_SQLITE_HOME: home,
          FAKE_KEY: 'x',
          HOME: root,
          FY_HOME: join(root, 'fy-home'),
          OTEL_SDK_DISABLED: 'true',
        },
        stdout: 'ignore',
        stderr: 'ignore',
      });
      await until('the link to be back', () => (link as CodexAppServerLink).state === 'ready', 30_000).catch(
        () => undefined,
      );
      observed.m12LinkAfterRestart = (link as CodexAppServerLink).state;
      const afterMark = seen.length;
      await type('after the server came back');
      await Bun.sleep(8000);
      observed.m12PaneAfterRestart = pane();
      observed.m12EventsAfterTuiPrompt = seen
        .slice(afterMark)
        .map(event => event.type)
        .slice(0, 40);

      // A fresh pane must also resume the existing remote thread without forbidden permission overrides.
      await link.stop();
      link = undefined;
      sh(['tmux', '-L', socket, 'kill-session', '-t', 'f1']);
      server.kill('SIGKILL');
      await server.exited;
      server = undefined;
      expect((await harness.resume(spec, runner, {} as never, thread)).ok).toBe(true);
      await until('the resumed TUI', () => pane().includes('LONG first prompt'), 30_000);
      const beforeResumePrompt = served;
      await type('resumed parity prompt');
      await until('a prompt on the resumed remote thread', () => served > beforeResumePrompt, 30_000);
      observed.remoteResumeRanPrompt = true;
      expect(pane()).not.toContain('Permission overrides are not supported');

      // ── no managed daemon beside the pane's own server, and nothing left when the pane dies ─────────────────────
      observed.appServerDaemonFolders = named(home, 'app-server-daemon');
      expect(observed.appServerDaemonFolders).toEqual([]);

      // ── the pane dies → no codex process is left (a second ferret, so its own app-server is still the pane's child) ──
      const home2 = join(root, 'home-f2');
      mkdirSync(home2, { recursive: true });
      writeConfig(home2);
      expect((await harnessFor(home2).start(specFor('f2', home2), runner, {} as never)).ok).toBe(true);
      await until('the second socket', () => existsSync(join(home2, 'fy', 'app.sock')));
      await Bun.sleep(4000);
      const servedBeforeDeath = served;
      await type('SLOW pane death mid-turn', 'f2');
      await until('the second pane to be mid-turn', () => served > servedBeforeDeath);
      observed.paneDeathMidTurn = true;
      const alive = (): string[] => {
        const found = sh(['pgrep', '-f', join(home2, 'fy', 'app.sock')])
          .stdout.toString()
          .trim();
        return found === '' ? [] : found.split('\n');
      };
      observed.beforePaneDeath = alive().length;
      // The server and the window. The pane's own shell names a file, so its line no longer holds the socket.
      expect(alive().length).toBeGreaterThanOrEqual(2);
      sh(['tmux', '-L', socket, 'kill-session', '-t', 'f2']);
      await until('both processes to end', () => alive().length === 0, 15_000);
      observed.afterPaneDeath = alive().length;
    } catch (error) {
      observed.paneOnFailure = pane();
      throw error;
    } finally {
      await link?.stop();
      server?.kill();
      sh(['tmux', '-L', socket, 'kill-session', '-t', 'f1']);
      sh(['tmux', '-L', socket, 'kill-server']);
      await Bun.sleep(3000);
      const left = sh(['pgrep', '-f', join(home, 'fy', 'app.sock')])
        .stdout.toString()
        .trim();
      observed.processesLeftAfterPaneDied = left === '' ? [] : left.split('\n');
      model.stop(true);
      console.log(`SIT OBSERVED ${JSON.stringify(observed, null, 2)}`);
      if (process.env.CODEX_SIT_OUT !== undefined)
        writeFileSync(process.env.CODEX_SIT_OUT, JSON.stringify(observed, null, 2));
      if (process.env.CODEX_SIT_KEEP === undefined) await rm(root, { recursive: true, force: true });
    }
    expect(observed.processesLeftAfterPaneDied).toEqual([]);
  },
  600_000,
);
