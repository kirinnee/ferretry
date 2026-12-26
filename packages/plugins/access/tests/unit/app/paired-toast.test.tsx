import { afterEach, beforeEach, describe, expect, it } from 'bun:test';

import { PairedToast } from '../../../app/features/pairing/paired-toast.tsx';
import {
  dismissPairedToast,
  PAIRED_TOAST_MS,
  rememberPairedToast,
  takePairedToast,
} from '../../../app/lib/paired-toast.ts';
import { interact, mount, must } from '../../support/app/dom.ts';

beforeEach(() => {
  window.sessionStorage.clear();
  dismissPairedToast();
});
afterEach(() => {
  window.sessionStorage.clear();
  dismissPairedToast();
});

describe('the "Connected" toast memory', () => {
  it('hands the machine name over once per document', () => {
    rememberPairedToast('studio-mac');
    expect(takePairedToast()).toBe('studio-mac');
    // The line is gone from storage, and a replayed initializer still gets the same answer.
    expect(window.sessionStorage.length).toBe(0);
    expect(takePairedToast()).toBe('studio-mac');
  });

  it('says nothing when nothing was left, or the name is empty', () => {
    expect(takePairedToast()).toBeUndefined();
    dismissPairedToast();
    rememberPairedToast('');
    expect(takePairedToast()).toBeUndefined();
  });

  it('forgets the toast once dismissed, and reads storage again on the next document', () => {
    rememberPairedToast('a');
    expect(takePairedToast()).toBe('a');
    dismissPairedToast();
    expect(takePairedToast()).toBeUndefined();
  });

  it('never throws when storage is unavailable', () => {
    const real = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
    const blocked = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
      removeItem: () => {},
    };
    try {
      Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, get: () => blocked });
      expect(() => rememberPairedToast('x')).not.toThrow();
      expect(takePairedToast()).toBeUndefined();
      dismissPairedToast();
      // A browser whose storage accessor itself throws (a blocked-site-data window).
      Object.defineProperty(globalThis, 'sessionStorage', {
        configurable: true,
        get: () => {
          throw new Error('denied');
        },
      });
      expect(() => rememberPairedToast('x')).not.toThrow();
      expect(takePairedToast()).toBeUndefined();
    } finally {
      if (real !== undefined) Object.defineProperty(globalThis, 'sessionStorage', real);
    }
  });
});

describe('PairedToast', () => {
  it('shows nothing when no machine was just paired', async () => {
    const screen = await mount(<PairedToast />);
    expect(screen.container.querySelector('[data-paired-toast]')).toBeNull();
    await screen.unmount();
  });

  it('names the machine as a status, and Dismiss sends it away', async () => {
    rememberPairedToast('studio-mac');
    const screen = await mount(<PairedToast />);
    const toast = must(screen.container.querySelector('[data-paired-toast]'), 'the toast');
    expect(toast.getAttribute('role')).toBe('status');
    expect(toast.textContent).toContain('Connected to studio-mac');
    await interact(() => (must(toast.querySelector('button'), 'Dismiss') as HTMLElement).click());
    expect(screen.container.querySelector('[data-paired-toast]')).toBeNull();
    await screen.unmount();
  });

  it('goes by itself after a few seconds', async () => {
    expect(PAIRED_TOAST_MS).toBeGreaterThan(0);
    rememberPairedToast('studio-mac');
    const realSet = globalThis.setTimeout;
    let fire: (() => void) | undefined;
    globalThis.setTimeout = ((run: () => void, ms?: number) => {
      if (ms === PAIRED_TOAST_MS) {
        fire = run;
        return 0 as unknown as ReturnType<typeof setTimeout>;
      }
      return realSet(run, ms);
    }) as typeof setTimeout;
    try {
      const screen = await mount(<PairedToast />);
      expect(screen.container.querySelector('[data-paired-toast]')).not.toBeNull();
      await interact(() => fire?.());
      expect(screen.container.querySelector('[data-paired-toast]')).toBeNull();
      await screen.unmount();
    } finally {
      globalThis.setTimeout = realSet;
    }
  });

  it('is spoken, not drawn, on the computer’s own Home (its title says whose page it is): the same rule as on a step page', async () => {
    const css = await Bun.file(new URL('../../../app/styles.css', import.meta.url)).text();
    const rule = css.match(/body:has\(\.fy-home\) \.fy-pair-toast,?\s*\{[^}]*\}/u)?.[0] ?? '';
    expect(rule).toContain('clip: rect(0 0 0 0)');
    expect(css).toContain('body:has(.fy-home) .fy-pair-toast__close');
  });
});
