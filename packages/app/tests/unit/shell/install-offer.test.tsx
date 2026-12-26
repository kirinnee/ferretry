import { afterEach, describe, expect, test } from 'bun:test';
import {
  INSTALL_DISMISSED_KEY,
  InstallDismissal,
  type InstallStorage,
  browserInstallStorage,
  installOfferKind,
  useInstallOffer,
} from '../../../src/shell/install-offer.ts';
import type { InstallOutcome, InstallPlatform, InstallPromptHolder } from '../../../src/shell/install-prompt.ts';
import { deviceViewHarness } from '../../../src/testing/device-view.tsx';
import { interact, type Mounted, mount, must } from '../../support/dom.ts';

/**
 * THE OFFER TO INSTALL FERRETRY AS AN APP, as the shell decides it for every place that draws it: only on a phone, never to an
 * installed app, only where the browser can do it (an Install button) or on iOS (where to tap), and never again after ANY answer.
 */

const facts = (platform: InstallPlatform, canPrompt: boolean) => ({ platform, canPrompt });

class MemoryStorage implements InstallStorage {
  readonly values = new Map<string, string>();
  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}

const refusingStorage: InstallStorage = {
  getItem: () => {
    throw new Error('SecurityError');
  },
  setItem: () => {
    throw new Error('QuotaExceededError');
  },
};

describe('what is offered', () => {
  test('on a phone: the browser’s offer first, the iOS hint where there is none, nothing once settled', () => {
    expect(installOfferKind(facts('browser', true), false, true)).toBe('prompt');
    expect(installOfferKind(facts('ios', false), false, true)).toBe('ios-hint');
    expect(installOfferKind(facts('browser', false), false, true)).toBeNull();
    expect(installOfferKind(facts('browser', true), true, true)).toBeNull();
    expect(installOfferKind(facts('ios', false), true, true)).toBeNull();
    expect(installOfferKind(facts('installed', true), false, true)).toBeNull();
  });

  test('never on a desktop, whatever the browser can do: it has the Settings row', () => {
    expect(installOfferKind(facts('browser', true), false, false)).toBeNull();
    expect(installOfferKind(facts('ios', false), false, false)).toBeNull();
  });
});

describe('InstallDismissal', () => {
  test('remembers an answer on this device under the key the old floating line used, and reads it back on the next start', () => {
    const storage = new MemoryStorage();
    const first = new InstallDismissal(storage);
    expect(first.getSnapshot()).toBe(false);
    first.dismiss();
    expect(first.getSnapshot()).toBe(true);
    expect(INSTALL_DISMISSED_KEY).toBe('fy-install-dismissed-v1');
    expect(storage.values.get(INSTALL_DISMISSED_KEY)).toBe('1');
    expect(new InstallDismissal(storage).getSnapshot()).toBe(true);
  });

  test('tells its listeners, and stops telling one that unsubscribed', () => {
    const dismissal = new InstallDismissal(new MemoryStorage());
    let told = 0;
    const stop = dismissal.subscribe(() => {
      told += 1;
    });
    dismissal.dismiss();
    expect(told).toBe(1);
    stop();
    dismissal.dismiss();
    expect(told).toBe(1);
  });

  test('survives storage that refuses both reads and writes, keeping the answer for this visit', () => {
    const dismissal = new InstallDismissal(refusingStorage);
    expect(dismissal.getSnapshot()).toBe(false);
    dismissal.dismiss();
    expect(dismissal.getSnapshot()).toBe(true);
  });

  test('reads its storage through the window’s getter, so a page whose storage throws on access still starts', () => {
    const storage = new MemoryStorage();
    const wrapped = browserInstallStorage({ localStorage: storage });
    wrapped.setItem('k', 'v');
    expect(storage.values.get('k')).toBe('v');
    expect(wrapped.getItem('k')).toBe('v');
    const hostile = browserInstallStorage({
      get localStorage(): InstallStorage {
        throw new Error('SecurityError');
      },
    });
    expect(new InstallDismissal(hostile).getSnapshot()).toBe(false);
  });
});

/** A browser's install prompt as the device holds it, with a dialog that answers `outcome` and counts its opening. */
const held = (platform: InstallPlatform, canPrompt: boolean, outcome: InstallOutcome = 'accepted') => {
  const calls = { prompted: 0 };
  const state = { platform, canPrompt };
  const holder: InstallPromptHolder = {
    subscribe: () => () => {},
    snapshot: () => state,
    prompt: async () => {
      calls.prompted += 1;
      return outcome;
    },
  };
  return { holder, calls };
};

/** Two places on one device (the setup's last page and a computer's first page), reading the one answer. */
function Place({ id, dismissal, phone }: { id: string; dismissal: InstallDismissal; phone: boolean }) {
  const offer = useInstallOffer({ dismissal, phone });
  return (
    <div data-place={id} data-kind={offer.kind ?? 'none'}>
      <button data-install="" onClick={() => void offer.install()} type="button">
        Install
      </button>
      <button data-dismiss="" onClick={offer.dismiss} type="button">
        Not now
      </button>
    </div>
  );
}

let view: Mounted | undefined;
afterEach(async () => {
  await view?.unmount();
  view = undefined;
});

const kindOf = (mounted: Mounted, id: string): string | null | undefined =>
  mounted.container.querySelector(`[data-place="${id}"]`)?.getAttribute('data-kind');
const press = async (mounted: Mounted, id: string, what: 'install' | 'dismiss'): Promise<void> => {
  await interact(() =>
    must(mounted.container.querySelector<HTMLElement>(`[data-place="${id}"] [data-${what}]`), what).click(),
  );
};

const mountPlaces = async (install: InstallPromptHolder, dismissal: InstallDismissal, phone = true) => {
  const { Harness } = deviceViewHarness({ plugin: 'updates', fragments: [], install });
  return mount(
    <Harness>
      <Place dismissal={dismissal} id="setup" phone={phone} />
      <Place dismissal={dismissal} id="home" phone={phone} />
    </Harness>,
  );
};

describe('useInstallOffer', () => {
  test('both places read the same offer from the shell’s install prompt', async () => {
    view = await mountPlaces(held('browser', true).holder, new InstallDismissal(new MemoryStorage()));
    expect([kindOf(view, 'setup'), kindOf(view, 'home')]).toEqual(['prompt', 'prompt']);
  });

  test('draws nothing off a phone, once installed, or in a browser that cannot do it', async () => {
    for (const [install, phone] of [
      [held('browser', true).holder, false],
      [held('installed', false).holder, true],
      [held('browser', false).holder, true],
    ] as const) {
      view = await mountPlaces(install, new InstallDismissal(new MemoryStorage()), phone);
      expect([kindOf(view, 'setup'), kindOf(view, 'home')]).toEqual(['none', 'none']);
      await view.unmount();
    }
  });

  test('says where to tap on iOS, and "not now" in one place empties the other', async () => {
    const storage = new MemoryStorage();
    view = await mountPlaces(held('ios', false).holder, new InstallDismissal(storage));
    expect([kindOf(view, 'setup'), kindOf(view, 'home')]).toEqual(['ios-hint', 'ios-hint']);
    await press(view, 'setup', 'dismiss');
    expect([kindOf(view, 'setup'), kindOf(view, 'home')]).toEqual(['none', 'none']);
    expect(storage.values.get(INSTALL_DISMISSED_KEY)).toBe('1');
  });

  test('draws nothing to a device that put the offer away before', async () => {
    const storage = new MemoryStorage();
    storage.setItem(INSTALL_DISMISSED_KEY, '1');
    view = await mountPlaces(held('browser', true).holder, new InstallDismissal(storage));
    expect([kindOf(view, 'setup'), kindOf(view, 'home')]).toEqual(['none', 'none']);
  });

  test('Install opens the browser’s dialog once and puts the offer away whatever the dialog answers: yes, "No" or withdrawn', async () => {
    for (const outcome of ['accepted', 'dismissed', 'unavailable'] as const) {
      const { holder, calls } = held('browser', true, outcome);
      const storage = new MemoryStorage();
      view = await mountPlaces(holder, new InstallDismissal(storage));
      await press(view, 'home', 'install');
      expect(calls.prompted).toBe(1);
      // "Never again after No": a No in the browser’s dialog empties the other place too.
      expect([kindOf(view, 'setup'), kindOf(view, 'home')]).toEqual(['none', 'none']);
      expect(storage.values.get(INSTALL_DISMISSED_KEY)).toBe('1');
      await view.unmount();
    }
  });
});
