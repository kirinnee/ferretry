/**
 * Opt-in SIT of `pendingToolUse` for a PANE (TUI) Codex ferret: a real pinned `codex` runs in a PRIVATE tmux server
 * (`tmux -L`), its model is a fake Responses endpoint on 127.0.0.1 (no login exists, every word is synthetic), and the model
 * asks to run a shell command that needs approval. While the approval prompt is on screen, the REAL reader code (the Codex
 * parser and the transcript read service) reads the rollout Codex wrote, and `pendingToolUseIn` must answer with exactly the
 * command the screen shows. A cancelled turn (Escape on the prompt) must answer `undefined`.
 *
 *   CODEX_SIT_BINARY=/path/to/codex bun test packages/plugins/conversation/tests/realworld/codex-pending-tool-use.realworld.test.ts
 *
 * The isolated CODEX_HOME lives in a folder of the repository's `.tmp`, never under /tmp: Codex 0.170+ refuses helper binaries
 * from there. Every child of the run is stopped by its working folder at the end (only processes inside this run's folder).
 */
import { createHmac } from 'node:crypto';
import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Instant } from '@ferretry/std';
import { pendingToolUseIn } from '../../contract/index.ts';
import { TranscriptReadService } from '../../daemon/reader/lib/reads.ts';
import { CodexTranscriptParser } from '../../daemon/reader/lib/transcript/codex.ts';

const binary = process.env.CODEX_SIT_BINARY;
const tmux = Bun.spawnSync(['tmux', '-V']).exitCode === 0;
const PORT = 7498;
const SOCKET = `fypend${String(process.pid)}`;
const USAGE = {
  input_tokens: 20,
  input_tokens_details: { cached_tokens: 0 },
  output_tokens: 5,
  output_tokens_details: { reasoning_tokens: 0 },
  total_tokens: 25,
};
type Json = Record<string, unknown>;
const sse = (events: Json[]): Response =>
  new Response(events.map(event => `event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  });
const sh = (args: readonly string[]) => Bun.spawnSync([...args], { stdout: 'pipe', stderr: 'pipe' });
const codec = {
  tag: async (input: Uint8Array) => new Uint8Array(createHmac('sha256', 'k').update(input).digest()),
  matches: async () => true,
};
const noMask = {
  redact: async (text: string) => text,
  batch: async <T>(work: (scope: never) => Promise<T>) =>
    await work({ text: async (value: string) => value, data: async (value: unknown) => value } as never),
};

/** The command as the screen shows it: the text after `$ ` up to the choices, the two-space gutter taken off every line. */
function screenCommand(screen: string): string | undefined {
  const lines = screen.split('\n');
  const start = lines.findIndex(line => line.startsWith('  $ '));
  const end = lines.findIndex((line, at) => at > start && line.startsWith('›'));
  if (start < 0 || end < 0) return undefined;
  return lines
    .slice(start, end)
    .map(line => line.slice(2).replace(/^\$ /u, ''))
    .join('\n')
    .trim();
}

function rollouts(folder: string): string[] {
  const found: string[] = [];
  const walk = (at: string): void => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(join(at, entry.name));
      else if (entry.name.startsWith('rollout-')) found.push(join(at, entry.name));
    }
  };
  if (existsSync(folder)) walk(folder);
  return found;
}

test.skipIf(binary === undefined || !tmux)(
  'a pane Codex ferret on a shell approval: pendingToolUse is the screen’s command, and none once the turn is cancelled',
  async () => {
    if (binary === undefined) throw new Error('CODEX_SIT_BINARY names the codex');
    const root = resolve(import.meta.dir, '../../../../../.tmp/codex-pending-tool-use');
    const home = join(root, 'home');
    const work = join(root, 'work');
    rmSync(root, { recursive: true, force: true });
    mkdirSync(home, { recursive: true });
    mkdirSync(work, { recursive: true });
    writeFileSync(
      join(home, 'config.toml'),
      `model = "fake-model"
model_provider = "fake"
check_for_update_on_startup = false
approval_policy = "on-request"
sandbox_mode = "read-only"
[projects."${work}"]
trust_level = "trusted"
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
    // The model's first answer to each prompt is one `exec_command` that asks for escalation (so Codex asks the person first);
    // its answer to the call's output is a word.
    const commands: Record<string, string> = {
      ONE: 'rm -rf build && echo "hi there"',
      TWO: 'echo one\necho two\n  indented',
      THREE: 'echo \'a b\' "c d" $HOME `id`',
      FOUR: 'git status',
    };
    let served = 0;
    const model = Bun.serve({
      hostname: '127.0.0.1',
      port: PORT,
      async fetch(request) {
        const body = (await request.json().catch(() => ({}))) as { input?: unknown[] };
        served += 1;
        const text = JSON.stringify(body.input?.at(-1) ?? '');
        const key = Object.keys(commands).find(word => text.includes(`ask ${word}`));
        const base = {
          id: `resp_${String(served)}`,
          object: 'response',
          created_at: 1,
          model: 'fake-model',
          usage: USAGE,
        };
        if (key !== undefined && !text.includes('function_call_output')) {
          const item = {
            type: 'function_call',
            id: `fc_${String(served)}`,
            call_id: `call_${key}`,
            name: 'exec_command',
            arguments: JSON.stringify({
              cmd: commands[key],
              workdir: work,
              sandbox_permissions: 'require_escalated',
              justification: 'pending tool use proof',
            }),
            status: 'completed',
          };
          return sse([
            { type: 'response.created', response: { ...base, status: 'in_progress', output: [] } },
            { type: 'response.output_item.added', output_index: 0, item },
            { type: 'response.output_item.done', output_index: 0, item },
            { type: 'response.completed', response: { ...base, status: 'completed', output: [item] } },
          ]);
        }
        const message = {
          type: 'message',
          id: `msg_${String(served)}`,
          role: 'assistant',
          status: 'completed',
          content: [{ type: 'output_text', text: 'done', annotations: [] }],
        };
        return sse([
          { type: 'response.created', response: { ...base, status: 'in_progress', output: [] } },
          { type: 'response.output_item.added', output_index: 0, item: { ...message, content: [] } },
          { type: 'response.output_text.delta', item_id: message.id, output_index: 0, content_index: 0, delta: 'done' },
          { type: 'response.output_item.done', output_index: 0, item: message },
          { type: 'response.completed', response: { ...base, status: 'completed', output: [message] } },
        ]);
      },
    });
    const pane = (): string => sh(['tmux', '-L', SOCKET, 'capture-pane', '-p', '-t', 'f1']).stdout.toString();
    const keys = (...args: string[]): void => void sh(['tmux', '-L', SOCKET, 'send-keys', '-t', 'f1', ...args]);
    const until = async (what: string, condition: () => boolean, ms = 40_000): Promise<void> => {
      for (let waited = 0; waited < ms; waited += 250) {
        if (condition()) return;
        await Bun.sleep(250);
      }
      throw new Error(`timed out waiting for ${what}\n${pane()}`);
    };
    const type = async (text: string): Promise<void> => {
      keys('-l', text);
      await Bun.sleep(700);
      keys('Enter');
      // Codex sometimes swallows the first Enter while it is still starting: when the rollout does not hold the text yet, press again.
      for (let again = 0; again < 3; again += 1) {
        await Bun.sleep(2500);
        if (rollouts(join(home, 'sessions')).some(file => readFileSync(file, 'utf8').includes(text))) return;
        keys('Enter');
      }
    };
    /** What the product's reader makes of the rollout Codex has written so far, the way `ConversationApi.pendingToolUse` does. */
    /** The instant the daemon would record as this launch's, taken just before the process starts. */
    let launchedAt: Instant | undefined;
    const pendingNow = async () => {
      const [file] = rollouts(join(home, 'sessions'));
      if (file === undefined) return undefined;
      const parsed = new CodexTranscriptParser().parse({
        text: readFileSync(file, 'utf8'),
        source: file,
        sessionId: 's1',
        endOfInput: false,
      });
      const tail = await new TranscriptReadService(
        { tail: async () => ({ kind: 'read', events: parsed.events }) },
        { read: async () => ({ kind: 'unreadable' }) },
        codec,
        noMask as never,
      ).transcriptEvents('s1', 200);
      // The ferret's launch record is older than the model's call: this process (a fresh Codex) wrote it.
      return pendingToolUseIn(tail.events, { notBefore: launchedAt });
    };
    const promptShown = (): boolean => pane().includes('Would you like to run the following command?');
    try {
      launchedAt = new Date().toISOString() as Instant;
      const made = sh([
        'tmux',
        '-L',
        SOCKET,
        '-f',
        '/dev/null',
        'new-session',
        '-d',
        '-s',
        'f1',
        '-x',
        '160',
        '-y',
        '50',
        '-c',
        work,
        '-e',
        'FAKE_KEY=x',
        '-e',
        `CODEX_HOME=${home}`,
        '-e',
        'OTEL_SDK_DISABLED=true',
        '-e',
        'DO_NOT_TRACK=1',
        '-e',
        `HOME=${root}`,
        binary,
        '--no-alt-screen',
      ]);
      expect(made.stderr.toString()).toBe('');
      await until('Codex to start', () => pane().includes('›'));
      await Bun.sleep(1500);
      // Turn 1 finishes untouched (an earlier turn in the rollout is the proof that the next turn's start is in the window).
      await type('hello');
      await until('turn 1 to finish', () => pane().includes('done'));
      for (const word of ['ONE', 'TWO', 'THREE']) {
        await type(`ask ${word}`);
        await until(`the ${word} approval prompt`, promptShown);
        await Bun.sleep(500);
        const shown = screenCommand(pane());
        const pending = await pendingNow();
        expect(pending?.tool).toBe('exec_command');
        expect(pending?.toolUseId).toBe(`call_${word}`);
        expect(pending?.input.command).toBe(shown ?? '(no command on screen)');
        expect(shown).toBe(commands[word]!.trim());
        // Decline (Escape on the prompt): the turn is aborted with no output for the call, so nothing is pending any more.
        keys('Escape');
        await until('the prompt to go', () => !promptShown());
        await until('the abort to be written', () =>
          readFileSync(rollouts(join(home, 'sessions'))[0]!, 'utf8').includes('turn_aborted'),
        );
        expect(await pendingNow()).toBeUndefined();
        keys('Escape');
        await Bun.sleep(500);
      }
    } finally {
      sh(['tmux', '-L', SOCKET, 'kill-server']);
      model.stop(true);
      // Codex starts its own app-server helper beside the TUI: stop what runs inside THIS run's folders, nothing else.
      for (const entry of readdirSync('/proc')) {
        if (!/^\d+$/u.test(entry)) continue;
        try {
          if (readlinkSync(`/proc/${entry}/cwd`).startsWith(root)) process.kill(Number(entry));
        } catch {
          /* gone, or not ours */
        }
      }
      rmSync(root, { recursive: true, force: true });
    }
  },
  180_000,
);
