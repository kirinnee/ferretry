import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { createRef, StrictMode } from 'react';
import { Dialog, type DialogProps } from '../../../src/ui/dialog.tsx';
import { standsOnBackEntry } from '../../../src/ui/hooks/use-back-dismiss.ts';
import { interact, mount, must, pressKey } from '../../support/dom.ts';

const dialog = ({
  title = 'Request',
  ...props
}: Partial<Omit<DialogProps, 'title' | 'ariaLabel' | 'children'>> & { title?: string } = {}) => (
  <Dialog open onClose={() => {}} title={title} {...props}>
    <button type="button">Answer</button>
  </Dialog>
);
const panel = () => must(document.querySelector<HTMLElement>('[role="dialog"]'), 'dialog');
const scrim = () => must(document.querySelector<HTMLElement>('.fy-dialog__scrim'), 'scrim');
let back: ReturnType<typeof spyOn>;

beforeEach(() => {
  // History traversal belongs to the browser test. Here it must not leak an asynchronous popstate
  // into the next test; each simulated Back below explicitly delivers the state and event together.
  back = spyOn(window.history, 'back').mockImplementation(() => {});
  window.history.replaceState({}, '');
});
afterEach(() => back.mockRestore());

describe('Dialog', () => {
  it('reserves only one Back entry through the app StrictMode mount replay', async () => {
    const push = spyOn(window.history, 'pushState');
    try {
      const mounted = await mount(<StrictMode>{dialog({ variant: 'fullscreen' })}</StrictMode>);
      expect(push).toHaveBeenCalledTimes(1);
      expect(back).not.toHaveBeenCalled();
      await mounted.unmount();
      expect(back).toHaveBeenCalledTimes(1);
    } finally {
      push.mockRestore();
    }
  });
  it('keeps the centred default and exports a labelled full-screen variant', async () => {
    const mounted = await mount(dialog());
    expect(panel().closest('.fy-dialog')?.getAttribute('data-variant')).toBe('centred');
    await mounted.render(dialog({ variant: 'fullscreen' }));
    expect(panel().closest('.fy-dialog')?.getAttribute('data-variant')).toBe('fullscreen');
    expect(panel().getAttribute('aria-modal')).toBe('true');
    expect(document.getElementById(panel().getAttribute('aria-labelledby') ?? '')?.textContent).toBe('Request');
    expect(document.activeElement).toBe(panel());
    await mounted.unmount();
  });

  it('says how far up a window over a page in use reaches, and nothing once it is closed or for a modal', async () => {
    const root = document.documentElement;
    const reach = () => [root.hasAttribute('data-window-at-foot'), root.style.getPropertyValue('--window-foot')];
    let top = window.innerHeight - 301;
    // The panel stands in its overlay, and the overlay 10 points under the top of the screen.
    const names = ['offsetTop', 'offsetParent'] as const;
    const before = names.map(name => Object.getOwnPropertyDescriptor(HTMLElement.prototype, name));
    const isPanel = (each: HTMLElement) => each.getAttribute('role') === 'dialog';
    Object.defineProperties(HTMLElement.prototype, {
      offsetTop: {
        configurable: true,
        get(this: HTMLElement) {
          return isPanel(this) ? top - 10 : 10;
        },
      },
      offsetParent: {
        configurable: true,
        get(this: HTMLElement) {
          return isPanel(this) ? this.parentElement : null;
        },
      },
    });
    try {
      const mounted = await mount(dialog());
      expect(reach()).toEqual([false, '']);
      await mounted.render(dialog({ modal: false }));
      expect(reach()).toEqual([true, '301px']);
      top = window.innerHeight - 120;
      await interact(() => window.dispatchEvent(new Event('resize')));
      expect(reach()).toEqual([true, '120px']);
      await mounted.render(dialog({ modal: false, open: false }));
      expect(reach()).toEqual([false, '']);
      await mounted.render(dialog({ modal: false }));
      expect(reach()).toEqual([true, '120px']);
      await mounted.unmount();
      expect(reach()).toEqual([false, '']);
    } finally {
      for (const [at, name] of names.entries()) {
        Reflect.deleteProperty(HTMLElement.prototype, name);
        const own = before[at];
        if (own !== undefined) Object.defineProperty(HTMLElement.prototype, name, own);
      }
    }
  });

  it('renders nothing while closed', async () => {
    const mounted = await mount(dialog({ open: false, variant: 'fullscreen' }));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(mounted.container.hasAttribute('inert')).toBe(false);
    expect(window.history.state).toEqual({});
    await mounted.unmount();
  });

  for (const end of ['close', 'unmount'] as const) {
    it(`releases inertness and page scrolling and restores focus on ${end}`, async () => {
      const opener = document.createElement('button');
      const alreadyInert = document.createElement('div');
      alreadyInert.setAttribute('inert', '');
      document.body.append(opener, alreadyInert);
      opener.focus();
      document.body.style.setProperty('overflow', 'auto', 'important');
      const mounted = await mount(dialog());
      expect(opener.hasAttribute('inert')).toBe(true);
      expect(mounted.container.hasAttribute('inert')).toBe(true);
      expect(panel().closest('.fy-dialog')?.hasAttribute('inert')).toBe(false);
      expect(document.body.style.overflow).toBe('hidden');
      expect(document.documentElement.style.overflow).toBe('hidden');
      if (end === 'close') await mounted.render(dialog({ open: false }));
      await mounted.unmount();
      expect(opener.hasAttribute('inert')).toBe(false);
      expect(alreadyInert.hasAttribute('inert')).toBe(true);
      expect(document.body.style.overflow).toBe('auto');
      expect(document.body.style.getPropertyPriority('overflow')).toBe('important');
      expect(document.documentElement.style.overflow).toBe('');
      expect(document.activeElement).toBe(opener);
      opener.remove();
      alreadyInert.remove();
      document.body.style.removeProperty('overflow');
    });
  }

  it('keeps the page inert and locked if a lower dialog unmounts first', async () => {
    const lower = await mount(dialog());
    const lowerHost = must(panel().closest('.fy-dialog'), 'lower dialog host');
    const upper = await mount(dialog({ title: 'Top' }));
    expect(document.querySelectorAll('.fy-dialog')[0]?.hasAttribute('inert')).toBe(true);
    await lower.unmount();
    expect(lowerHost.hasAttribute('inert')).toBe(false);
    expect(upper.container.hasAttribute('inert')).toBe(true);
    expect(document.body.style.overflow).toBe('hidden');
    expect(panel().closest('.fy-dialog')?.hasAttribute('inert')).toBe(false);
    await upper.unmount();
    expect(document.body.style.overflow).toBe('');
  });

  it('restores a lower dialog’s portalled control when the upper dialog closes', async () => {
    const lower = await mount(dialog());
    // A control opened by the lower dialog after it mounted, like SelectBox's desktop popover.
    const popover = document.createElement('button');
    document.body.append(popover);
    const upper = await mount(dialog({ title: 'Top' }));
    expect(popover.hasAttribute('inert')).toBe(true);
    await upper.unmount();
    expect(popover.hasAttribute('inert')).toBe(false);
    expect(lower.container.hasAttribute('inert')).toBe(true);
    await lower.unmount();
    popover.remove();
  });

  it('blocks incidental closing until the caller allows it, using the latest rule', async () => {
    let closes = 0;
    const props = { variant: 'fullscreen' as const, closeLabel: 'Close', onClose: () => closes++ };
    const mounted = await mount(dialog({ ...props, dismissible: false }));
    expect(document.querySelector('[aria-label="Close"]')).toBeNull();
    await interact(() => pressKey(document, 'Escape'));
    await interact(() => scrim().click());
    const push = spyOn(window.history, 'pushState');
    await interact(() => {
      window.history.replaceState({}, '');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(push).not.toHaveBeenCalled();
    push.mockRestore();
    expect(closes).toBe(0);
    const lengthBeforeRuleChange = window.history.length;
    await mounted.render(dialog({ ...props, dismissible: true }));
    expect(window.history.length).toBe(lengthBeforeRuleChange);
    await interact(() => pressKey(document, 'Escape'));
    await interact(() => scrim().click());
    await interact(() => must(document.querySelector<HTMLElement>('[aria-label="Close"]'), 'close').click());
    await interact(() => {
      window.history.replaceState({}, '');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    // The fallback entry was consumed above; it is never re-armed after a required answer.
    expect(closes).toBe(3);
    await mounted.unmount();
  });

  it('keeps only the top of simultaneously mounted dialogs interactive and restores them in order', async () => {
    const scene = (topOpen: boolean) => (
      <>
        {dialog({ title: 'Lower' })}
        {dialog({ title: 'Top', open: topOpen })}
      </>
    );
    const mounted = await mount(<StrictMode>{scene(true)}</StrictMode>);
    const panels = [...document.querySelectorAll<HTMLElement>('[role="dialog"]')];
    const lower = must(panels[0], 'lower dialog');
    const top = must(panels[1], 'top dialog');
    expect(lower?.closest('.fy-dialog')?.hasAttribute('inert')).toBe(true);
    expect(top?.closest('.fy-dialog')?.hasAttribute('inert')).toBe(false);
    expect(document.activeElement).toBe(top);
    await mounted.render(<StrictMode>{scene(false)}</StrictMode>);
    expect(lower?.closest('.fy-dialog')?.hasAttribute('inert')).toBe(false);
    expect(document.activeElement).toBe(lower);
    expect(mounted.container.hasAttribute('inert')).toBe(true);
    await mounted.unmount();
  });

  it('uses one CloseWatcher without history or re-arming, and reads the latest dismissal rule', async () => {
    const watchers: FakeCloseWatcher[] = [];
    class FakeCloseWatcher extends EventTarget {
      destroyed = false;
      constructor() {
        super();
        watchers.push(this);
      }
      destroy() {
        this.destroyed = true;
      }
    }
    const previous = Object.getOwnPropertyDescriptor(window, 'CloseWatcher');
    Object.defineProperty(window, 'CloseWatcher', { configurable: true, value: FakeCloseWatcher });
    const push = spyOn(window.history, 'pushState');
    let closes = 0;
    const scene = (dismissible: boolean) => (
      <StrictMode>{dialog({ variant: 'fullscreen', dismissible, onClose: () => closes++ })}</StrictMode>
    );
    try {
      const mounted = await mount(scene(false));
      expect(watchers).toHaveLength(1);
      const watcher = must(watchers[0], 'watcher');
      const cancel = new Event('cancel', { cancelable: true });
      watcher.dispatchEvent(cancel);
      expect(cancel.defaultPrevented).toBe(true);
      expect(closes).toBe(0);
      expect(watchers).toHaveLength(1);
      expect(push).not.toHaveBeenCalled();
      await mounted.render(scene(true));
      const allowed = new Event('cancel', { cancelable: true });
      watcher.dispatchEvent(allowed);
      expect(allowed.defaultPrevented).toBe(false);
      await interact(() => watcher.dispatchEvent(new Event('close')));
      expect(closes).toBe(1);
      expect(watchers).toHaveLength(1);
      await mounted.unmount();
      expect(watcher.destroyed).toBe(true);
      expect(back).not.toHaveBeenCalled();
    } finally {
      if (previous) Object.defineProperty(window, 'CloseWatcher', previous);
      else Reflect.deleteProperty(window, 'CloseWatcher');
      push.mockRestore();
    }
  });

  it('leaves explicit answer and dismiss actions to the caller', async () => {
    let answers = 0;
    const mounted = await mount(
      <Dialog open title="Request" variant="fullscreen" dismissible={false} onClose={() => {}}>
        <button type="button" onClick={() => answers++}>
          Dismiss request
        </button>
      </Dialog>,
    );
    await interact(() => panel().querySelector('button')?.click());
    expect(answers).toBe(1);
    await mounted.unmount();
  });

  it('lets only the top full-screen dialog handle Back', async () => {
    let lowerCloses = 0;
    let upperCloses = 0;
    const lower = await mount(dialog({ variant: 'fullscreen', onClose: () => lowerCloses++ }));
    const lowerState = window.history.state;
    const upper = await mount(dialog({ variant: 'fullscreen', onClose: () => upperCloses++ }));
    await interact(() => {
      window.history.replaceState(lowerState, '');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(upperCloses).toBe(1);
    expect(lowerCloses).toBe(0);
    await upper.unmount();
    await interact(() => {
      window.history.replaceState({}, '');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(lowerCloses).toBe(1);
    await lower.unmount();
  });

  it('traps Tab even when there are no enabled controls', async () => {
    const mounted = await mount(
      <Dialog open title="Waiting" onClose={() => {}}>
        <p>Waiting</p>
      </Dialog>,
    );
    for (const shiftKey of [false, true]) {
      const event = new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true, cancelable: true });
      await interact(() => panel().dispatchEvent(event));
      expect(event.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(panel());
    }
    await mounted.unmount();
  });

  it('comes from the left edge of the view it belongs to, and of the screen where that view fills it', async () => {
    const { innerWidth } = window;
    const box = spyOn(Element.prototype, 'getBoundingClientRect');
    const at = (width: number) =>
      box.mockImplementation(() => ({ left: innerWidth - width, top: 60, width, height: 500 }) as DOMRect);
    const within = createRef<HTMLSpanElement>();
    const scene = (scrolls: boolean) => (
      <div style={scrolls ? { overflowY: 'auto' } : {}}>
        <span ref={within} />
        <Dialog closeLabel="Close" onClose={() => {}} open title="Pages" variant="left" within={within}>
          <button type="button">Rain</button>
        </Dialog>
      </div>
    );
    const host = () => must(panel().closest<HTMLElement>('.fy-dialog'), 'host');
    try {
      at(400);
      const mounted = await mount(scene(true));
      expect(host().dataset.variant).toBe('left');
      expect(host().hasAttribute('data-area')).toBe(true);
      expect(host().style.getPropertyValue('--area-left')).toBe(`${innerWidth - 400}px`);
      expect(host().style.getPropertyValue('--area-width')).toBe('400px');
      expect(host().style.getPropertyValue('--area-height')).toBe('500px');
      // The window changed and the view fills it now: the panel takes the whole height of the screen.
      at(innerWidth);
      await interact(() => window.dispatchEvent(new Event('resize')));
      expect(host().hasAttribute('data-area')).toBe(false);
      await mounted.unmount();
      at(400);
      const plain = await mount(scene(false));
      expect(host().hasAttribute('data-area')).toBe(false);
      await plain.unmount();
    } finally {
      box.mockRestore();
    }
  });

  it('knows while a layer’s own step of the history is on top', async () => {
    expect(standsOnBackEntry()).toBe(false);
    const mounted = await mount(dialog({ variant: 'left' }));
    expect(standsOnBackEntry()).toBe(true);
    const left: unknown = window.history.state;
    await mounted.unmount();
    // A reload keeps the entry's state, and the layer that would take the entry back is gone.
    window.history.replaceState(left, '');
    expect(standsOnBackEntry()).toBe(false);
    window.history.replaceState({}, '');
  });
});
