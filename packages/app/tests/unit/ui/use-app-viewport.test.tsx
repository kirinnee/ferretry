import { afterEach, describe, expect, it } from 'bun:test';

import {
  installAppViewport,
  KEYBOARD_MIN_PX,
  REVEAL_MARGIN_PX,
  revealInScroller,
  type AppViewportEnvironment,
  useAppViewport,
} from '../../../src/ui/hooks/use-app-viewport.ts';
import { KEYBOARD_ATTRIBUTE } from '../../../src/ui/hooks/use-keyboard-open.ts';
import '../../support/dom.ts';
import { mount } from '../../support/dom.ts';

class Events {
  readonly listeners = new Map<string, Set<() => void>>();
  add(type: string, listener: () => void): void {
    const set = this.listeners.get(type) ?? new Set<() => void>();
    set.add(listener);
    this.listeners.set(type, set);
  }
  remove(type: string, listener: () => void): void {
    this.listeners.get(type)?.delete(listener);
  }
  emit(type: string): void {
    for (const listener of this.listeners.get(type) ?? []) listener();
  }
}

const makeEnvironment = () => {
  const viewportEvents = new Events();
  const windowEvents = new Events();
  const documentEvents = new Events();
  let width = 390;
  let innerHeight = 844;
  let visualHeight = 844;
  let offsetTop = 0;
  let coarse = true;
  let scroll = { x: 0, y: 0 };
  const frames = new Map<number, () => void>();
  let nextFrame = 1;
  const root = document.documentElement.cloneNode(false) as HTMLElement;
  const revealed: Element[] = [];
  const env: AppViewportEnvironment = {
    root,
    document: {
      get activeElement() {
        return document.activeElement;
      },
      addEventListener: documentEvents.add.bind(documentEvents),
      removeEventListener: documentEvents.remove.bind(documentEvents),
    },
    innerWidth: () => width,
    innerHeight: () => innerHeight,
    scroll: () => scroll,
    scrollTo: (x, y) => {
      scroll = { x, y };
    },
    visualViewport: {
      read: () => ({ height: visualHeight, offsetTop }),
      addEventListener: viewportEvents.add.bind(viewportEvents),
      removeEventListener: viewportEvents.remove.bind(viewportEvents),
    },
    coarsePointer: () => coarse,
    requestFrame: callback => {
      const id = nextFrame++;
      frames.set(id, callback);
      return id;
    },
    cancelFrame: id => frames.delete(id),
    addWindowListener: windowEvents.add.bind(windowEvents),
    removeWindowListener: windowEvents.remove.bind(windowEvents),
    reveal: element => void revealed.push(element),
  };
  return {
    env,
    root,
    revealed,
    viewportEvents,
    windowEvents,
    documentEvents,
    set: (
      next: Partial<{
        width: number;
        innerHeight: number;
        visualHeight: number;
        offsetTop: number;
        coarse: boolean;
        scroll: { x: number; y: number };
      }>,
    ) => {
      width = next.width ?? width;
      innerHeight = next.innerHeight ?? innerHeight;
      visualHeight = next.visualHeight ?? visualHeight;
      offsetTop = next.offsetTop ?? offsetTop;
      coarse = next.coarse ?? coarse;
      scroll = next.scroll ?? scroll;
    },
    flush: () => {
      for (const callback of frames.values()) callback();
      frames.clear();
    },
    frameCount: () => frames.size,
  };
};

afterEach(() => {
  for (const input of document.querySelectorAll('input')) input.remove();
});

describe('installAppViewport', () => {
  it('publishes the visual geometry, detects a focused phone keyboard, restores document scroll, and cleans up', () => {
    const fixture = makeEnvironment();
    fixture.set({ scroll: { x: 3, y: 4 } });
    // A leftover from an earlier keyboard frame must not outlive a page that starts at rest.
    fixture.root.style.setProperty('--app-h', '400px');
    fixture.root.style.setProperty('--app-top', '9px');
    const stop = installAppViewport(fixture.env);
    // AT REST NOTHING SIZES THE SHELL FROM HERE: the stylesheet's 100dvh is the screen.
    expect(fixture.root.style.getPropertyValue('--app-h')).toBe('');
    expect(fixture.root.style.getPropertyValue('--app-top')).toBe('');
    expect(fixture.root.style.getPropertyValue('--kb-h')).toBe('0px');
    expect(fixture.root.getAttribute(KEYBOARD_ATTRIBUTE)).toBeNull();

    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();
    fixture.set({ visualHeight: 500, offsetTop: 10 });
    fixture.viewportEvents.emit('resize');
    fixture.viewportEvents.emit('scroll');
    expect(fixture.frameCount()).toBe(1);
    fixture.flush();
    expect(fixture.root.style.getPropertyValue('--kb-h')).toBe(`${844 - 500 - 10}px`);
    expect(fixture.root.getAttribute(KEYBOARD_ATTRIBUTE)).toBe('open');
    // The keyboard pans the visual viewport, so the shell follows the visible box while it is up.
    expect(fixture.root.style.getPropertyValue('--app-h')).toBe('500px');
    expect(fixture.root.style.getPropertyValue('--app-top')).toBe('10px');
    // The keyboard came up over the focused field, so the field is brought back into view — once, on the
    // opening frame, never again while the reader scrolls with the keyboard up.
    expect(fixture.revealed).toEqual([input]);
    fixture.set({ visualHeight: 480 });
    fixture.viewportEvents.emit('resize');
    fixture.flush();
    expect(fixture.revealed).toEqual([input]);

    fixture.set({ coarse: false, visualHeight: 844, offsetTop: -4 });
    fixture.windowEvents.emit('orientationchange');
    fixture.documentEvents.emit('visibilitychange');
    fixture.flush();
    expect(fixture.root.getAttribute(KEYBOARD_ATTRIBUTE)).toBeNull();
    // The keyboard closed: the visible-box numbers go, and the shell is the screen again.
    expect(fixture.root.style.getPropertyValue('--app-h')).toBe('');
    expect(fixture.root.style.getPropertyValue('--app-top')).toBe('');
    expect(KEYBOARD_MIN_PX).toBe(120);

    fixture.viewportEvents.emit('resize');
    expect(fixture.frameCount()).toBe(1);
    stop();
    expect(fixture.frameCount()).toBe(0);
    fixture.viewportEvents.emit('resize');
    expect(fixture.frameCount()).toBe(0);
  });

  it('can mount the browser hook when visualViewport is absent, retaining the inner-height fallback', async () => {
    const Probe = () => {
      useAppViewport();
      return <span />;
    };
    const view = await mount(<Probe />);
    // Mounted and measuring (--kb-h is always written); at rest the shell keeps its CSS height.
    expect(document.documentElement.style.getPropertyValue('--kb-h')).not.toBe('');
    expect(document.documentElement.style.getPropertyValue('--app-h')).toBe('');
    await view.unmount();
  });

  it('adapts a native visualViewport when the browser provides one', async () => {
    const previous = Object.getOwnPropertyDescriptor(window, 'visualViewport');
    const listeners = new Set<() => void>();
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      value: {
        height: 600,
        offsetTop: 8,
        addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
        removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
      } as unknown as VisualViewport,
    });
    const Probe = () => {
      useAppViewport();
      return <span />;
    };
    try {
      const view = await mount(<Probe />);
      // The adapter reads the native height and pan offset: what the keyboard hides is measured from them.
      expect(document.documentElement.style.getPropertyValue('--kb-h')).toBe(
        `${Math.max(0, Math.round(window.innerHeight - 600 - 8))}px`,
      );
      expect(listeners.size).toBe(1);
      await view.unmount();
      expect(listeners.size).toBe(0);
    } finally {
      if (previous) Object.defineProperty(window, 'visualViewport', previous);
      else Reflect.deleteProperty(window, 'visualViewport');
    }
  });
});

describe('installAppViewport on a resizes-content window', () => {
  /** Both boxes shrink together: nothing is covered, the browser resized the page itself. */
  const resize = (fixture: ReturnType<typeof makeEnvironment>, width: number, height: number) => {
    fixture.set({ width, innerHeight: height, visualHeight: height });
    fixture.viewportEvents.emit('resize');
    fixture.flush();
  };
  const isOpen = (fixture: ReturnType<typeof makeEnvironment>) =>
    fixture.root.getAttribute(KEYBOARD_ATTRIBUTE) === 'open';
  const focused = () => {
    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();
    return input;
  };
  /** A phone at rest in portrait, a field focused and the keyboard up over it (the page shrank to 500). */
  const typingPortrait = () => {
    const fixture = makeEnvironment();
    resize(fixture, 390, 844);
    installAppViewport(fixture.env);
    const input = focused();
    resize(fixture, 390, 500);
    expect(isOpen(fixture)).toBe(true);
    return { fixture, input };
  };

  it('does not read a shorter window with a fine pointer as a keyboard', () => {
    const fixture = makeEnvironment();
    fixture.set({ coarse: false });
    resize(fixture, 720, 900);
    installAppViewport(fixture.env);
    focused();
    resize(fixture, 720, 750);
    expect(isOpen(fixture)).toBe(false);
    expect(fixture.root.style.getPropertyValue('--app-h')).toBe('');
    // The same shortening on a touch screen IS the keyboard, and what a keyboard covers counts on any pointer.
    fixture.set({ coarse: true });
    resize(fixture, 720, 740);
    expect(isOpen(fixture)).toBe(true);
    fixture.set({ coarse: false, innerHeight: 900, visualHeight: 740 });
    fixture.viewportEvents.emit('resize');
    fixture.flush();
    expect(isOpen(fixture)).toBe(true);
    expect(fixture.root.style.getPropertyValue('--kb-h')).toBe('160px');
  });

  it('keeps an open keyboard through a rotation while a field is focused, and publishes the held box', () => {
    const { fixture } = typingPortrait();
    resize(fixture, 844, 200);
    expect(isOpen(fixture)).toBe(true);
    expect(fixture.root.style.getPropertyValue('--app-h')).toBe('200px');
    expect(fixture.root.style.getPropertyValue('--kb-h')).toBe('0px');
    // The keyboard moves a little in its new place: still held, and the field is not revealed a second time.
    resize(fixture, 844, 230);
    expect(isOpen(fixture)).toBe(true);
    expect(fixture.revealed).toHaveLength(1);
  });

  it('releases the hold when the keyboard is put away without a blur, and learns the baseline there', () => {
    const { fixture } = typingPortrait();
    resize(fixture, 844, 200);
    resize(fixture, 844, 310);
    expect(isOpen(fixture)).toBe(true);
    resize(fixture, 844, 390);
    expect(isOpen(fixture)).toBe(false);
    expect(fixture.root.style.getPropertyValue('--app-h')).toBe('');
    // Still focused: the keyboard coming back is now judged against the learned baseline, not held blindly.
    resize(fixture, 844, 200);
    expect(isOpen(fixture)).toBe(true);
    resize(fixture, 844, 390);
    expect(isOpen(fixture)).toBe(false);
  });

  it('releases the hold the moment typing ends', () => {
    const { fixture, input } = typingPortrait();
    resize(fixture, 844, 200);
    expect(isOpen(fixture)).toBe(true);
    // The blur takes the keyboard down: the page grows back, and that frame is the new width's baseline.
    input.blur();
    resize(fixture, 844, 390);
    expect(isOpen(fixture)).toBe(false);
    focused();
    resize(fixture, 844, 200);
    expect(isOpen(fixture)).toBe(true);
  });

  it('holds across a second rotation to another width, and never sticks open', () => {
    const { fixture } = typingPortrait();
    resize(fixture, 844, 200);
    // Back to the first width, which has a baseline: judged against it, the box is shortened, so it is open.
    resize(fixture, 390, 500);
    expect(isOpen(fixture)).toBe(true);
    // A third width with no baseline: the hold starts again from ITS own smallest height.
    resize(fixture, 600, 250);
    expect(isOpen(fixture)).toBe(true);
    resize(fixture, 600, 380);
    expect(isOpen(fixture)).toBe(false);
  });

  it('lets go when a keyboard that COVERED the turned window goes down without a blur', () => {
    const { fixture } = typingPortrait();
    fixture.set({ width: 844, innerHeight: 390, visualHeight: 190 });
    fixture.viewportEvents.emit('resize');
    fixture.flush();
    expect(isOpen(fixture)).toBe(true);
    fixture.set({ visualHeight: 390 });
    fixture.viewportEvents.emit('resize');
    fixture.flush();
    expect(isOpen(fixture)).toBe(false);
  });

  it('does not invent a keyboard when it was closed before the rotation', () => {
    const fixture = makeEnvironment();
    resize(fixture, 390, 844);
    installAppViewport(fixture.env);
    focused();
    expect(isOpen(fixture)).toBe(false);
    resize(fixture, 844, 390);
    expect(isOpen(fixture)).toBe(false);
  });
});

describe('revealInScroller', () => {
  const rect = (top: number, bottom: number) => () => ({ top, bottom }) as DOMRect;
  const scene = (field: { top: number; bottom: number }) => {
    const shell = document.createElement('div');
    const scroller = document.createElement('div');
    const wrapper = document.createElement('div');
    const input = document.createElement('input');
    wrapper.append(input);
    scroller.append(wrapper);
    shell.append(scroller);
    scroller.getBoundingClientRect = rect(100, 300);
    input.getBoundingClientRect = rect(field.top, field.bottom);
    const overflow = new Map<Element, string>([
      [shell, 'hidden'],
      [scroller, 'auto'],
    ]);
    return { shell, scroller, input, overflowY: (node: Element) => overflow.get(node) ?? 'visible' };
  };

  it('scrolls a field below its scroller up into it, and never a box that only clips', () => {
    const { shell, scroller, input, overflowY } = scene({ top: 340, bottom: 380 });
    revealInScroller(input, overflowY);
    expect(scroller.scrollTop).toBe(80 + REVEAL_MARGIN_PX);
    expect(shell.scrollTop).toBe(0);
  });

  it('keeps the top of a field taller than its scroller in view', () => {
    const { scroller, input, overflowY } = scene({ top: 200, bottom: 420 });
    revealInScroller(input, overflowY);
    expect(scroller.scrollTop).toBe(100 - REVEAL_MARGIN_PX);
  });

  it('scrolls a field above its scroller back down into it', () => {
    const { scroller, input, overflowY } = scene({ top: 60, bottom: 100 });
    scroller.scrollTop = 200;
    revealInScroller(input, overflowY);
    expect(scroller.scrollTop).toBe(200 - 40 - REVEAL_MARGIN_PX);
  });

  it('leaves a field that is already in view, and one with no scroller at all, where it is', () => {
    const { scroller, input, overflowY } = scene({ top: 150, bottom: 190 });
    revealInScroller(input, overflowY);
    expect(scroller.scrollTop).toBe(0);
    const loose = document.createElement('input');
    document.createElement('div').append(loose);
    revealInScroller(loose);
  });
});
