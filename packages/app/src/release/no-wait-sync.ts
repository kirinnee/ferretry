/**
 * TELLS THE RELEASE KEEPER WHEN THIS DEVICE IS ON A SLOW LINK.
 *
 * The page writes the link mode (saver on) into the keeper's record through the worker's existing message channel
 * (`fy-release-no-wait`, `release/keeper.ts`), and a page load then never waits for the release check. That is all it can
 * do: a wait is shortened, and nothing the worker trusts moves (`docs/pwa-release-signing.md`).
 *
 * It sends the mode once on start (so a stale `noWait` from an earlier session is corrected) and again on every change.
 */
import { linkModePort } from '@ferretry/plugin-connections/contract';

/** The part of Connections' link mode port this needs; the real one is `linkModePort()`. */
export interface LinkModeSource {
  linkMode(): 'normal' | 'saver';
  subscribe(listener: () => void): () => void;
}

/** Sends `noWait` to the worker. Total: it never throws and nothing waits for it. */
export type NoWaitSender = (noWait: boolean) => void;

export function syncNoWait(source: LinkModeSource, send: NoWaitSender): () => void {
  let sent: boolean | undefined;
  const push = (): void => {
    const noWait = source.linkMode() === 'saver';
    if (noWait === sent) return;
    sent = noWait;
    send(noWait);
  };
  push();
  return source.subscribe(push);
}

/**
 * The page's own wiring (the shell runtime starts it): the link mode port to the registered worker. Nothing to do where
 * there is no worker (a test, `vite dev`), and it never throws.
 */
export function startNoWaitSync(container: Pick<ServiceWorkerContainer, 'ready'> | undefined): () => void {
  return container === undefined ? () => undefined : syncNoWait(linkModePort(), workerNoWaitSender(container));
}

/** The browser's sender: the active worker, over a one-shot channel whose reply is not needed. */
export const workerNoWaitSender =
  (container: Pick<ServiceWorkerContainer, 'ready'>): NoWaitSender =>
  noWait => {
    void container.ready
      .then(registration => {
        const channel = new MessageChannel();
        registration.active?.postMessage({ type: 'fy-release-no-wait', on: noWait }, [channel.port2]);
      })
      .catch(() => undefined);
  };
