/**
 * THE OFFER TO INSTALL FERRETRY AS AN APP: when it is made, and the one answer that puts it away. Two places draw it (the last
 * page of the setup, and the first page of a computer that is set up already), so the decision and the dismissal live here, in the
 * shell beside the browser's own facts (`install-prompt.ts`, S13), and each place only draws what `useInstallOffer` says.
 *
 * The rule: only on a phone, never to an app that is already installed, only where the browser can do it (Chromium held an offer:
 * an Install button) or on iOS (where to tap: Share, then Add to Home Screen), and never again after ANY answer on this device. An
 * answer is Install (whatever the browser's dialog then says: accepted installs, "No" means never again), Not now, Got it or Skip.
 * Settings › This device › Install app is not touched by any of it: it is always there.
 */
import { useSyncExternalStore } from 'react';
import { useLayoutMode } from '../ui/hooks/use-layout-mode.ts';
import { type InstallPrompt, type InstallPromptState, useInstallPrompt } from './install-prompt.ts';

/** `prompt`: an Install button opens the browser's dialog. `ios-hint`: where to tap, and a "Got it". */
export type InstallOfferKind = 'prompt' | 'ios-hint';

/** @public docs/home-page.md: The offer to make, if any: nothing to an installed app, to a person who answered, or to anything but a phone. */
export const installOfferKind = (
  facts: InstallPromptState,
  dismissed: boolean,
  phone: boolean,
): InstallOfferKind | null => {
  if (!phone || dismissed || facts.platform === 'installed') return null;
  if (facts.canPrompt) return 'prompt';
  return facts.platform === 'ios' ? 'ios-hint' : null;
};

/** @public docs/home-page.md: The browser-local key an answer lives under. One device, one answer (the key the old floating line used, so whoever closed it never sees this). */
export const INSTALL_DISMISSED_KEY = 'fy-install-dismissed-v1';

/** @public docs/home-page.md: The two storage calls this needs. Either may throw (private mode, blocked storage). */
export interface InstallStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** @public docs/home-page.md: The slice of `window` the answer reads its storage from. */
export interface InstallStorageWindow {
  readonly localStorage: InstallStorage;
}

/** @public docs/home-page.md: Storage through a getter, so a page whose `localStorage` accessor itself throws still starts. */
export const browserInstallStorage = (win: InstallStorageWindow): InstallStorage => ({
  getItem: key => win.localStorage.getItem(key),
  setItem: (key, value) => win.localStorage.setItem(key, value),
});

/** @public docs/home-page.md: Whether the person answered the offer on this device: observable, so every place that draws it agrees at once. */
export class InstallDismissal {
  readonly #storage: InstallStorage;
  readonly #listeners = new Set<() => void>();
  #dismissed: boolean;

  constructor(storage: InstallStorage) {
    this.#storage = storage;
    this.#dismissed = this.#read();
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly getSnapshot = (): boolean => this.#dismissed;

  /** An answer was given: remembered on this device, never offered again. */
  readonly dismiss = (): void => {
    try {
      this.#storage.setItem(INSTALL_DISMISSED_KEY, '1');
    } catch {
      // Storage refused (private mode): the answer still holds for this visit.
    }
    this.#dismissed = true;
    for (const listener of this.#listeners) listener();
  };

  #read(): boolean {
    try {
      return this.#storage.getItem(INSTALL_DISMISSED_KEY) === '1';
    } catch {
      return false;
    }
  }
}

/** The one answer this device has, made when first needed so a page whose storage throws still starts. */
let shared: InstallDismissal | undefined;
const sharedDismissal = (): InstallDismissal => {
  shared ??= new InstallDismissal(browserInstallStorage(globalThis as unknown as InstallStorageWindow));
  return shared;
};

/** @public docs/home-page.md: For a suite: forget the held answer, so the next read starts from storage again. */
export const forgetInstallAnswer = (): void => {
  shared = undefined;
};

export interface InstallOffer {
  /** What to draw; `null`: nothing (not a phone, installed, already answered, or a browser with no way in). */
  readonly kind: InstallOfferKind | null;
  /** Install: opens the browser's own dialog (where it can). Whatever it answers, the offer is put away. */
  readonly install: () => Promise<void>;
  /** Not now, Got it, Skip: put away for good on this device. */
  readonly dismiss: () => void;
}

/**
 * THE INSTALL OFFER, for any place that draws it. Both places read the same answer, so a "No" in one empties the other.
 * `dismissal` and `phone` are for a suite; the app passes neither.
 */
export function useInstallOffer(
  options: { readonly dismissal?: InstallDismissal; readonly phone?: boolean } = {},
): InstallOffer {
  const prompt: InstallPrompt = useInstallPrompt();
  const held = options.dismissal ?? sharedDismissal();
  const dismissed = useSyncExternalStore(held.subscribe, held.getSnapshot, held.getSnapshot);
  const layout = useLayoutMode();
  const phone = options.phone ?? layout === 'drawer';
  return {
    kind: installOfferKind(prompt, dismissed, phone),
    install: async () => {
      try {
        await prompt.prompt();
      } catch {
        // The browser withdrew its offer: it is put away all the same.
      }
      held.dismiss();
    },
    dismiss: held.dismiss,
  };
}
