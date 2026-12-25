/**
 * The public PWA's runtime pairing surface: THE CONNECT PAGE and THE CONFIRM PAGE (onboarding O4), one frame each.
 *
 * A daemon address and device credential never come from the static bundle:
 * the host exchanges a one-time pairing link, then owns persistence in the
 * daemon connection registry. This screen deliberately sees only the resulting
 * connection metadata, the arrival it was opened with, and injected callbacks.
 *
 * ONE CONNECT PAGE PER DEVICE KIND. A phone's primary is the camera (`Scan QR code`, opened by itself on arrival and
 * falling back quietly to the pasted link when the camera is refused); a computer's primary is `Continue`, disabled with
 * its reason until a link is pasted. Both sit in the O1 step frame (centred both ways, actions attached) with one primary.
 * The install command is ONE disclosure, closed by default: "Ferretry isn't on that computer yet".
 *
 * WHAT ARRIVES HERE, IN ORDER OF HOW OFTEN IT HAPPENS. The design's pairing flow (`docs/design/split-proposal.md` §5)
 * puts the daemon's QR in the terminal and on a loopback page, and the QR encodes a link to `/pair#v1;…` — one form,
 * whether the device will reach the daemon at that address or fall back to the rendezvous this build discovers for itself
 * (`docs/relay-protocol.md` §14). So the common arrival is a phone's ORDINARY camera app opening this page already
 * carrying the code, and this screen's job there is the Confirm page, not a form.
 *
 * THE CONFIRM PAGE ASKS NO MACHINE NAME: the machine keeps its host name and can be renamed later. There is NO
 * "Connected" PAGE: the success is a toast on the page that follows (`paired-toast.tsx`); the only thing a pairing can
 * still ask is the first passkey's offer (`paired-next.tsx`).
 *
 * A ZERO-DAEMON EMPTY STATE RENDERS NOTHING. A card containing the number 0 and
 * a sentence explaining that it is 0 is noise; the list earns its place once
 * there is something in it.
 */
import { browserDeviceName, StepPageFrame } from '@ferretry/app';
import { browserClipboardWriter, LivingBackground, SecretInput, useSecretField } from '@ferretry/app/ui';
import { type FormEvent, type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';
import { type DaemonPath, describeDaemonPath } from '@ferretry/plugin-connections/contract';
import { type DaemonConnectionRecord, type DaemonId, RelayPairingRefusedError } from '../../shell-pairing.ts';
import { detectDeviceKind, type DeviceKind } from '../../lib/device-kind.ts';
import { detectInstallChannel } from '../../lib/install-facts.ts';
import { builtInstallTag } from '../../lib/install-tag.ts';
import { normalizedDeviceName } from '../../lib/device-name.ts';
import { DeviceKeyUnsupportedError } from '../../lib/device-keys.ts';
import { rememberPairedToast } from '../../lib/paired-toast.ts';
import type { QrScanHost } from '../../lib/pair-scan.ts';
import { usePairingScreenMarker } from '../../lib/pairing-screen-marker.ts';
import { type PairingArrival, pairingSeedFromUrl, type PairingSeed } from '../../lib/pairing.ts';
import type { DaemonConnection } from '../../shell-grants.ts';
import type { FirstPasskeyClientFactory, FirstPasskeyOfferProps } from './first-passkey-offer.tsx';
import { InstallDisclosure } from './install-disclosure.tsx';
import { PairedDaemonRow } from './paired-daemon-row.tsx';
import { PairedNext } from './paired-next.tsx';
import { DeviceNameLine, LineWithDetails } from './pair-confirm-pieces.tsx';
import { usePairScanner } from './pair-scanner.tsx';

/** What the exchange learned, so the screen can say how it got there. Both parts are optional: a host may know neither. */
interface PairedAs {
  /** What the daemon calls its machine. */
  readonly machine?: string;
  /** Which path carried the exchange. */
  readonly via?: 'direct' | 'relay';
  /** The machine just paired with, so the passkey offer can reach it while its window is open. */
  readonly connection?: DaemonConnection;
  /**
   * Whether this browser cannot keep the pairing at all (its storage is unavailable): resolves `true` to warn. The screen
   * never waits on it, and a rejection says nothing.
   */
  readonly storageWarning?: Promise<boolean>;
}

/** Exchanges the code; `deviceName` is what the person called this device on the confirm page. */
type PairingExchange = (seed: PairingSeed, deviceName: string) => Promise<PairedAs | void>;

/** Whether this page runs on a loopback address, i.e. on the daemon's own machine. */
const pageIsLocal = (): boolean => {
  const host = globalThis.location?.hostname;
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1';
};

/** This browser's own device kind: observed, never asked. */
const browserDeviceKind = (): DeviceKind => detectDeviceKind(globalThis.navigator);

export interface PairingScreenProps {
  /** Existing pairings from the host-owned, browser-local registry. */
  readonly connections: readonly DaemonConnectionRecord[];
  readonly selectedDaemonId: DaemonId | null;
  /** How this tab was opened. Defaults to a cold open. */
  readonly arrival?: PairingArrival;
  /** The camera, or `null` where this browser has none to offer. */
  readonly scanHost?: QrScanHost | null;
  /** Reads a QR picture to its text; the page's own decoder unless a suite hands another. */
  readonly readImage?: (file: Blob) => Promise<string>;
  /** Exchanges the one-time code and adds the resulting connection. */
  readonly onPair: PairingExchange;
  /** Whether this page runs on the daemon's own machine. Defaults to reading the page's address. */
  readonly sameMachine?: boolean;
  /** What this device is, for the one thing it changes: a phone's primary is the camera, a computer's is Continue. */
  readonly device?: DeviceKind;
  /** The install tag the install lines are for (`vX.Y.Z`, else the preview); the build's own unless a suite plants one. */
  readonly installTag?: string | undefined;
  readonly onSelect: (daemonId: DaemonId) => void;
  readonly onRemove: (daemonId: DaemonId) => void;
  /**
   * The arrival's single-use code has been taken into this screen's state and
   * should now leave the address bar. Called once, on first render.
   */
  readonly onArrivalTaken?: () => void;
  /** The name the confirm page offers. The browser's own by default; a suite passes a fixed one. */
  readonly defaultName?: () => string;
  /**
   * Told `true` while the failure on screen is `stated` — its sentence is the whole remedy — and `false`
   * otherwise, so a host drops the advice it adds around this screen.
   */
  readonly onStatedFailure?: (stated: boolean) => void;
  /**
   * How the passkey offer reaches the machine just paired with, while its first-passkey window is open (the daemon-less
   * `/pair` page reaches it through Access's own passkey ports). Absent, no offer is made.
   */
  readonly passkeyClient?: FirstPasskeyClientFactory;
  /** Test seams of that offer (credentials, origin, browser support, clock); production reads the browser's own. */
  readonly passkeyOffer?: Pick<
    FirstPasskeyOfferProps,
    'credentials' | 'origin' | 'supported' | 'now' | 'deadlineMs' | 'schedule'
  >;
  /**
   * How a host leaves the page once the pairing (and the passkey offer, if one was made) is settled: the daemon-less
   * `/pair` page navigates to the machine's home. Called at most once per success.
   */
  readonly onContinue?: () => void;
  /** The way back out of this chrome-less page; absent on a cold first visit. */
  readonly onClose?: () => void;
}

/**
 * Where the reader is in the pairing arc.
 *
 * `failed` keeps the seed when there is one, because "the daemon refused" and
 * "there is nothing to retry" are different situations and only the first can
 * offer a retry. A code is single-use, so a retry is honest ONLY for a failure
 * that never reached the daemon — every other failure sends the reader back to
 * the start, which is what `fy pair` will give them.
 */
type Stage =
  | { readonly kind: 'browse' }
  | { readonly kind: 'confirm'; readonly seed: PairingSeed }
  | { readonly kind: 'pairing'; readonly seed: PairingSeed }
  | { readonly kind: 'paired'; readonly path: DaemonPath; readonly connection?: DaemonConnection }
  | {
      readonly kind: 'failed';
      readonly message: string;
      readonly cause: PairingFailureCause;
      /** The link of an attempt that never reached the daemon: kept, so "Try again" asks the same question without a new link. */
      readonly retry?: PairingSeed;
    };

/**
 * WHY A REDEMPTION FAILED, AS THE ONLY TWO ANSWERS THAT LEAD ANYWHERE DIFFERENT.
 *
 * `docs/relay-protocol.md` §14 draws exactly this line and says how a client keeps it: "A sealed
 * `pair-refused` is the opposite: the exchange happened, the answer is final for that attempt, and
 * the remedy is the direct route's own sentence — the code is wrong, expired or spent; mint a fresh
 * one. A client must keep the two apart, and it can do so structurally: one arrives as a close
 * outside the channel, the other as a record inside it."
 *
 * `refusal` therefore means the DAEMON judged this code, and the remedy is a fresh code.
 * `transport` means nothing reached the daemon at all, and telling that reader to mint a new code
 * would send them to redo the one thing that was not the problem.
 *
 * `stated` is a failure whose sentence already IS the remedy, and that neither of the other two fits:
 * a browser that cannot make the key Ferretry pairs with, or a machine with too many pages open. Adding "check your network" beneath it would
 * be advice about the one thing that was working.
 *
 * There is deliberately no fourth value for "which refusal". §14 gives one machine reason for every
 * cause because a pre-auth surface the whole internet can reach must not be an oracle, and a screen
 * that branched further would be asking for a distinction the wire does not carry.
 */
export type PairingFailureCause = 'refusal' | 'transport' | 'stated';

const failureCause = (reason: unknown): PairingFailureCause => {
  if (reason instanceof RelayPairingRefusedError) return 'refusal';
  if (reason instanceof DeviceKeyUnsupportedError) return 'stated';
  // The walk says it of its own error (Connections): every place of the machine is taken, and only a closed page helps.
  if (reason instanceof Error && 'stated' in reason && reason.stated === true) return 'stated';
  return 'transport';
};

const BROWSE: Stage = { kind: 'browse' };

/** Said once on the paired screen when this browser may not keep the pairing; never blocks, never asks for anything. */
const STORAGE_NOTE = 'This browser will not remember this connection: its site data is turned off here.';

/** The stage a fresh mount starts in, decided entirely by how the tab was opened. */
const initialStage = (arrival: PairingArrival): Stage => {
  if (arrival.kind === 'seed') return { kind: 'confirm', seed: arrival.seed };
  if (arrival.kind === 'unreadable')
    return { kind: 'failed', message: `This pairing link is damaged: ${arrival.reason}.`, cause: 'transport' };
  return BROWSE;
};

const NO_ARRIVAL: PairingArrival = { kind: 'none' };

export function PairingScreen({
  connections,
  selectedDaemonId,
  arrival = NO_ARRIVAL,
  scanHost = null,
  readImage,
  onPair,
  onSelect,
  onRemove,
  onArrivalTaken,
  defaultName = browserDeviceName,
  device = browserDeviceKind(),
  onStatedFailure,
  passkeyClient,
  passkeyOffer,
  onContinue,
  sameMachine = pageIsLocal(),
  onClose,
  installTag = builtInstallTag(),
}: PairingScreenProps) {
  const [stage, setStage] = useState<Stage>(() => initialStage(arrival));
  // Text arrives after the paired screen (and its status region) is on screen, so a screen reader reads it once.
  const [storageNote, setStorageNote] = useState(false);
  const statedFailure = stage.kind === 'failed' && stage.cause === 'stated';
  useEffect(() => {
    onStatedFailure?.(statedFailure);
  }, [onStatedFailure, statedFailure]);
  // Chosen once per screen, so a person editing it is never overwritten and two attempts send one name.
  const [deviceName, setDeviceName] = useState(defaultName);
  const [renaming, setRenaming] = useState(false);
  /** The pasted link holds a live code: it lives only in the input's own value, read on submit, never in state or markup. */
  const link = useSecretField(typed => typed.trim().length);
  const [linkError, setLinkError] = useState<string | null>(null);
  // A phone opens on the camera; its paste field appears when the person asks for it or the camera is refused.
  const [pasting, setPasting] = useState(false);
  // A pasted link, or a seed taken from one, holds a live code: the page is marked for the whole of that (docs/pairing.md).
  usePairingScreenMarker(link.filled || stage.kind === 'confirm' || stage.kind === 'pairing');

  // The fragment carries a single-use secret. It is in this screen's state from
  // the first render, so the address bar — history, a bookmark, a screenshot,
  // the share sheet — has no further reason to hold it.
  useEffect(() => {
    if (arrival.kind !== 'none') onArrivalTaken?.();
  }, [arrival.kind, onArrivalTaken]);

  const revealPaste = useCallback(() => setPasting(true), []);

  const readText = useCallback((text: string): void => {
    try {
      setStage({ kind: 'confirm', seed: pairingSeedFromUrl(text.trim()) });
    } catch {
      setStage({ kind: 'failed', message: 'That is not a Ferretry pairing link.', cause: 'transport' });
    }
  }, []);

  const phone = device === 'mobile';
  const scanner = usePairScanner({
    host: stage.kind === 'browse' ? scanHost : null,
    typedRevision: link.revision,
    ...(readImage === undefined ? {} : { readImage }),
    onText: readText,
    onFailed: revealPaste,
    // A phone opens the camera by itself only on its first Connect page; one that already has a machine reaches this page by choice.
    autoStart: phone && connections.length === 0,
  });

  const submitLink = (event?: FormEvent): void => {
    event?.preventDefault();
    setLinkError(null);
    let seed: PairingSeed;
    try {
      seed = pairingSeedFromUrl(link.read().trim());
    } catch (reason) {
      setLinkError(reason instanceof Error ? reason.message : 'The pairing link could not be read.');
      return;
    }
    // Cleared before anything is awaited: the field must not still be holding a
    // single-use code while the network is in flight.
    link.clear();
    setStage({ kind: 'confirm', seed });
  };

  const pair = async (seed: PairingSeed, name: string): Promise<void> => {
    setStage({ kind: 'pairing', seed });
    setStorageNote(false);
    try {
      const as = await onPair(seed, name);
      const path = describeDaemonPath({ address: seed.daemonUrl, name: as?.machine, via: as?.via, sameMachine });
      // The success is a toast on the page that follows, not a page: the line is left for the next document.
      rememberPairedToast(path.title);
      setStage({
        kind: 'paired',
        path,
        ...(as?.connection === undefined ? {} : { connection: as.connection }),
      });
      // Told once, after the fact: the page is already showing and nothing waits for the browser's answer.
      void as?.storageWarning?.then(
        warn => setStorageNote(warn),
        () => {},
      );
    } catch (reason) {
      setStage({
        kind: 'failed',
        message: reason instanceof Error ? reason.message : 'Could not pair with that daemon.',
        // A sealed refusal arrives as its own class from the exchange, which is the structural
        // distinction §14 asks for. Everything else — a rendezvous nobody holds, a busy one, a
        // network that went away mid-attempt — is transport, and a reader whose real problem is
        // their network must not be told to go and mint another code.
        cause: failureCause(reason),
        // The daemon judged the code (a refusal) or this browser cannot pair at all: a second press changes nothing.
        // Every other failure never reached the daemon, so the same link is still the right thing to try again.
        ...(reason instanceof RelayPairingRefusedError || reason instanceof DeviceKeyUnsupportedError
          ? {}
          : { retry: seed }),
      });
    }
  };

  const startOver = (): void => {
    setStage(BROWSE);
    setLinkError(null);
  };

  const write = useMemo(() => browserClipboardWriter(), []);
  const channel = useMemo(() => detectInstallChannel(globalThis.navigator?.userAgent, installTag), [installTag]);

  if (stage.kind === 'paired') {
    return (
      <PairingMain stage="paired" announce={`Connected to ${stage.path.title}.`}>
        <p
          role="status"
          className={storageNote ? 'm-0 mb-3 text-ui leading-base text-fg' : 'sr-only'}
          data-storage-note=""
        >
          {storageNote ? STORAGE_NOTE : ''}
        </p>
        <PairedNext
          connection={stage.connection}
          createClient={passkeyClient}
          {...(passkeyOffer === undefined ? {} : { offer: passkeyOffer })}
          onContinue={() => onContinue?.()}
        />
      </PairingMain>
    );
  }

  if (stage.kind === 'failed') {
    const leave = { label: connections.length > 0 ? 'Back to my daemons' : 'Start over', onClick: startOver };
    const again = stage.retry;
    const sendable = normalizedDeviceName(deviceName);
    // A link that never reached the daemon keeps its code: "Try again" is the way on and leaving is the quiet way back.
    // Anything else has only the way back to the start, because a second press on a judged code asks the same question.
    const failedActions =
      again === undefined
        ? { next: leave }
        : {
            next: {
              label: 'Try again',
              disabled: sendable === undefined,
              onClick: () => {
                if (sendable !== undefined) void pair(again, sendable);
              },
            },
            back: leave,
          };
    return (
      <PairingMain stage="failed">
        <StepPageFrame page="failed" title="Pairing failed" pose="worried" {...failedActions}>
          <FailureMessage message={stage.message} cause={stage.cause} />
          {/*
            ONE REMEDY PER REASON, which is this repository's doctrine and here it is also §14's.
            A daemon that judged the code wants a fresh code; a redemption that never reached one wants
            the reader to look at their network, and telling them to mint again would send them to redo
            the only step that was working.
          */}
          {stage.cause !== 'stated' && (
            <p className="m-0 mt-2 text-meta leading-base text-muted">
              {stage.cause === 'refusal' ? (
                <>
                  Pairing codes are single-use and short-lived. Ask for a fresh link: run{' '}
                  <code className="font-mono">fy pair</code> again.
                </>
              ) : (
                <>
                  This computer could not be reached from here, so the link is probably still good. Check that the
                  machine is awake and on a network this device can reach, then press Try again.
                </>
              )}
            </p>
          )}
        </StepPageFrame>
      </PairingMain>
    );
  }

  if (stage.kind === 'confirm' || stage.kind === 'pairing') {
    const { seed } = stage;
    const target = describeDaemonPath({ address: seed.daemonUrl, sameMachine });
    const busy = stage.kind === 'pairing';
    const sendableName = normalizedDeviceName(deviceName);
    return (
      <PairingMain stage={stage.kind} announce={busy ? 'Exchanging the one-time code with this daemon…' : ''}>
        <StepPageFrame
          page="confirm"
          title="Connect this device?"
          pose={busy ? 'think' : 'sit'}
          line="Only connect if you just ran fy pair on your computer yourself."
          next={{
            label: busy ? 'Connecting…' : 'Connect',
            busy,
            disabled: sendableName === undefined,
            onClick: () => {
              if (sendableName !== undefined) void pair(seed, sendableName);
            },
          }}
          quiet={{ label: 'Cancel', disabled: busy, onClick: startOver }}
        >
          <div className="flex min-w-0 flex-col gap-3">
            {/*
              ONE FRIENDLY LINE, NOT A CARD (C59 O8-1). A link carries no machine name, so the line names the target and
              the machine's fingerprint (and its address, only when direct) sits behind a small link on the end of it.
            */}
            <LineWithDetails
              tail="."
              lineProps={{ 'data-daemon-path': target.kind }}
              detailsProps={{ 'data-pair-fingerprint': '' }}
              details={
                <>
                  <span className="sr-only">Daemon fingerprint: </span>
                  <span className="font-mono">{seed.daemonId}</span>
                </>
              }
            >
              {target.address === undefined ? (
                // No address means a loopback address seen from another device (never shown). Nothing has been measured yet (the
                // path is only known once the exchange ran, and it can turn out direct), so the line names the target and claims
                // neither this device nor a carrier. Before the press nothing is connecting, so the line does not say it is.
                busy ? (
                  'Connecting to the machine.'
                ) : (
                  'You will connect to the machine that made this link.'
                )
              ) : (
                <>
                  {busy ? 'Pairing directly with ' : 'You will connect to '}
                  <span className="break-all font-mono font-semibold">{target.address}</span>
                </>
              )}
            </LineWithDetails>
            <DeviceNameLine
              name={deviceName}
              renaming={renaming}
              busy={busy}
              onName={setDeviceName}
              onRename={() => setRenaming(true)}
            />
          </div>
        </StepPageFrame>
      </PairingMain>
    );
  }

  // ── Connect: one page. A phone's primary is the camera; a computer's is Continue, with the link pasted above it. ──
  const first = connections.length === 0;
  const pasteShown = !scanner.scanning && (!phone || pasting || !scanner.canScan);
  const cameraWay = scanner.canScan ? 'camera' : 'picture';
  const startCamera = scanner.canScan ? scanner.start : scanner.pickImage;
  // A phone: Scan is the primary until it is running; once the link field is up, Continue is. A computer: always Continue.
  const phonePrimaryScan = phone && !pasteShown && !scanner.scanning && scanner.canScan;
  const next = phonePrimaryScan
    ? { label: 'Scan QR code', onClick: scanner.start }
    : scanner.scanning
      ? { label: 'Continue', hidden: true }
      : { label: 'Continue', disabled: !link.filled, onClick: () => submitLink() };
  // Choosing to paste lets go of whatever else was going on: a running camera, a picture still being read.
  const pasteInstead = {
    label: 'Paste a link instead',
    onClick: () => {
      scanner.stop();
      scanner.cancelRead();
      revealPaste();
    },
  };
  const quiet = scanner.scanning
    ? phone
      ? pasteInstead
      : { label: 'Stop scanning', onClick: scanner.stop }
    : phone
      ? pasteShown
        ? scanner.canScan
          ? { label: 'Scan a QR code', onClick: scanner.start }
          : undefined
        : pasteInstead
      : { label: cameraWay === 'camera' ? 'Scan or upload a QR' : 'Upload a QR image', onClick: startCamera };
  return (
    <PairingMain stage="browse">
      <StepPageFrame
        page="browse"
        // Continue only opens the confirm page, so it starts nothing a double press could harm: no settling time on the paste page.
        settle={false}
        title={first ? 'Connect to your computer' : 'Your daemons'}
        pose={first ? 'wave' : 'sit'}
        line={
          first
            ? phone
              ? 'Ferretry runs on your computer. Run fy pair there, then scan the code it shows.'
              : 'Ferretry runs on your computer. Run fy pair there, then paste the link it prints.'
            : 'Choose where this tab works. Each daemon keeps separate data.'
        }
        next={next}
        {...(quiet === undefined ? {} : { quiet })}
        {...(onClose === undefined ? {} : { back: { onClick: onClose } })}
      >
        <div className="flex min-w-0 flex-col gap-3">
          {connections.length > 0 && (
            <ul className="m-0 flex list-none flex-col gap-2 p-0" aria-label="Paired daemons">
              {connections.map(connection => (
                <PairedDaemonRow
                  key={connection.daemonId}
                  connection={connection}
                  selected={connection.daemonId === selectedDaemonId}
                  onSelect={onSelect}
                  onRemove={onRemove}
                />
              ))}
            </ul>
          )}
          {scanner.view}
          {pasteShown ? (
            <form className="flex flex-col gap-2" onSubmit={submitLink}>
              <label className="flex flex-col gap-1 text-ui font-medium text-fg" htmlFor="pairing-link">
                Pairing link
                <SecretInput
                  field={link}
                  id="pairing-link"
                  aria-label="Pairing link"
                  aria-describedby="pairing-link-error"
                  className="h-control min-h-[44px] w-full rounded-control border border-border bg-surface-2 px-control-x font-mono text-meta text-fg placeholder:text-faint focus:border-accent"
                  placeholder="https://…/pair#…"
                />
              </label>
              {/* Why Continue is off, in the page's own flow: the frame's note line is drawn OVER the page on a phone and would cover the install disclosure. */}
              {!link.filled && linkError === null ? (
                <p className="m-0 text-meta text-muted" data-pair-hint="">
                  Paste the pairing link to continue.
                </p>
              ) : null}
              {linkError !== null && (
                <p id="pairing-link-error" className="m-0 text-ui text-err" role="alert">
                  {linkError}
                </p>
              )}
              {/* Enter in the field submits too; the page's one primary is the footer's. */}
              <button type="submit" className="hidden" tabIndex={-1} aria-hidden="true" />
            </form>
          ) : null}
          {scanner.scanning ? null : <InstallDisclosure write={write} channel={channel} tag={installTag} />}
        </div>
      </StepPageFrame>
    </PairingMain>
  );
}

/** A line the walk numbered ("1. Check…"), and what follows the number. */
const NUMBERED_LINE = /^\d+\.\s+(.*)$/;

type MessageBlock =
  | { readonly kind: 'line'; readonly text: string }
  | { readonly kind: 'steps'; readonly steps: readonly string[] };

/**
 * A failure message's lines, with each run of numbered lines gathered into one list.
 * The pairing walk writes "what was tried" lines, then "Most likely fix:" and numbered lines;
 * a message without numbered lines (every other failure) is one block per line, as before.
 */
const messageBlocks = (message: string): readonly MessageBlock[] => {
  const blocks: MessageBlock[] = [];
  for (const line of message.split('\n')) {
    const numbered = NUMBERED_LINE.exec(line);
    const last = blocks[blocks.length - 1];
    if (numbered?.[1] === undefined) {
      if (line.trim().length > 0) blocks.push({ kind: 'line', text: line });
    } else if (last?.kind === 'steps') {
      blocks[blocks.length - 1] = { kind: 'steps', steps: [...last.steps, numbered[1]] };
    } else {
      blocks.push({ kind: 'steps', steps: [numbered[1]] });
    }
  }
  return blocks;
};

/** The failure sentence(s), short lines and a real numbered list when the walk gave one. */
function FailureMessage({ message, cause }: { readonly message: string; readonly cause: PairingFailureCause }) {
  return (
    <div className="m-0 flex flex-col gap-2 text-ui leading-base text-err" role="alert" data-pairing-failure={cause}>
      {messageBlocks(message).map(block =>
        block.kind === 'steps' ? (
          <ol key={block.steps.join('\n')} className="m-0 flex list-decimal flex-col gap-1 pl-5">
            {block.steps.map(step => (
              <li key={step}>{step}</li>
            ))}
          </ol>
        ) : (
          <p key={block.text} className="m-0">
            {block.text}
          </p>
        ),
      )}
    </div>
  );
}

interface PairingMainProps {
  /**
   * Where the reader is, as a machine-readable value on the page.
   *
   * FOR TESTS AND FOR HARNESSES, NOT FOR STYLING. The compiled-binary browser proof has to know that
   * a pairing SUCCEEDED — as durable product state — and matching on copy or a class name makes every rewording a broken
   * harness. One attribute, one vocabulary, and it is the `Stage` union's own `kind` so the two cannot drift.
   */
  readonly stage: Stage['kind'];
  /**
   * What a screen reader should hear about the stage. ONE live region lives in the housing for the whole arc, because a
   * region that is mounted together with its text is often not announced at all.
   */
  readonly announce?: string;
  readonly children: ReactNode;
}

/** The page's landmark, around the O1 step frame: the frame draws every page, this only names it. */
function PairingMain({ stage, announce = '', children }: PairingMainProps) {
  return (
    <main className="fy-pair-main" aria-label="Pair this device" data-pairing-stage={stage}>
      {/* The same soft glow as the setup pages after it, and no dots: one background from the first page to the last. */}
      <LivingBackground grid={false} stars={false} />
      {children}
      <p className="sr-only" role="status">
        {announce}
      </p>
    </main>
  );
}
