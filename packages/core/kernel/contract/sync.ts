import { z } from 'zod';
import type { JsonValue } from '@ferretry/std';
import { defineHook } from './define.ts';
import type { ApiRequest } from './http.ts';

/**
 * Device Sync (CORE-44): what an owner of live state contributes so a device can follow it on `GET /v1/sync`. The frames
 * the device sees are `host/session/wire/sync-frames.ts`; the state machine is `docs/relay-protocol.md` §14.
 *
 * A source serves one KIND of object. An object id is `<kind>:<rest>`; the kernel finds the source by the text before
 * the first `:` and hands it the whole id. The source owns the object's history and its versions: the kernel keeps no
 * copy, only what one open subscription needs to deliver in order and without repeating.
 */

/** A version `(epoch, seq)`: seq rises by one per change inside an epoch; the epoch is the DATA's, not the process's. */
export interface SyncVersion {
  readonly epoch: number;
  readonly seq: number;
}

/** Why records are known to be missing. A reader shows it; it never guesses what the records said. */
export type SyncGapReason = 'reconnect' | 'too-large' | 'source-rotated';

/**
 * The ways an object changes: a JSON patch of its document, bytes appended to a list, replaced text, or a stated hole.
 * `gap` is a source's own statement that records are missing at this version (a harness stream that dropped deltas).
 */
export type SyncChange =
  | { readonly op: 'patch'; readonly patch: readonly JsonValue[] }
  | { readonly op: 'append'; readonly items: readonly JsonValue[] }
  | { readonly op: 'text'; readonly text: string }
  | { readonly op: 'gap'; readonly reason: SyncGapReason; readonly filledBy?: string };

/** One change at the version it produced. */
export interface SyncRecord {
  readonly version: SyncVersion;
  readonly change: SyncChange;
}

/** The object's state at a version, in one page the caller bounded. `more` says older state exists (read by a request, never pushed). */
export interface SyncSnapshot {
  readonly version: SyncVersion;
  readonly page: JsonValue;
  readonly more: boolean;
}

/**
 * Who may follow any object: a person's paired device, the one rule of every source. A browser is always a paired device,
 * and a session principal of any other kind, a ferret's or the Warden's token (which arrive with none) and the host's own
 * CLI never follow. The grants and the lock are the socket's (`fleet.use`), asked again while the stream is open.
 */
export const deviceAudience = (request: ApiRequest): boolean => request.principal?.kind === 'device';

export interface SyncSource {
  /** The id prefix this source serves: `ferret` serves `ferret:<anything>`. Lowercase letters, digits and `-`. */
  readonly kind: string;
  /**
   * Optional: resolves once the source can answer for this object (its first load is in). The kernel waits for it BEFORE it
   * asks `allows` or `head` of the object, so one that is only not loaded yet is never called gone; no object waits for
   * another one. It does not reject: a source whose load fails tries again by itself and says why once. An unsubscribe, a
   * closed socket or a grant taken away ends the wait. A source without it answers at once.
   */
  ready?(id: string): Promise<void>;
  /**
   * The per-object guard: whether THIS caller may see THIS object now. Asked on `sync-subscribe`, again before every
   * frame is written, and when a lease renews or a grant changes. A throw is a no. An object that does not exist answers
   * no, so a caller cannot tell "absent" from "not yours".
   */
  allows(id: string, request: ApiRequest): boolean;
  /** The object's newest version, or `undefined` when it does not exist (or no longer does). */
  head(id: string): SyncVersion | undefined;
  /**
   * The changes after `from`, oldest first, at most `limit` of them (ask for one more than you will send to learn there
   * are more). `undefined` means the source cannot honour this resume: `from` is older than what it keeps, from another
   * epoch, or ahead of its head.
   */
  since(id: string, from: SyncVersion, limit: number): readonly SyncRecord[] | undefined;
  /**
   * The object's current state in a page of at most `maxBytes` of JSON. The kernel asks for what is safe once the page is
   * carried (its JSON is escaped again inside the stream's data record, so the worst page is doubled): a page that honours
   * `maxBytes` always fits; a page over it is not sent, and the object ends with `sync-gone`.
   */
  snapshot(id: string, maxBytes: number): SyncSnapshot | undefined;
  /** Follow the object live: every change after this call, in version order. Returns the cancel. */
  follow(id: string, listener: (record: SyncRecord) => void): () => void;
}

/**
 * Plugins and core pieces that own live state contribute their source here; the kernel serves them on `GET /v1/sync`.
 * The kernel offers it and Ferrets (fleet rows, one ferret's status) and Asks (the agenda summary) take it. With no taker
 * the kernel reads an empty list and every object is gone.
 */
export const SyncObjects = defineHook('sync.objects', { mode: 'contribute', item: z.custom<SyncSource>() });
