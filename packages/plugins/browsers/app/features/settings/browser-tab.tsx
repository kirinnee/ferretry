/**
 * The Browser tab (docs/browser-mode.md, docs/browser-proxy.md): the machine's one shared browser, in one place.
 *
 * - **Status** — whether it is running, and whether its traffic goes through the proxy.
 * - **Browser mode** — Headless, or a Real window an owner browses through.
 * - **Browser proxy** — where its traffic goes, with secret-store credentials, and **Test proxy**.
 * - **Identities** — each browser identity (its own Chrome and sign-ins): add one, stop one.
 * - **User agent** — what the browser says about itself, and nothing more than is true.
 *
 * The mode and the proxy live in `browsers.yaml`, read and written through the kernel's `/v1/config/file` (D2 #3).
 * When a machine does not answer that read the tab says why and shows what it can: the status and the user agent.
 */

import { useCallback, useEffect, useState } from 'react';
import type { BrowserMode, BrowserProxySetting, StealthSwitch } from '../../../contract/index.ts';
import { type CallClient, reasonOf } from '../../lib/clients.ts';
import {
  type BrowsersChange,
  BROWSERS_FILE,
  type BrowsersDocument,
  readBrowsersConfig,
  writeBrowsersConfig,
} from '../../lib/browsers-config.ts';
import { BrowserModeSection, type SaveOutcome, UNNAMED_MACHINE } from './browser-mode-section.tsx';
import { BrowserIdentitiesSection } from './browser-identities-section.tsx';
import { BrowserProxySection } from './browser-proxy-section.tsx';
import { BrowserStealthSection } from './browser-stealth-section.tsx';
import { BrowserStateLine } from './browser-state-line.tsx';
import { useViewPlace } from '@ferretry/app';
import { Loading, SetupNote, SetupSection, useChangeAuthority, WaitsForYourOk } from '@ferretry/app/ui';

/** Honest about the one thing the browser changes about itself. */
export const BROWSER_USER_AGENT_WORDS =
  'A headless browser announces itself with “HeadlessChrome” in its user agent. This browser sends the ordinary Chrome user agent instead, without that token. Nothing else about it is changed.';

type Reading =
  | { readonly kind: 'reading' }
  | { readonly kind: 'shown'; readonly document: BrowsersDocument }
  | { readonly kind: 'unavailable'; readonly sentence: string };

/** The switch in effect: an `on` the daemon holds for the owner is not in effect yet, so it reads off. A file held for some other key (the proxy) says nothing against an `on` already in effect. */
const stealthInEffect = (document: BrowsersDocument): StealthSwitch =>
  document.stealthHeld ? 'off' : document.config.stealth;

export function BrowserTab({ client }: { readonly client: CallClient }) {
  // Which machine this tab is for, and whether it answers: the view's place (shell contract S1).
  const place = useViewPlace();
  const machineName = place?.machine ?? UNNAMED_MACHINE;
  const [reading, setReading] = useState<Reading>({ kind: 'reading' });
  /** How often "Confirm it’s you to see this" was pressed: one press reads both parts that wait for the passkey. */
  const [presses, setPresses] = useState(0);
  const confirm = useCallback(() => setPresses(count => count + 1), []);
  // What this browser may change on the machine: read once, over the half's own client, for both forms.
  const authority = useChangeAuthority(client);
  const load = useCallback((): (() => void) => {
    let current = true;
    readBrowsersConfig(client).then(
      document => {
        if (current) setReading({ kind: 'shown', document });
      },
      (caught: unknown) => {
        if (current) setReading({ kind: 'unavailable', sentence: reasonOf(caught) });
      },
    );
    return () => {
      current = false;
    };
  }, [client]);
  useEffect(() => load(), [load]);

  // One write at a time, against the digest it was read at; a write that took re-reads so the next one has a fresh digest.
  const save = useCallback(
    async (change: BrowsersChange): Promise<SaveOutcome> => {
      if (reading.kind !== 'shown')
        return { kind: 'refused', sentence: 'This machine’s browser settings are not loaded.' };
      let written: 'applied' | 'pending';
      try {
        written = await writeBrowsersConfig(client, reading.document, change);
      } catch (caught) {
        return { kind: 'refused', sentence: reasonOf(caught) };
      }
      // What is in effect is the daemon's to say, so the file is read again rather than guessed.
      load();
      return { kind: written === 'pending' ? 'pending' : 'saved' };
    },
    [client, reading, load],
  );

  return (
    <div className="flex min-w-0 flex-col gap-5" data-browser-tab="">
      <BrowserStateLine
        client={client}
        online={place?.online ?? true}
        presses={presses}
        onConfirm={confirm}
        savedProxy={reading.kind === 'shown' && reading.document.config.proxy !== undefined}
      />
      {/* Every section below saves into this one file, so what waits is said once, here. */}
      <WaitsForYourOk daemon={place?.daemon} file={BROWSERS_FILE} onAnswered={load} />
      {reading.kind === 'reading' ? (
        <Loading kind="page" label="Checking this machine’s browser settings…" />
      ) : reading.kind === 'unavailable' ? (
        <SetupNote tone="warn" name="browser-settings-unavailable" title="This machine’s browser settings did not load">
          <span data-browser-settings-reason="">{reading.sentence}</span>
        </SetupNote>
      ) : (
        <>
          <BrowserModeSection
            machineName={machineName}
            authority={authority}
            key={reading.document.config.mode}
            mode={reading.document.config.mode}
            save={(mode: BrowserMode) => save({ mode })}
          />
          <BrowserStealthSection
            key={stealthInEffect(reading.document)}
            stealth={stealthInEffect(reading.document)}
            save={(stealth: StealthSwitch) => save({ stealth })}
          />
          <BrowserIdentitiesSection
            client={client}
            document={reading.document}
            authority={authority}
            save={save}
            presses={presses}
            onConfirm={confirm}
          />
          <BrowserProxySection
            client={client}
            machineName={machineName}
            authority={authority}
            saved={reading.document.config.proxy ?? null}
            save={(proxy: BrowserProxySetting | null) => save({ proxy })}
          />
        </>
      )}
      <SetupSection title="User agent" name="browser-user-agent">
        <p className="m-0 text-meta leading-base text-muted" data-browser-user-agent="">
          {BROWSER_USER_AGENT_WORDS}
        </p>
      </SetupSection>
    </div>
  );
}
