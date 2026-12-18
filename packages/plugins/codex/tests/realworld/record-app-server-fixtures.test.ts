/**
 * Opt-in: RE-RECORD the app-server fixtures (`tests/fixtures/app-server-0.174.0/*.jsonl`) from a real `codex` binary.
 * Nothing but a loopback model stub is involved: the binary's `CODEX_HOME` is a temp folder, its model is a fake
 * Responses endpoint on 127.0.0.1, no login exists, every word is synthetic, and the binary's own telemetry and update
 * check are off. Host paths are rewritten to `/fixture`, and the hostname and installation id the server announces
 * (`remoteControl/status/changed`) are replaced, so a recording carries nothing of this machine.
 *
 *   CODEX_RECORD_BINARY=/path/to/codex-0.174.0 CODEX_RECORD_OUT=/path/to/out bun test tests/realworld/record-app-server-fixtures.test.ts
 *
 * Use the PINNED release (`daemon/lib/release.ts`), never the codex on PATH. The three scenarios are what the unit
 * tests replay: a streamed reply, a turn interrupted mid-reply, and a command approval that is declined.
 */
import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const binary = process.env.CODEX_RECORD_BINARY;
const out = process.env.CODEX_RECORD_OUT;
const PORT = 7493;
const WORDS = 'The quick brown fox jumps over the lazy dog'.split(' ');

type Json = Record<string, unknown>;

/** What a recording must not carry of this machine: its paths, its hostname and its installation id. */
const FIXTURE_HOST = 'fixture-host';
const FIXTURE_INSTALLATION = '00000000-0000-4000-8000-000000000000';
const scrub = (home: string, root: string) => (line: string) =>
  line
    .replaceAll(home, '/fixture/home')
    .replaceAll(root, '/fixture')
    .replace(/"serverName":"[^"]*"/gu, `"serverName":"${FIXTURE_HOST}"`)
    .replace(/"installationId":"[^"]*"/gu, `"installationId":"${FIXTURE_INSTALLATION}"`);

const USAGE = (output: number) => ({
  input_tokens: 20,
  input_tokens_details: { cached_tokens: 0 },
  output_tokens: output,
  output_tokens_details: { reasoning_tokens: 0 },
  total_tokens: 20 + output,
});

/** The Responses stream for a reply of these words, one delta per word. */
function replyEvents(words: readonly string[], id: string): Json[] {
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
    usage: USAGE(words.length),
  };
  return [
    { type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
    { type: 'response.output_item.added', output_index: 0, item: { ...message, content: [] } },
    ...words.map((word, i) => ({
      type: 'response.output_text.delta',
      item_id: id,
      output_index: 0,
      content_index: 0,
      delta: (i === 0 ? '' : ' ') + word,
    })),
    { type: 'response.output_item.done', output_index: 0, item: message },
    { type: 'response.completed', response },
  ];
}

/** The Responses stream for one `exec_command` call that asks to leave the sandbox, which makes Codex ask a person. */
function commandEvents(id: string, workdir: string): Json[] {
  const call = {
    type: 'function_call',
    id: `fc_${id}`,
    call_id: `call_${id}`,
    name: 'exec_command',
    arguments: JSON.stringify({
      cmd: 'echo fixture-approval',
      workdir,
      sandbox_permissions: 'require_escalated',
      justification: 'fixture: needs approval',
    }),
    status: 'completed',
  };
  const response = {
    id: `resp_${id}`,
    object: 'response',
    created_at: 1,
    model: 'fake-model',
    status: 'completed',
    output: [call],
    usage: USAGE(5),
  };
  return [
    { type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
    { type: 'response.output_item.added', output_index: 0, item: { ...call, arguments: '' } },
    { type: 'response.output_item.done', output_index: 0, item: call },
    { type: 'response.completed', response },
  ];
}

function sse(events: Json[], gapMs: number): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream({
      async start(controller) {
        for (const event of events) {
          controller.enqueue(encoder.encode(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`));
          if (event.type === 'response.output_text.delta') await Bun.sleep(gapMs);
        }
        controller.close();
      },
    }),
    { headers: { 'content-type': 'text/event-stream' } },
  );
}

test.skipIf(binary === undefined || out === undefined)(
  're-record the three app-server scenarios from the real binary',
  async () => {
    if (binary === undefined || out === undefined)
      throw new Error('CODEX_RECORD_BINARY and CODEX_RECORD_OUT name what to record');
    const root = await mkdtemp(join(tmpdir(), 'fy-record-'));
    const work = join(root, 'work');
    await mkdir(work, { recursive: true });
    await mkdir(out, { recursive: true });
    let served = 0;
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: PORT,
      async fetch(request) {
        const body = (await request.json()) as { input?: unknown[] };
        const sent = JSON.stringify(body.input ?? []);
        served += 1;
        const id = `msg_fix${served}`;
        if (JSON.stringify(body.input?.at(-1) ?? '').includes('function_call_output'))
          return sse(replyEvents(['approval', 'was', 'handled'], id), 0);
        if (sent.includes('TOOL')) return sse(commandEvents(id, work), 0);
        if (sent.includes('SLOW')) return sse(replyEvents([...WORDS, ...WORDS, ...WORDS, ...WORDS], id), 250);
        return sse(replyEvents(WORDS, id), 20);
      },
    });

    /** One scenario: start the server, run one turn, collect every line the server wrote. */
    async function record(name: string, prompt: string, handle: { interruptAfterMs?: number; decline?: boolean }) {
      const home = join(root, `home-${name}`);
      await mkdir(home, { recursive: true });
      await writeFile(
        join(home, 'config.toml'),
        `model = "fake-model"
model_provider = "fake"
approval_policy = "on-request"
sandbox_mode = "read-only"
check_for_update_on_startup = false
[model_providers.fake]
name = "fake"
base_url = "http://127.0.0.1:${PORT}/v1"
env_key = "FAKE_KEY"
wire_api = "responses"
[analytics]
enabled = false
[features]
plugins = false
apps = false
responses_websockets = false
responses_websockets_v2 = false
[projects."${work}"]
trust_level = "trusted"
`,
      );
      const child = Bun.spawn([binary as string, 'app-server'], {
        cwd: work,
        env: {
          PATH: process.env.PATH ?? '',
          HOME: home,
          CODEX_HOME: home,
          FAKE_KEY: 'x',
          OTEL_SDK_DISABLED: 'true',
          DO_NOT_TRACK: '1',
        },
        stdin: 'pipe',
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const lines: string[] = [];
      const waiting = new Map<number, (value: Json) => void>();
      let next = 0;
      let finish: () => void = () => undefined;
      const finished = new Promise<void>(resolve => {
        finish = resolve;
      });
      const send = (message: Json) => {
        child.stdin.write(`${JSON.stringify(message)}\n`);
        child.stdin.flush();
      };
      const call = (method: string, params: unknown) =>
        new Promise<Json>(resolve => {
          next += 1;
          waiting.set(next, resolve);
          send({ id: next, method, params });
        });
      void (async () => {
        const decoder = new TextDecoder();
        let buffer = '';
        for await (const chunk of child.stdout) {
          buffer += decoder.decode(chunk);
          for (let cut = buffer.indexOf('\n'); cut >= 0; cut = buffer.indexOf('\n')) {
            const line = buffer.slice(0, cut);
            buffer = buffer.slice(cut + 1);
            if (line.trim() === '') continue;
            lines.push(line);
            const message = JSON.parse(line) as Json;
            if (typeof message.id === 'number' && message.method === undefined) waiting.get(message.id)?.(message);
            else if (message.id !== undefined && handle.decline === true)
              send({ id: message.id, result: { decision: 'decline' } });
            else if (message.method === 'turn/completed') finish();
          }
        }
      })();
      try {
        await call('initialize', {
          clientInfo: { name: 'ferretry-fixture', title: 'fixture', version: '0' },
          capabilities: { experimentalApi: true },
        });
        send({ method: 'initialized', params: {} });
        const started = (await call('thread/start', { cwd: work })).result as { thread: { id: string } };
        const turn = (
          await call('turn/start', {
            threadId: started.thread.id,
            input: [{ type: 'text', text: prompt, text_elements: [] }],
          })
        ).result as { turn: { id: string } };
        if (handle.interruptAfterMs !== undefined) {
          await Bun.sleep(handle.interruptAfterMs);
          await call('turn/interrupt', { threadId: started.thread.id, turnId: turn.turn.id });
        }
        await Promise.race([finished, Bun.sleep(40_000)]);
        await Bun.sleep(300);
      } finally {
        child.kill();
      }
      const scrubbed = lines.map(scrub(home, root));
      await writeFile(join(out as string, `${name}.jsonl`), `${scrubbed.join('\n')}\n`);
      return scrubbed;
    }

    try {
      const stream = await record('stream', 'say the sentence', {});
      expect(stream.some(line => line.includes('"item/agentMessage/delta"'))).toBe(true);
      const interrupt = await record('interrupt', 'SLOW say it', { interruptAfterMs: 1200 });
      expect(interrupt.some(line => line.includes('"status":"interrupted"'))).toBe(true);
      const approval = await record('approval-decline', 'TOOL run it', { decline: true });
      expect(approval.some(line => line.includes('"item/commandExecution/requestApproval"'))).toBe(true);
      expect(approval.some(line => line.includes('"serverRequest/resolved"'))).toBe(true);
    } finally {
      await server.stop(true);
      await rm(root, { recursive: true, force: true });
    }
  },
  180_000,
);
