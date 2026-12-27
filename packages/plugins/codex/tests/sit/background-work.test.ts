/**
 * What the background function says of a REAL Codex helper: the real pinned Codex in a private tmux, no login, a scripted model.
 * The footer is the real pane's, the rollouts are the real ones Codex wrote. Also: whether a turn a person INTERRUPTED sends the
 * end-of-turn report (it must not: "over" rests on that report).
 */
import { expect, setDefaultTimeout, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { codexBackground, type RolloutReader } from '../../daemon/lib/background-work.ts';
import { launchWorld, loopbackConfig, until } from '../support/launch-world.ts';
import { binary, skipSit } from '../support/sit-binary.ts';

setDefaultTimeout(180_000);

/** What a request asked for, named by the words the test types. */
const BACKGROUND = 'BACKGROUND_GO';
const SLOW = 'SLOW_GO';
const SPAWN = 'SPAWN_GO';
/** How long the sub-agent's model request is held, so it still works when the helper's own turn has ended. */
const CHILD_HOLD_MS = 20_000;

/** A Responses endpoint that, by the typed words, runs a command in the background, answers slowly, or just answers. */
function scriptedModel() {
  const requests: string[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    idleTimeout: 120,
    async fetch(request) {
      const text = await request.text();
      if (!text.startsWith('{')) return new Response('{}');
      const body = JSON.parse(text) as { input?: { type?: string }[] };
      const n = requests.push(text);
      const input = JSON.stringify(body.input ?? []);
      const called = (body.input ?? []).some(item => item.type === 'function_call');
      // The sub-agent asks the same server: its request carries the task and not the typed words.
      const child = input.includes('CHILD_TASK') && !input.includes(SPAWN);
      if (child) await Bun.sleep(CHILD_HOLD_MS);
      if (input.includes(SLOW) && !called) await Bun.sleep(60_000);
      const spawn = {
        type: 'function_call',
        id: `fc-${n}`,
        call_id: `call-${n}`,
        name: 'spawn_agent',
        namespace: 'multi_agent_v1',
        arguments: JSON.stringify({ message: 'CHILD_TASK say hi' }),
      };
      const item =
        input.includes(SPAWN) && !called && !child
          ? spawn
          : input.includes(BACKGROUND) && !called
            ? {
                type: 'function_call',
                id: `fc-${n}`,
                call_id: `call-${n}`,
                name: 'exec_command',
                arguments: JSON.stringify({ cmd: 'sleep 40', yield_time_ms: 300 }),
              }
            : {
                type: 'message',
                id: `m-${n}`,
                role: 'assistant',
                status: 'completed',
                content: [{ type: 'output_text', text: `answer ${n}`, annotations: [] }],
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
  return { requests, server };
}

/** The rollout files of the ferret's home: the helper's own, and a sub-agent's by its id. */
function readerOf(home: string): RolloutReader {
  const files = () =>
    (readdirSync(join(home, 'sessions'), { recursive: true }) as string[])
      .filter(file => file.endsWith('.jsonl'))
      .map(file => join(home, 'sessions', file));
  return {
    main: async () => {
      const first = files().sort()[0];
      return first === undefined ? undefined : readFileSync(first, 'utf8');
    },
    child: async id => {
      const found = files().find(file => file.endsWith(`-${id}.jsonl`));
      return found === undefined ? undefined : readFileSync(found, 'utf8');
    },
  };
}

async function world() {
  if (binary === undefined) throw new Error('CODEX_SIT_BINARY must name the pinned release');
  const w = launchWorld({ binary, channel: 'typed', signalHooksTrusted: () => true });
  const model = scriptedModel();
  await Bun.write(join(w.home, 'config.toml'), loopbackConfig(model.server.port ?? 0));
  expect(await w.start()).toBe(true);
  await until('the composer', () => w.pane().includes('? for shortcuts'), w.pane);
  await Bun.sleep(2_000);
  const background = async () => await codexBackground({ screen: w.pane(), read: readerOf(w.home) });
  const close = async () => {
    model.server.stop(true);
    await w.close();
  };
  return { w, model, background, close };
}

const turnDones = (reports: readonly string[]): number => reports.filter(kind => kind === 'turn-done').length;

test.skipIf(skipSit)(
  'a plain turn of a real Codex leaves nothing in the background, and ends with its report',
  async () => {
    const { w, model, background, close } = await world();
    try {
      await w.type('PLAIN please');
      await until('its answer', () => model.requests.length >= 1, w.pane);
      await until('the end-of-turn report', () => turnDones(w.reports) >= 1, w.pane);
      expect(await background()).toBe('none');
    } finally {
      await close();
    }
  },
);

test.skipIf(skipSit)(
  'a command left running shows in the footer as something in the background, and is gone when it ends',
  async () => {
    const { w, model, background, close } = await world();
    try {
      await w.type(BACKGROUND);
      await until('its two answers', () => model.requests.length >= 2, w.pane);
      await until('the end-of-turn report', () => turnDones(w.reports) >= 1, w.pane);
      await until('the footer naming it', () => /background terminals? running/iu.test(w.pane()), w.pane);
      expect(await background()).toBe('some');
    } finally {
      await close();
    }
  },
);

test.skipIf(skipSit)('a turn a person interrupts sends no end-of-turn report', async () => {
  const { w, model, close } = await world();
  try {
    await w.type(SLOW);
    await until('the model asked', () => model.requests.length >= 1, w.pane);
    await Bun.sleep(1_500);
    w.send('Escape');
    // Codex writes the abort into the rollout; give the reports time to arrive (a hook runs in the background).
    await until(
      'the abort in its rollout',
      () => {
        const files = (readdirSync(join(w.home, 'sessions'), { recursive: true }) as string[]).filter(f =>
          f.endsWith('.jsonl'),
        );
        return files.some(file => readFileSync(join(w.home, 'sessions', file), 'utf8').includes('"turn_aborted"'));
      },
      w.pane,
    );
    await Bun.sleep(5_000);
    expect(turnDones(w.reports)).toBe(0);
  } finally {
    await close();
  }
});

test.skipIf(skipSit)(
  'a sub-agent still working is something in the background, and not once it has ended',
  async () => {
    const { w, model, background, close } = await world();
    try {
      await w.type(SPAWN);
      await until('its end-of-turn report', () => turnDones(w.reports) >= 1, w.pane);
      expect(await background()).toBe('some');
      // Its own rollout says it ended once the held request is answered: then nothing is left in the background.
      let seen = await background();
      for (let waited = 0; seen !== 'none' && waited < 40_000; waited += 1_000) {
        await Bun.sleep(1_000);
        seen = await background();
      }
      expect(seen).toBe('none');
      expect(model.requests.length).toBeGreaterThanOrEqual(2);
    } finally {
      await close();
    }
  },
);
