import { afterEach, beforeEach, expect, test } from 'bun:test';
import { type HookAttachment, HookBus, type HookRequest } from '../../../src/hooks/bus.ts';
import { MAX_TEXT_FOR_PLUGIN, plainTextOf, postProcess, postProcessBy } from '../../../src/hooks/post-process.ts';
import { MAX_PROCESSORS, processorsFor } from '../../../src/hooks/processors.ts';
import type { LoadedPlugin } from '../../../src/loading/daemon-loader.ts';
import { entry, HASH_A, withClient } from '../loading/support.ts';
import { installManualClock, type ManualClock } from '../../../src/testing/manual-clock.ts';

let clock: ManualClock;
beforeEach(() => {
  clock = installManualClock();
});
afterEach(() => clock.restore());
/** Moves the page clock until `work` settles: a silent plugin's limit runs out with no real wait. */
const running = async <T>(work: Promise<T>): Promise<T> => {
  let done = false;
  void work.finally(() => {
    done = true;
  });
  while (!done) {
    clock.advance(10);
    await new Promise(resolve => setImmediate(resolve));
  }
  return work;
};

const plugin = (id: string, hooks: object | undefined, over: Partial<LoadedPlugin> = {}): LoadedPlugin => ({
  entry: entry(id, withClient(id, HASH_A)),
  resolution: { kind: 'fetched', hash: HASH_A, code: 'x', from: 'daemon' },
  described: { title: id, panels: [], ...(hooks === undefined ? {} : { hooks }) } as never,
  ...over,
});
const post = (id: string, on: string, order?: number) => ({ id, on, ...(order === undefined ? {} : { order }) });

test('processors are the fetched plugins that declared the target, in order, capped', () => {
  const plugins = [
    plugin('zeta', { postProcessing: [post('z', 'ferret-message'), post('t', 'terminal-output')] }),
    plugin('alpha', { postProcessing: [post('a', 'ferret-message', 3), post('b', 'ferret-message')] }),
    plugin('none', undefined),
    plugin('broken', undefined, { described: { failed: 'x' } }),
    plugin('own', { postProcessing: [post('o', 'ferret-message')] }, { resolution: { kind: 'bundled', hash: HASH_A } }),
    plugin('many', { postProcessing: Array.from({ length: 8 }, (_, index) => post(`m${index}`, 'ferret-message', 9)) }),
  ];
  const got = processorsFor(plugins, 'ferret-message').map(item => `${item.plugin}.${item.decl}`);
  expect(got).toEqual(['alpha.b', 'zeta.z', 'alpha.a', 'many.m0']);
  expect(got).toHaveLength(MAX_PROCESSORS);
});

function bus(answer: (request: HookRequest, mine: HookAttachment) => void) {
  const b = new HookBus();
  const asked: HookRequest[] = [];
  const mine = new Map<string, HookAttachment>();
  for (const id of ['one', 'two'])
    mine.set(
      id,
      b.attach('d', id, {
        post: request => {
          asked.push(request);
          answer(request, mine.get(id) as HookAttachment);
        },
      }),
    );
  return { b, asked };
}
const one = { plugin: 'one', decl: 'x' };
const two = { plugin: 'two', decl: 'y' };

test('each processor is given the plain text of what the one before made, and the last good result stands', async () => {
  const { b, asked } = bus((request, hub) => {
    if (request.hook !== 'post-process') return;
    hub.answer(
      request.id,
      request.decl === 'x'
        ? [
            { kind: 'text', text: 'see ' },
            { kind: 'link', text: 'docs', href: 'https://example.com' },
          ]
        : [{ kind: 'text', text: request.text.toUpperCase() }],
    );
  });
  const spans = await postProcess(b, 'd', [one, two], 'see docs');
  expect(asked.map(request => (request.hook === 'post-process' ? request.text : ''))).toEqual(['see docs', 'see docs']);
  expect(spans).toEqual([{ kind: 'text', text: 'SEE DOCS' }]);
  expect(
    plainTextOf([
      { kind: 'text', text: 'a' },
      { kind: 'link', text: 'b', href: 'https://e.com/' },
    ]),
  ).toBe('ab');
});

test('a processor that does not answer is skipped; with none answering the original stands', async () => {
  const silent = bus(() => undefined);
  expect(await running(postProcess(silent.b, 'd', [one, two], 'raw', Date.now, 20))).toBeUndefined();
  const second = bus((request, hub) => {
    if (request.hook === 'post-process' && request.decl === 'y') hub.answer(request.id, [{ kind: 'text', text: 'ok' }]);
  });
  expect(await running(postProcess(second.b, 'd', [one, two], 'raw'))).toEqual([{ kind: 'text', text: 'ok' }]);
});

test('the whole batch shares one budget, and empty or very long text is never sent', async () => {
  const silent = bus(() => undefined);
  let clock = 0;
  const now = () => {
    clock += 100;
    return clock;
  };
  expect(await running(postProcess(silent.b, 'd', [one, two], 'raw', now, 150))).toBeUndefined();
  expect(silent.asked.length).toBeLessThanOrEqual(1);
  expect(await postProcess(silent.b, 'd', [one], '')).toBeUndefined();
  expect(await postProcess(silent.b, 'd', [one], 'x'.repeat(MAX_TEXT_FOR_PLUGIN + 1))).toBeUndefined();
});

test('it says which plugins made the result, each once, and a plugin that said nothing is not named', async () => {
  // `one` hands the same words back (no change: not named); `two` changes them.
  const { b } = bus((request, hub) => {
    if (request.hook !== 'post-process') return;
    hub.answer(request.id, [{ kind: 'text', text: request.decl === 'x' ? request.text : request.text.toUpperCase() }]);
  });
  const made = await postProcessBy(b, 'd', [one, two], 'raw');
  expect(made?.by).toEqual([two.plugin]);
  // Nobody changed anything: the original stands, and nobody is named.
  const same = bus((request, hub) => {
    if (request.hook === 'post-process') hub.answer(request.id, [{ kind: 'text', text: request.text }]);
  });
  expect(await postProcessBy(same.b, 'd', [one, two], 'raw')).toBeUndefined();
  const silent = bus(() => undefined);
  expect(await running(postProcessBy(silent.b, 'd', [one, two], 'raw', Date.now, 20))).toBeUndefined();
});
