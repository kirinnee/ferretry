import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { PhoneNotice, reasonOf } from '../../../app/components/phone-notice.tsx';
import { BROWSER_ACTIVE_NOTE } from '../../../app/features/settings/voice-engine-choice.tsx';
import { slowLinkBanner } from '../../../app/lib/voice-mode/phone-loop.ts';
import { BROWSER_NOTE_STORAGE_KEY } from '../../../app/lib/storage-names.ts';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';

/**
 * THE ONE SMALL LINE (owner, round 7b: "make this cleaner and dismiss-able"): an icon and a few words, an (i) that opens the full
 * reason and the vendor disclosure, and a × that dismisses it. Dismissing the disclosure is remembered on this device for the
 * engine it was dismissed for; the reason alone is dismissed for the visit.
 */

let mounted: Mounted | null = null;
beforeEach(async () => {
  await mount(<div />).then(m => m.unmount());
  globalThis.localStorage?.clear();
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  globalThis.localStorage?.clear();
});

const q = (selector: string) => mounted?.container.querySelector(selector) ?? null;
const text = (selector: string) => q(selector)?.textContent ?? '';
const draw = async (banner: string, engine: string | null, vendor: string | null) => {
  mounted = await mount(<PhoneNotice banner={banner} engine={engine} machine="desk" vendor={vendor} />);
};

describe('the phone-speech notice is one small line', () => {
  test('a slow link on the browser’s speech is ONE line of a few words, not two stacked sentences; the (i) holds both in full', async () => {
    await draw(slowLinkBanner, 'browser', BROWSER_ACTIVE_NOTE);
    expect(mounted?.container.querySelectorAll('[data-voice-mode-line]').length).toBe(1);
    expect(text('[data-voice-mode-line-label]')).toBe('Browser speech · slow link');
    // Nothing long is visible until the (i) is pressed; the sentences are in the page, folded away.
    expect((q('[data-voice-mode-note]') as HTMLElement).hidden).toBe(true);
    expect(text('[data-voice-mode-banner]')).toBe(slowLinkBanner);
    expect(text('[data-voice-mode-browser-note]')).toBe(BROWSER_ACTIVE_NOTE);
    await interact(() => (q('[data-voice-mode-line-info]') as HTMLButtonElement).click());
    expect((q('[data-voice-mode-note]') as HTMLElement).hidden).toBe(false);
    expect(q('[data-voice-mode-line-info]')?.getAttribute('aria-expanded')).toBe('true');
  });

  test('× hides it for this visit and remembers the disclosure for this engine on this device', async () => {
    await draw(slowLinkBanner, 'browser', BROWSER_ACTIVE_NOTE);
    await interact(() => (q('[data-voice-mode-line-dismiss]') as HTMLButtonElement).click());
    expect(q('[data-voice-mode-line]')).toBeNull();
    expect(globalThis.localStorage.getItem(BROWSER_NOTE_STORAGE_KEY)).toBe('browser');
  });

  test('a new visit with the same engine shows the reason alone (the disclosure is dismissed), the (i) still holds the full disclosure', async () => {
    globalThis.localStorage.setItem(BROWSER_NOTE_STORAGE_KEY, 'browser');
    await draw(slowLinkBanner, 'browser', BROWSER_ACTIVE_NOTE);
    expect(text('[data-voice-mode-line-label]')).toBe('Phone speech · slow link');
    expect(text('[data-voice-mode-browser-note]')).toBe(BROWSER_ACTIVE_NOTE);
  });

  test('with the disclosure dismissed and no reason there is nothing to draw', async () => {
    globalThis.localStorage.setItem(BROWSER_NOTE_STORAGE_KEY, 'browser');
    await draw('', 'browser', BROWSER_ACTIVE_NOTE);
    expect(q('[data-voice-mode-line]')).toBeNull();
  });

  test('another engine takes over: the dismissal is forgotten, so the browser’s speech shows the disclosure again when it returns', async () => {
    globalThis.localStorage.setItem(BROWSER_NOTE_STORAGE_KEY, 'browser');
    await draw(slowLinkBanner, 'parakeet-tdt-110m', null);
    expect(text('[data-voice-mode-line-label]')).toBe('Phone speech · slow link');
    expect(q('[data-voice-mode-browser-note]')).toBeNull();
    expect(globalThis.localStorage.getItem(BROWSER_NOTE_STORAGE_KEY)).toBeNull();
    await mounted?.unmount();
    await draw(slowLinkBanner, 'browser', BROWSER_ACTIVE_NOTE);
    expect(text('[data-voice-mode-line-label]')).toBe('Browser speech · slow link');
  });

  test('a device that refuses storage just shows it again: nothing throws', async () => {
    const real = globalThis.localStorage;
    const refuse = () => {
      throw new Error('blocked');
    };
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: { getItem: refuse, setItem: refuse, removeItem: refuse },
    });
    try {
      await draw(slowLinkBanner, 'browser', BROWSER_ACTIVE_NOTE);
      expect(text('[data-voice-mode-line-label]')).toBe('Browser speech · slow link');
      await interact(() => (q('[data-voice-mode-line-dismiss]') as HTMLButtonElement).click());
      expect(q('[data-voice-mode-line]')).toBeNull();
    } finally {
      Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: real });
    }
  });

  test('storage that throws when it is even looked up shows the notice again', async () => {
    const real = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get: () => {
        throw new Error('blocked');
      },
    });
    try {
      await draw(slowLinkBanner, 'browser', BROWSER_ACTIVE_NOTE);
      expect(text('[data-voice-mode-line-label]')).toBe('Browser speech · slow link');
    } finally {
      if (real !== undefined) Object.defineProperty(globalThis, 'localStorage', real);
    }
  });

  test('the few words for each way onto the phone', () => {
    expect(reasonOf(slowLinkBanner)).toBe('slow link');
    expect(reasonOf('You chose to keep audio on this phone, so voice mode runs on its own speech.')).toBe(
      'kept on this phone',
    );
    expect(reasonOf('Studio has no speech installed, so voice mode uses this phone’s own speech.')).toBe(
      'machine has no speech',
    );
    expect(reasonOf('Lost Studio, so voice mode carries on with this phone’s own speech.')).toBe(
      'machine not reachable',
    );
    expect(reasonOf('')).toBe('');
  });
});
