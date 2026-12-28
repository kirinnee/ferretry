/**
 * A real pinned Codex, fake model, private home under this checkout and private tmux socket: save a Live thread under
 * skip, then resume under auto. Until remote resume can enforce current policy, the production lifecycle chooses Normal.
 * CODEX_SIT_BINARY=<integrity-checked pin> bun test --config bunfig.realworld.toml <this file>
 */
import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, readlink, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { LaunchSpec, Runner, RunSpec } from '@ferretry/core-ferrets/contract';
import { ok } from '@ferretry/std';
import { lifecyclePart } from '../../daemon/harness/parts/lifecycle.ts';
import type { HarnessContext } from '../../daemon/harness/parts/context.ts';
import { CODEX_VERSION } from '../../daemon/lib/release.ts';

const binary = process.env.CODEX_SIT_BINARY;
const sh = (args: string[]) => Bun.spawnSync(args, { stdout: 'pipe', stderr: 'pipe' });
const until = async (what: string, read: () => Promise<boolean>): Promise<void> => {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (await read()) return;
    await Bun.sleep(100);
  }
  throw new Error(`timed out: ${what}`);
};

test.skipIf(binary === undefined)(
  'a saved Live skip thread resumes under auto and asks before an escalated command',
  async () => {
    if (binary === undefined) throw new Error('CODEX_SIT_BINARY must name the integrity-checked pin');
    expect(sh([binary, '--version']).stdout.toString()).toContain(CODEX_VERSION);
    // Outside /tmp: Codex deliberately ignores config layers there. Everything we start has a cwd in our own worktree.
    const root = await mkdtemp(join(process.cwd(), '.codex-resume-proof-'));
    const home = join(root, 'home');
    const work = join(root, 'work');
    await mkdir(home, { mode: 0o700 });
    await mkdir(work);
    const socket = `fy-resume-${process.pid}`;
    const tmux = (...args: string[]) => sh(['tmux', '-L', socket, ...args]);
    const pane = () => tmux('capture-pane', '-p', '-t', 'proof').stdout.toString();
    const stop = async () => {
      const pid = Number(tmux('display-message', '-p', '#{pid}').stdout.toString());
      if (pid > 0) {
        expect(await readlink(`/proc/${pid}/cwd`)).toBe(process.cwd());
        tmux('kill-server');
      }
    };
    let served = 0;
    let escalations = 0;
    const model = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(request) {
        const body = (await request.json()) as { input?: unknown[] };
        const escalate = JSON.stringify(body.input?.at(-1)).includes('ESCALATE');
        const id = `msg_${++served}`;
        const item = escalate
          ? {
              type: 'function_call',
              id: `fc_${id}`,
              call_id: `call_${id}`,
              name: 'exec_command',
              arguments: JSON.stringify({
                cmd: 'echo fixture-approval',
                workdir: work,
                sandbox_permissions: 'require_escalated',
                justification: 'fixture: needs approval',
              }),
              status: 'completed',
            }
          : {
              type: 'message',
              id,
              role: 'assistant',
              status: 'completed',
              content: [{ type: 'output_text', text: 'Saved synthetic thread.', annotations: [] }],
            };
        if (escalate) escalations++;
        const response = {
          id: `resp_${id}`,
          object: 'response',
          created_at: 1,
          model: 'fake-model',
          status: 'completed',
          output: [item],
          usage: { input_tokens: 20, output_tokens: 5, total_tokens: 25 },
        };
        const events = [
          { type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
          {
            type: 'response.output_item.added',
            output_index: 0,
            item: { ...item, ...(escalate ? { arguments: '' } : { content: [] }) },
          },
          ...(!escalate
            ? [
                {
                  type: 'response.output_text.delta',
                  item_id: id,
                  output_index: 0,
                  content_index: 0,
                  delta: 'Saved synthetic thread.',
                },
              ]
            : []),
          { type: 'response.output_item.done', output_index: 0, item },
          { type: 'response.completed', response },
        ];
        return new Response(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''), {
          headers: { 'content-type': 'text/event-stream' },
        });
      },
    });
    await writeFile(
      join(home, 'config.toml'),
      `model = "fake-model"
model_provider = "fake"
check_for_update_on_startup = false
[model_providers.fake]
name = "fake"
base_url = "${model.url.origin}/v1"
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
    let mode: 'skip' | 'auto' = 'skip';
    const records: unknown[] = [];
    const lifecycle = lifecyclePart({
      kernel: {
        state: { write: async (_def: unknown, record: unknown) => void records.push(record) },
        log: { warn: console.warn, info: () => undefined, debug: () => undefined },
      },
      locate: async () => ({ outcome: 'located', path: binary }),
      permissionModeNow: () => mode,
      settingsNow: async () => new Map(),
      hooksNow: async () => [],
      rollouts: { launched: async () => undefined },
      ensureHome: async () => ({
        resolve: (name: string) => ok(join(home, name)),
        lstat: async () => undefined,
        writeText: async (path: string, text: string) => await writeFile(path, text, { mode: 0o600 }),
      }),
      say: () => undefined,
      poolHistory: async () => undefined,
      options: { channel: async () => 'protocol', fyCommand: '/bin/false' },
    } as unknown as HarnessContext);
    const commands: (readonly string[])[] = [];
    const launch = async (run: RunSpec) => {
      commands.push(run.command);
      const result = tmux(
        '-f',
        '/dev/null',
        'new-session',
        '-d',
        '-s',
        'proof',
        '-x',
        '160',
        '-y',
        '50',
        '-c',
        work,
        '-e',
        `HOME=${root}`,
        '-e',
        `FY_HOME=${join(root, 'fy-home')}`,
        '-e',
        'FAKE_KEY=x',
        '-e',
        'OTEL_SDK_DISABLED=true',
        '-e',
        'DO_NOT_TRACK=1',
        ...run.command,
      );
      expect(result.stderr.toString()).toBe('');
      expect(result.exitCode).toBe(0);
      return ok({ handle: '%0', startedAt: new Date().toISOString() });
    };
    const runner = { start: launch, resume: launch } as unknown as Runner;
    const spec = {
      ferret: 'f1',
      name: 'f1',
      role: 'worker',
      harness: 'codex',
      folder: work,
      home,
      instructions: [],
      parts: [],
      model: 'fake-model',
      effort: 'low',
    } as unknown as LaunchSpec;
    const type = async (text: string) => {
      tmux('send-keys', '-t', 'proof', '-l', text);
      await Bun.sleep(700);
      tmux('send-keys', '-t', 'proof', 'Enter');
    };
    try {
      await lifecycle.start!(spec, runner, {} as never);
      await until('Live composer', async () => /Ask Codex|context left/u.test(pane()));
      await type('SAVE');
      await until('saved reply', async () => pane().includes('Saved synthetic thread.'));
      let thread = '';
      for await (const path of new Bun.Glob('sessions/**/*.jsonl').scan(home)) {
        const rows = (await readFile(join(home, path), 'utf8'))
          .trim()
          .split('\n')
          .map(line => JSON.parse(line));
        if (!rows.some(row => row.type === 'turn_context' && row.payload.approval_policy === 'never')) continue;
        thread = rows.find(row => row.type === 'session_meta')?.payload.id ?? '';
      }
      expect(thread).not.toBe('');
      await stop();
      mode = 'auto';
      await lifecycle.resume!(spec, runner, {} as never, thread);
      expect(commands.at(-1)).not.toContain('--remote');
      expect(records.at(-1)).toMatchObject({ channel: 'typed' });
      await until('Normal resume composer', async () => /Ask Codex|context left/u.test(pane()));
      await type('ESCALATE');
      await until('current-policy approval', async () => /Would you like to run|Do you want to run/u.test(pane()));
      expect(escalations).toBeGreaterThan(0);
      expect(pane()).toContain('echo fixture-approval');
      console.log(
        `codex-cli ${CODEX_VERSION}: saved Live skip -> auto resume Normal -> escalated-command approval shown`,
      );
    } catch (error) {
      console.error(pane());
      console.error(await readFile(join(home, 'fy', 'app-server.log'), 'utf8').catch(() => 'no app-server log'));
      throw error;
    } finally {
      await stop();
      model.stop(true);
      await rm(root, { recursive: true, force: true });
    }
  },
  100_000,
);
