import { describe, expect, it } from 'bun:test';
import { DaemonCallError } from '@ferretry/app';
import { TerminalSnapshotView } from '../../../app/components/terminal-snapshot.tsx';
import { readPaneSnapshot, SNAPSHOT_ROUTE } from '../../../app/components/terminal-snapshot-model.ts';
import { daemonConnection, daemonSessionScope } from '../../../app/shell.ts';
import { ensureDom, installManualClock, interact, mount, must } from '@ferretry/app/testing';

// These suites read the document directly; register one before any hook or test runs.
ensureDom();

const daemon = daemonConnection('pane-daemon');
const scope = daemonSessionScope(daemon, 'pane-session');

const second = daemonConnection('second-daemon');
const secondScope = daemonSessionScope(second, 'pane-session');

/** Lets a test say what `document.hidden` is; happy-dom leaves it read-only. */
const setHidden = (hidden: boolean): void => {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
};

/**
 * Forces the next poll without waiting out the 3s interval: backgrounding
 * clears the timer and returning re-arms it, and re-arming reads immediately.
 */
const repoll = async (): Promise<void> => {
  setHidden(true);
  await interact(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
  setHidden(false);
  await interact(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
};

const scroller = (container: HTMLElement): HTMLElement =>
  must(container.querySelector<HTMLElement>('[data-testid="terminal-snapshot-scroller"]'), 'the snapshot scroller');

describe('terminal snapshot view', () => {
  it('polls the paired daemon, prints the pane and states the snapshot is cached', async () => {
    setHidden(false);
    const asked: string[] = [];
    const view = await mount(
      <TerminalSnapshotView
        daemon={daemon}
        scope={scope}
        tmuxSession="ms9u6kfu-16918932"
        now={() => 0}
        readSnapshot={async (connection, target) => {
          asked.push(`${connection.daemonId}:${target.sessionId}`);
          return '$ bun test\nok';
        }}
      />,
    );
    try {
      expect(asked).toEqual(['pane-daemon:pane-session']);
      expect(view.container.textContent).toContain('$ bun test');
      expect(view.container.textContent).toContain('tmux: ms9u6kfu-16918932');
      expect(view.container.textContent).toContain('cached · updated <1s ago');
    } finally {
      await view.unmount();
    }
  });

  it('keeps the last good pane and says the daemon went quiet instead of blanking', async () => {
    setHidden(false);
    let fail = false;
    const view = await mount(
      <TerminalSnapshotView
        daemon={daemon}
        scope={scope}
        tmuxSession="pane"
        now={() => 0}
        readSnapshot={async () => {
          if (fail) throw new Error('daemon unreachable');
          return 'first frame';
        }}
      />,
    );
    try {
      expect(view.container.textContent).toContain('first frame');
      fail = true;
      await repoll();
      expect(view.container.textContent).toContain('first frame');
      expect(view.container.textContent).toContain('stale · last update <1s ago · daemon unreachable');
    } finally {
      await view.unmount();
    }
  });

  it('says a first read that failed is unreadable, with no age: there is no snapshot for it to be stale against', async () => {
    setHidden(false);
    const view = await mount(
      <TerminalSnapshotView
        daemon={daemon}
        scope={scope}
        tmuxSession="pane"
        now={() => 0}
        readSnapshot={async () => {
          throw new Error('daemon unreachable');
        }}
      />,
    );
    try {
      const header = view.container.textContent ?? '';
      expect(header).toContain('unreadable · daemon unreachable');
      expect(header).not.toContain('stale');
      expect(header).not.toContain('last update');
      expect(header).not.toContain('— ago');
    } finally {
      await view.unmount();
    }
  });

  it('words a refused first read in the Console’s own name when it is the live pane', async () => {
    setHidden(false);
    const view = await mount(
      <TerminalSnapshotView
        daemon={daemon}
        scope={scope}
        live
        readSnapshot={async () => {
          throw new DaemonCallError(
            403,
            'grant_step_up_required',
            'using session terminals needs a passkey confirmation from this device.',
          );
        }}
      />,
    );
    try {
      const header = view.container.textContent ?? '';
      expect(header).toContain(
        'unreadable · Using the Console needs your passkey — confirm on this device and it goes ahead.',
      );
      expect(header).not.toContain('session terminals');
    } finally {
      await view.unmount();
    }
  });

  it('does not poll a backgrounded tab, and resumes when it comes back', async () => {
    setHidden(true);
    let reads = 0;
    const view = await mount(
      <TerminalSnapshotView
        daemon={daemon}
        scope={scope}
        tmuxSession="pane"
        now={() => 0}
        readSnapshot={async () => {
          reads += 1;
          return `frame ${reads}`;
        }}
      />,
    );
    try {
      expect(reads).toBe(0);
      expect(view.container.textContent).toContain('(no snapshot yet)');
      expect(view.container.textContent).toContain('updated — ago');
      setHidden(false);
      await interact(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      expect(reads).toBe(1);
      // Backgrounding again stops the interval rather than leaving it armed.
      setHidden(true);
      await interact(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      expect(reads).toBe(1);
    } finally {
      setHidden(false);
      await view.unmount();
    }
  });

  it('drops the previous daemon’s pane the moment the scope changes', async () => {
    setHidden(false);
    const view = await mount(
      <TerminalSnapshotView
        daemon={daemon}
        scope={scope}
        tmuxSession="pane"
        now={() => 0}
        readSnapshot={async () => 'daemon one output'}
      />,
    );
    try {
      expect(view.container.textContent).toContain('daemon one output');
      await view.render(
        <TerminalSnapshotView
          daemon={second}
          scope={secondScope}
          tmuxSession="pane"
          now={() => 0}
          readSnapshot={async () => new Promise<string>(() => undefined)}
        />,
      );
      expect(view.container.textContent).toContain('(no snapshot yet)');
      expect(view.container.textContent).not.toContain('daemon one output');
    } finally {
      await view.unmount();
    }
  });

  it('follows the tail until the reader scrolls up, and comes back down with the jump pill', async () => {
    setHidden(false);
    let frame = 0;
    let height = 500;
    const view = await mount(
      <TerminalSnapshotView
        daemon={daemon}
        scope={scope}
        tmuxSession="pane"
        now={() => 0}
        readSnapshot={async () => {
          frame += 1;
          return `frame ${frame}`;
        }}
      />,
    );
    const pill = (): HTMLButtonElement | null => view.container.querySelector('.fy-jump-latest');
    try {
      const element = scroller(view.container);
      Object.defineProperty(element, 'scrollHeight', { configurable: true, get: () => height });
      Object.defineProperty(element, 'clientHeight', { configurable: true, get: () => 100 });
      element.scrollLeft = 24;
      await repoll();
      expect(element.scrollTop).toBe(500);
      // THE HORIZONTAL OFFSET IS THE READER'S, and a poll must not take it.
      // Terminal lines are routinely wider than this pane, so the previous
      // `scrollLeft = 0` yanked anyone reading the right-hand end of a line back
      // to column 0 every three seconds. Only the tail is tracked.
      expect(element.scrollLeft).toBe(24);

      // Layout moving the pane is not the reader: no input, no detach.
      element.scrollTop = 300;
      await interact(() => element.dispatchEvent(new Event('scroll')));
      expect(pill()).toBeNull();

      // A reader's scroll-up (a wheel tick proves it was them) stops following:
      // the next capture must not yank them back down.
      await interact(() => element.dispatchEvent(new Event('wheel')));
      element.scrollTop = 40;
      await interact(() => element.dispatchEvent(new Event('scroll')));
      height = 600;
      await repoll();
      expect(element.scrollTop).toBe(40);
      expect(must(pill(), 'the jump pill').textContent).toBe('Jump to latest');

      // The pill returns them to the tail and follows again.
      await interact(() => must(pill(), 'the jump pill').click());
      expect(element.scrollTop).toBe(600);
      expect(pill()).toBeNull();

      // Scrolling back down into reach of the bottom re-engages follow by itself.
      await interact(() => element.dispatchEvent(new Event('wheel')));
      element.scrollTop = 100;
      await interact(() => element.dispatchEvent(new Event('scroll')));
      expect(pill()).not.toBeNull();
      element.scrollTop = 450;
      await interact(() => element.dispatchEvent(new Event('scroll')));
      expect(pill()).toBeNull();
      height = 700;
      await repoll();
      expect(element.scrollTop).toBe(700);
    } finally {
      await view.unmount();
    }
  });

  it('re-reads the age once a second without touching the daemon', async () => {
    setHidden(false);
    let clock = 0;
    const manual = installManualClock();
    const view = await mount(
      <TerminalSnapshotView
        daemon={daemon}
        scope={scope}
        tmuxSession="pane"
        now={() => clock}
        readSnapshot={async () => 'aged frame'}
      />,
    );
    try {
      expect(view.container.textContent).toContain('updated <1s ago');
      clock = 12_000;
      await interact(async () => {
        manual.advance(1_100);
      });
      expect(view.container.textContent).toContain('updated 12s ago');
    } finally {
      manual.restore();
      await view.unmount();
    }
  });

  it('reads through the host’s client for the paired daemon', async () => {
    setHidden(false);
    const seen: { route: string; init: unknown }[] = [];
    const client = {
      call: async <T,>(route: string, init?: unknown): Promise<T> => {
        seen.push({ route, init });
        return 'default reader frame' as T;
      },
    };
    const view = await mount(
      <TerminalSnapshotView
        daemon={daemon}
        scope={scope}
        tmuxSession="pane"
        now={() => 0}
        readSnapshot={(connection, target) => readPaneSnapshot(client, connection, target)}
      />,
    );
    expect(seen).toEqual([
      { route: SNAPSHOT_ROUTE, init: { params: { ferretId: 'pane-session' }, query: { live: 'false' }, quiet: true } },
    ]);
    expect(view.container.textContent).toContain('default reader frame');
    await view.unmount();
  });

  describe('on a phone', () => {
    const PANE = `${'x'.repeat(80)}\nshort`;
    const width = Object.getOwnPropertyDescriptor(window, 'innerWidth');
    const clientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
    const asPhone = (): void => {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
      Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 366 });
    };
    const restore = (): void => {
      if (width) Object.defineProperty(window, 'innerWidth', width);
      else Reflect.deleteProperty(window, 'innerWidth');
      if (clientWidth) Object.defineProperty(HTMLElement.prototype, 'clientWidth', clientWidth);
      else Reflect.deleteProperty(HTMLElement.prototype, 'clientWidth');
    };
    const pre = (container: HTMLElement): HTMLElement => must(container.querySelector('pre'), 'the pane text');
    const toggle = (container: HTMLElement): HTMLButtonElement =>
      must(container.querySelector<HTMLButtonElement>('[data-terminal-fit]'), 'the Fit / Scroll toggle');

    it('opens in Scroll at full size when fitting would shrink the text below 10px, and fits after one tap', async () => {
      setHidden(false);
      asPhone();
      try {
        const view = await mount(
          <TerminalSnapshotView daemon={daemon} scope={scope} live now={() => 0} readSnapshot={async () => PANE} />,
        );
        try {
          // 366px less the pre's 24px of padding, over 80 columns would be 7px: unreadable, so the default is Scroll.
          expect(pre(view.container).style.fontSize).toBe('');
          expect(toggle(view.container).getAttribute('aria-pressed')).toBe('false');
          expect(toggle(view.container).textContent).toBe('Scroll');
          expect(view.container.querySelector('[data-terminal-live-dot]')).not.toBeNull();

          await interact(() => toggle(view.container).click());

          expect(pre(view.container).style.fontSize).toBe('7px');
          expect(toggle(view.container).getAttribute('aria-pressed')).toBe('true');
          expect(toggle(view.container).textContent).toBe('Fit');
        } finally {
          await view.unmount();
        }
      } finally {
        restore();
      }
    });

    it('opens in Wrap where lines may wrap and fitting would be unreadable: nothing runs past the edge, and a tap steps Wrap, Scroll, Fit', async () => {
      setHidden(false);
      asPhone();
      try {
        const view = await mount(
          <TerminalSnapshotView
            daemon={daemon}
            scope={scope}
            live
            now={() => 0}
            readSnapshot={async () => PANE}
            wrapLines
          />,
        );
        try {
          expect(toggle(view.container).textContent).toBe('Wrap');
          expect(pre(view.container).className).toContain('whitespace-pre-wrap');
          expect(pre(view.container).style.fontSize).toBe('');
          await interact(() => toggle(view.container).click());
          expect(toggle(view.container).textContent).toBe('Scroll');
          expect(pre(view.container).className).toContain('whitespace-pre');
          expect(pre(view.container).className).not.toContain('whitespace-pre-wrap');
          await interact(() => toggle(view.container).click());
          expect(toggle(view.container).textContent).toBe('Fit');
          expect(pre(view.container).style.fontSize).toBe('7px');
        } finally {
          await view.unmount();
        }
      } finally {
        restore();
      }
    });

    it('defaults to Fit when the fitted text stays at 10px or more', async () => {
      setHidden(false);
      asPhone();
      try {
        // 342px of text over 30 columns is 12px (the cap), well above the 10px floor.
        const view = await mount(
          <TerminalSnapshotView
            daemon={daemon}
            scope={scope}
            now={() => 0}
            readSnapshot={async () => 'x'.repeat(30)}
          />,
        );
        try {
          expect(pre(view.container).style.fontSize).toBe('12px');
          expect(toggle(view.container).getAttribute('aria-pressed')).toBe('true');
          expect(toggle(view.container).textContent).toBe('Fit');
        } finally {
          await view.unmount();
        }
      } finally {
        restore();
      }
    });

    it('keeps its first measurement where the browser has no ResizeObserver', async () => {
      setHidden(false);
      asPhone();
      const observer = globalThis.ResizeObserver;
      Reflect.deleteProperty(globalThis, 'ResizeObserver');
      try {
        const view = await mount(
          <TerminalSnapshotView daemon={daemon} scope={scope} now={() => 0} readSnapshot={async () => PANE} />,
        );
        try {
          expect(pre(view.container).style.fontSize).toBe('');
          await interact(() => toggle(view.container).click());
          expect(pre(view.container).style.fontSize).toBe('7px');
        } finally {
          await view.unmount();
        }
      } finally {
        globalThis.ResizeObserver = observer;
        restore();
      }
    });

    it('fits the widest line on a desktop too, so no text is cut at the right edge, and the toggle is not hidden there', async () => {
      setHidden(false);
      const view = await mount(
        <TerminalSnapshotView daemon={daemon} scope={scope} now={() => 0} readSnapshot={async () => PANE} />,
      );
      try {
        expect(pre(view.container).style.fontSize).not.toBe('');
        expect(toggle(view.container).getAttribute('aria-pressed')).toBe('true');
        expect(toggle(view.container).className).not.toContain('md:hidden');
        await interact(() => toggle(view.container).click());
        expect(pre(view.container).style.fontSize).toBe('');
      } finally {
        await view.unmount();
      }
    });
  });
});

describe('a pane reads only while its box is really shown (the chat mounts every side panel, hidden)', () => {
  type Notify = (entries: readonly { isIntersecting: boolean }[]) => void;
  /** An observer the test answers by hand: until it says so, the box is not known to be shown. */
  const installObserver = () => {
    const original = globalThis.IntersectionObserver;
    const watching = new Set<Notify>();
    class Observer {
      readonly #notify: Notify;
      constructor(notify: Notify) {
        this.#notify = notify;
      }
      observe(): void {
        watching.add(this.#notify);
      }
      disconnect(): void {
        watching.delete(this.#notify);
      }
    }
    globalThis.IntersectionObserver = Observer as unknown as typeof IntersectionObserver;
    return {
      say: async (isIntersecting: boolean): Promise<void> => {
        await interact(async () => {
          for (const notify of watching) notify([{ isIntersecting }]);
        });
      },
      restore: (): void => {
        globalThis.IntersectionObserver = original;
      },
    };
  };
  /** The pane is mounted inside a wrapper the test can hide, as the chat hides a side panel it has mounted. */
  const setup = async (hidden: boolean) => {
    setHidden(false);
    const reads: number[] = [];
    const observer = installObserver();
    const manual = installManualClock();
    const view = await mount(
      <div data-testid="panel" hidden={hidden}>
        <TerminalSnapshotView
          daemon={daemon}
          scope={scope}
          tmuxSession="pane"
          live
          now={() => 0}
          readSnapshot={async () => {
            reads.push(reads.length);
            return 'frame';
          }}
        />
      </div>,
    );
    const panel = must(view.container.querySelector<HTMLElement>('[data-testid="panel"]'), 'the panel');
    const advance = async (ms: number): Promise<void> => {
      await interact(async () => {
        manual.advance(ms);
      });
    };
    /** What a browser does when the panel is shown or hidden: the box changes, and the observer says so. */
    const show = async (on: boolean): Promise<void> => {
      panel.hidden = !on;
      await observer.say(on);
    };
    const finish = async (): Promise<void> => {
      manual.restore();
      observer.restore();
      await view.unmount();
    };
    return { reads, show, advance, finish };
  };

  it('a panel mounted hidden makes no read in ten seconds, whether or not the observer has spoken', async () => {
    const { reads, show, advance, finish } = await setup(true);
    try {
      await advance(5_000);
      await show(false);
      await advance(5_000);
      expect(reads.length).toBe(0);
    } finally {
      await finish();
    }
  });
  it('shown: the first read is at once, then one every three seconds', async () => {
    const { reads, show, advance, finish } = await setup(true);
    try {
      await show(true);
      expect(reads.length).toBe(1);
      await advance(3_000);
      expect(reads.length).toBe(2);
      await advance(3_000);
      expect(reads.length).toBe(3);
    } finally {
      await finish();
    }
  });
  it('a panel mounted shown reads at once', async () => {
    const { reads, finish } = await setup(false);
    try {
      expect(reads.length).toBe(1);
    } finally {
      await finish();
    }
  });
  it('hidden again: the timer stops and no last read follows; shown again reads at once', async () => {
    const { reads, show, advance, finish } = await setup(false);
    try {
      await advance(3_000);
      const before = reads.length;
      await show(false);
      await advance(10_000);
      expect(reads.length).toBe(before);
      await show(true);
      expect(reads.length).toBe(before + 1);
    } finally {
      await finish();
    }
  });
  it('a backgrounded document still stops the reads, as before', async () => {
    const { reads, advance, finish } = await setup(false);
    try {
      setHidden(true);
      await interact(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      const before = reads.length;
      await advance(10_000);
      expect(reads.length).toBe(before);
    } finally {
      setHidden(false);
      await finish();
    }
  });
});
