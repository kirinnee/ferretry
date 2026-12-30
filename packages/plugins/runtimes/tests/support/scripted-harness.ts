/**
 * The two terminal harnesses a whole-way test puts between the real daemon and a scripted model: the REAL pinned Codex, sent to a
 * Responses endpoint here, and the stand-in `claude` (`claude-turns.ts`), which runs the very hooks the daemon hands Claude.
 */
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { FreshDaemonOptions } from './fresh-daemon.ts';
import type { Reply, ScriptedModel } from './over-world.ts';

/** How to start a daemon that has this harness, and the end of what stands behind it. */
export interface ScriptedHarness {
  readonly options: FreshDaemonOptions;
  readonly stop: () => Promise<void>;
  /** Its next starts move their prompt while they are typed to (`claude-turns.ts`); absent: the program is the real one and does as it likes. */
  readonly restless?: (on: boolean) => void;
  /** Its next start draws nothing until `release`; `started`: the program runs and is held. Absent: the program is the real one, nothing can hold it. */
  readonly holdFirstScreen?: () => { readonly started: () => boolean; readonly release: () => void };
}

/**
 * The pinned Codex (CODEX_SIT_BINARY; `scripts/ci/pin-codex.ts` installs it) and the `config.toml` that sends it to the scripted
 * model: the same words as `codex/tests/support/sit-binary.ts` and `launch-world.ts`, which a test of this package does not import.
 * Where a run REQUIRES the binary (CI=true or CODEX_SIT_REQUIRED=1) a missing one FAILS; it never skips.
 */
const binary = process.env.CODEX_SIT_BINARY;
export const skipCodex = binary === undefined && process.env.CI !== 'true' && process.env.CODEX_SIT_REQUIRED !== '1';
const loopbackConfig = (port: number): string => `model = "fake-model"
model_provider = "fake"
check_for_update_on_startup = false
[model_providers.fake]
name = "fake"
base_url = "http://127.0.0.1:${String(port)}/v1"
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

interface Item {
  readonly type?: string;
  readonly role?: string;
  readonly content?: unknown;
}
const isUser = (item: Item): boolean => item.type === 'message' && item.role === 'user';

/** The model's answer as one item of the Responses API. */
function itemOf(reply: Reply, calls: number): Record<string, unknown> {
  const n = String(calls);
  if ('say' in reply) {
    const content = [{ type: 'output_text', text: reply.say, annotations: [] }];
    return { type: 'message', id: `m-${n}`, role: 'assistant', status: 'completed', content };
  }
  const words = { cmd: reply.run, ...(reply.background === true ? { yield_time_ms: 300 } : {}) };
  return {
    type: 'function_call',
    id: `fc-${n}`,
    call_id: `call-${n}`,
    name: 'exec_command',
    arguments: JSON.stringify(words),
  };
}

/** A Responses endpoint in front of the scripted model. */
const serveCodex = (model: ScriptedModel) => {
  let calls = 0;
  return Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    idleTimeout: 120,
    async fetch(request) {
      const text = await request.text();
      if (!text.startsWith('{')) return new Response('{}');
      const items = (JSON.parse(text) as { input?: Item[] }).input ?? [];
      const called = items.slice(items.findLastIndex(isUser) + 1).some(item => item.type === 'function_call');
      const messages = items.filter(isUser).map(item => JSON.stringify(item));
      const reply = await model.answer(messages, called);
      calls += 1;
      const item = itemOf(reply, calls);
      const response = { id: `r-${String(calls)}`, object: 'response', created_at: 1, model: 'fake-model' };
      const usage = { input_tokens: 10, output_tokens: 1, total_tokens: 11 };
      const events = [
        { type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
        { type: 'response.output_item.done', output_index: 0, item },
        { type: 'response.completed', response: { ...response, status: 'completed', output: [item], usage } },
      ];
      return new Response(events.map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), {
        headers: { 'content-type': 'text/event-stream' },
      });
    },
  });
};

export function scriptedCodex(model: ScriptedModel): ScriptedHarness {
  if (binary === undefined) throw new Error('CODEX_SIT_BINARY must name the pinned release');
  const codex = binary;
  const server = serveCodex(model);
  const port = server.port ?? 0;
  const options: FreshDaemonOptions = {
    withoutClaude: true,
    seed: async ({ bin, userHome, project }) => {
      // A link, never a chmod through it: the file is shared, and a new ctime makes it a new Codex to every daemon that uses it.
      await symlink(codex, path.join(bin, 'codex'));
      const bash = Bun.which('bash');
      if (bash !== null) await symlink(bash, path.join(bin, 'sh'));
      const home = path.join(userHome, '.codex');
      await mkdir(home, { mode: 0o700 });
      await writeFile(
        path.join(home, 'config.toml'),
        `${loopbackConfig(port)}[projects.${JSON.stringify(project)}]\ntrust_level = "trusted"\n`,
      );
      await writeFile(path.join(home, 'auth.json'), JSON.stringify({ OPENAI_API_KEY: 'synthetic-not-a-real-key' }), {
        mode: 0o600,
      });
    },
  };
  return { options, stop: async () => await server.stop(true) };
}

const CLAUDE = path.resolve(import.meta.dir, 'claude-turns.ts');

export function scriptedClaude(model: ScriptedModel): ScriptedHarness {
  let restless = false;
  let held: { readonly until: Promise<void>; started: boolean } | undefined;
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    idleTimeout: 120,
    async fetch(request) {
      if (request.method === 'GET') {
        // The stand-in asks this before it draws anything, and waits for the answer.
        if (held !== undefined) {
          held.started = true;
          await held.until;
        }
        return new Response(restless ? 'yes' : 'no');
      }
      const { messages, called } = (await request.json()) as { messages: string[]; called: boolean };
      return Response.json(await model.answer(messages, called));
    },
  });
  const port = String(server.port);
  const options: FreshDaemonOptions = {
    signedInToClaude: true,
    seed: async ({ bin }) => {
      const words = [
        '#!/bin/sh',
        'case "$1" in --version | -v) echo "2.1.353 (Claude Code)"; exit 0 ;; esac',
        // Only a launch of a conversation opens the screen; any other call of the program has nothing to say here.
        'case " $* " in *" --session-id "* | *" --resume "*) ;; *) exit 0 ;; esac',
        `exec "${process.execPath}" "${CLAUDE}" ${port} "$@"`,
        '',
      ];
      await writeFile(path.join(bin, 'claude'), words.join('\n'), { mode: 0o755 });
    },
  };
  return {
    options,
    stop: async () => await server.stop(true),
    restless: on => {
      restless = on;
    },
    holdFirstScreen: () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      const hold = { until: promise, started: false };
      held = hold;
      return {
        started: () => hold.started,
        release: () => {
          held = undefined;
          resolve();
        },
      };
    },
  };
}
