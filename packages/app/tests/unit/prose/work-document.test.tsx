import { afterEach, describe, expect, test } from 'bun:test';
import { implementApp } from '@ferretry/kernel/manifest';
import { type ReactElement, type ReactNode, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { ReferenceSurfaceProvider, useReferenceSurface } from '../../../src/references/reference-surface.tsx';
import { provideToShell } from '../../../src/connect/provides.ts';
import { LAST_READ_KEY, LastReadStore, type LastReadStorage } from '../../../src/prose/last-read.ts';
import { RenderedChange, WorkDocument } from '../../../src/prose/work-document.tsx';
import { WorkProse } from '../../../src/prose/work-prose.tsx';
import { PENDING_PROSE_ATTRIBUTE, WorkStage } from '../../../src/prose/work-stage.tsx';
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

/**
 * What Conversation provides, as the real view behaves: it draws a text and SAYS which text it drew (`onShown`). `drawn` is what
 * it really draws for a text handed in: by default that text; a test makes it lag, as the real view does while a worker still
 * reads a rewrite.
 */
const provider = (drawn: (text: string) => string = text => text): SurfaceEntry => {
  const manifest = manifestOf('conversation', { ui: { screens: [] } });
  return entryOf(
    manifest,
    provideToShell(implementApp(manifest, { build: () => ({}) }), {
      prose: function Durian({ text, className, onShown }) {
        const shown = drawn(text);
        useEffect(() => onShown?.(shown), [onShown, shown]);
        return (
          <section className={className} data-mark="durian">
            {shown}
          </section>
        );
      },
    }),
  );
};

const inShell = (surfaces: readonly SurfaceEntry[], child: ReactNode, daemon = 'd1'): ReactElement => {
  const runtime = { surfaces, standing: () => ({ state: 'allowed' }), subscribe: () => () => undefined };
  return (
    <ShellContext.Provider value={{ runtime } as unknown as ShellModel}>
      <WithViewPlace place={{ daemon, machine: 'Durian' } as unknown as ViewPlace}>{child}</WithViewPlace>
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

/** A prose that says what surface it was handed, so a test can read what Work text inherits. */
const surfaceReader = (): SurfaceEntry => {
  const manifest = manifestOf('conversation', { ui: { screens: [] } });
  return entryOf(
    manifest,
    provideToShell(implementApp(manifest, { build: () => ({}) }), {
      prose: function Reader({ text }) {
        const surface = useReferenceSurface();
        return (
          <section
            data-door={String(surface.fences !== undefined)}
            data-proves={String(surface.taskReferenceResolver !== undefined)}
          >
            {text}
          </section>
        );
      },
    }),
  );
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

  test('never inherits the chat’s fence door, in place or through a portal, and keeps what the reader proved', async () => {
    const door = { draw: () => null };
    const proves = () => true;
    view = await mount(
      inShell(
        [surfaceReader()],
        <ReferenceSurfaceProvider surface={{ fences: door, taskReferenceResolver: proves as never }}>
          <WorkProse text="in place" />
          {createPortal(<WorkProse text="in the drawer" />, document.body)}
        </ReferenceSurfaceProvider>,
      ),
    );
    const drawn = [...document.querySelectorAll('section[data-door]')];
    expect(drawn.map(item => item.textContent).sort()).toEqual(['in place', 'in the drawer']);
    // No door lent; ordinary reference proof is untouched.
    expect(drawn.map(item => item.getAttribute('data-door'))).toEqual(['false', 'false']);
    expect(drawn.map(item => item.getAttribute('data-proves'))).toEqual(['true', 'true']);
  });
});

describe('WorkDocument', () => {
  test('a document read for the first time is drawn and remembered under its machine, and says nothing', async () => {
    const storage = memory();
    view = await mount(inShell([], <WorkDocument docKey="a" store={storeOver(storage)} text="first" />));
    expect(root().querySelector('[data-work-changed]')).toBeNull();
    expect(root().textContent).toContain('first');
    expect(root().querySelector('[data-work-document]')?.getAttribute('data-work-document')).toBe('d1:a');
    expect(JSON.parse(storage.data.get(LAST_READ_KEY) ?? '{}')['d1:a'].text).toBe('first');
  });

  test('a rewritten document says so, shows the two versions, and "Got it" marks the new one read', async () => {
    const storage = memory();
    storeOver(storage).mark('d1:a', 'old words');
    view = await mount(
      inShell([provider()], <WorkDocument className="x" docKey="a" store={storeOver(storage)} text="new words" />),
    );
    expect(root().querySelector('[data-work-changed]')?.textContent).toContain('Changed since you last read it.');
    // The current text stays drawn until the reader asks for the two versions, and is not read until they have seen it.
    expect(root().querySelector('[data-rendered-change]')).toBeNull();
    expect(root().querySelector('section[data-mark="durian"]')?.textContent).toBe('new words');
    expect(storeOver(storage).get('d1:a')).toBe('old words');

    await press('Show changes');
    expect(root().querySelector('[data-rendered-side="new"]')?.textContent).toContain('new words');
    expect(root().querySelector('[data-rendered-side="old"]')?.textContent).toContain('old words');
    // A phone stacks the new text first; the laptop sits them side by side (the classes, since layout is CSS).
    expect(root().querySelector('[data-rendered-change]')?.className).toContain('md:grid-cols-2');
    expect(root().querySelector('[data-rendered-side="new"]')?.className).toContain('order-first');
    // Opening alone is not reading it: only an act moves the baseline.
    expect(storeOver(storage).get('d1:a')).toBe('old words');

    // Closing the two versions is the act: the version the comparison showed is what is read.
    await press('Hide changes');
    expect(root().querySelector('[data-rendered-change]')).toBeNull();
    expect(root().querySelector('[data-work-changed]')).toBeNull();
    expect(storeOver(storage).get('d1:a')).toBe('new words');
  });

  test('"Got it" marks the version on screen read, with the comparison open or not', async () => {
    const storage = memory();
    storeOver(storage).mark('d1:a', 'old words');
    view = await mount(inShell([provider()], <WorkDocument docKey="a" store={storeOver(storage)} text="new words" />));
    await press('Show changes');
    await press('Got it');
    expect(root().querySelector('[data-work-changed]')).toBeNull();
    expect(root().querySelector('[data-rendered-change]')).toBeNull();
    expect(storeOver(storage).get('d1:a')).toBe('new words');
    storeOver(storage).mark('d1:a', 'older still');
    await view.unmount();
    view = await mount(inShell([provider()], <WorkDocument docKey="a" store={storeOver(storage)} text="new words" />));
    await press('Got it');
    expect(storeOver(storage).get('d1:a')).toBe('new words');
  });

  test('the version first shown is the baseline: a live rewrite says so and is not stored as read until it is seen', async () => {
    const storage = memory();
    view = await mount(
      inShell([provider()], <WorkDocument docKey="live" store={storeOver(storage)} text="Original plan" />),
    );
    expect(root().querySelector('[data-work-changed]')).toBeNull();
    expect(storeOver(storage).get('d1:live')).toBe('Original plan');

    // The SAME mounted document is rewritten (the reviewer's live re-render): the notice appears at once.
    await view.render(
      inShell([provider()], <WorkDocument docKey="live" store={storeOver(storage)} text="Revised plan" />),
    );
    expect(root().querySelector('[data-work-changed]')).not.toBeNull();
    expect(storeOver(storage).get('d1:live')).toBe('Original plan');
    await press('Show changes');
    expect(root().querySelector('[data-rendered-side="old"]')?.textContent).toContain('Original plan');
    expect(root().querySelector('[data-rendered-side="new"]')?.textContent).toContain('Revised plan');
    expect(storeOver(storage).get('d1:live')).toBe('Original plan');

    // A second rewrite while the two versions are on screen: a live update never moves the baseline.
    await view.render(
      inShell([provider()], <WorkDocument docKey="live" store={storeOver(storage)} text="Third plan" />),
    );
    expect(root().querySelector('[data-rendered-side="new"]')?.textContent).toContain('Third plan');
    expect(storeOver(storage).get('d1:live')).toBe('Original plan');
    // Closing them records the version the comparison showed: the newest.
    await press('Hide changes');
    expect(storeOver(storage).get('d1:live')).toBe('Third plan');
  });

  test('what is remembered is what was DRAWN: a rewrite the view has not drawn yet is never recorded (the held-worker case)', async () => {
    const storage = memory();
    storeOver(storage).mark('d1:held', 'Read before');
    // The view keeps drawing "Third notes" while the next text is still being read.
    let stuck: string | undefined;
    const lagging = provider(text => stuck ?? text);
    view = await mount(
      inShell([lagging], <WorkDocument docKey="held" store={storeOver(storage)} text="Third notes" />),
    );
    await press('Show changes');
    expect(root().querySelector('[data-rendered-side="new"]')?.textContent).toContain('Third notes');
    stuck = 'Third notes';
    await view.render(
      inShell([lagging], <WorkDocument docKey="held" store={storeOver(storage)} text="Fourth notes" />),
    );
    expect(root().textContent).not.toContain('Fourth notes');
    // Leaving the open comparison without an act records nothing; closing it records what it showed, never what is pending.
    expect(storeOver(storage).get('d1:held')).toBe('Read before');
    await press('Hide changes');
    expect(storeOver(storage).get('d1:held')).toBe('Third notes');
    stuck = undefined;
    await view.render(
      inShell([lagging], <WorkDocument docKey="held" store={storeOver(storage)} text="Fourth notes" />),
    );
    // Once it is drawn it is a change from what was read, and still not read.
    expect(root().querySelector('[data-work-changed]')).not.toBeNull();
    expect(storeOver(storage).get('d1:held')).toBe('Third notes');
  });

  test('the first view records the version DRAWN, not a later one the view has not drawn', async () => {
    const storage = memory();
    let stuck: string | undefined = 'First notes';
    const lagging = provider(text => stuck ?? text);
    view = await mount(
      inShell([lagging], <WorkDocument docKey="first" store={storeOver(storage)} text="First notes" />),
    );
    await view.render(
      inShell([lagging], <WorkDocument docKey="first" store={storeOver(storage)} text="Second notes" />),
    );
    expect(storeOver(storage).get('d1:first')).toBe('First notes');
    expect(root().querySelector('[data-work-changed]')).toBeNull();
    stuck = undefined;
    await view.render(
      inShell([lagging], <WorkDocument docKey="first" store={storeOver(storage)} text="Second notes" />),
    );
    expect(root().querySelector('[data-work-changed]')).not.toBeNull();
    expect(storeOver(storage).get('d1:first')).toBe('First notes');
  });

  test('an unread rewrite that is never opened is not marked read: the next visit still says it changed', async () => {
    const storage = memory();
    view = await mount(inShell([], <WorkDocument docKey="k" store={storeOver(storage)} text="one" />));
    await view.render(inShell([], <WorkDocument docKey="k" store={storeOver(storage)} text="two" />));
    await view.unmount();
    view = await mount(inShell([], <WorkDocument docKey="k" store={storeOver(storage)} text="two" />));
    expect(root().querySelector('[data-work-changed]')).not.toBeNull();
  });

  test('an unchanged document says nothing, and a document key of its own does not borrow another one’s version', async () => {
    const storage = memory();
    storeOver(storage).mark('d1:a', 'same');
    view = await mount(inShell([], <WorkDocument docKey="a" store={storeOver(storage)} text="same" />));
    expect(root().querySelector('[data-work-changed]')).toBeNull();
    await view.render(inShell([], <WorkDocument docKey="b" store={storeOver(storage)} text="other" />));
    expect(root().querySelector('[data-work-changed]')).toBeNull();
    expect(storeOver(storage).get('d1:b')).toBe('other');
    await view.render(inShell([], <WorkDocument docKey="a" store={storeOver(storage)} text="a rewrite" />));
    expect(root().querySelector('[data-work-changed]')).not.toBeNull();
  });

  test('two machines holding the same document key never share a version', async () => {
    const storage = memory();
    view = await mount(
      inShell([], <WorkDocument docKey="task:F1:brief" store={storeOver(storage)} text="Task on machine A" />, 'A'),
    );
    await view.unmount();
    // Machine B's F1 is another task: it must not read as a rewrite of A's.
    view = await mount(
      inShell([], <WorkDocument docKey="task:F1:brief" store={storeOver(storage)} text="Task on machine B" />, 'B'),
    );
    expect(root().querySelector('[data-work-changed]')).toBeNull();
    expect(Object.keys(JSON.parse(storage.data.get(LAST_READ_KEY) ?? '{}')).sort()).toEqual([
      'A:task:F1:brief',
      'B:task:F1:brief',
    ]);
    // Both are remembered apart, so a rewrite of B's is a rewrite of B's.
    await view.render(
      inShell([], <WorkDocument docKey="task:F1:brief" store={storeOver(storage)} text="B changed" />, 'B'),
    );
    await press('Show changes');
    expect(root().querySelector('[data-rendered-side="old"]')?.textContent).toContain('Task on machine B');
  });

  test('a view with no machine draws the text and remembers and claims nothing', async () => {
    const storage = memory();
    view = await mount(<WorkDocument className="c" docKey="a" store={storeOver(storage)} text="alone" />);
    expect(root().textContent).toContain('alone');
    expect(root().querySelector('.fy-work-prose.c')).not.toBeNull();
    expect(root().querySelector('[data-work-document]')).toBeNull();
    await view.render(<WorkDocument docKey="a" store={storeOver(storage)} text="alone again" />);
    expect(root().querySelector('[data-work-changed]')).toBeNull();
    expect(storage.data.size).toBe(0);
  });

  test("uses the browser's own storage when no store is given", async () => {
    const host = globalThis as { localStorage?: unknown };
    const original = Object.getOwnPropertyDescriptor(host, 'localStorage');
    const storage = memory();
    try {
      Object.defineProperty(host, 'localStorage', { value: storage, configurable: true });
      view = await mount(inShell([], <WorkDocument docKey="dev" text="hello" />));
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

/** A prose that says which terms it was handed. */
const termReader = (): SurfaceEntry => {
  const manifest = manifestOf('conversation', { ui: { screens: [] } });
  return entryOf(
    manifest,
    provideToShell(implementApp(manifest, { build: () => ({}) }), {
      prose: ({ text, terms }) => (
        <section data-terms={terms === undefined ? 'none' : terms.map(entry => entry.term).join(',')}>{text}</section>
      ),
    }),
  );
};

describe('WorkDocument hands the glossary to the text as it is now, and to nothing older', () => {
  const terms = [{ term: 'cache', meaning: 'saved work' }];

  test('the text drawn, with or without a machine, gets the terms; with none given it gets none', async () => {
    view = await mount(
      inShell([termReader()], <WorkDocument docKey="t" store={storeOver(memory())} terms={terms} text="a cache" />),
    );
    expect(root().querySelector('section[data-terms]')?.getAttribute('data-terms')).toBe('cache');
    await view.render(inShell([termReader()], <WorkDocument docKey="t" store={storeOver(memory())} text="a cache" />));
    expect(root().querySelector('section[data-terms]')?.getAttribute('data-terms')).toBe('none');
  });

  test('Show changes: the new version has the terms and the previous version has none', async () => {
    const storage = memory();
    storeOver(storage).mark('d1:t', 'Use the disk.');
    view = await mount(
      inShell(
        [termReader()],
        <WorkDocument docKey="t" store={storeOver(storage)} terms={terms} text="Use the cache." />,
      ),
    );
    await press('Show changes');
    const side = (name: string) =>
      root().querySelector(`[data-rendered-side="${name}"] section[data-terms]`)?.getAttribute('data-terms');
    expect(side('new')).toBe('cache');
    expect(side('old')).toBe('none');
  });

  test('a change view drawn without terms draws both versions without them', async () => {
    view = await mount(inShell([termReader()], <RenderedChange after="after" before="before" />));
    expect([...root().querySelectorAll('section[data-terms]')].map(item => item.getAttribute('data-terms'))).toEqual([
      'none',
      'none',
    ]);
  });

  test('a view with no machine draws the text with the terms', async () => {
    view = await mount(<WorkDocument docKey="t" store={storeOver(memory())} terms={terms} text="a cache" />);
    expect(root().querySelector('.fy-work-prose')).not.toBeNull();
  });
});

describe('the last-read version is recorded only once it has been SHOWN', () => {
  const PENDING = PENDING_PROSE_ATTRIBUTE;
  const staged = (text: string, storage: ReturnType<typeof memory>, docKey = 'held'): ReactElement =>
    inShell(
      [provider()],
      <WorkStage>
        <div {...{ [PENDING]: '' }} data-reading="" />
        <WorkDocument docKey={docKey} store={storeOver(storage)} text={text} />
      </WorkStage>,
    );
  const release = (): Promise<void> =>
    interact(async () => {
      root().querySelector('[data-reading]')?.removeAttribute(PENDING);
      await new Promise<void>(done => setTimeout(done, 10));
    });

  test('mounted while hidden and left before it was shown: nothing is recorded, and the next visit has no change to claim', async () => {
    const storage = memory();
    view = await mount(staged('first words', storage));
    expect((root().firstElementChild as HTMLElement).style.visibility).toBe('hidden');
    expect(storage.data.size).toBe(0);
    await view.unmount();
    // The text was rewritten before it was ever shown: the new text is simply the first version.
    view = await mount(staged('rewritten words', storage));
    await release();
    expect(root().querySelector('[data-work-changed]')).toBeNull();
    expect(storeOver(storage).get('d1:held')).toBe('rewritten words');
  });

  test('is recorded when the stage releases, and a rewrite before that is the first version', async () => {
    const storage = memory();
    view = await mount(staged('one', storage));
    await view.render(staged('two', storage));
    expect(root().querySelector('[data-work-changed]')).toBeNull();
    expect(storage.data.size).toBe(0);
    await release();
    expect((root().firstElementChild as HTMLElement).style.visibility).toBe('');
    expect(storeOver(storage).get('d1:held')).toBe('two');
    // Shown now: a later rewrite is a change.
    await view.render(staged('three', storage));
    expect(root().querySelector('[data-work-changed]')).not.toBeNull();
    expect(storeOver(storage).get('d1:held')).toBe('two');
  });

  test('a rewrite of what was read earlier says so once shown, and is not marked read until seen', async () => {
    const storage = memory();
    storeOver(storage).mark('d1:held', 'read before');
    view = await mount(staged('rewritten', storage));
    expect(storeOver(storage).get('d1:held')).toBe('read before');
    await release();
    expect(root().querySelector('[data-work-changed]')).not.toBeNull();
    expect(storeOver(storage).get('d1:held')).toBe('read before');
  });
});
