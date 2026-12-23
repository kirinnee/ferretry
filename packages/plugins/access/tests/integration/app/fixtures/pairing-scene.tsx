/**
 * The browser entry for the Connect and Confirm pages over fake data: the REAL `PairingScreen`.
 * No daemon, no real code: the seed is a fixed fake, and the daemon is on the relay path (its link carries a loopback
 * address that means nothing on this device), so the page says no carrier and shows no `127.0.0.1`.
 *
 *   ?theme=<family>-<mode>   or   ?style=<id>&palette=<id>&mode=<light|dark>   (the three theme axes)
 *   &arrival=link|cold|broken   a pairing link (the Confirm page, default), a cold open (the Connect page), or a link whose redemption fails
 *   &device=mobile|desktop      what this device is (default desktop): a phone's primary is the camera, a computer's is Continue
 *   &scan=camera               a browser that can scan (an idle camera); without it the page has no camera
 *   &offer=open                the machine says the first-passkey window is open (7 minutes left): the page after the pairing offers
 *                              "Add a passkey now" and waits for "Not now"
 *   &unlock=1                  the machine unlocks on opening: its unlock gate (the REAL `StepUpGate` and unlock `StepUpDialog`) gets a request refused for
 *                              want of an unlock right after pairing, as the real one does (S-11); a press on its prompt counts in `window.__pairScene.unlocked`
 *   &daemon=<url>              the address the link carries (default a loopback one)
 *   &same=1                    the page runs on the daemon's own machine (`sameMachine`): the line is the direct one, with its address
 *   &back=1                    the host gave the page a way back (Back), as `/pair` does when reached from Settings
 *   &motion=reduced             the app's own Motion = Reduced (`<html data-motion="reduced">`)
 */

import { createRoot } from 'react-dom/client';
import { StepUpDialog, UNLOCK_COPY } from '../../../../app/features/step-up/step-up-dialog.tsx';
import {
  inlinePasskeyOffered,
  onInlinePasskeyOffer,
  provideInlineUnlock,
} from '../../../../app/lib/inline-passkey-offer.ts';
import { StepUpGate } from '../../../../app/lib/step-up-gate.ts';
import { PairingScreen } from '../../../../app/features/pairing/pairing-screen.tsx';
import type { StepUpClient } from '../../../../app/lib/step-up-client.ts';
import { daemonConnection, RelayPairingRefusedError } from '../../../../app/shell-pairing.ts';

const params = new URLSearchParams(window.location.search);
if (params.has('style')) {
  const html = document.documentElement;
  html.setAttribute('data-style', params.get('style') ?? 'studio');
  html.setAttribute('data-palette', params.get('palette') ?? 'studio');
  html.setAttribute('data-mode', params.get('mode') === 'dark' ? 'dark' : 'light');
} else document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
if (params.get('motion') === 'reduced') document.documentElement.dataset.motion = 'reduced';

const SEED = {
  daemonUrl: params.get('daemon') ?? 'http://127.0.0.1:1',
  daemonId: 'fy_daemon_9k3q2m7x4n8v1b6c5z0wd2f8',
  code: 'FAKE-0000',
};
const arrival = params.get('arrival') ?? 'link';

// A stand-in daemon that keeps the name typed while pairing, as the real one does (the REAL Access half and host are
// proved in `tests/integration/daemon/pairing/pair-machine-name.test.ts`; here the screen is what is under test). What it
// was sent and the passkey it was asked to create are left on `window.__pairScene` for the browser test to read.
const HOST_NAME = 'kirin-workstation';
const pairScene = { sent: [] as { deviceName: string }[], created: [] as unknown[] };
(window as unknown as { __pairScene: typeof pairScene }).__pairScene = pairScene;
const daemonName = HOST_NAME;
let pairedAs = '';
const b64 = (value: number) => btoa(String.fromCharCode(value)).replace(/=+$/u, '');

// A machine whose first-passkey window closes in seven minutes (fake clock, fake view). Its passkey labels read the
// name it now goes by: "<device> → <machine>", then "Ferretry: <device> → <machine>" (the daemon's own composition).
const OFFER_NOW = Date.parse('2026-11-17T10:00:00.000Z');
let passkeyReads = 0;
const openWindow: StepUpClient = {
  request: async <T,>(path: string, schema: { parse: (value: unknown) => T }): Promise<T> => {
    if (path === '/v1/passkeys/options')
      return schema.parse({
        challenge: b64(9),
        rp: { id: 'ferretry.example', name: 'Ferretry' },
        user: { id: b64(1), name: `${pairedAs} → ${daemonName}`, displayName: `Ferretry: ${pairedAs} → ${daemonName}` },
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
        timeout: 60_000,
        excludeCredentials: [],
      });
    passkeyReads += 1;
    return schema.parse(
      passkeyReads > 1
        ? { id: b64(0xaa), createdAt: '2026-11-17T10:03:00.000Z', origin: 'https://ferretry.example' }
        : { passkeys: [], registration: 'first-window', registrationClosesAt: '2026-11-17T10:07:00.000Z' },
    );
  },
};
const fakeCredentials = {
  create: async (options: unknown) => {
    pairScene.created.push(JSON.parse(JSON.stringify((options as { publicKey: unknown }).publicKey)));
    return {
      type: 'public-key',
      rawId: Uint8Array.from([0xaa]).buffer,
      response: {
        clientDataJSON: Uint8Array.from([0x7b, 0x7d]).buffer,
        attestationObject: Uint8Array.from([1]).buffer,
        getTransports: () => [],
      },
    } as unknown as Credential;
  },
  get: async () => null,
};
const offering = params.get('offer') === 'open';

// THE UNLOCK GATE (S-11): the machine just paired with answers the app's first read `401 unlock_required`, so the gate has a
// background request waiting for it. Held while a card is offering or finishing the first passkey; the unlock itself takes a moment.
const unlockScene = params.get('unlock') === '1';
const unlocks = { count: 0 };
(window as unknown as { __pairScene: Record<string, unknown> }).__pairScene.unlocked = unlocks;
const unlockGate = new StepUpGate({
  ceremony: async () => {
    await new Promise(resolve => setTimeout(resolve, 150));
    unlocks.count += 1;
  },
  describe: () => 'The passkey confirmation did not finish. Try again.',
  held: inlinePasskeyOffered,
});
if (unlockScene) {
  onInlinePasskeyOffer(() => unlockGate.recheck());
  provideInlineUnlock({ needed: async () => true, run: async daemon => await unlockGate.confirmInline(daemon) });
}

const root = document.getElementById('root');
if (root === null) throw new Error('the scene page has no #root');
createRoot(root).render(
  <>
    {unlockScene ? <StepUpDialog gate={unlockGate} copy={UNLOCK_COPY} machineName={() => 'QA Box'} /> : null}
    <PairingScreen
      connections={[]}
      selectedDaemonId={null}
      arrival={arrival === 'cold' ? { kind: 'none' } : { kind: 'seed', seed: SEED }}
      sameMachine={params.get('same') === '1'}
      device={params.get('device') === 'mobile' ? 'mobile' : 'desktop'}
      {...(params.get('scan') === 'camera'
        ? { scanHost: { supported: true, scan: async () => await new Promise<string>(() => {}) } }
        : {})}
      defaultName={() => 'Chrome on Linux · 4f2a'}
      onPair={async (_seed, deviceName) => {
        pairScene.sent.push({ deviceName });
        await new Promise(resolve => setTimeout(resolve, 300));
        if (arrival === 'broken') throw new Error('Nothing reached that daemon.');
        if (arrival === 'refused') throw new RelayPairingRefusedError();
        pairedAs = deviceName;
        if (unlockScene)
          setTimeout(
            () =>
              void unlockGate.require(
                daemonConnection({ daemonId: SEED.daemonId, baseUrl: SEED.daemonUrl, deviceId: 'fy_device_id_fake' }),
                undefined,
                'background',
              ),
            0,
          );
        if (unlockScene) unlockGate.focus(SEED.daemonId as never);
        return {
          machine: daemonName,
          via: 'relay' as const,
          connection: daemonConnection({
            daemonId: SEED.daemonId,
            baseUrl: SEED.daemonUrl,
            deviceId: 'fy_device_id_fake',
          }),
        };
      }}
      {...(offering
        ? {
            passkeyClient: async () => openWindow,
            passkeyOffer: {
              now: () => OFFER_NOW,
              supported: () => true,
              origin: () => 'https://ferretry.example',
              credentials: () => fakeCredentials,
            },
            onContinue: () => {},
          }
        : {})}
      {...(params.get('back') === '1'
        ? { onClose: () => document.documentElement.setAttribute('data-went-back', '') }
        : {})}
      onRemove={() => {}}
      onSelect={() => {}}
    />
  </>,
);
