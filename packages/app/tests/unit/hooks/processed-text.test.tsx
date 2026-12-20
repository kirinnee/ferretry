import { afterEach, beforeAll, expect, test } from 'bun:test';
import { HookBus } from '../../../src/hooks/bus.ts';
import { ProcessedText, Spans, usePostProcessed } from '../../../src/hooks/processed-text.tsx';
import type { LoadedPlugin } from '../../../src/loading/daemon-loader.ts';
import { ShellContext, type ShellModel } from '../../../src/shell/context.tsx';
import { mount, type Mounted, registerDom } from '../../support/dom.ts';
import { entry, HASH_A, withClient } from '../loading/support.ts';

beforeAll(registerDom);
let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const plugin: LoadedPlugin = {
  entry: entry('notes', withClient('notes', HASH_A)),
  resolution: { kind: 'fetched', hash: HASH_A, code: 'x', from: 'daemon' },
  described: { title: 'notes', panels: [], hooks: { postProcessing: [{ id: 'tidy', on: 'ferret-message' }] } } as never,
};

function shellWith(bus: HookBus): ShellModel {
  return {
    runtime: {
      hooks: bus,
      loading: { subscribe: () => () => undefined, version: () => 0, plugins: () => [plugin] },
    },
  } as never;
}

const settleAll = async (): Promise<void> => {
  for (let index = 0; index < 5; index += 1) await new Promise(resolve => setTimeout(resolve, 2));
};

test('spans draw as text and external links, never markup', async () => {
  view = await mount(
    <Spans
      spans={[
        { kind: 'text', text: 'read <b>this</b> at ' },
        { kind: 'link', text: 'the docs', href: 'https://example.com/a' },
      ]}
    />,
  );
  expect(view.container.querySelector('b')).toBeNull();
  expect(view.container.textContent).toBe('read <b>this</b> at the docs');
  const link = view.container.querySelector('a');
  expect(link?.getAttribute('href')).toBe('https://example.com/a');
  expect(link?.getAttribute('rel')).toBe('noopener noreferrer');
});

test('with no shell the original is drawn untouched', async () => {
  view = await mount(
    <ProcessedText daemon="d" target="ferret-message" text="raw">
      original
    </ProcessedText>,
  );
  expect(view.container.textContent).toBe('original');
});

test('the original is drawn at once and replaced when a plugin answers; a silent plugin leaves it', async () => {
  const bus = new HookBus();
  bus.attach('d', 'notes', {
    post: request => {
      if (request.hook === 'post-process') bus.answer(request.id, [{ kind: 'text', text: `tidied ${request.text}` }]);
    },
  });
  view = await mount(
    <ShellContext.Provider value={shellWith(bus)}>
      <ProcessedText daemon="d" target="ferret-message" text="raw">
        original
      </ProcessedText>
    </ShellContext.Provider>,
  );
  await settleAll();
  expect(view.container.textContent).toBe('tidied raw');
  await view.unmount();

  const silent = new HookBus();
  silent.attach('d', 'notes', { post: () => undefined });
  view = await mount(
    <ShellContext.Provider value={shellWith(silent)}>
      <ProcessedText daemon="d" target="terminal-output" text="raw">
        original
      </ProcessedText>
    </ShellContext.Provider>,
  );
  await settleAll();
  expect(view.container.textContent).toBe('original');
});

test('a plugin not alive, no daemon, or an unrelated target changes nothing', async () => {
  function Probe({
    daemon,
    target,
  }: {
    readonly daemon: string | undefined;
    readonly target: 'agenda-text' | 'ferret-message';
  }) {
    const spans = usePostProcessed(daemon, target, 'raw');
    return <p>{spans === undefined ? 'none' : 'some'}</p>;
  }
  view = await mount(
    <ShellContext.Provider value={shellWith(new HookBus())}>
      <Probe daemon="d" target="ferret-message" />
      <Probe daemon={undefined} target="ferret-message" />
      <Probe daemon="d" target="agenda-text" />
    </ShellContext.Provider>,
  );
  await settleAll();
  expect([...view.container.querySelectorAll('p')].map(node => node.textContent)).toEqual(['none', 'none', 'none']);
});
