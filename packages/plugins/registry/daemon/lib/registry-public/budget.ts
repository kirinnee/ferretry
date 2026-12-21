import type { ApiRequest } from '@ferretry/kernel/contract';
import { ipNetwork } from '@ferretry/std';

/**
 * What a stranger may ask of a public registry. A guest holds no key, so a new session is free and a budget kept
 * per session resets with it; this one is kept per SOURCE across sessions, and per registry across sources.
 */
export interface GuestBudgetLimits {
  readonly perSource: number;
  readonly perRegistry: number;
  readonly windowMs: number;
  /** The most sources remembered at once; past it every new source shares one overflow bucket. */
  readonly maxSources: number;
}
const DEFAULT_LIMITS: GuestBudgetLimits = { perSource: 30, perRegistry: 120, windowMs: 60_000, maxSources: 1_024 };
const OVERFLOW = '*overflow*';

interface Window {
  at: number;
  count: number;
}

export class GuestBudget {
  readonly #limits: GuestBudgetLimits;
  readonly #sources = new Map<string, Window>();
  readonly #registries = new Map<string, Window>();

  constructor(limits: GuestBudgetLimits = DEFAULT_LIMITS) {
    this.#limits = limits;
  }

  get size(): number {
    return this.#sources.size;
  }

  /** Spends one request from the source's window and the registry's. Nothing is spent when either is used up. */
  take(registryId: string, source: string, now: number): boolean {
    const bySource = this.#window(this.#sources, source, now, true);
    const byRegistry = this.#window(this.#registries, registryId, now, false);
    if (bySource.count >= this.#limits.perSource || byRegistry.count >= this.#limits.perRegistry) return false;
    bySource.count += 1;
    byRegistry.count += 1;
    return true;
  }

  #window(map: Map<string, Window>, key: string, now: number, bounded: boolean): Window {
    const held = map.get(key);
    if (held !== undefined && now - held.at < this.#limits.windowMs) return held;
    if (held === undefined && bounded && map.size >= this.#limits.maxSources) {
      for (const [other, window] of map) if (now - window.at >= this.#limits.windowMs) map.delete(other);
      if (map.size >= this.#limits.maxSources) return this.#window(map, OVERFLOW, now, false);
    }
    const fresh = { at: now, count: 0 };
    map.set(key, fresh);
    return fresh;
  }
}

/**
 * Who a guest request is from. A direct or tunnel socket names the peer's address. The relay hides the peer, and the
 * kernel names each of its sessions by an identity of its own (`relay-session:…`) that a stranger could renew at will,
 * so every session on one carrier without an address is one source.
 */
export function guestSourceOf(request: Pick<ApiRequest, 'arrival' | 'clientAddress'>): string {
  const carrier = request.arrival.kind === 'carried' ? String(request.arrival.carrier) : 'direct';
  const address = request.clientAddress;
  if (address === undefined || address.startsWith(`${carrier}-session:`)) return carrier;
  // One IPv6 subscriber holds a whole /64: a source is its network, as on the tunnel (a tunnel arrival already is one).
  return ipNetwork(address) ?? address;
}
