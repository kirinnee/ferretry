/**
 * Remote browser lifecycle state for exactly one (daemon, session) pair.
 *
 * kteam polled a module-global browser status keyed by session id alone. That
 * is a correctness bug here, not a performance detail: a PWA page can switch
 * daemons while keeping the same session id, and the previous daemon's Chrome
 * would then be shown — and driven — under the new daemon's name.
 *
 * So the liveness key is the SCOPE PLUS THE CONNECTION — `(daemonId,
 * sessionId)` is not the whole of it. A daemon id is durable across a re-pair,
 * which is precisely when the base URL or the device token rotates, so an
 * id-only key would leave a rotation invisible and let the old credential's
 * late answer land here. Any change to either clears the snapshot synchronously
 * and invalidates every request already in flight.
 */

import { STEP_UP_REQUIRED_CODE, UNLOCK_REQUIRED_CODE } from '@ferretry/core-gate/contract';
import {
  BROWSER_NO_CHROME_CODE,
  type BrowserAction,
  type BrowserActionResult,
  type BrowserStatus,
} from '../../contract/wire/browser.ts';
import { useCallback, useEffect, useRef, useState } from 'react';

import { type BrowserDaemon, type BrowserSessionScope, sameBrowserDaemon } from '../lib/scope.ts';
import { fetchRemoteBrowserStatus, refusedByBrowser, runRemoteBrowserAction } from '../lib/remote-browser.ts';

export const REMOTE_BROWSER_POLL_MS = 2_500;

export interface RemoteBrowserTransport {
  readonly readStatus: (daemon: BrowserDaemon, scope: BrowserSessionScope) => Promise<BrowserStatus>;
  readonly runAction: (
    daemon: BrowserDaemon,
    scope: BrowserSessionScope,
    action: BrowserAction,
  ) => Promise<BrowserActionResult>;
}

const DEFAULT_TRANSPORT: RemoteBrowserTransport = {
  readStatus: fetchRemoteBrowserStatus,
  runAction: runRemoteBrowserAction,
};

/** Cancellable repeat, injectable so tests drive the poll instead of waiting. */
export type RemoteBrowserScheduler = (callback: () => void, intervalMs: number) => () => void;

const defaultScheduler: RemoteBrowserScheduler = (callback, intervalMs) => {
  const timer = setInterval(callback, intervalMs);
  return () => clearInterval(timer);
};

export interface UseRemoteBrowserOptions {
  /**
   * The paired daemon and its session scope. Both are effect dependencies, so a
   * caller that rebuilds an equivalent object every render must memoize them —
   * otherwise the poll re-arms on each frame.
   */
  readonly daemon: BrowserDaemon;
  readonly scope: BrowserSessionScope;
  /** A hidden pane detaches; the daemon-side browser deliberately survives. */
  readonly isActive?: boolean;
  readonly pollIntervalMs?: number;
  readonly transport?: RemoteBrowserTransport;
  readonly schedule?: RemoteBrowserScheduler;
}

export interface RemoteBrowserModel {
  readonly status: BrowserStatus | null;
  readonly error: string | null;
  readonly busy: boolean;
  /** The last answer was the daemon asking for this device's passkey: the browser's state is unknown, not stopped. */
  readonly needsPasskey: boolean;
  /** `error` is the daemon saying THIS computer has no Chrome (its own code, never read out of the words): the panel offers the way to get one. */
  readonly noChrome: boolean;
  readonly runAction: (action: BrowserAction) => void;
  /**
   * Has a live picture that stopped started again, for everybody who watches the page. `true` when it is being asked for: a picture, or
   * the word that it stopped again, comes over the display. `false` when the ask itself did not get there; `error` says why.
   */
  readonly reloadPicture: () => Promise<boolean>;
  readonly refresh: () => void;
  readonly reportError: (message: string) => void;
  readonly clearError: () => void;
}

const failureMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const failureCode = (error: unknown): string | undefined => {
  const code = typeof error === 'object' && error !== null ? (error as { readonly code?: unknown }).code : undefined;
  return typeof code === 'string' ? code : undefined;
};

/**
 * Whether a failure is the daemon waiting for this device's passkey (a step-up or an unlock), which is a thing the
 * person can DO something about — not a browser that is stopped or broken. A quiet read never raises that prompt, so
 * the pane has to say it and offer the press that does.
 */
const wantsPasskey = (error: unknown): boolean => {
  const code = typeof error === 'object' && error !== null ? (error as { readonly code?: unknown }).code : undefined;
  return code === STEP_UP_REQUIRED_CODE || code === UNLOCK_REQUIRED_CODE;
};

export function useRemoteBrowser({
  daemon,
  scope,
  isActive = true,
  pollIntervalMs = REMOTE_BROWSER_POLL_MS,
  transport: injectedTransport,
  schedule = defaultScheduler,
}: UseRemoteBrowserOptions): RemoteBrowserModel {
  const transport = injectedTransport ?? DEFAULT_TRANSPORT;
  const [status, setStatus] = useState<BrowserStatus | null>(null);
  /** What went wrong, and the daemon's own code for it when it gave one: the two live and die together. */
  const [failure, setFailure] = useState<{ readonly message: string; readonly code?: string } | null>(null);
  const error = failure?.message ?? null;
  const [busy, setBusy] = useState(false);
  const [needsPasskey, setNeedsPasskey] = useState(false);
  const generationRef = useRef(0);
  const mutationsRef = useRef(0);
  const pairingRef = useRef<{ readonly connection: BrowserDaemon; readonly scope: BrowserSessionScope } | null>(null);
  const scopeEpochRef = useRef(0);

  // The liveness identity is the CONNECTION plus the scope, not `(daemonId,
  // sessionId)`. A re-pair keeps the daemon id and rotates the base URL and/or
  // the device token, so a key built from ids alone would let the previous
  // pairing's answer commit here as though this pairing had produced it.
  const previousPairing = pairingRef.current;
  const rescoped =
    previousPairing === null ||
    previousPairing.scope.daemonId !== scope.daemonId ||
    previousPairing.scope.sessionId !== scope.sessionId ||
    !sameBrowserDaemon(previousPairing.connection, daemon);

  // Applied during render: a re-scoped or re-paired pane must never paint the
  // previous connection's lifecycle state, not even for the frame before its
  // first response.
  if (rescoped) {
    pairingRef.current = { connection: daemon, scope };
    scopeEpochRef.current += 1;
    generationRef.current += 1;
    mutationsRef.current = 0;
    if (status !== null) setStatus(null);
    if (failure !== null) setFailure(null);
    if (busy) setBusy(false);
    if (needsPasskey) setNeedsPasskey(false);
  }

  const commit = useCallback((generation: number, next: BrowserStatus): void => {
    if (generation !== generationRef.current) return;
    setStatus(next);
    setNeedsPasskey(false);
    if (next.state === 'error') setFailure({ message: next.error });
  }, []);

  const fail = useCallback((generation: number, caught: unknown): void => {
    if (generation !== generationRef.current) return;
    const code = failureCode(caught);
    setFailure({ message: failureMessage(caught), ...(code === undefined ? {} : { code }) });
    setNeedsPasskey(wantsPasskey(caught));
  }, []);

  const refresh = useCallback(() => {
    // A mutation result is the authoritative newer snapshot. Polling resumes
    // once it settles rather than racing a pre-mutation read against it.
    if (mutationsRef.current > 0) return;
    const generation = ++generationRef.current;
    void transport
      .readStatus(daemon, scope)
      .then(next => commit(generation, next))
      .catch((caught: unknown) => fail(generation, caught));
  }, [commit, daemon, fail, scope, transport]);

  const perform = useCallback(
    (action: BrowserAction, stillAsked: (caught: unknown) => boolean = () => false): Promise<boolean> => {
      const generation = ++generationRef.current;
      // The mutation counter is reset to 0 on every re-scope AND every re-pair,
      // and thereafter belongs to the new pairing. An old connection's late
      // finally must not settle that pairing's accounting — it would decrement
      // a counter it never incremented and could clear busy while a new
      // action is in flight. Capturing the epoch at launch makes the finalizer
      // safe without weakening the generation fence on commit/fail above.
      const scopeEpochAtLaunch = scopeEpochRef.current;
      mutationsRef.current += 1;
      setBusy(true);
      setFailure(null);
      return transport
        .runAction(daemon, scope, action)
        .then(result => {
          commit(generation, result.status);
          return generation === generationRef.current && result.status.state === 'running';
        })
        .catch((caught: unknown) => {
          if (stillAsked(caught)) return true;
          fail(generation, caught);
          return false;
        })
        .finally(() => {
          if (scopeEpochAtLaunch !== scopeEpochRef.current) return;
          mutationsRef.current = Math.max(0, mutationsRef.current - 1);
          if (mutationsRef.current === 0) setBusy(false);
        });
    },
    [commit, daemon, fail, scope, transport],
  );
  const runAction = useCallback(
    (action: BrowserAction): void => {
      void perform(action);
    },
    [perform],
  );

  // The size the page already has: a resize is what starts the page's picture again, for every screen, and with the same size it changes
  // nothing else. A browser that refuses at the first try is no failure yet: it goes on asking by itself.
  const viewport = status?.viewport;
  const reloadPicture = useCallback(
    async (): Promise<boolean> =>
      viewport === undefined ? false : await perform({ action: 'resize', ...viewport }, refusedByBrowser),
    [perform, viewport],
  );

  useEffect(() => {
    if (!isActive) return;
    refresh();
    const cancel = schedule(() => refresh(), pollIntervalMs);
    return () => {
      cancel();
      // A hidden or unmounted pane must not publish a response it sampled while
      // it was still attached.
      generationRef.current += 1;
    };
  }, [isActive, pollIntervalMs, refresh, schedule]);

  const reportError = useCallback((message: string) => setFailure({ message }), []);
  const clearError = useCallback(() => setFailure(null), []);

  const noChrome = failure?.code === BROWSER_NO_CHROME_CODE;
  return { status, error, busy, needsPasskey, noChrome, runAction, reloadPicture, refresh, reportError, clearError };
}
