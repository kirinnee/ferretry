import { afterEach, describe, expect, test } from 'bun:test';
import type { RunnerHandle } from '@ferretry/core-ferrets/contract';
import { FERRET, until, type World, world } from '../support/world.ts';

/** `<cli> --acp [options]` (GitHub Copilot's shape): a real child streams chunks and they reach the draft and the transcript. */
const WRAPPER = new URL('../fixtures/fake-copilot-acp', import.meta.url).pathname;
const worlds: World[] = [];
const handles: [World, RunnerHandle][] = [];
afterEach(async () => {
  for (const [made, handle] of handles.splice(0)) await made.runner.stop(handle, 'now').catch(() => undefined);
  for (const made of worlds.splice(0)) await made.done();
});
const chunk = (text: string) => ({ update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } });

describe('a flag-mode agent (copilot --acp)', () => {
  test('streams two or more chunks that grow the reply draft, and the finished reply lands in the transcript', async () => {
    const w = await world();
    worlds.push(w);
    w.runner.trust([WRAPPER]);
    w.runner.trustEnvironment(['COPILOT_HOME']);
    const spec = await w.spec(
      { prompts: [[chunk('Hel'), { wait: 60 }, chunk('lo, '), { wait: 60 }, chunk('world'), { end: 'end_turn' }]] },
      {},
      [
        'env',
        '-u',
        'GH_TOKEN',
        'COPILOT_HOME=/tmp/x',
        WRAPPER,
        '--acp',
        '--no-auto-update',
        '--secret-env-vars=COPILOT_GITHUB_TOKEN',
        '--no-ask-user',
        '--yolo',
        '--model',
        'gpt-6',
        '--effort',
        'high',
      ],
    );
    const started = await w.runner.start(spec);
    if (!started.ok) throw new Error(`start refused: ${started.error}\n${w.logLines()}`);
    handles.push([w, started.value.handle]);
    const seen: string[] = [];
    const watch = setInterval(() => {
      const now = w.runner.draft(FERRET)?.text;
      if (now !== undefined && seen.at(-1) !== now) seen.push(now);
    }, 5);
    await w.runner.deliver(started.value.handle, { text: 'hi' });
    await until(async () => (await w.records()).some(record => record.kind === 'assistant'));
    clearInterval(watch);
    // At least two growing states were seen, each a prefix of the next, before the message landed.
    expect(seen.length).toBeGreaterThanOrEqual(2);
    expect(seen.every((text, index) => index === 0 || text.startsWith(seen[index - 1] as string))).toBe(true);
    expect((await w.records()).find(record => record.kind === 'assistant')).toMatchObject({ text: 'Hello, world' });
  });

  test('a listener flag or an unknown option is refused before anything starts', async () => {
    const w = await world();
    worlds.push(w);
    w.runner.trust([WRAPPER]);
    for (const extra of [['--port', '3000'], ['--allow-all'], ['--model']]) {
      const refused = await w.runner.start(await w.spec({}, {}, ['env', WRAPPER, '--acp', ...extra]));
      expect(refused.ok).toBe(false);
    }
    expect(w.started()).toEqual([]);
  });
});
