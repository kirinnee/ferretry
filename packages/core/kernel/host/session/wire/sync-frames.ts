import type { JsonValue } from '@ferretry/std';
import type { SyncChange, SyncGapReason, SyncVersion } from '../../../contract/sync.ts';

export type { SyncChange, SyncGapReason, SyncVersion };

/**
 * Device Sync frames (CORE-44; `docs/relay-protocol.md` §14, "Device Sync"). They ride the text records of ONE stream
 * session on `GET /v1/sync`; the state machine is in that section and the engine is `host/sync/lib`.
 *
 * A sync object is one thing a device keeps a copy of (a ferret row, a status, an agenda summary). Every change to it
 * carries a version `(epoch, seq)`; a device resumes by the last version it holds. A resume older than the kept floor, or
 * from an old epoch, gets an explicit `reset` and one bounded snapshot page, never a silent gap.
 */

/** Device → daemon: start (or resume) following objects. `from` is the last version the device holds, or `none`. */
export interface SyncSubscribeFrame {
  readonly t: 'sync-subscribe';
  readonly objects: readonly { readonly id: string; readonly from: SyncVersion | 'none' }[];
}

export interface SyncUnsubscribeFrame {
  readonly t: 'sync-unsubscribe';
  readonly objects: readonly string[];
}

/** Daemon → device: one change, in version order per object. */
export interface SyncChangeFrame {
  readonly t: 'sync-change';
  readonly object: string;
  readonly version: SyncVersion;
  readonly change: SyncChange;
}

/** Daemon → device: the resume cannot be honoured; the page is the object's new state at `version`, and `more` says another page follows. */
export interface SyncResetFrame {
  readonly t: 'sync-reset';
  readonly object: string;
  readonly version: SyncVersion;
  readonly snapshot: JsonValue;
  readonly more: boolean;
}

/** Daemon → device: the device is caught up to `version`; nothing newer exists yet. It is the "as of" anchor of a resume. */
export interface SyncIdleFrame {
  readonly t: 'sync-idle';
  readonly object: string;
  readonly version: SyncVersion;
}

/**
 * Daemon → device: this object is no longer followed — it does not exist, or this caller may not see it (the two are
 * deliberately not told apart). The subscription is over; a fresh `sync-subscribe` asks again.
 */
export interface SyncGoneFrame {
  readonly t: 'sync-gone';
  readonly object: string;
}

export type SyncFrame =
  | SyncSubscribeFrame
  | SyncUnsubscribeFrame
  | SyncChangeFrame
  | SyncResetFrame
  | SyncIdleFrame
  | SyncGoneFrame;
