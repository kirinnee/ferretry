import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { StrictMode, useLayoutEffect, useState } from 'react';
import { Fold, FoldControls, FoldPage, revealFold, useFoldDrawn, useFoldPage } from '../../../src/ui/fold.tsx';
import { createFoldStore, forgetFoldStores } from '../../../src/ui/fold-store.ts';
import { memoryStore } from '../../../src/storage/records.ts';
import { interact, mount, type Mounted, must, registerDom } from '../../support/dom.ts';

beforeAll(registerDom);
let view: Mounted | null = null;
beforeEach(() => {
  window.localStorage.clear();
  forgetFoldStores();
});
afterEach(async () => {
  await view?.unmount();
  view = null;
});

let mounted = 0;
const Probe = () => {
  mounted += 1;
  return <p data-probe="">drawn</p>;
};

const Page = ({ data = 'one' }: { data?: string }) => (
  <FoldPage page="test-page">
    <FoldControls />
    <Fold id="first" summary={`first answer ${data}`} title="First">
      <Probe />
    </Fold>
    <Fold id="second" summary="second answer" title="Second">
      <p data-second="">second body</p>
    </Fold>
  </FoldPage>
);

const q = (selector: string): HTMLElement | null =>
  (view?.container.querySelector(selector) as HTMLElement | null) ?? null;
const click = async (selector: string): Promise<void> => {
  const node = must(q(selector), selector);
  await interact(() => node.click());
};

describe('Fold', () => {
  it('starts closed: the title and one line show, and the body is not mounted', async () => {
    mounted = 0;
    view = await mount(<Page />);
    const toggle = must(q('[data-fold="first"] [data-fold-toggle]'), 'toggle');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.textContent).toContain('First');
    expect(q('[data-fold="first"] [data-fold-summary]')?.textContent).toBe('first answer one');
    expect(q('[data-probe]')).toBeNull();
    expect(mounted).toBe(0);
  });

  it('opens on a tap, drops the summary line and mounts the body; a second tap closes it', async () => {
    view = await mount(<Page />);
    await click('[data-fold="first"] [data-fold-toggle]');
    expect(q('[data-fold="first"] [data-fold-toggle]')?.getAttribute('aria-expanded')).toBe('true');
    expect(q('[data-probe]')).not.toBeNull();
    expect(q('[data-fold="first"] [data-fold-summary]')).toBeNull();
    await click('[data-fold="first"] [data-fold-toggle]');
    expect(q('[data-probe]')).toBeNull();
  });

  it('remembers on this device, per section, across a new visit', async () => {
    view = await mount(<Page />);
    await click('[data-fold="first"] [data-fold-toggle]');
    await view.unmount();
    forgetFoldStores();
    view = await mount(<Page />);
    expect(q('[data-fold="first"]')?.hasAttribute('data-open')).toBe(true);
    expect(q('[data-fold="second"]')?.hasAttribute('data-open')).toBe(false);
  });

  it('is not reopened or closed by a live refresh of its data', async () => {
    view = await mount(<Page data="one" />);
    await click('[data-fold="first"] [data-fold-toggle]');
    await view.render(<Page data="two" />);
    expect(q('[data-fold="first"]')?.hasAttribute('data-open')).toBe(true);
    expect(q('[data-fold="second"]')?.hasAttribute('data-open')).toBe(false);
  });

  it('folds without a page, and remembers nothing', async () => {
    view = await mount(
      <Fold id="x" summary="line" title="Alone">
        <p data-alone="">body</p>
      </Fold>,
    );
    expect(q('[data-alone]')).toBeNull();
    await click('[data-fold-toggle]');
    expect(q('[data-alone]')).not.toBeNull();
    expect(window.localStorage.length).toBe(0);
  });

  it('keeps its tap target at least 44 px high', async () => {
    view = await mount(<Page />);
    expect(q('[data-fold-toggle]')?.className).toContain('min-h-[44px]');
  });
});

describe('FoldControls', () => {
  it('opens all and closes all with one control, and the words follow', async () => {
    view = await mount(<Page />);
    expect(q('[data-fold-open-all]')?.textContent).toBe('Open all');
    await click('[data-fold-open-all]');
    expect(q('[data-fold="first"]')?.hasAttribute('data-open')).toBe(true);
    expect(q('[data-fold="second"]')?.hasAttribute('data-open')).toBe(true);
    expect(q('[data-fold-open-all]')?.textContent).toBe('Close all');
    await click('[data-fold-open-all]');
    expect(q('[data-fold="second"]')?.hasAttribute('data-open')).toBe(false);
  });

  it('hides a section through its tick, says how many are hidden, and remembers it', async () => {
    view = await mount(<Page />);
    expect(q('[data-fold-show]')?.textContent).toBe('Show or hide');
    await click('[data-fold-show]');
    expect(q('[data-fold-show]')?.getAttribute('aria-expanded')).toBe('true');
    await click('[data-fold-tick="second"]');
    expect(q('[data-fold="second"]')).toBeNull();
    expect(q('[data-fold-show]')?.textContent).toBe('Show or hide, 1 hidden');
    // A hidden section is still in the menu, unticked, so it can come back.
    expect((q('[data-fold-tick="second"]') as HTMLInputElement).checked).toBe(false);
    await view.unmount();
    forgetFoldStores();
    view = await mount(<Page />);
    expect(q('[data-fold="second"]')).toBeNull();
    expect(q('[data-fold-show]')?.textContent).toBe('Show or hide, 1 hidden');
  });

  it('says so when everything is hidden and offers to show all', async () => {
    view = await mount(<Page />);
    await click('[data-fold-show]');
    await click('[data-fold-tick="first"]');
    expect(q('[data-fold-all-hidden]')).toBeNull();
    await click('[data-fold-tick="second"]');
    expect(q('[data-fold-all-hidden]')?.textContent).toContain('Everything on this page is hidden');
    expect(q('[data-fold="first"]')).toBeNull();
    const showAll = must(q('[data-fold-all-hidden] button'), 'show all');
    await interact(() => showAll.click());
    expect(q('[data-fold="first"]')).not.toBeNull();
    expect(q('[data-fold="second"]')).not.toBeNull();
    expect(q('[data-fold-all-hidden]')).toBeNull();
    // The sentence and its button went away: the keyboard is on the page's own Show or hide button, not lost on the document.
    expect(document.activeElement).toBe(q('[data-fold-show]'));
  });

  it('draws nothing outside a page or on a page with no sections', async () => {
    view = await mount(<FoldControls />);
    expect(q('[data-fold-controls]')).toBeNull();
    await view.render(
      <FoldPage page="empty-page">
        <FoldControls />
      </FoldPage>,
    );
    expect(q('[data-fold-controls]')).toBeNull();
  });
});

describe('a jump into a section', () => {
  const Jump = () => {
    const page = useFoldPage();
    const [n, setN] = useState(0);
    return (
      <>
        <button data-jump="" onClick={() => page?.reveal('second')} type="button">
          jump {n}
        </button>
        <button data-bump="" onClick={() => setN(n + 1)} type="button">
          bump
        </button>
      </>
    );
  };

  it('shows and opens the section it names, even a hidden one', async () => {
    view = await mount(
      <FoldPage page="test-page">
        <Jump />
        <FoldControls />
        <Fold id="second" title="Second">
          <p data-second="">second body</p>
        </Fold>
      </FoldPage>,
    );
    await click('[data-fold-show]');
    await click('[data-fold-tick="second"]');
    expect(q('[data-fold="second"]')).toBeNull();
    await click('[data-jump]');
    expect(q('[data-second]')).not.toBeNull();
  });
});

describe('the store', () => {
  it('keeps the visit in memory when the browser refuses storage, and never throws', () => {
    const store = createFoldStore('refused', () => null);
    store.update(memory => ({ ...memory, open: new Set(['a']) }));
    expect(store.read().open.has('a')).toBe(true);
  });

  it('writes and reads through the given storage, and a damaged value is an empty page', () => {
    const disk = memoryStore();
    const store = createFoldStore('kept', () => disk);
    store.update(memory => ({ ...memory, hidden: new Set(['z']) }));
    expect(JSON.parse(disk.getItem(store.key) ?? '{}')).toEqual({ format: 1, value: { open: [], hidden: ['z'] } });
    expect(
      createFoldStore('kept', () => disk)
        .read()
        .hidden.has('z'),
    ).toBe(true);
    disk.setItem(store.key, '{not json');
    expect(createFoldStore('kept', () => disk).read().hidden.size).toBe(0);
  });

  it('tells a listener, and reads storage again when another tab changed it', () => {
    const disk = memoryStore();
    const store = createFoldStore('shared', () => disk);
    let told = 0;
    const stop = store.subscribe(() => {
      told += 1;
    });
    store.update(memory => ({ ...memory, open: new Set(['a']) }));
    expect(told).toBe(1);
    store.update(memory => memory);
    expect(told).toBe(1);
    disk.setItem(store.key, JSON.stringify({ format: 1, value: { open: ['b'] } }));
    window.dispatchEvent(new StorageEvent('storage', { key: store.key }));
    expect(told).toBe(2);
    expect(store.read().open.has('b')).toBe(true);
    window.dispatchEvent(new StorageEvent('storage', { key: 'someone-else' }));
    expect(told).toBe(2);
    stop();
    store.update(memory => ({ ...memory, open: new Set(['c']) }));
    expect(told).toBe(2);
  });

  it('hears another tab for as long as the store lives, even while no page is listening, and stops when it is forgotten', () => {
    const disk = memoryStore();
    const store = createFoldStore('away', () => disk);
    expect(store.read().open.size).toBe(0);
    // Nobody is subscribed: a tab that left the page and came back must not read what it remembered.
    disk.setItem(store.key, JSON.stringify({ format: 1, value: { open: ['b'] } }));
    window.dispatchEvent(new StorageEvent('storage', { key: store.key }));
    expect(store.read().open.has('b')).toBe(true);
    store.dispose();
    disk.setItem(store.key, JSON.stringify({ format: 1, value: { open: ['c'] } }));
    window.dispatchEvent(new StorageEvent('storage', { key: store.key }));
    expect(store.read().open.has('c')).toBe(false);
  });

  it('refuses a storage that throws without losing the change', () => {
    const angry = {
      getItem: () => {
        throw new Error('no');
      },
      setItem: () => {
        throw new Error('no');
      },
      removeItem: () => undefined,
    };
    const store = createFoldStore('angry', () => angry);
    store.update(memory => ({ ...memory, open: new Set(['a']) }));
    expect(store.read().open.has('a')).toBe(true);
  });
});

describe('the browser storage', () => {
  it('is not used when the browser will not hand it out', () => {
    const original = Object.getOwnPropertyDescriptor(window, 'localStorage');
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get: () => {
        throw new Error('blocked');
      },
    });
    try {
      const store = createFoldStore('blocked');
      store.update(memory => ({ ...memory, open: new Set(['a']) }));
      expect(store.read().open.has('a')).toBe(true);
    } finally {
      if (original !== undefined) Object.defineProperty(window, 'localStorage', original);
    }
  });
});

describe('from outside the page', () => {
  const Drawn = () => <b data-drawn="">{String(useFoldDrawn('test-page', 'second'))}</b>;

  it('reveals a hidden, closed section by page and id, and says when its body is drawn', async () => {
    view = await mount(
      <>
        <Drawn />
        <Page />
      </>,
    );
    expect(q('[data-drawn]')?.textContent).toBe('false');
    await click('[data-fold-show]');
    await click('[data-fold-tick="second"]');
    expect(q('[data-fold="second"]')).toBeNull();
    await interact(() => revealFold('test-page', 'second'));
    expect(q('[data-second]')).not.toBeNull();
    expect(q('[data-drawn]')?.textContent).toBe('true');
    await click('[data-fold="second"] [data-fold-toggle]');
    expect(q('[data-drawn]')?.textContent).toBe('false');
  });
});

describe('the Show menu keeps the order of the page', () => {
  const Ordered = ({ title, middle }: { title: string; middle: boolean }) => (
    <FoldPage page="order-page">
      <FoldControls />
      <Fold id="a" title="A">
        <p>a</p>
      </Fold>
      {middle ? (
        <Fold id="b" title="B">
          <p>b</p>
        </Fold>
      ) : null}
      <Fold id="c" title={title}>
        <p>c</p>
      </Fold>
    </FoldPage>
  );
  const menu = (): string[] =>
    [...(view?.container.querySelectorAll('[data-fold-menu] label') ?? [])].map(label => label.textContent ?? '');

  it('replaces a renamed section where it stands, and places a late one by where it stands in the page', async () => {
    view = await mount(<Ordered middle={false} title="C one" />);
    await click('[data-fold-show]');
    expect(menu()).toEqual(['A', 'C one']);
    await view.render(<Ordered middle={false} title="C two" />);
    expect(menu()).toEqual(['A', 'C two']);
    await view.render(<Ordered middle title="C two" />);
    expect(menu()).toEqual(['A', 'B', 'C two']);
  });

  it('keeps a hidden section in its place too', async () => {
    view = await mount(<Ordered middle title="C" />);
    await click('[data-fold-show]');
    await click('[data-fold-tick="b"]');
    await view.render(<Ordered middle title="C changed" />);
    expect(menu()).toEqual(['A', 'B', 'C changed']);
  });
});

describe('a closed line that tells of a problem', () => {
  it('is drawn in the problem colour with a mark and the word Problem, and is plain otherwise', async () => {
    view = await mount(
      <FoldPage page="problem-page">
        <Fold id="bad" summary="nora is slowed" summaryTone="problem" title="Bad">
          <p>x</p>
        </Fold>
        <Fold id="fine" summary="all well" title="Fine">
          <p>y</p>
        </Fold>
      </FoldPage>,
    );
    const bad = must(q('[data-fold="bad"] [data-fold-summary]'), 'problem line');
    expect(bad.className).toContain('text-err');
    expect(bad.getAttribute('data-tone')).toBe('problem');
    expect(bad.textContent).toBe('⚠ Problem: nora is slowed');
    expect(bad.querySelector('[aria-hidden]')?.textContent).toContain('⚠');
    const fine = must(q('[data-fold="fine"] [data-fold-summary]'), 'plain line');
    expect(fine.className).not.toContain('text-err');
    expect(fine.textContent).toBe('all well');
  });
});

const menu = (): (string | null)[] =>
  [...(view?.container.querySelectorAll('[data-fold-menu] label') ?? [])].map(label => label.textContent);
const put = (value: unknown): void =>
  window.localStorage.setItem('fy:app:folds:test-page', JSON.stringify({ format: 1, value }));
const Named = ({ ids, titles = {} }: { ids: readonly string[]; titles?: Record<string, string> }) => (
  <FoldPage page="test-page">
    <FoldControls />
    {ids.map(id => (
      <Fold id={id} key={id} title={titles[id] ?? id}>
        <p data-body={id}>x</p>
      </Fold>
    ))}
  </FoldPage>
);

describe('the fold part: what nothing else guarded', () => {
  it('keeps the menu in page order and the tick where it was, through strict mode, a late section, a retitle and a leave', async () => {
    put({ hidden: ['b'] });
    view = await mount(
      <StrictMode>
        <Named ids={['a', 'c']} />
      </StrictMode>,
    );
    await click('[data-fold-show]');
    expect(menu()).toEqual(['a', 'c']);
    await view.render(
      <StrictMode>
        <Named ids={['a', 'b', 'c']} />
      </StrictMode>,
    );
    expect(menu()).toEqual(['a', 'b', 'c']);
    const tick = must(q('[data-fold-tick="b"]'), 'tick');
    tick.focus();
    await view.render(
      <StrictMode>
        <Named ids={['a', 'b', 'c']} titles={{ b: 'B2' }} />
      </StrictMode>,
    );
    expect(menu()).toEqual(['a', 'B2', 'c']);
    expect(q('[data-fold-tick="b"]')).toBe(tick);
    expect(document.activeElement).toBe(tick);
    await view.render(
      <StrictMode>
        <Named ids={['a', 'c']} />
      </StrictMode>,
    );
    expect(menu()).toEqual(['a', 'c']);
    expect(must(q('[data-fold-show]'), 'show').textContent).toBe('Show or hide');
  });

  it('shows and opens a hidden section revealed BEFORE its page is on screen', async () => {
    put({ hidden: ['b'] });
    revealFold('test-page', 'b');
    view = await mount(<Named ids={['a', 'b']} />);
    expect(q('[data-body="b"]')).not.toBeNull();
  });

  it('draws a section stored open on the very FIRST render of useFoldDrawn, not one render later', async () => {
    put({ open: ['b'] });
    const seen: boolean[] = [];
    const Reader = () => {
      seen.push(useFoldDrawn('test-page', 'b'));
      return null;
    };
    view = await mount(
      <>
        <Reader />
        <Named ids={['b']} />
      </>,
    );
    expect(seen[0]).toBe(true);
  });

  it('has the controls row in the first painted frame: a layout effect has already seen it', async () => {
    // The first commit cannot have the controls (sections register after it); what matters is that the very next commit, drawn before
    // the browser paints, has them. A layout effect that asks for one more commit sees that commit; a passive effect would not.
    let atLayout: boolean | undefined;
    const Layout = () => {
      const [round, setRound] = useState(0);
      useLayoutEffect(() => {
        if (round === 0) setRound(1);
        else atLayout = document.querySelector('[data-fold-controls]') !== null;
      }, [round]);
      return null;
    };
    view = await mount(
      <>
        <Named ids={['a']} />
        <Layout />
      </>,
    );
    expect(atLayout).toBe(true);
  });

  it('finds the body only after the render a reveal causes, never in the same handler', async () => {
    let inHandler: unknown = 'unset';
    const Jump = () => (
      <button
        data-jump=""
        onClick={() => {
          revealFold('test-page', 'a');
          inHandler = document.querySelector('[data-body="a"]');
        }}
        type="button"
      >
        jump
      </button>
    );
    view = await mount(
      <>
        <Jump />
        <Named ids={['a']} />
      </>,
    );
    await click('[data-jump]');
    expect(inHandler).toBeNull();
    expect(q('[data-body="a"]')).not.toBeNull();
  });

  it('draws the title as an h2 by default and an h3 when the page title is already an h2', async () => {
    view = await mount(
      <FoldPage page="test-page">
        <Fold id="two" title="Two">
          x
        </Fold>
        <Fold id="three" level={3} title="Three">
          y
        </Fold>
      </FoldPage>,
    );
    expect(q('[data-fold="two"] h2')?.textContent).toContain('Two');
    expect(q('[data-fold="two"] h3')).toBeNull();
    expect(q('[data-fold="three"] h3')?.textContent).toContain('Three');
    expect(q('[data-fold="three"] h2')).toBeNull();
  });

  it('keeps the other section in the menu when a section with the SAME id leaves', async () => {
    const Twice = ({ two }: { two: boolean }) => (
      <FoldPage page="test-page">
        <FoldControls />
        <Fold id="a" title="A">
          x
        </Fold>
        {two ? (
          <Fold id="a" title="A">
            y
          </Fold>
        ) : null}
      </FoldPage>
    );
    view = await mount(<Twice two />);
    await view.render(<Twice two={false} />);
    expect(q('[data-fold-controls]')).not.toBeNull();
  });
});
