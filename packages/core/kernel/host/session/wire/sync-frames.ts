import type { JsonValue } from '@ferretry/std';

/**
 * Device Sync frames (CORE-44; `docs/relay-protocol.md` §14 gains the state machine there). TYPES ONLY here: no frame is
 * sent or read until that PR lands.
 *
 * A sync object is one thing a device keeps a copy of (a ferret row, a status, an agenda summary). Every change to it
 * carries a version `(epoch, seq)`; a device resumes by the last version it holds. A resume older than the kept floor, or
 * from an old epoch, gets an explicit `reset` and one bounded snapshot page, never a silent gap.
 */

export interface SyncVersion {
  readonly epoch: number;
  readonly seq: number;
}

/** The three ways an object changes: a JSON patch of its document, bytes appended to a list, or replaced text. */
export type SyncChange =
  | { readonly op: 'patch'; readonly patch: readonly JsonValue[] }
  | { readonly op: 'append'; readonly items: readonly JsonValue[] }
  | { readonly op: 'text'; readonly text: string };

/** Device → daemon: start (or resume) following objects. `from` is the last version the device holds, or `none`. */
export interface SyncSubscribeFrame {
  readonly type: 'sync-subscribe';
  readonly objects: readonly { readonly id: string; readonly from: SyncVersion | 'none' }[];
}

export interface SyncUnsubscribeFrame {
  readonly type: 'sync-unsubscribe';
  readonly objects: readonly string[];
}

/** Daemon → device: one change, in version order per object. */
export interface SyncChangeFrame {
  readonly type: 'sync-change';
  readonly object: string;
  readonly version: SyncVersion;
  readonly change: SyncChange;
}

/** Daemon → device: the resume cannot be honoured; the page is the object's new state at `version`, and `more` says another page follows. */
export interface SyncResetFrame {
  readonly type: 'sync-reset';
  readonly object: string;
  readonly version: SyncVersion;
  readonly snapshot: JsonValue;
  readonly more: boolean;
}

export type SyncFrame = SyncSubscribeFrame | SyncUnsubscribeFrame | SyncChangeFrame | SyncResetFrame;
