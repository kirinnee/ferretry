/**
 * SETTINGS › THIS DEVICE › INSTALL APP (a `device.settings` panel): always there, so "not now" is never "never". The offer itself
 * (the last page of the setup, and one quiet line on the first page of a phone that is set up already) is the shell's
 * `useInstallOffer`; this row is not touched by an answer to it. `lib/install-prompt.ts` decides what the row says; the shell holds
 * the browser's facts (S13).
 *
 * Plain words: "Install", "home screen", "app". Never "PWA", "manifest" or "service worker".
 */

import { type InstallOutcome, type InstallPrompt, SettingGroup, SettingRow, useInstallPrompt } from '@ferretry/app';
import { ActionButton } from '@ferretry/app/ui';
import { Share } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { type InstallSettingState, installSetting } from '../lib/install-prompt.ts';

/** The Share sheet steps, with the Share glyph inline because that glyph is what a reader looks for. */
function ShareSteps(): ReactNode {
  return (
    <>
      tap Share <Share aria-hidden="true" className="inline size-4 align-[-3px]" /> then{' '}
      <span className="font-semibold">Add to Home Screen</span>
    </>
  );
}

/** An accepted install needs no words of its own: the row turns into its "installed" state. */
type UnfinishedOutcome = Exclude<InstallOutcome, 'accepted'>;

const OUTCOME_WORDS: Readonly<Record<UnfinishedOutcome, string>> = {
  dismissed: 'Not installed. The browser can offer it again later.',
  unavailable: 'The browser withdrew its offer. Use its menu instead.',
};

const INSTALL_HINT: Readonly<Record<InstallSettingState, string>> = {
  installed: 'Installed on this device',
  prompt: 'Add Ferretry to your home screen or app list',
  ios: 'Share › Add to Home Screen',
  manual: 'Not offered by this browser — use the browser menu › Install app',
};

/** Settings › This device › Install app, as one compact row. */
export function InstallAppRow({ prompt }: { readonly prompt: InstallPrompt }): ReactNode {
  const [outcome, setOutcome] = useState<UnfinishedOutcome | null>(null);
  const state = installSetting(prompt);
  return (
    <SettingGroup label="App">
      <SettingRow
        settingId="install-app"
        name="Install app"
        hint={INSTALL_HINT[state]}
        dataAttributes={{ 'data-install-setting': state }}
        explanation={
          <div className="flex flex-col gap-2">
            <p className="m-0">Open Ferretry from your home screen or app list, full screen, like any other app.</p>
            {state === 'installed' ? (
              <p className="m-0">Ferretry is installed on this device. Open it from your home screen or app list.</p>
            ) : null}
            {state === 'ios' ? (
              <p className="m-0">
                On iPhone and iPad, <ShareSteps /> in the browser’s toolbar. Ferretry then opens from your home screen,
                full screen.
              </p>
            ) : null}
            {state === 'manual' ? (
              <p className="m-0">
                This browser has not offered to install Ferretry. In Chrome or Edge, open the browser menu and choose{' '}
                <span className="font-semibold">Install app</span> or{' '}
                <span className="font-semibold">Add to Home screen</span>.
              </p>
            ) : null}
          </div>
        }
        control={() =>
          state === 'prompt' ? (
            <ActionButton
              variant="primary"
              size="sm"
              className="min-h-[44px]"
              data-install-accept=""
              busyLabel="Installing…"
              onAction={async () => {
                const result = await prompt.prompt();
                setOutcome(result === 'accepted' ? null : result);
              }}
            >
              Install
            </ActionButton>
          ) : null
        }
      >
        {outcome === null ? null : (
          <p className="m-0 px-panel pb-3 text-meta text-muted" role="status">
            {OUTCOME_WORDS[outcome]}
          </p>
        )}
      </SettingRow>
    </SettingGroup>
  );
}

/** The `device.settings` panel (no daemon, no client): the shell's install prompt, drawn as a row. */
export function InstallAppPanel(): ReactNode {
  return <InstallAppRow prompt={useInstallPrompt()} />;
}
