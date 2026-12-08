/** Type-level tests for the Device Sync frames (CORE-0): compiled by `tsc --noEmit`, never run. */
import type { SyncChange, SyncFrame, SyncSubscribeFrame, SyncVersion } from '../../host/session/wire/sync-frames.ts';

export const version: SyncVersion = { epoch: 2, seq: 10 };
export const resume: SyncSubscribeFrame = { type: 'sync-subscribe', objects: [{ id: 'ferret:a', from: version }] };
export const fresh: SyncSubscribeFrame = { type: 'sync-subscribe', objects: [{ id: 'ferret:a', from: 'none' }] };
export const change: SyncFrame = {
  type: 'sync-change',
  object: 'ferret:a',
  version,
  change: { op: 'append', items: ['x'] },
};
export const reset: SyncFrame = {
  type: 'sync-reset',
  object: 'ferret:a',
  version,
  snapshot: { rows: [] },
  more: false,
};

// @ts-expect-error a change is a patch, an append or a text; there is no `delete`
export const badOp: SyncChange = { op: 'delete' };
// @ts-expect-error a resume names the last version or `none`, never a bare sequence
export const bareSeq: SyncSubscribeFrame = { type: 'sync-subscribe', objects: [{ id: 'a', from: 10 }] };
// @ts-expect-error a reset must say whether another snapshot page follows
export const noMore: SyncFrame = { type: 'sync-reset', object: 'a', version, snapshot: null };
