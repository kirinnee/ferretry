/**
 * What a stop of a WRITING Codex stands on, asked of the REAL pinned Codex in a private tmux, no login, with a model that
 * writes its answer line by line. While it writes the screen shows no work, so only its own log says that the turn runs;
 * one Escape cuts the answer, the log says so, and what a person had typed in the box is still there.
 */
import { expect, setDefaultTimeout, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { lastTurnOf, rolloutRows } from '../../daemon/lib/background-work.ts';
import { launchWorld, loopbackConfig, until } from '../support/launch-world.ts';
import { binary, skipSit } from '../support/sit-binary.ts';

setDefaultTimeout(120_000);

const LINES = 300;
const LINE_MS = 100;

/** A Responses endpoint that writes one line of its answer every 100 ms, and knows when its reader went away. */
function writingModel() {
  const seen = { lines: 0, cut: false };
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    idleTimeout: 120,
    async fetch(request) {
      if (!(await request.text()).startsWith('{')) return new Response('{}');
      const response = { id: 'r-1', object: 'response', created_at: 1, model: 'fake-model' };
      const item = { type: 'message', id: 'm-1', role: 'assistant' };
      let timer: ReturnType<typeof setInterval> | undefined;
      const stop = () => {
        clearInterval(timer);
        seen.cut ||= seen.lines < LINES;
      };
      request.signal.addEventListener('abort', stop);
      const body = new ReadableStream({
        start(controller) {
          const put = (event: { readonly type: string }) =>
            controller.enqueue(new TextEncoder().encode(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`));
          const at = { item_id: 'm-1', output_index: 0, content_index: 0 };
          put({ type: 'response.created', response: { ...response, status: 'in_progress', output: [] } } as never);
          put({
            type: 'response.output_item.added',
            output_index: 0,
            item: { ...item, status: 'in_progress', content: [] },
          } as never);
          put({
            type: 'response.content_part.added',
            ...at,
            part: { type: 'output_text', text: '', annotations: [] },
          } as never);
          let text = '';
          timer = setInterval(() => {
            seen.lines += 1;
            const delta = `- line ${seen.lines} of a long answer\n`;
            text += delta;
            put({ type: 'response.output_text.delta', ...at, delta } as never);
            if (seen.lines < LINES) return;
            clearInterval(timer);
            const done = { ...item, status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] };
            const usage = { input_tokens: 10, output_tokens: 1, total_tokens: 11 };
            put({ type: 'response.output_item.done', output_index: 0, item: done } as never);
            put({
              type: 'response.completed',
              response: { ...response, status: 'completed', output: [done], usage },
            } as never);
            controller.close();
          }, LINE_MS);
        },
        cancel: stop,
      });
      return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
    },
  });
  return { seen, server };
}

test.skipIf(skipSit)(
  'a Codex that writes its answer shows no work, its log says that the turn runs, and one Escape cuts it off',
  async () => {
    if (binary === undefined) throw new Error('CODEX_SIT_BINARY must name the pinned release');
    const w = launchWorld({ binary, channel: 'typed', signalHooksTrusted: () => true });
    const model = writingModel();
    try {
      await Bun.write(join(w.home, 'config.toml'), loopbackConfig(model.server.port ?? 0));
      expect(await w.start()).toBe(true);
      await until('the composer', () => w.pane().includes('? for shortcuts'), w.pane);
      await Bun.sleep(2_000);
      const log = () => {
        const file = (readdirSync(join(w.home, 'sessions'), { recursive: true }) as string[]).find(name =>
          name.endsWith('.jsonl'),
        );
        return file === undefined
          ? undefined
          : lastTurnOf(rolloutRows(readFileSync(join(w.home, 'sessions', file), 'utf8')));
      };
      await w.type('please write');
      await until('the answer on the screen', () => /line 5 of/u.test(w.pane()), w.pane);
      w.send('-l', 'half a line');
      await until('the words in the box', () => w.pane().includes('half a line'), w.pane);

      expect({ work: /esc to interrupt/iu.test(w.pane()), log: log() }).toEqual({ work: false, log: 'started' });

      w.send('Escape');
      await until('the stream cut', () => model.seen.cut, w.pane);
      await until('the abort in its log', () => log() === 'aborted', w.pane);
      expect(model.seen.lines).toBeLessThan(LINES);
      expect(w.pane()).toContain('half a line');
    } finally {
      model.server.stop(true);
      await w.close();
    }
  },
);
