import { useCallback, useEffect, useSyncExternalStore } from 'react';

/**
 * THE REPLY HOST: where a chat's own message box stands, offered to an item that is open over that chat. With an item of the SAME ferret
 * over its chat, the item's reply box is drawn in the chat's place (a portal into this node), so the box under the item is the chat's
 * own seat, free, and what is typed there answers the item. The chat registers the node; the item claims it while it is open; the chat
 * hides its own box while the node is claimed (the box stays mounted, so its words, focus and voice mode keep their state); the
 * overlay's sheet stops above a claimed node. No claim, no host (another ferret's item, a cold link): the item draws its box itself.
 */

interface Host {
  readonly node: HTMLElement;
  claims: number;
}

const hosts = new Map<string, Host>();
const listeners = new Set<() => void>();
/** Bumped on every change, so a snapshot of "which node is claimed" is a stable value between changes. */
let claimedNode: HTMLElement | null = null;

const publish = (): void => {
  claimedNode = null;
  for (const host of hosts.values()) {
    if (host.claims > 0) claimedNode = host.node;
  }
  for (const listener of listeners) listener();
};

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** The key of one ferret's chat: its computer and its id. */
export const replyHostKey = (daemon: string, ferret: string): string => `${daemon}/${ferret}`;

/**
 * For the CHAT: the ref callback of the node where its own box stands. The last chat of a ferret to mount holds it. Returns the ref
 * and whether an item has claimed the node (the chat then hides its own box).
 */
export function useReplyHostSeat(key: string): { readonly seat: (node: HTMLElement | null) => void; readonly claimed: boolean } {
  const seat = useCallback(
    (node: HTMLElement | null): void => {
      if (node === null) {
        hosts.delete(key);
      } else {
        hosts.set(key, { node, claims: hosts.get(key)?.claims ?? 0 });
      }
      publish();
    },
    [key],
  );
  const claimed = useSyncExternalStore(
    subscribe,
    () => (hosts.get(key)?.claims ?? 0) > 0,
    () => false,
  );
  return { seat, claimed };
}

/**
 * For an ITEM open over a chat: the node of that ferret's chat to draw its reply box in, or null (draw it inline). The claim lasts
 * while the item is mounted and has the node.
 */
export function useReplyHostClaim(key: string | undefined): HTMLElement | null {
  const node = useSyncExternalStore(
    subscribe,
    () => (key === undefined ? null : (hosts.get(key)?.node ?? null)),
    () => null,
  );
  useEffect(() => {
    if (key === undefined || node === null) return undefined;
    const host = hosts.get(key);
    if (host === undefined || host.node !== node) return undefined;
    host.claims += 1;
    publish();
    return () => {
      const current = hosts.get(key);
      if (current !== undefined && current.node === node) {
        current.claims = Math.max(0, current.claims - 1);
        publish();
      }
    };
  }, [key, node]);
  return node;
}

/** For the overlay's frame: the node a claimed reply host stands at (the sheet stops above it), or null. */
export function useClaimedReplyHost(): HTMLElement | null {
  return useSyncExternalStore(
    subscribe,
    () => claimedNode,
    () => null,
  );
}
