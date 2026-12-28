/**
 * WHAT SETTINGS › THIS DEVICE › INSTALL APP SAYS, and which computer's first page speaks for the device. The browser's own facts
 * (is this iOS, is it already installed, did Chromium hold a `beforeinstallprompt`) belong to the app shell (shell contract S13);
 * whether to OFFER the install, and the answer that puts the offer away, are the shell's too (`useInstallOffer`, shared with the
 * setup's last page). Nothing here listens to the browser or reads the device.
 */

import type { InstallPlatform } from '@ferretry/app';

/** What the shell reports of the install prompt — the slice the row decides from. */
export interface InstallFacts {
  readonly platform: InstallPlatform;
  /** Chromium has offered installation and the event is still held. */
  readonly canPrompt: boolean;
}

/**
 * What Settings › This device › Install app shows — never hidden by a dismissal, because that row is where somebody
 * who said "not now" goes when they change their mind.
 *
 *   `installed` — nothing to do; `prompt` — an Install button; `ios` — the Share sheet steps;
 *   `manual` — this browser has not offered it (yet), so say where its own menu keeps it.
 */
export type InstallSettingState = 'installed' | 'prompt' | 'ios' | 'manual';

export const installSetting = (facts: InstallFacts): InstallSettingState => {
  if (facts.platform === 'installed') return 'installed';
  if (facts.canPrompt) return 'prompt';
  return facts.platform === 'ios' ? 'ios' : 'manual';
};

/**
 * Whether this computer's first page is the one that draws the install line. A first page is drawn per paired computer, but the
 * offer is this device's: the FIRST paired computer speaks for it, so two computers never stack two lines.
 */
export const speaksForDevice = (paired: readonly string[], daemon: string): boolean => paired[0] === daemon;
