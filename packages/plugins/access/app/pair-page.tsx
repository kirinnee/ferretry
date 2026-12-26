/**
 * ACCESS'S DAEMON-LESS `/pair` SCREEN: where the QR a machine shows lands on a device that has no daemon yet, and where
 * a person who already has some adds another.
 *
 * It is handed the shell's {@link DaemonlessPorts} and nothing else — NO daemon client, because it has no daemon to
 * talk to. Its only way to one is the pairing exchange (`lib/pair-exchange.ts`), which rides the `pair` session the
 * shell opens over the carriers Connections' walk gives (the daemon's own address first, then the one discovered
 * rendezvous; protocol §14). Today's `ConnectionPicker` (`pwa/src/App.tsx`), moved.
 *
 * THE CODE: Access declares the `/pair` fragment (`{ form: 'path', screen: 'pair' }`), so the SHELL takes it off the
 * address bar and the history entry before the first render and before this chunk loads (shell contract S3) and holds
 * it in memory; this screen takes it once (`useFragment('pair').take()`, in an effect), drawing "Opening link…" until
 * then. A SECOND link opened on the open page (a `hashchange`, or the router's new entry for the same path) bumps the
 * arrival and restarts the screen for that link (the old code is not kept) — except while an exchange is running, when
 * the newer link waits until it has ended. The code lives only in this screen's state:
 * never logged, never in a live region, never in an error sentence, never stored. A sealed refusal ends the attempt:
 * nothing here retries.
 */
import {
  type DaemonlessPorts,
  type DaemonlessScreenProps,
  daemonHomeHref,
  distinctDaemonName,
  storageWarningAfterPairing,
  useFragment,
} from '@ferretry/app';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { accessClaims, accessKeyStore } from './connect.ts';
import { DeviceRefusedNotice } from './features/pairing/device-refused-notice.tsx';
import type { FirstPasskeyClientFactory } from './features/pairing/first-passkey-offer.tsx';
import { PairingScreen, type PairingScreenProps, type PairingStepper } from './features/pairing/pairing-screen.tsx';
import { pairedPasskeyClient } from './pair-passkey.ts';
import { exchangePairing } from './lib/pair-exchange.ts';
import { type QrScanHost, browserQrScanHost, type QrDetectorLike } from './lib/pair-scan.ts';
import { loadSoftwareDecoder } from './features/pairing/qr-image.ts';
import { type PairingArrival, pairingArrival } from './lib/pairing.ts';
import type { DeviceKind } from './lib/device-kind.ts';
import { type DecodePixels, frameQrDetector } from './lib/qr-frame-decoder.ts';
import type { DeviceKeyStore } from './lib/device-keys.ts';
import { connectionRecord } from './daemon-scope.tsx';
import { daemonConnection, daemonId } from './shell-pairing.ts';

/** The browser objects a scan reads; the page's own unless a suite hands others in. */
export interface PairPageEnvironment {
  readonly scanHost?: () => QrScanHost | null;
  /**
   * The software QR decoder for a browser with no `BarcodeDetector` (WebKit), fetched only when somebody taps Scan.
   * `jsqr` (`loadSoftwareDecoder`) unless a suite hands another.
   */
  readonly loadDecoder?: () => Promise<DecodePixels>;
  /** Reads a QR picture to its text (the upload way); the page's own decoder unless a suite hands another. */
  readonly readImage?: (file: Blob) => Promise<string>;
  readonly defaultName?: () => string;
  /** Where the device keys live; the page's IndexedDB unless a suite hands one in. */
  readonly store?: DeviceKeyStore;
  /**
   * How the success screen reaches the machine just paired with, to offer its first passkey while that window is open;
   * the shell's own (`pair-passkey.ts`) unless a suite hands another. Without a way to reach it the screen moves on.
   */
  readonly passkeyClient?: FirstPasskeyClientFactory;
  /** The offer's test seams (credentials, origin, browser support, clock). */
  readonly passkeyOffer?: PairingScreenProps['passkeyOffer'];
  /**
   * How a finished pairing leaves the page: a real document load of the address, not a router move. The document a pairing
   * link opened is a pairing screen for as long as it lives (an agent's browser refuses to show it, docs/pairing.md), so
   * the page the person lands on after a pairing is a new document. The browser's own `location.assign` unless a suite
   * hands another.
   */
  readonly openDocument?: (href: string) => void;
  /**
   * Asks the browser to keep what a pairing stored and resolves `true` when this browser cannot keep it at all; the
   * page's own check of this browser (`storageWarningAfterPairing`) unless a suite hands another.
   */
  readonly storageWarning?: () => Promise<boolean>;
  /** What this device is, for the one thing it changes (a phone's primary is the camera); the browser's own unless a suite plants one. */
  readonly device?: () => DeviceKind;
}

/** The camera, or `null` where this browser has no QR decoder of its own to offer (the paste path stays). */
function browserQrScan(loadDecoder: () => Promise<DecodePixels> = loadSoftwareDecoder): QrScanHost | null {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return null;
  const native = (window as { BarcodeDetector?: new (options: { formats: string[] }) => QrDetectorLike })
    .BarcodeDetector;
  const host = browserQrScanHost({
    media: navigator.mediaDevices,
    detector:
      native === undefined
        ? () =>
            frameQrDetector({
              createCanvas: () => document.createElement('canvas'),
              loadDecoder,
            })
        : () => new native({ formats: ['qr_code'] }),
    delay: async milliseconds => await new Promise(resolve => setTimeout(resolve, milliseconds)),
  });
  return host.supported ? host : null;
}

/** What `/pair` draws while a link arrived and its code is not taken yet: never the code itself. */
export const OPENING_LINK = 'Opening link…';

/** The screen id the pairing fragment is declared for (the manifest's `pair`). */
export const PAIR_SCREEN_ID = 'pair';

const NO_LINK: PairingArrival = Object.freeze({ kind: 'none' });

/** The arrival a taken fragment reads as, on this page's own (already stripped) address. */
const arrivalOf = (location: string, fragment: string): PairingArrival => {
  const url = new URL(location);
  url.hash = fragment;
  return pairingArrival(url.href);
};

/** The per-machine slot of a daemon-less screen: never drawn (its route is under no `/d/<machine>/`), so it draws nothing. */
export const daemonlessPlaceholder = (): null => null;

/**
 * Where the quiet install button goes: the FIRST step by its own address. The address wins over the step kept on this device, so a person whose kept
 * step is Pair (which led them here) does not land on Pair again, in a circle.
 */
const START_FROM_THE_TOP = '/start?step=computer';

/** What the `/start` stepper hands this page when it draws the PAIR STEP: the Connect page's bar and Back, and a call once a pairing worked. */
export interface PairStepperLink {
  readonly stepper: PairingStepper;
  /** Called once the exchange succeeded, before the page leaves: the stepper clears its kept step and records the steps walked. */
  readonly onPaired: () => void;
}

/** The `/pair` view over the shell's ports. */
export function pairPage(ports: DaemonlessPorts, environment: PairPageEnvironment = {}) {
  const store = environment.store ?? accessKeyStore(ports);
  const claims = accessClaims(ports, { store });
  const passkeyClient = environment.passkeyClient ?? pairedPasskeyClient();
  const storageWarningOf = environment.storageWarning ?? (() => storageWarningAfterPairing(globalThis.navigator));
  const openDocument = environment.openDocument ?? ((href: string) => window.location.assign(href));
  return function PairPage({ navigate, location, step }: DaemonlessScreenProps & { readonly step?: PairStepperLink }) {
    // The code is taken once per arrival, never re-read from an address the shell already emptied, so a plain render
    // cannot resurrect a code the reader declined. Each new arrival restarts the screen (the new key) for that link.
    const fragment = useFragment(PAIR_SCREEN_ID);
    const { take } = fragment;
    const [link, setLink] = useState<{ readonly arrival: PairingArrival; readonly nonce: number } | null>(null);
    // From Connect until the exchange FAILS the screen belongs to that link: a newer one waits (the shell holds it for two
    // minutes) instead of tearing down a screen that is spending the first, or its first-passkey offer after a success.
    // Before Connect, and after a refusal, a newer link replaces the open one.
    const [exchanging, setExchanging] = useState(false);
    // The arrival count and the fragment the open screen was made from (memory only, like the screen's own state), so a
    // link that WAITS can be told from the one just spent.
    const takenArrival = useRef(0);
    const openFragment = useRef<string | undefined>(undefined);
    useEffect(() => {
      if (fragment.arrival === 0 || exchanging) return;
      const taken = take();
      takenArrival.current = fragment.arrival;
      openFragment.current = taken;
      // Nothing to take (it expired, or this effect ran again): keep what is open, or open the cold page.
      if (taken === undefined) setLink(held => held ?? { arrival: NO_LINK, nonce: 0 });
      else setLink(held => ({ arrival: arrivalOf(location(), taken), nonce: (held?.nonce ?? 0) + 1 }));
    }, [fragment.arrival, exchanging, take, location]);
    // The query names a non-secret machine and WHY it needs pairing; a code never rides it.
    const [recovery] = useState(() => new URL(location()).searchParams);
    const [refusedBy, setRefusedBy] = useState<string | null>(
      () => recovery.get('replaced') ?? recovery.get('refused') ?? recovery.get('unreachable'),
    );
    const scanHost = useMemo(() => (environment.scanHost ?? (() => browserQrScan(environment.loadDecoder)))(), []);
    const snapshot = useSyncExternalStore(ports.daemons.subscribe, ports.daemons.snapshot);
    // Each row is named by the same helper every other list uses, so same-named twins read apart here too.
    const connections = useMemo(
      () =>
        snapshot.daemons.map(entry => ({
          ...connectionRecord(entry),
          daemonName: distinctDaemonName(entry, snapshot.daemons),
        })),
      [snapshot],
    );
    // Where the success screen goes on to: set by the exchange, read when the offer is settled or declined.
    const landing = useRef<string | undefined>(undefined);
    const backTo = snapshot.selected === null ? undefined : daemonHomeHref(String(daemonId(snapshot.selected)));
    const refused = refusedBy === null ? undefined : snapshot.daemons.find(entry => entry.daemon === refusedBy);
    if (link === null && fragment.arrival > 0)
      return (
        <p role="status" className="m-0 p-4 text-cell text-muted" data-pair-opening="">
          {OPENING_LINK}
        </p>
      );
    return (
      <>
        {refused === undefined ? null : (
          <DeviceRefusedNotice
            reason={recovery.has('replaced') ? 'replaced' : recovery.has('unreachable') ? 'unreachable' : 'refused'}
            machineName={distinctDaemonName(refused, snapshot.daemons)}
            onPairAgain={() => setRefusedBy(null)}
          />
        )}
        <PairingScreen
          key={link?.nonce ?? 0}
          arrival={link?.arrival ?? NO_LINK}
          scanHost={scanHost}
          {...(environment.readImage === undefined ? {} : { readImage: environment.readImage })}
          connections={connections}
          selectedDaemonId={snapshot.selected === null ? null : daemonId(snapshot.selected)}
          {...(environment.defaultName === undefined ? {} : { defaultName: environment.defaultName })}
          {...(environment.device === undefined ? {} : { device: environment.device() })}
          passkeyClient={passkeyClient}
          {...(environment.passkeyOffer === undefined ? {} : { passkeyOffer: environment.passkeyOffer })}
          // The page draws no shell chrome, so it carries its own way back: the machine this tab works on. A cold first
          // visit has none, and draws no Back.
          {...(backTo === undefined ? {} : { onClose: () => navigate(backTo) })}
          {...(step === undefined ? { onInstall: () => navigate(START_FROM_THE_TOP) } : { stepper: step.stepper })}
          onContinue={() => {
            if (landing.current === undefined) return;
            // A DIFFERENT link that waited behind the finished exchange (a second computer) opens first: Continue would load a
            // new document and the waiting link would be gone without a word. The very link just spent is not opened again.
            if (fragment.arrival > takenArrival.current) {
              takenArrival.current = fragment.arrival;
              const waiting = take();
              if (waiting !== undefined && waiting !== openFragment.current) {
                openFragment.current = waiting;
                landing.current = undefined;
                setLink(held => ({ arrival: arrivalOf(location(), waiting), nonce: (held?.nonce ?? 0) + 1 }));
                setExchanging(false);
                return;
              }
            }
            openDocument(landing.current);
          }}
          onPair={async (seed, deviceName) => {
            setExchanging(true);
            try {
              const paired = await exchangePairing({ ports, claims, store }, seed, deviceName);
              // The page navigates here once the first-passkey offer has been settled (or at once when there is none to
              // make): never away from a button the person could still press. The machine's own home is where it lands, and
              // Onboarding's steps opener takes a machine with setup left into the setup flow from there.
              landing.current = daemonHomeHref(paired.daemon);
              step?.onPaired();
              // Ask the browser to keep what was just stored; the screen says so if it may not. Never awaited here.
              const storageWarning = storageWarningOf();
              return {
                storageWarning,
                machine: paired.machine,
                via: paired.pairedOver === 'direct' ? 'direct' : 'relay',
                connection: daemonConnection({
                  daemonId: paired.daemon,
                  baseUrl: paired.address,
                  deviceId: paired.deviceId,
                  daemonName: paired.machine,
                }),
              };
            } catch (failure) {
              setExchanging(false); // a refusal ends the attempt: a newer link may open now (a success keeps the screen)
              throw failure;
            }
          }}
          onSelect={id => {
            ports.daemons.select(String(id));
            navigate(daemonHomeHref(String(id)));
          }}
          onRemove={id => ports.daemons.remove(String(id))}
        />
      </>
    );
  };
}
