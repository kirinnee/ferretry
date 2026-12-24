/** Pinned Codex, a private tmux socket/home and a synthetic model; never a host login. */
import { expect, test } from 'bun:test';
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FerretId } from '@ferretry/kernel/contract';
import type { HarnessContext } from '../../daemon/harness/parts/context.ts';
import { draftPart } from '../../daemon/harness/parts/draft.ts';
import { CodexAppServerLink } from '../../daemon/adapters/app-server-link.ts';
import { CodexProtocolConnections } from '../../daemon/adapters/protocol-threads.ts';
import { appServerSocketPath, protocolPaneScript, remoteAddress } from '../../daemon/lib/app-server/launch.ts';
import { realClock, realSpawn } from '../support/ports.ts';
import { binary, skipSit } from '../support/sit-binary.ts';

async function until(what: string, condition: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = AbortSignal.timeout(30_000);
  while (!(await condition())) {
    if (deadline.aborted) throw new Error(`timed out waiting for ${what}`);
    await new Promise<void>(resolve => setImmediate(resolve));
  }
}

async function rollout(folder: string): Promise<string | undefined> {
  for (const entry of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
    const path = join(folder, entry.name);
    if (entry.isFile() && entry.name.startsWith('rollout-')) return path;
    if (entry.isDirectory()) {
      const nested = await rollout(path);
      if (nested !== undefined) return nested;
    }
  }
  return undefined;
}

/** Fake Responses endpoint: a short seed turn, then enough paced chunks to sample a growing draft. */
function reply(number: number): Response {
  const words = Array.from({ length: number === 1 ? 2 : 80 }, (_, n) => `word${n} `);
  const id = `msg_${number}`;
  const item = {
    id,
    type: 'message',
    role: 'assistant',
    status: 'completed',
    content: [{ type: 'output_text', text: words.join(''), annotations: [] }],
  };
  const response = {
    id: `resp_${number}`,
    object: 'response',
    created_at: 1,
    model: 'fake-model',
    status: 'completed',
    output: [item],
    usage: {
      input_tokens: 10,
      output_tokens: words.length,
      total_tokens: 10 + words.length,
      input_tokens_details: { cached_tokens: 0 },
      output_tokens_details: { reasoning_tokens: 0 },
    },
  };
  const events = [
    { type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
    { type: 'response.output_item.added', output_index: 0, item: { ...item, content: [] } },
    ...words.map(delta => ({
      type: 'response.output_text.delta',
      item_id: id,
      output_index: 0,
      content_index: 0,
      delta,
    })),
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response },
  ];
  return new Response(
    new ReadableStream({
      async start(controller) {
        try {
          for (const event of events) {
            controller.enqueue(new TextEncoder().encode(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`));
            if (event.type === 'response.output_text.delta') await Bun.sleep(15);
          }
          controller.close();
        } catch {
          /* the test may interrupt/close its own synthetic response */
        }
      },
    }),
    { headers: { 'content-type': 'text/event-stream' } },
  );
}

test.skipIf(skipSit)(
  'pinned 0.170 streams through the pane app-server into the harness draft, then ends it',
  async () => {
    if (binary === undefined) throw new Error('CODEX_SIT_BINARY must name pinned Codex 0.170.0');
    const pinned: string = binary; // The closures below run later, where the check above no longer narrows the import.
    expect(Bun.spawnSync([binary, '--version']).stdout.toString()).toContain('0.170.0');
    const root = await mkdtemp(join(tmpdir(), 'codex-draft-sit-'));
    const home = join(root, 'home');
    const work = join(root, 'work');
    const socket = `codex-draft-${process.pid}`;
    let responses = 0;
    const model = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => reply(++responses) });
    const tmux = (...args: string[]) => Bun.spawnSync(['tmux', '-L', socket, ...args]);
    const clock = realClock();
    const spawned = realSpawn();
    let threads: CodexProtocolConnections | undefined;
    let panePid: number | undefined;
    try {
      await mkdir(home);
      await mkdir(work);
      await writeFile(
        join(home, 'config.toml'),
        `model = "fake-model"
model_provider = "fake"
check_for_update_on_startup = false
approval_policy = "never"
sandbox_mode = "danger-full-access"
[model_providers.fake]
name = "fake"
base_url = "http://127.0.0.1:${model.port}/v1"
env_key = "FAKE_KEY"
wire_api = "responses"
[projects.${JSON.stringify(work)}]
trust_level = "trusted"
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
      const script = join(home, 'fy-pane.sh');
      const text = protocolPaneScript({
        home,
        argv: [
          binary,
          '--remote',
          remoteAddress(appServerSocketPath(home)),
          '--no-alt-screen',
          '-m',
          'fake-model',
          'seed',
        ],
      });
      await writeFile(script, text, { mode: 0o600 });
      const command = ['sh', script];
      const made = tmux(
        '-f',
        '/dev/null',
        'new-session',
        '-d',
        '-s',
        'draft',
        '-x',
        '180',
        '-y',
        '50',
        '-c',
        work,
        '-e',
        `HOME=${root}`,
        '-e',
        `FY_HOME=${join(root, 'fy-home')}`,
        '-e',
        `CODEX_HOME=${home}`,
        '-e',
        `CODEX_SQLITE_HOME=${home}`,
        '-e',
        'FAKE_KEY=synthetic',
        '-e',
        'OTEL_SDK_DISABLED=true',
        '-e',
        'DO_NOT_TRACK=1',
        ...command,
      );
      expect(made.exitCode).toBe(0);
      panePid = Number(tmux('display-message', '-p', '-t', 'draft', '#{pane_pid}').stdout.toString().trim());
      let file: string | undefined;
      await until('seed rollout', async () => {
        file = await rollout(join(home, 'sessions'));
        return file !== undefined && (await readFile(file, 'utf8')).includes('task_complete');
      });
      const meta = (await readFile(file!, 'utf8'))
        .split('\n')
        .filter(Boolean)
        .map(line => JSON.parse(line) as { type: string; payload: { id: string } })
        .find(line => line.type === 'session_meta');
      expect(meta).toBeDefined();
      const threadId = meta!.payload.id;
      threads = new CodexProtocolConnections({
        generation: async () => 'sit-launch',
        resolve: async () => ({ threadId, home, binary: pinned }),
        open: binding =>
          new CodexAppServerLink({
            spawn: spawned.port,
            clock,
            binary: pinned,
            socketPath: appServerSocketPath(home),
            threadId: binding.threadId,
            env: { HOME: root, CODEX_HOME: home, PATH: process.env.PATH ?? '' },
            clientName: 'ferretry-sit',
            clientVersion: '5.0.0',
          }),
      });
      const ferret = 'draft' as FerretId;
      const signal = new AbortController().signal;
      let thread = await threads.thread(ferret, signal);
      await until('link ready', async () => {
        // Each reader has a 1 s readiness budget; the shared connection can finish opening after it expires.
        if (thread === undefined) thread = await threads!.thread(ferret, signal);
        return thread?.link.state === 'ready';
      });
      const context = {
        options: { protocol: { threads, liveReplies: () => true } },
        kernel: { state: { read: async () => ({ ok: true, value: { channel: 'protocol' } }) } },
      } as unknown as HarnessContext;
      const part = draftPart(context);
      const started = await thread!.link.request('turn/start', {
        threadId,
        input: [{ type: 'text', text: 'stream a longer reply', text_elements: [] }],
      });
      expect(started.ok).toBe(true);
      let first = await part.replyDraft!(ferret, signal);
      await until('first draft', async () => {
        first = await part.replyDraft!(ferret, signal);
        return first !== undefined;
      });
      let grown = first;
      await until('draft grows', async () => {
        grown = await part.replyDraft!(ferret, signal);
        return grown !== undefined && grown.text.length > first!.text.length;
      });
      expect(grown!.id).toBe(first!.id);
      expect(grown!.id.startsWith(`${threadId}:`)).toBe(true);
      await until('draft ends', async () => (await part.replyDraft!(ferret, signal)) === undefined);
      expect((await readdir(home)).includes('app-server-daemon')).toBe(false);
      await threads.close();
      expect(spawned.children).toHaveLength(1);
    } finally {
      await threads?.close();
      tmux('kill-server');
      await until('pane supervisor to reap its children', () => {
        if (panePid === undefined || !Number.isSafeInteger(panePid) || panePid <= 0) return true;
        try {
          process.kill(panePid, 0);
          return false;
        } catch {
          return true;
        }
      });
      model.stop(true);
      await rm(root, { recursive: true, force: true });
    }
  },
  60_000,
);
