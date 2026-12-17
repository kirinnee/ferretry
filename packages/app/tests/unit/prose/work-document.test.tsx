import { afterEach, describe, expect, test } from 'bun:test';
import { implementApp } from '@ferretry/kernel/manifest';
import type { ReactElement, ReactNode } from 'react';
import { provideToShell } from '../../../src/connect/provides.ts';
import { LAST_READ_KEY, LastReadStore, type LastReadStorage } from '../../../src/prose/last-read.ts';
import { RenderedChange, WorkDocument } from '../../../src/prose/work-document.tsx';
import { WorkProse } from '../../../src/prose/work-prose.tsx';
import { ShellContext, type ShellModel } from '../../../src/shell/context.tsx';
import { type ViewPlace, WithViewPlace } from '../../../src/shell/view-place.tsx';
import type { SurfaceEntry } from '../../../src/surfaces/registry.ts';
import { interact, type Mounted, mount } from '../../support/dom.ts';
import { entryOf, manifestOf } from '../shell/frame-fixtures.tsx';

/**
 * WORK TEXT HAS ONE RENDERER (`WorkProse`, the shell's `ProseView`): what Conversation provides where it may draw, the
 * shell's Markdown where it may not. `WorkDocument` adds "changed since you last read it" from this device's memory.
 */

const memory = (): LastReadStorage & { readonly data: Map<string, string> } => {
  const data = new Map<string, string>();
  return { data, getItem: key => data.get(key) ?? null, setItem: (key, value) => void data.set(key, value) };
};
const storeOver = (storage: LastReadStorage) => new LastReadStore(storage, () => 1);

const provider = (): SurfaceEntry => {
  const manifest = manifestOf('conversation', { ui: { screens: [] } });
  return entryOf(
    manifest,
    provideToShell(implementApp(manifest, { build: () => ({}) }), {
      prose: ({ text, className }) => (
        <section className={className} data-mark="durian">
          {text}
        </section>
      ),
    }),
  );
};

const inShell = (surfaces: readonly SurfaceEntry[], child: ReactNode): ReactElement => {
  const runtime = { surfaces, standing: () => ({ state: 'allowed' }), subscribe: () => () => undefined };
  return (
    <ShellContext.Provider value={{ runtime } as unknown as ShellModel}>
      <WithViewPlace place={{ daemon: 'd1', machine: 'Durian' } as unknown as ViewPlace}>{child}</WithViewPlace>
    </ShellContext.Provider>
  );
};

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});
const root = (): HTMLElement => (view as Mounted).container;
const press = async (label: string): Promise<void> => {
  const button = [...root().querySelectorAll('button')].find(item => item.textContent === label);
  if (button === undefined) throw new Error(`no button ${label}`);
  await interact(() => button.click());
};

describe('WorkProse', () => {
  test('draws Work text with what Conversation provides, in a box that may shrink and wrap', async () => {
    view = await mount(inShell([provider()], <WorkProse className="extra" text="**hi**" />));
    const drawn = root().querySelector('section[data-mark="durian"]');
    expect(drawn?.textContent).toBe('**hi**');
    expect(drawn?.className).toBe('fy-work-prose min-w-0 max-w-full break-words extra');
  });

  test("draws the shell's Markdown where nothing provides it, with the same box", async () => {
    view = await mount(<WorkProse text="**hi**" />);
    expect(root().querySelector('.md strong')?.textContent).toBe('hi');
    expect(root().querySelector('.fy-work-prose')).not.toBeNull();
  });
});

describe('WorkDocument', () => {
  test('a document read for the first time is drawn and remembered, and says nothing', async () => {
    const storage = memory();
    view = await mount(<WorkDocument docKey="a" store={storeOver(storage)} text="first" />);
    expect(root().querySelector('[data-work-changed]')).toBeNull();
    expect(root().textContent).toContain('first');
    expect(JSON.parse(storage.data.get(LAST_READ_KEY) ?? '{}').a.text).toBe('first');
  });

  test('a rewritten document says so, shows the two versions, and "Got it" marks the new one read', async () => {
    const storage = memory();
    storeOver(storage).mark('a', 'old words');
    view = await mount(
      inShell([provider()], <WorkDocument className="x" docKey="a" store={storeOver(storage)} text="new words" />),
    );
    expect(root().querySelector('[data-work-changed]')?.textContent).toContain('Changed since you last read it.');
    // The current text stays drawn until the reader asks for the two versions.
    expect(root().querySelector('[data-rendered-change]')).toBeNull();
    expect(root().querySelector('section[data-mark="durian"]')?.textContent).toBe('new words');

    await press('Show changes');
    expect(root().querySelector('[data-rendered-side="new"]')?.textContent).toContain('new words');
    expect(root().querySelector('[data-rendered-side="old"]')?.textContent).toContain('old words');
    // A phone stacks the new text first; the laptop sits them side by side (the classes, since layout is CSS).
    expect(root().querySelector('[data-rendered-change]')?.className).toContain('md:grid-cols-2');
    expect(root().querySelector('[data-rendered-side="new"]')?.className).toContain('order-first');

    await press('Hide changes');
    expect(root().querySelector('[data-rendered-change]')).toBeNull();
    await press('Show changes');
    await press('Got it');
    expect(root().querySelector('[data-work-changed]')).toBeNull();
    expect(root().querySelector('[data-rendered-change]')).toBeNull();
    expect(storeOver(storage).get('a')).toBe('new words');
  });

  test('an unchanged document says nothing, and a document key of its own does not borrow another one’s version', async () => {
    const storage = memory();
    storeOver(storage).mark('a', 'same');
    view = await mount(<WorkDocument docKey="a" store={storeOver(storage)} text="same" />);
    expect(root().querySelector('[data-work-changed]')).toBeNull();
    await view.render(<WorkDocument docKey="b" store={storeOver(storage)} text="other" />);
    expect(root().querySelector('[data-work-changed]')).toBeNull();
    expect(storeOver(storage).get('b')).toBe('other');
    await view.render(<WorkDocument docKey="a" store={storeOver(storage)} text="a rewrite" />);
    expect(root().querySelector('[data-work-changed]')).not.toBeNull();
  });

  test("uses the browser's own storage when no store is given", async () => {
    const host = globalThis as { localStorage?: unknown };
    const original = Object.getOwnPropertyDescriptor(host, 'localStorage');
    const storage = memory();
    try {
      Object.defineProperty(host, 'localStorage', { value: storage, configurable: true });
      view = await mount(<WorkDocument docKey="dev" text="hello" />);
      expect(storage.data.has(LAST_READ_KEY)).toBe(true);
    } finally {
      if (original === undefined) delete host.localStorage;
      else Object.defineProperty(host, 'localStorage', original);
    }
  });
});

describe('RenderedChange', () => {
  test('draws both versions, each by the Work renderer', async () => {
    view = await mount(inShell([provider()], <RenderedChange after="after" before="before" />));
    const marks = [...root().querySelectorAll('section[data-mark="durian"]')].map(item => item.textContent);
    expect(marks.sort()).toEqual(['after', 'before']);
  });
});
