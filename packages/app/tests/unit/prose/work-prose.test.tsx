import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { implementApp } from '@ferretry/kernel/manifest';
import { lazy, type ReactElement, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { provideToShell } from '../../../src/connect/provides.ts';
import { ReferenceSurfaceProvider, useReferenceSurface } from '../../../src/references/reference-surface.tsx';
import { PENDING_PROSE_ATTRIBUTE } from '../../../src/prose/pending-prose.ts';
import {
  deviceHeights,
  heightKey,
  type HeightStorage,
  RenderedHeights,
  textKey,
} from '../../../src/prose/rendered-height.ts';
import { useProseFocusTarget, WorkProse } from '../../../src/prose/work-prose.tsx';
import { ShellContext, type ShellModel } from '../../../src/shell/context.tsx';
import { type ViewPlace, WithViewPlace } from '../../../src/shell/view-place.tsx';
import type { SurfaceEntry } from '../../../src/surfaces/registry.ts';
import { interact, type Mounted, mount } from '../../support/dom.ts';
import { entryOf, manifestOf } from '../shell/frame-fixtures.tsx';

/**
 * WORK TEXT HAS ONE RENDERER (`WorkProse`, the shell's `ProseView`): what Conversation provides where it may draw, the shell's
 * Markdown where it may not; and its box holds the height the document had last time on this device while its text is still
 * being read, so a revisit shifts nothing (a first view on a cold worker may settle once).
 */

const memory = (): HeightStorage & { readonly data: Map<string, string> } => {
  const data = new Map<string, string>();
  return { data, getItem: key => data.get(key) ?? null, setItem: (key, value) => void data.set(key, value) };
};

/** What Conversation provides: a text that begins `wait:` is "still being read" and says so, as Durian's view does. */
const provider = (): SurfaceEntry => {
  const manifest = manifestOf('conversation', { ui: { screens: [] } });
  return entryOf(
    manifest,
    provideToShell(implementApp(manifest, { build: () => ({}) }), {
      prose: function Durian({ text, className, terms }) {
        return (
          <section
            className={className}
            data-mark="durian"
            data-terms={terms?.map(entry => entry.term).join(',') ?? 'none'}
            {...(text.startsWith('wait:') ? { [PENDING_PROSE_ATTRIBUTE]: '' } : {})}
          >
            {text}
          </section>
        );
      },
    }),
  );
};

/** What Conversation provides while its code is still arriving: a view that suspends until the test lets it through. */
const lateProvider = (arrives: Promise<void>): SurfaceEntry => {
  const manifest = manifestOf('conversation', { ui: { screens: [] } });
  const Late = lazy(async () => {
    await arrives;
    return { default: ({ text }: { text: string }) => <section data-mark="durian">{text}</section> };
  });
  return entryOf(manifest, provideToShell(implementApp(manifest, { build: () => ({}) }), { prose: Late as never }));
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

const inShell = (surfaces: readonly SurfaceEntry[], child: ReactNode, daemon = 'd1'): ReactElement => {
  const runtime = { surfaces, standing: () => ({ state: 'allowed' }), subscribe: () => () => undefined };
  return (
    <ShellContext.Provider value={{ runtime } as unknown as ShellModel}>
      <WithViewPlace place={{ daemon, machine: 'Durian' } as unknown as ViewPlace}>{child}</WithViewPlace>
    </ShellContext.Provider>
  );
};

let view: Mounted | null = null;
let restore: () => void = () => undefined;
/**
 * happy-dom's own viewport switch: assigning `window.innerWidth` leaves an own property that shadows `setViewport` for every
 * later file in the process.
 */
const setWidth = (width: number): void =>
  (window as unknown as { happyDOM: { setViewport(v: { width: number; height: number }): void } }).happyDOM.setViewport(
    {
      width,
      height: window.innerHeight,
    },
  );
/** The window's own width, as the box's room when nothing around it scrolls or clips: none until a test says (heights are then kept at width 0). */
const windowWidth = window.innerWidth;
beforeEach(() => {
  setWidth(0);
});
afterEach(async () => {
  setWidth(windowWidth);
  await view?.unmount();
  view = null;
  restore();
  restore = () => undefined;
  // The device's own store is shared by every view that is not handed one: each test starts from none.
  deviceHeights.reset();
});
const root = (): HTMLElement => (view as Mounted).container;
/** The box around the prose: the one that holds its height. */
const box = (): HTMLElement => root().firstElementChild as HTMLElement;

/** Every box reports `height` as its drawn height until told otherwise. */
const measuring = (
  initial: number,
  initialWidth = 0,
): { set: (next: number) => void; width: (next: number) => void } => {
  let height = initial;
  setWidth(initialWidth);
  const proto = HTMLElement.prototype;
  // HTMLElement itself has no method of its own (it is inherited from Element): put back exactly what was there, so another file's stub on
  // Element.prototype is not shadowed by a leftover own property.
  const own = Object.getOwnPropertyDescriptor(proto, 'getBoundingClientRect');
  const inherited = proto.getBoundingClientRect;
  proto.getBoundingClientRect = function measured(this: HTMLElement) {
    return { ...inherited.call(this), height } as DOMRect;
  };
  restore = () => {
    if (own === undefined) delete (proto as { getBoundingClientRect?: unknown }).getBoundingClientRect;
    else Object.defineProperty(proto, 'getBoundingClientRect', own);
  };
  return {
    set: next => {
      height = next;
    },
    width: next => {
      setWidth(next);
    },
  };
};

describe('WorkProse draws', () => {
  test('Work text with what Conversation provides, in a box that may shrink and wrap', async () => {
    view = await mount(inShell([provider()], <WorkProse className="extra" text="**hi**" />));
    const drawn = root().querySelector('section[data-mark="durian"]');
    expect(drawn?.textContent).toBe('**hi**');
    expect(drawn?.className).toBe('fy-work-prose min-w-0 max-w-full break-words extra');
    expect(box().className).toBe('flow-root min-w-0 max-w-full');
    expect(drawn?.getAttribute('data-terms')).toBe('none');
  });

  test('the task’s glossary is handed to Conversation’s view', async () => {
    view = await mount(
      inShell([provider()], <WorkProse terms={[{ term: 'cache', meaning: 'saved work' }]} text="hi" />),
    );
    expect(root().querySelector('section')?.getAttribute('data-terms')).toBe('cache');
  });

  test("the shell's Markdown where nothing provides it, with the same box", async () => {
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
    expect(drawn.map(item => item.getAttribute('data-door'))).toEqual(['false', 'false']);
    expect(drawn.map(item => item.getAttribute('data-proves'))).toEqual(['true', 'true']);
  });
});

describe('the box is where a reader goes when the word they were on is removed (r6 #3)', () => {
  const settle = (): Promise<void> => interact(async () => new Promise<void>(resolve => queueMicrotask(resolve)));
  const placed = (): HTMLButtonElement => {
    const button = document.createElement('button');
    box().append(button);
    return button;
  };

  test('is a focusable box (tabIndex -1) that a view inside it reaches through a stable ref, and nothing outside a Work text has one', async () => {
    const seen: Array<unknown> = [];
    const Probe = () => {
      seen.push(useProseFocusTarget());
      return null;
    };
    view = await mount(
      <>
        <Probe />
        <WorkProse text="hi" />
      </>,
    );
    expect(box().getAttribute('tabindex')).toBe('-1');
    expect(seen[0]).toBeNull();
    const inside = await mount(
      inShell(
        [
          entryOf(manifestOf('conversation', { ui: { screens: [] } }), {
            ...provideToShell(implementApp(manifestOf('conversation'), { build: () => ({}) }), {
              prose: function Reader() {
                seen.push(useProseFocusTarget());
                return null;
              },
            }),
          }),
        ],
        <WorkProse text="hi" />,
      ),
    );
    const target = seen.at(-1) as { current: HTMLElement | null };
    expect(target.current as Element | null).toBe(inside.container.firstElementChild);
    await inside.unmount();
  });

  test('puts focus on the box when the element focus was on is removed, and on nothing else', async () => {
    view = await mount(<WorkProse text="hi" />);
    const button = placed();
    button.focus();
    button.remove();
    await settle();
    expect(document.activeElement).toBe(box());
  });

  test('leaves focus alone when it moved on before the removal: another element, or nowhere', async () => {
    view = await mount(<WorkProse text="hi" />);
    const first = placed();
    const second = placed();
    first.focus();
    second.focus();
    first.remove();
    await settle();
    expect(document.activeElement).toBe(second);
    const outside = document.createElement('button');
    document.body.append(outside);
    outside.focus();
    second.remove();
    await settle();
    expect(document.activeElement).toBe(outside);
    outside.remove();
    // Blurred to the page itself, then the element goes: the reader had already left, so nothing is taken.
    const third = placed();
    third.focus();
    third.blur();
    await settle();
    third.remove();
    await settle();
    expect(document.activeElement).toBe(document.body);
  });

  test('stops watching when the view goes', async () => {
    view = await mount(<WorkProse text="hi" />);
    const element = box();
    const button = placed();
    button.focus();
    await view.unmount();
    view = null;
    button.remove();
    await settle();
    expect(document.activeElement).not.toBe(element);
  });
});

describe('the box holds the height the document had last time while its text is read (r5: no parser on the page, so a revisit must not shift)', () => {
  test('holds the remembered height while the text is pending, lets go when it is read, and remembers what it was drawn at', async () => {
    const heights = new RenderedHeights(memory());
    heights.remember(heightKey('d1\u0000task:F1:brief', 0), 300);
    const screen = measuring(180);
    view = await mount(
      inShell([provider()], <WorkProse docKey="task:F1:brief" heights={heights} text="wait: reading" />),
    );
    expect(box().style.height).toBe('300px');
    // IS that tall (never a minimum), and clips a plain text taller than that.
    expect(box().style.overflow).toBe('hidden');
    expect(box().style.minHeight).toBe('');
    // The text is read: the box is released, and its height now is the one remembered.
    await view.render(inShell([provider()], <WorkProse docKey="task:F1:brief" heights={heights} text="read" />));
    await interact(async () => undefined);
    expect(box().style.height).toBe('');
    expect(box().style.overflow).toBe('');
    expect(heights.get(heightKey('d1\u0000task:F1:brief', 0))).toBe(180);
    // A rewrite that is pending again is held at what the document was drawn at.
    screen.set(240);
    await view.render(inShell([provider()], <WorkProse docKey="task:F1:brief" heights={heights} text="wait: again" />));
    await interact(async () => undefined);
    expect(box().style.height).toBe('180px');
  });

  test('a first view has no height to hold: the plain text is drawn in an unheld box, and the document’s height is remembered once it is read', async () => {
    const heights = new RenderedHeights(memory());
    measuring(222);
    view = await mount(inShell([provider()], <WorkProse docKey="a" heights={heights} text="wait: first" />));
    expect(box().style.height).toBe('');
    expect(heights.get(heightKey('d1\u0000a', 0))).toBeUndefined();
    await view.render(inShell([provider()], <WorkProse docKey="a" heights={heights} text="read" />));
    await interact(async () => undefined);
    expect(heights.get(heightKey('d1\u0000a', 0))).toBe(222);
  });

  test('a revisit finds what the last visit drew, through the device’s storage', async () => {
    const storage = memory();
    measuring(150);
    view = await mount(
      inShell([provider()], <WorkProse docKey="a" heights={new RenderedHeights(storage)} text="read" />),
    );
    await view.unmount();
    view = await mount(
      inShell([provider()], <WorkProse docKey="a" heights={new RenderedHeights(storage)} text="wait: again" />),
    );
    expect(box().style.height).toBe('150px');
  });

  test('two machines holding the same document key never share a height', async () => {
    const heights = new RenderedHeights(memory());
    heights.remember(heightKey('m1\u0000task:F1:brief', 0), 300);
    view = await mount(
      inShell([provider()], <WorkProse docKey="task:F1:brief" heights={heights} text="wait: x" />, 'm2'),
    );
    expect(box().style.height).toBe('');
    await view.render(
      inShell([provider()], <WorkProse docKey="task:F1:brief" heights={heights} text="wait: x" />, 'm1'),
    );
    await interact(async () => undefined);
    expect(box().style.height).toBe('300px');
  });

  test('a text with no name is held by its words, wherever it sits, and another text is not held at its height', async () => {
    const heights = new RenderedHeights(memory());
    measuring(100);
    heights.remember(heightKey(`d1\u0000${textKey('wait: the words')}`, 0), 260);
    view = await mount(inShell([provider()], <WorkProse heights={heights} text="wait: the words" />));
    expect(box().style.height).toBe('260px');
    await view.render(inShell([provider()], <WorkProse heights={heights} text="wait: other words" />));
    await interact(async () => undefined);
    expect(box().style.height).toBe('');
  });

  test('a view with no machine remembers and holds nothing', async () => {
    const heights = new RenderedHeights(memory());
    measuring(100);
    heights.remember(heightKey('d1\u0000a', 0), 300);
    view = await mount(<WorkProse docKey="a" heights={heights} text="wait: no machine" />);
    expect(box().style.height).toBe('');
    // A view with no machine at all (no view place around it).
    await view.render(<WorkProse docKey="a" heights={heights} text="wait: no machine" />);
    await interact(async () => undefined);
    expect(box().style.height).toBe('');
    expect(heights.get(heightKey('d1\u0000a', 0))).toBe(300);
  });

  test('a late renderer chunk is held at the remembered height too: the plain stand-in is the same box as the document (r5 #3)', async () => {
    const heights = new RenderedHeights(memory());
    heights.remember(heightKey('d1\u0000task:F1:brief', 0), 410);
    let arrive: () => void = () => undefined;
    const arrives = new Promise<void>(resolve => {
      arrive = resolve;
    });
    measuring(405);
    view = await mount(
      inShell([lateProvider(arrives)], <WorkProse docKey="task:F1:brief" heights={heights} text="a spec" />),
    );
    // The chunk has not arrived: Markdown stands in, marked pending, in a box held at its last height.
    expect(root().querySelector(`[${PENDING_PROSE_ATTRIBUTE}]`)).not.toBeNull();
    expect(root().querySelector('section[data-mark="durian"]')).toBeNull();
    expect(box().style.height).toBe('410px');
    await interact(async () => {
      arrive();
      await arrives;
    });
    await interact(async () => undefined);
    expect(root().querySelector('section[data-mark="durian"]')?.textContent).toBe('a spec');
    expect(root().querySelector(`[${PENDING_PROSE_ATTRIBUTE}]`)).toBeNull();
    expect(box().style.height).toBe('');
    expect(heights.get(heightKey('d1\u0000task:F1:brief', 0))).toBe(405);
  });

  test('follows the document as it grows or shrinks once drawn (a wider window, a font arriving), and never while it is pending', async () => {
    const callbacks: Array<() => void> = [];
    const disconnected: boolean[] = [];
    const host = globalThis as { ResizeObserver?: unknown };
    const original = host.ResizeObserver;
    host.ResizeObserver = class {
      constructor(callback: () => void) {
        callbacks.push(callback);
      }
      observe(): void {}
      disconnect(): void {
        disconnected.push(true);
      }
    };
    try {
      const heights = new RenderedHeights(memory());
      const screen = measuring(100);
      view = await mount(inShell([provider()], <WorkProse docKey="a" heights={heights} text="read" />));
      expect(heights.get(heightKey('d1\u0000a', 0))).toBe(100);
      screen.set(160);
      for (const run of callbacks) run();
      expect(heights.get(heightKey('d1\u0000a', 0))).toBe(160);
      await view.render(inShell([provider()], <WorkProse docKey="a" heights={heights} text="wait: again" />));
      await interact(async () => undefined);
      screen.set(999);
      for (const run of callbacks) run();
      expect(heights.get(heightKey('d1\u0000a', 0))).toBe(160);
      await view.unmount();
      view = null;
      expect(disconnected.length).toBeGreaterThan(0);
    } finally {
      host.ResizeObserver = original;
    }
  });

  test('a height is kept per width: a phone turned on its side is a first view at the new width, and each width keeps its own (r7 #6)', async () => {
    const heights = new RenderedHeights(memory());
    const screen = measuring(180, 844);
    view = await mount(inShell([provider()], <WorkProse docKey="a" heights={heights} text="read" />));
    expect(heights.get(heightKey('d1\u0000a', 844))).toBe(180);
    // Reopened at 390 px: the 844 px height is not this document's height here, so nothing is held (a first view).
    await view.unmount();
    screen.set(330);
    screen.width(390);
    view = await mount(inShell([provider()], <WorkProse docKey="a" heights={heights} text="wait: again" />));
    expect(box().style.height).toBe('');
    await view.render(inShell([provider()], <WorkProse docKey="a" heights={heights} text="read" />));
    await interact(async () => undefined);
    expect(heights.get(heightKey('d1\u0000a', 390))).toBe(330);
    // Back at 390 the revisit is held at 390's height, and at 844 at 844's.
    await view.render(inShell([provider()], <WorkProse docKey="a" heights={heights} text="wait: again" />));
    await interact(async () => undefined);
    expect(box().style.height).toBe('330px');
    await view.unmount();
    screen.width(844);
    view = await mount(inShell([provider()], <WorkProse docKey="a" heights={heights} text="wait: again" />));
    expect(box().style.height).toBe('180px');
  });

  test('the width a height is kept at is the room of the screen area that holds the box (the nearest ancestor that scrolls), never the box’s own or its container’s (r7 #6)', async () => {
    const heights = new RenderedHeights(memory());
    const screen = measuring(120, 0);
    // The area that holds the box scrolls, and is 320 wide whatever the box inside wraps to; the window is another width.
    const rects = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = function sized(this: HTMLElement) {
      return { ...rects.call(this), height: 120, width: this.dataset.scroller === undefined ? 77 : 320 } as DOMRect;
    };
    try {
      screen.width(999);
      view = await mount(
        inShell(
          [provider()],
          <div data-scroller="" style={{ overflowY: 'auto' }}>
            <div>
              <WorkProse docKey="a" heights={heights} text="read" />
            </div>
          </div>,
        ),
      );
      expect(heights.get(heightKey('d1\u0000a', 320))).toBe(120);
      expect(heights.get(heightKey('d1\u0000a', 77))).toBeUndefined();
      expect(heights.get(heightKey('d1\u0000a', 999))).toBeUndefined();
    } finally {
      HTMLElement.prototype.getBoundingClientRect = rects;
    }
  });

  test('a width that changes under a mounted box is held at, or released from, the height of the new width', async () => {
    const callbacks: Array<() => void> = [];
    const host = globalThis as { ResizeObserver?: unknown };
    const original = host.ResizeObserver;
    host.ResizeObserver = class {
      constructor(callback: () => void) {
        callbacks.push(callback);
      }
      observe(): void {}
      disconnect(): void {}
    };
    try {
      const heights = new RenderedHeights(memory());
      heights.remember(heightKey('d1\u0000a', 844), 180);
      const screen = measuring(100, 844);
      view = await mount(inShell([provider()], <WorkProse docKey="a" heights={heights} text="wait: x" />));
      expect(box().style.height).toBe('180px');
      screen.width(390);
      for (const run of callbacks) run();
      expect(box().style.height).toBe('');
      screen.width(844);
      for (const run of callbacks) run();
      expect(box().style.height).toBe('180px');
    } finally {
      host.ResizeObserver = original;
    }
  });

  test('a definition that is still being read inside a glossary tip never holds the box the tip hangs from (r7 #3)', async () => {
    const heights = new RenderedHeights(memory());
    heights.remember(heightKey('d1\u0000outer', 0), 300);
    heights.remember(heightKey('d1\u0000outer:tip', 0), 40);
    const manifest = manifestOf('conversation', { ui: { screens: [] } });
    const nested = entryOf(
      manifest,
      provideToShell(implementApp(manifest, { build: () => ({}) }), {
        prose: function Nested({ text }) {
          // The drawn document of the outer text holds an open tip, whose meaning is a Work text of its own, still being read.
          return text === 'outer' ? (
            <section data-mark="outer">
              <WorkProse docKey="outer:tip" heights={heights} text="wait: meaning" />
            </section>
          ) : (
            <section {...{ [PENDING_PROSE_ATTRIBUTE]: '' }}>{text}</section>
          );
        },
      }),
    );
    view = await mount(inShell([nested], <WorkProse docKey="outer" heights={heights} text="outer" />));
    // The outer box is released: a held box clips, and the tip hangs below its last line.
    expect(box().style.height).toBe('');
    expect(box().style.overflow).toBe('');
    // The definition's own box is held at its own height.
    const inner = root().querySelector('[data-mark="outer"]')?.firstElementChild as HTMLElement;
    expect(inner.style.height).toBe('40px');
    // The outer text being read itself still holds the outer box.
    await view.render(inShell([nested], <WorkProse docKey="outer" heights={heights} text="wait: outer" />));
    await interact(async () => undefined);
    expect(box().style.height).toBe('300px');
  });

  test('does without a resize observer where the browser has none', async () => {
    const host = globalThis as { ResizeObserver?: unknown };
    const original = host.ResizeObserver;
    delete host.ResizeObserver;
    try {
      const heights = new RenderedHeights(memory());
      measuring(90);
      view = await mount(inShell([provider()], <WorkProse docKey="a" heights={heights} text="read" />));
      expect(heights.get(heightKey('d1\u0000a', 0))).toBe(90);
    } finally {
      host.ResizeObserver = original;
    }
  });

  test('lets go of a held box when the document it belongs to is replaced by another', async () => {
    const heights = new RenderedHeights(memory());
    heights.remember(heightKey('d1\u0000a', 0), 300);
    view = await mount(inShell([provider()], <WorkProse docKey="a" heights={heights} text="wait: x" />));
    expect(box().style.height).toBe('300px');
    await view.render(inShell([provider()], <WorkProse docKey="b" heights={heights} text="wait: x" />));
    await interact(async () => undefined);
    expect(box().style.height).toBe('');
  });

  test('a held box is released when the view goes (nothing is left on the element)', async () => {
    const heights = new RenderedHeights(memory());
    heights.remember(heightKey('d1\u0000a', 0), 300);
    view = await mount(inShell([provider()], <WorkProse docKey="a" heights={heights} text="wait: x" />));
    const held = box();
    expect(held.style.overflow).toBe('hidden');
    await view.unmount();
    view = null;
    expect(held.style.height).toBe('');
    expect(held.style.overflow).toBe('');
  });

  test('uses this device’s own heights when none are handed in', async () => {
    view = await mount(inShell([provider()], <WorkProse docKey="own-default" text="wait: x" />));
    expect(box().style.height).toBe('');
  });
});
