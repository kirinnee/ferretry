/**
 * THE WHOLE WAY of "a helper's turn ended without done": the REAL daemon (its own wiring, state store, hooks, pane and transcript
 * reads, route), the REAL `fy` (`fy wait`, `fy send`, `fy signal done`) and the REAL pinned Codex with a scripted model. The units
 * test every part with doubles; the faults found so far lived BETWEEN parts, and `over-without-done.feature.ts` is run by nothing
 * else. Waiting times are the product's own (a 5 s settling time, a look every 2 to 10 s): nothing is made shorter for the test.
 *
 *   1. a helper answers and says no `done`: ONE question reaches the model, `fy wait` ends with 4 and prints the answer's words,
 *      and the helper still runs.
 *   2. the helper answers the question with `fy signal done`: `fy wait` ends with 0.
 *   3. a background command still runs: no question for 30 s after the turn's end; then one question.
 *   4. `fy send` after exit 4, a second `fy wait`: one NEW question, and not before the new turn ended.
 *   5. the daemon restarted between the question and its answer: no second question.
 */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type FreshDaemon, startFreshDaemon } from '../support/fresh-daemon.ts';

setDefaultTimeout(900_000);

const FY = path.resolve(import.meta.dir, '../../../../cli/bin/fy.ts');

/**
 * The pinned Codex (CODEX_SIT_BINARY; `scripts/ci/pin-codex.ts` installs it) and the `config.toml` that sends it to the scripted
 * model: the same words as `codex/tests/support/sit-binary.ts` and `launch-world.ts`, which a test of this package does not import.
 * Where a run REQUIRES the binary (CI=true or CODEX_SIT_REQUIRED=1) a missing one FAILS; it never skips.
 */
const binary = process.env.CODEX_SIT_BINARY;
const skipSit = binary === undefined && process.env.CI !== 'true' && process.env.CODEX_SIT_REQUIRED !== '1';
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
/** What the question says, whatever the binary's name. */
const QUESTION = 'Your turn is over and nothing of yours is running';

type Mode = 'plain' | 'done' | 'hold';
/** One request of a ferret to the model: whose it is (the tag in its first prompt), what kind, and when. */
interface Seen {
  readonly tag: string;
  readonly kind: 'first' | 'question' | 'again' | 'other';
  readonly at: number;
  readonly questions: number;
  /** The start of the newest user message, for the failure text only. */
  readonly latest: string;
}
const seen: Seen[] = [];
/** What each helper does when the question reaches it. */
const modes = new Map<string, Mode>();
const HOLD_MS = 45_000;

const textOf = (item: unknown): string => JSON.stringify(item);

/**
 * A ferret is not typed its prompt: it is told to read `turns/turn-001.md`, which holds the words the test gave. The model
 * server reads that same file (it is on this computer) to know whose request it answers and what that ferret was asked.
 */
const prompts = new Map<string, string>();
async function promptOf(items: readonly unknown[]): Promise<string> {
  const path = /([^\s"\\]+\/turns\/turn-001\.md)/u.exec(items.map(textOf).join('\n'))?.[1];
  if (path === undefined) return '';
  const known = prompts.get(path);
  if (known !== undefined) return known;
  for (let tries = 0; tries < 20; tries += 1) {
    const file = Bun.file(path);
    if (await file.exists()) {
      const text = await file.text();
      prompts.set(path, text);
      return text;
    }
    await Bun.sleep(100);
  }
  return '';
}

/** A Responses endpoint scripted by the words a ferret was typed. */
function scriptedModel() {
  return Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    idleTimeout: 120,
    async fetch(request) {
      const text = await request.text();
      if (!text.startsWith('{')) return new Response('{}');
      const body = JSON.parse(text) as { input?: { type?: string; role?: string }[] };
      const items = body.input ?? [];
      const n = seen.length + 1;
      const prompt = await promptOf(items);
      const tag = /(LEAD|HELPER-\d)-GO/u.exec(prompt)?.[1] ?? '?';
      let last = -1;
      items.forEach((item, at) => {
        if (item.type === 'message' && item.role === 'user') last = at;
      });
      const latest = last < 0 ? '' : textOf(items[last]);
      const called = items.slice(last + 1).some(item => item.type === 'function_call');
      const questions = items.filter(
        item => item.type === 'message' && item.role === 'user' && textOf(item).includes(QUESTION),
      ).length;
      const asked = latest.includes(QUESTION);
      // A request that follows a tool call of the same turn is that turn going on, not a new question or a new message.
      const kind: Seen['kind'] = called
        ? 'other'
        : asked
          ? 'question'
          : latest.includes('GO_ON')
            ? 'again'
            : latest.includes('turn-001.md')
              ? 'first'
              : 'other';
      seen.push({ tag, kind, at: Date.now(), questions, latest: latest.slice(0, 700) });
      const mode = modes.get(tag) ?? 'plain';
      if (asked && mode === 'hold') await Bun.sleep(HOLD_MS);
      const call = (cmd: string, yieldMs?: number) => ({
        type: 'function_call',
        id: `fc-${n}`,
        call_id: `call-${n}`,
        name: 'exec_command',
        arguments: JSON.stringify({ cmd, ...(yieldMs === undefined ? {} : { yield_time_ms: yieldMs }) }),
      });
      const item =
        asked && mode === 'done' && !called
          ? call('fy signal done "x"')
          : kind === 'first' && prompt.includes('BG_GO')
            ? call('sleep 40', 300)
            : {
                type: 'message',
                id: `m-${n}`,
                role: 'assistant',
                status: 'completed',
                content: [{ type: 'output_text', text: `answer ${n} of ${tag}`, annotations: [] }],
              };
      const response = { id: `r-${n}`, object: 'response', created_at: 1, model: 'fake-model' };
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
}

let model: ReturnType<typeof scriptedModel> | undefined;
let daemon: FreshDaemon | undefined;
let lead = '';
let runtime = '';

const kindsOf = (tag: string): string[] => seen.filter(s => s.tag === tag).map(s => s.kind);
const questionsOf = (tag: string): number => seen.filter(s => s.tag === tag && s.kind === 'question').length;

async function eventually(what: string, met: () => boolean | Promise<boolean>, ms = 120_000): Promise<void> {
  const until = Date.now() + ms;
  while (!(await met())) {
    if (Date.now() > until)
      throw new Error(
        `timed out waiting for ${what}; the model saw: ${seen.map(s => `${s.tag}:${s.kind}:${s.latest}`).join(' | ')}`,
      );
    await Bun.sleep(250);
  }
}

/** A real `fy`, as the owner at this machine runs it. */
function fy(...args: string[]) {
  const d = daemon as FreshDaemon;
  const child = Bun.spawn([process.execPath, FY, ...args], {
    env: {
      PATH: `${d.bin}:/usr/bin:/bin`,
      HOME: d.userHome,
      FERRETRY_TEST: process.env.FERRETRY_TEST ?? '1',
      FY_HOME: d.home,
      FY_URL: d.url,
      LANG: 'C.UTF-8',
    },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const out = new Response(child.stdout as ReadableStream).text();
  const err = new Response(child.stderr as ReadableStream).text();
  return {
    child,
    /** The exit code (or `undefined` after `ms`, with the process ended) and what it printed. */
    done: async (ms: number) => {
      const timer = setTimeout(() => child.kill('SIGTERM'), ms);
      const code = await child.exited;
      clearTimeout(timer);
      return { code, out: await out, err: await err };
    },
  };
}

async function start(tag: string, prompt: string, parent?: string): Promise<string> {
  const d = daemon as FreshDaemon;
  const started = await d.call('POST', '/v1/ferrets', {
    folder: d.project,
    harness: 'codex',
    mode: 'auto',
    runtime,
    prompt: `${tag}-GO ${prompt}`,
    ...(parent === undefined ? {} : { parent }),
  });
  expect(started.status, started.text).toBe(201);
  return started.json.id as string;
}

/** What to read when a wait does not end as it should: the model's requests, the route's own answer, the daemon's last lines. */
async function explain(id: string, ended: { code: number; out: string; err: string }): Promise<string> {
  const d = daemon as FreshDaemon;
  const route = await d.call('POST', `/v1/ferrets/${id}/waited`, { forSeconds: 5 });
  const row = await d.call('GET', `/v1/ferrets/${id}`);
  return [
    `exit ${String(ended.code)}; stdout: ${ended.out}; stderr: ${ended.err}`,
    `model: ${seen.map(s => `${s.tag}:${s.kind}`).join(' ')}`,
    `the route says: ${String(route.status)} ${route.text}`,
    `the ferret: ${row.text.slice(0, 600)}`,
    `daemon log: ${d
      .logs()
      .split('\n')
      .filter(line => /over|wait|turn-done|report/iu.test(line))
      .slice(-25)
      .join('\n')}`,
  ].join('\n');
}

const isRunning = async (id: string): Promise<boolean> => {
  const row = await (daemon as FreshDaemon).call('GET', `/v1/ferrets/${id}`);
  return row.status === 200 && !/"state":"(ended|stopped|gone)"/u.test(row.text);
};

beforeAll(async () => {
  if (skipSit) return;
  if (binary === undefined) throw new Error('CODEX_SIT_BINARY must name the pinned release');
  const codex = binary;
  model = scriptedModel();
  const port = model.port ?? 0;
  const fresh = await startFreshDaemon({
    withoutClaude: true,
    clientBesideDaemon: `#!/bin/sh\nexec "${process.execPath}" "${FY}" "$@"\n`,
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
  });
  daemon = fresh;
  const checked = Bun.sleep(16_000);
  // Limits off, as the owner does it at the machine, so no systemd scope is ever asked for.
  await writeFile(path.join(fresh.home, 'config/limits.yaml'), 'enabled: false\n');
  for (let tries = 0, confirmed = false; !confirmed && tries < 100; tries += 1) {
    const status = await fresh.call('GET', '/v1/config/status');
    for (const item of (status.json?.pending ?? []) as { path: string; etag: string }[]) {
      if (!item.path.startsWith('limits')) continue;
      await fresh.call('POST', '/v1/config/confirm', { path: item.path, etag: item.etag });
      confirmed = true;
    }
    if (!confirmed) await Bun.sleep(300);
  }
  const staged = await fresh.call('POST', '/v1/runtimes/proposals', {
    change: { kind: 'setup.import', include: ['codex'] },
  });
  expect(staged.status, staged.text).toBe(200);
  const applied = await fresh.call('POST', `/v1/runtimes/proposals/${String(staged.json.id)}/apply`, {});
  expect(applied.status, applied.text).toBe(200);
  await checked;
  runtime = ((await fresh.call('GET', '/v1/runtimes')).json.runtimes as { name: string }[])[0]?.name ?? '';
  lead = await start('LEAD', 'hello');
  await eventually('the lead answered', () => kindsOf('LEAD').length >= 1);
});

afterAll(async () => {
  await daemon?.stop();
  model?.stop(true);
});

describe('a helper whose turn ended without done, the whole way (SIT)', () => {
  test.skipIf(skipSit)(
    'asks ONCE, and fy wait ends with 4 and the words of the answer; the helper still runs',
    async () => {
      const id = await start('HELPER-1', 'say hi', lead);
      const wait = fy('wait', id);
      const ended = await wait.done(120_000);
      expect(ended.code, await explain(id, ended)).toBe(4);
      expect(ended.out).toContain('of HELPER-1');
      expect(questionsOf('HELPER-1')).toBe(1);
      // Nothing more is asked of a helper that is left alone.
      await Bun.sleep(20_000);
      expect(questionsOf('HELPER-1')).toBe(1);
      expect(await isRunning(id)).toBe(true);
    },
  );

  test.skipIf(skipSit)('is told "done" by the helper itself: fy wait ends with 0', async () => {
    modes.set('HELPER-2', 'done');
    const id = await start('HELPER-2', 'say hi', lead);
    const ended = await fy('wait', id).done(180_000);
    expect(ended.code, await explain(id, ended)).toBe(0);
    expect(questionsOf('HELPER-2')).toBe(1);
  });

  test.skipIf(skipSit)(
    'waits while a background command runs: no question for 30 s after the end of the turn',
    async () => {
      const id = await start('HELPER-3', 'BG_GO', lead);
      const wait = fy('wait', id);
      // The turn's own end: the answer that follows the command's first output.
      await eventually('the command started and the turn answered', () => kindsOf('HELPER-3').length >= 2);
      const endedAt = Date.now();
      await Bun.sleep(30_000);
      expect(questionsOf('HELPER-3'), 'a question came while the command was still running').toBe(0);
      expect(Date.now() - endedAt).toBeGreaterThanOrEqual(30_000);
      const ended = await wait.done(150_000);
      expect(ended.code, await explain(id, ended)).toBe(4);
      expect(questionsOf('HELPER-3')).toBe(1);
    },
  );

  test.skipIf(skipSit)('asks again after fy send, and only once the new turn has ended', async () => {
    const id = await start('HELPER-4', 'say hi', lead);
    const first = await fy('wait', id).done(180_000);
    expect(first.code, await explain(id, first)).toBe(4);
    expect(kindsOf('HELPER-4')).toEqual(['first', 'question']);
    const sent = await fy('send', id, 'GO_ON please').done(60_000);
    expect(sent.code, `${sent.out}\n${sent.err}`).toBe(0);
    const second = await fy('wait', id).done(180_000);
    expect(second.code, await explain(id, second)).toBe(4);
    // The new question comes after the answer to the message, never before.
    expect(kindsOf('HELPER-4')).toEqual(['first', 'question', 'again', 'question']);
  });

  test.skipIf(skipSit)(
    'is not asked a second time when the daemon restarts between the question and its answer',
    async () => {
      modes.set('HELPER-5', 'hold');
      const id = await start('HELPER-5', 'say hi', lead);
      const early = fy('wait', id);
      await eventually('the question reached the model', () => questionsOf('HELPER-5') >= 1);
      await (daemon as FreshDaemon).restart();
      early.child.kill('SIGTERM');
      await early.done(10_000);
      // The held answer is given HOLD_MS after the question; its turn then ends and is reported.
      await Bun.sleep(HOLD_MS + 5_000);
      const ended = await fy('wait', id).done(240_000);
      expect(ended.code, await explain(id, ended)).toBe(4);
      await Bun.sleep(30_000);
      expect(questionsOf('HELPER-5')).toBe(1);
    },
  );
});
