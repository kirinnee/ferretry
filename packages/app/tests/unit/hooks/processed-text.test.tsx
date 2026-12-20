import { afterEach, beforeAll, expect, test } from 'bun:test';
import { type HookAttachment, HookBus } from '../../../src/hooks/bus.ts';
import { ProcessedText, Spans, usePostProcessed, wordsShowHost } from '../../../src/hooks/processed-text.tsx';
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
  // The words "the docs" do not show where the link goes, so its real host is written beside it.
  expect(view.container.textContent).toBe('read <b>this</b> at the docs (example.com)');
  expect(view.container.querySelector('[data-plugin-link-host]')?.textContent).toBe(' (example.com)');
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
  const held: { mine?: HookAttachment } = {};
  held.mine = bus.attach('d', 'notes', {
    post: request => {
      if (request.hook === 'post-process')
        held.mine?.answer(request.id, [{ kind: 'text', text: `tidied ${request.text}` }]);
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
  expect(view.container.querySelector('[data-plugin-processed]')?.textContent).toBe('tidied raw(notes)');
  // The app says, in its own mark, that a plugin changed this and which one.
  expect(view.container.querySelector('[data-plugin-processed]')?.getAttribute('data-plugin-processed')).toBe('notes');
  expect(view.container.querySelector('[data-plugin-mark]')?.textContent).toBe('(notes)');
  expect(view.container.querySelector('[data-plugin-mark]')?.getAttribute('title')).toContain('plugin notes');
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

test('a link whose words already show its host adds nothing, and a look-alike host is shown as it really is', async () => {
  view = await mount(
    <Spans
      spans={[
        { kind: 'link', text: 'example.com/docs', href: 'https://example.com/docs' },
        { kind: 'link', text: 'example.com', href: 'https://xn--exmple-cua.com/' },
      ]}
    />,
  );
  const hosts = [...view.container.querySelectorAll('[data-plugin-link-host]')].map(node => node.textContent);
  expect(hosts).toEqual([' (xn--exmple-cua.com)']);
  for (const anchor of view.container.querySelectorAll('a')) {
    expect(anchor.getAttribute('rel')).toBe('noopener noreferrer');
    expect(anchor.className).not.toContain('btn');
    expect(anchor.getAttribute('role')).toBeNull();
  }
});

test('the words only show the host when they ARE the host, not when they merely mention it', async () => {
  const same = [
    'github.com',
    'GitHub.com',
    'https://github.com',
    'github.com/login',
    'https://github.com/a?b=1',
    '  github.com  ',
  ];
  for (const words of same) expect(wordsShowHost(words, 'github.com'), words).toBe(true);
  const different = [
    'github.com/login?to=evil.io',
    'github.com/evil.io',
    'https://github.com@evil.io',
    'github.com.evil.io',
    'login at github.com',
    'the docs',
    '',
  ];
  for (const words of different) expect(wordsShowHost(words, 'evil.io'), words).toBe(false);
  expect(wordsShowHost('github.com.evil.io', 'github.com')).toBe(false);
  // A look-alike letter (Cyrillic "а") reads as the host but spells another one: it never counts as showing it.
  const lookAlike = 'аpple.com';
  expect(new URL(`https://${lookAlike}`).host, 'the link and the words share one punycode host').toBe(
    'xn--pple-43d.com',
  );
  expect(wordsShowHost(lookAlike, 'xn--pple-43d.com')).toBe(false);
  expect(wordsShowHost('https://аpple.com/login', 'xn--pple-43d.com')).toBe(false);
  expect(wordsShowHost('apple.com', 'apple.com')).toBe(true);
  expect(wordsShowHost('https://github.com@evil.io', 'evil.io'), 'user info makes the words misleading').toBe(false);
  view = await mount(
    <Spans spans={[{ kind: 'link', text: 'github.com/login?to=evil.io', href: 'https://evil.io/' }]} />,
  );
  expect(view.container.querySelector('[data-plugin-link-host]')?.textContent).toBe(' (evil.io)');
});

test('a copy of the drawing puts the ORIGINAL text on the clipboard, and a selection running on past it is left alone', async () => {
  const bus = new HookBus();
  const held: { mine?: HookAttachment } = {};
  held.mine = bus.attach('d', 'notes', {
    post: request => {
      if (request.hook === 'post-process') held.mine?.answer(request.id, [{ kind: 'text', text: 'TIDIED' }]);
    },
  });
  view = await mount(
    <ShellContext.Provider value={shellWith(bus)}>
      <p data-after="">after</p>
      <ProcessedText daemon="d" target="ferret-message" text="the original words">
        original
      </ProcessedText>
    </ShellContext.Provider>,
  );
  await settleAll();
  const processed = view.container.querySelector('[data-plugin-processed]') as HTMLElement;
  expect(processed.textContent).toBe('TIDIED(notes)');
  const copy = (): { data: Map<string, string>; prevented: boolean } => {
    const data = new Map<string, string>();
    const event = new window.Event('copy', { bubbles: true, cancelable: true }) as unknown as ClipboardEvent;
    Object.defineProperty(event, 'clipboardData', {
      value: { setData: (type: string, value: string) => data.set(type, value) },
    });
    processed.dispatchEvent(event);
    return { data, prevented: event.defaultPrevented };
  };
  const select = (from: Node, to: Node): void => {
    const range = document.createRange();
    range.setStart(from, 0);
    range.setEnd(to, to.textContent?.length ?? 0);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  };
  const inside = processed.firstChild?.firstChild as Node;
  select(inside, inside);
  const inner = copy();
  expect(inner.data.get('text/plain')).toBe('the original words');
  expect(inner.prevented).toBe(true);
  select(inside, view.container.querySelector('[data-after]')?.firstChild as Node);
  const wide = copy();
  expect(wide.data.size).toBe(0);
  expect(wide.prevented).toBe(false);
});

test('approval text is never sent to a processor, whatever the plugin offers', async () => {
  const bus = new HookBus();
  const asked: string[] = [];
  bus.attach('d', 'notes', { post: request => asked.push(request.hook) });
  view = await mount(
    <ShellContext.Provider value={shellWith(bus)}>
      <ProcessedText approval daemon="d" target="ferret-message" text="Allow rm -rf?">
        approval as it is
      </ProcessedText>
    </ShellContext.Provider>,
  );
  await settleAll();
  expect(asked).toEqual([]);
  expect(view.container.textContent).toBe('approval as it is');
});
