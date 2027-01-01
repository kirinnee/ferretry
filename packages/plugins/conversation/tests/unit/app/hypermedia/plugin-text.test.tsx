/**
 * Plugins and a message (call site `ferret-message`, and `agenda-text`): only the PROSE of a FINISHED message that has been on
 * screen is ever offered to a plugin; code, a link's address and an interactive part never are; a plugin that is slow or fails
 * leaves the words exactly as they were; and each changed text says which plugin changed it.
 */
import { pageClock } from '../../../support/app/page-clock.ts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { ReferenceSurfaceProvider, type ViewPlace } from '@ferretry/app';
import { interact, mount, ShellContext, WithViewPlace } from '@ferretry/app/testing';
import { parse } from 'durian-markdown';
import type { ReactNode } from 'react';
import { configureDurian } from '../../../../app/hypermedia/durian.ts';
import { HypermediaProse } from '../../../../app/hypermedia/hypermedia-prose.tsx';
import { PLUGIN_TEXT_INLINE_DEF, swapRunLoader, withPluginText } from '../../../../app/hypermedia/plugin-text.tsx';
import { fixture, inShell } from './surface-fixture.tsx';

configureDurian();

const FENCE = '`'.repeat(3);
const MESSAGE = [
  '# A heading',
  '',
  'Some prose with `inline code` and [a link](https://example.com/page) in it.',
  '',
  `${FENCE}ts\nconst secret = 1;\n${FENCE}`,
  '',
  `${FENCE}interactive\n@html\n<svg/>\n${FENCE}`,
  '',
  '- a list item',
].join('\n');

const PLACE = { daemon: 'd', machine: 'd', online: true } as unknown as ViewPlace;

interface Bus {
  readonly asked: string[];
  readonly available: () => boolean;
  readonly postProcess: (daemon: string, plugin: string, decl: string, text: string) => Promise<unknown>;
  readonly subscribe: () => () => void;
  readonly version: () => number;
}

const busOf = (answer: (text: string, plugin: string) => Promise<unknown> | unknown): Bus => {
  const asked: string[] = [];
  return {
    asked,
    available: () => true,
    postProcess: async (_daemon, plugin, _decl, text) => {
      asked.push(text);
      return await answer(text, plugin);
    },
    subscribe: () => () => undefined,
    version: () => 0,
  };
};

const pluginFor = (target: 'ferret-message' | 'agenda-text', id = 'notes') => ({
  entry: { id, state: 'running', version: '1', origin: 'built-in' },
  resolution: { kind: 'fetched', hash: 'h', code: 'x', from: 'daemon' },
  described: { title: 'notes', panels: [], hooks: { postProcessing: [{ id: 'tidy', on: target }] } },
});

const shout = (text: string) => [{ kind: 'text', text: text.toUpperCase() }];

const draw = async (
  bus: Bus,
  props: { readonly arriving?: boolean; readonly plugins?: 'ferret-message' | 'agenda-text'; readonly text?: string },
  target: 'ferret-message' | 'agenda-text' = 'ferret-message',
  ids: readonly string[] = ['notes'],
) => {
  const shell = {
    runtime: {
      hooks: bus,
      loading: {
        subscribe: () => () => undefined,
        version: () => 0,
        plugins: () => ids.map(id => pluginFor(target, id)),
      },
      surfaces: [],
      appHook: () => undefined,
      linkProvision: () => undefined,
      subscribe: () => () => undefined,
      version: () => 0,
    },
    plan: { panels: () => [] },
    views: { screens: new Map() },
  } as never;
  const tree = inShell(
    <ShellContext.Provider value={shell}>
      <WithViewPlace place={PLACE}>
        <ReferenceSurfaceProvider surface={fixture().surface}>
          <HypermediaProse text={props.text ?? MESSAGE} {...props} />
        </ReferenceSurfaceProvider>
      </WithViewPlace>
    </ShellContext.Provider>,
  ) as ReactNode;
  const mounted = await mount(tree as never);
  // The first message of a run waits for the Durian reader to start: wait for the answer, not a fixed time.
  for (let turn = 0; turn < 200 && bus.asked.length === 0 && !props.arriving; turn += 1) await clock.wait(3);
  for (let turn = 0; turn < 10; turn += 1) await clock.wait(3);
  return mounted;
};

let current: Awaited<ReturnType<typeof draw>> | null = null;
// A DOM without an observer counts every row as seen; the one test of "not yet on screen" puts its own in.
const setObserver = (value: unknown): void => {
  Object.defineProperty(globalThis, 'IntersectionObserver', { value, configurable: true, writable: true });
};
// The first mount installs the DOM (and its own observer): do it once now, so the reset below is the last word.
let originalObserver: PropertyDescriptor | undefined;
beforeAll(async () => {
  await (await mount(<div />)).unmount();
  // The plugin's run of prose comes from a chunk the first message asks for (plugin-text.tsx, LazyRun): bring it in now, so no first test races a slow disk against draw()'s short hand-wound waits.
  await import('../../../../app/hypermedia/plugin-run.tsx');
  originalObserver = Object.getOwnPropertyDescriptor(globalThis, 'IntersectionObserver');
});
// Other suites in this process draw parts that use the DOM's own observer: it is put back when this file is done.
afterAll(() => {
  if (originalObserver === undefined) Reflect.deleteProperty(globalThis, 'IntersectionObserver');
  else Object.defineProperty(globalThis, 'IntersectionObserver', originalObserver);
});
beforeEach(() => setObserver(undefined));
afterEach(async () => {
  await current?.unmount();
  current = null;
  setObserver(undefined);
});

const clock = pageClock();

describe('withPluginText', () => {
  const nodes = (text: string): unknown[] => {
    const doc = withPluginText(parse(text, { frontMatter: false }), 'ferret-message');
    const out: unknown[] = [];
    const walk = (value: unknown): void => {
      if (Array.isArray(value)) value.forEach(walk);
      else if (value !== null && typeof value === 'object') {
        out.push(value);
        Object.values(value).forEach(walk);
      }
    };
    walk(doc.blocks);
    return out;
  };

  it('makes each run of prose one plugin-text node, naming the kind of text', () => {
    const runs = nodes('Hello **bold** world').filter(
      (node): node is { name: string; text: string; data: { target: string } } =>
        (node as { name?: string }).name === PLUGIN_TEXT_INLINE_DEF.name,
    );
    expect(runs.map(run => run.text)).toEqual(['Hello ', 'bold', ' world']);
    expect(runs.every(run => run.data.target === 'ferret-message')).toBe(true);
  });

  it('never wraps code, a heading, a link or a part, and leaves the document it was given alone', () => {
    const doc = parse(MESSAGE, { frontMatter: false });
    const before = JSON.stringify(doc.blocks);
    const after = JSON.stringify(withPluginText(doc, 'ferret-message').blocks);
    expect(JSON.stringify(doc.blocks)).toBe(before);
    for (const never of ['const secret = 1;', '"A heading"', 'inline code', 'https://example.com/page', '<svg/>'])
      expect(after.includes(`"${PLUGIN_TEXT_INLINE_DEF.name}","text":"${never}`)).toBe(false);
    expect(after).toContain(PLUGIN_TEXT_INLINE_DEF.name);
  });
});

describe('a message offered to plugins', () => {
  it('a finished message: the prose is changed, marked with the plugin, and code, links, headings and parts are never asked', async () => {
    const bus = busOf(shout);
    current = await draw(bus, { plugins: 'ferret-message' });
    const root = current.container;
    expect(root.querySelector('[data-plugin-processed]')).not.toBeNull();
    // ONE line for the whole message, under the prose, never inside a sentence.
    const marks = root.querySelectorAll('[data-plugin-mark]');
    expect(marks).toHaveLength(1);
    expect(marks[0]?.textContent).toBe('Changed by notes');
    expect(marks[0]?.closest('[data-plugin-processed]')).toBeNull();
    expect(marks[0]?.parentElement?.lastElementChild).toBe(marks[0] as Element);
    expect(root.querySelectorAll('[data-plugin-processed]').length).toBeGreaterThan(1);
    expect(root.textContent).not.toContain('(notes)');
    expect(root.textContent).toContain('SOME PROSE WITH');
    // What a plugin was asked about is prose only.
    const everything = bus.asked.join('\n');
    expect(everything).not.toContain('const secret');
    expect(everything).not.toContain('inline code');
    expect(everything).not.toContain('example.com');
    expect(everything).not.toContain('A heading');
    expect(everything).not.toContain('svg');
    // And what is drawn there is untouched.
    expect(root.querySelector('pre')?.textContent).toContain('const secret = 1;');
    expect(root.querySelector('a[href="https://example.com/page"]')?.textContent).toBe('a link');
    expect(root.querySelector('h1')?.textContent).toContain('A heading');
  });

  it('names the plugins that changed it: two, three, and never one that changed nothing', async () => {
    const lines: string[] = [];
    for (const ids of [
      ['emoji', 'notes'],
      ['emoji', 'notes', 'third'],
    ]) {
      // Each plugin sees the one before it, so each makes its own change (a plugin that repeats a change is no change).
      const bus = busOf((text, plugin) => [
        { kind: 'text', text: `${text}${plugin === 'emoji' ? '!' : plugin === 'notes' ? '?' : '.'}` },
      ]);
      const mounted = await draw(
        bus,
        { plugins: 'ferret-message', text: 'A plain description.' },
        'ferret-message',
        ids,
      );
      lines.push(mounted.container.querySelector('[data-plugin-mark]')?.textContent ?? '');
      await mounted.unmount();
    }
    expect(lines).toEqual(['Changed by emoji and notes', 'Changed by emoji and 2 more']);
    // `emoji` hands the words back unchanged: only `notes` is named.
    const bus = busOf((text, plugin) => (plugin === 'emoji' ? [{ kind: 'text', text }] : shout(text)));
    current = await draw(bus, { plugins: 'ferret-message', text: 'A plain description.' }, 'ferret-message', [
      'emoji',
      'notes',
    ]);
    expect(current.container.querySelector('[data-plugin-mark]')?.textContent).toBe('Changed by notes');
  });

  it('draws no line, and reserves no room, when no plugin changed anything', async () => {
    const bus = busOf((text: string) => [{ kind: 'text', text }]);
    current = await draw(bus, { plugins: 'ferret-message' });
    expect(bus.asked.length).toBeGreaterThan(0);
    expect(current.container.querySelector('[data-plugin-mark]')).toBeNull();
    expect(current.container.querySelector('[data-plugin-processed]')).toBeNull();
  });

  it('a message still arriving is never offered', async () => {
    const bus = busOf(shout);
    current = await draw(bus, { plugins: 'ferret-message', arriving: true });
    expect(bus.asked).toEqual([]);
    expect(current.container.querySelector('[data-plugin-processed]')).toBeNull();
    expect(current.container.textContent).toContain('Some prose with');
  });

  it('a surface that did not ask for plugins is never offered', async () => {
    const bus = busOf(shout);
    current = await draw(bus, {});
    expect(bus.asked).toEqual([]);
  });

  it('a row that has not been on screen is not offered until it is', async () => {
    // The row and the interactive part in it both look: each is told.
    const seen: ((entries: { isIntersecting: boolean }[]) => void)[] = [];
    // A minimal stand-in for the browser's observer: it reports nothing until the test says the row is on screen.
    setObserver(
      class {
        constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
          seen.push(callback);
        }
        observe(): void {}
        disconnect(): void {}
      },
    );
    const bus = busOf(shout);
    current = await draw(bus, { plugins: 'ferret-message' });
    expect(bus.asked).toEqual([]);
    await interact(() => seen.forEach(each => void each([{ isIntersecting: true }])));
    for (let turn = 0; turn < 8; turn += 1) await clock.wait(3);
    expect(bus.asked.length).toBeGreaterThan(0);
  });

  it('a plugin that fails or says nothing leaves the original words, with no mark', async () => {
    for (const answer of [
      () => {
        throw new Error('boom');
      },
      () => undefined,
    ]) {
      const bus = busOf(answer);
      current = await draw(bus, { plugins: 'ferret-message' });
      expect(bus.asked.length).toBeGreaterThan(0);
      expect(current.container.querySelector('[data-plugin-processed]')).toBeNull();
      expect(current.container.textContent).toContain('Some prose with');
      await current.unmount();
      current = null;
    }
  });

  it('a drawing that cannot be fetched leaves the original words, with no mark, and the chat stays', async () => {
    const restore = swapRunLoader(() => Promise.reject(new Error('offline')));
    const error = console.error;
    console.error = () => undefined;
    try {
      current = await draw(busOf(shout), { plugins: 'ferret-message' });
      expect(current.container.querySelector('[data-plugin-processed]')).toBeNull();
      expect(current.container.textContent).toContain('Some prose with');
      expect(current.container.textContent).not.toContain('SOME PROSE WITH');
      expect(current.container.textContent).toContain('A heading');
    } finally {
      console.error = error;
      restore();
    }
  });

  it('a description is offered to the agenda-text plugins, and a chat message is not', async () => {
    const bus = busOf(shout);
    current = await draw(bus, { plugins: 'agenda-text', text: 'A plain description.' }, 'agenda-text');
    expect(bus.asked).toEqual(['A plain description.']);
    await current.unmount();
    const other = busOf(shout);
    current = await draw(other, { plugins: 'ferret-message', text: 'A plain description.' }, 'agenda-text');
    expect(other.asked).toEqual([]);
  });
});
