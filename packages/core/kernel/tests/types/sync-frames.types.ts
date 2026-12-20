/** Type-level tests for the Device Sync frames (CORE-0): compiled by `tsc --noEmit`, never run. */
import type { SyncSource } from '../../contract/sync.ts';
import type { SyncChange, SyncFrame, SyncSubscribeFrame, SyncVersion } from '../../host/session/wire/sync-frames.ts';

export const version: SyncVersion = { epoch: 2, seq: 10 };
export const resume: SyncSubscribeFrame = { t: 'sync-subscribe', objects: [{ id: 'ferret:a', from: version }] };
export const fresh: SyncSubscribeFrame = { t: 'sync-subscribe', objects: [{ id: 'ferret:a', from: 'none' }] };
export const change: SyncFrame = {
  t: 'sync-change',
  object: 'ferret:a',
  version,
  change: { op: 'append', items: ['x'] },
};
export const reset: SyncFrame = {
  t: 'sync-reset',
  object: 'ferret:a',
  version,
  snapshot: { rows: [] },
  more: false,
};

// @ts-expect-error a change is a patch, an append or a text; there is no `delete`
export const badOp: SyncChange = { op: 'delete' };
// @ts-expect-error a resume names the last version or `none`, never a bare sequence
export const bareSeq: SyncSubscribeFrame = { t: 'sync-subscribe', objects: [{ id: 'a', from: 10 }] };
// @ts-expect-error a reset must say whether another snapshot page follows
export const noMore: SyncFrame = { t: 'sync-reset', object: 'a', version, snapshot: null };

export const idle: SyncFrame = { t: 'sync-idle', object: 'ferret:a', version };
export const gone: SyncFrame = { t: 'sync-gone', object: 'ferret:a' };
export const gap: SyncFrame = {
  t: 'sync-change',
  object: 'ferret:a',
  version,
  change: { op: 'gap', reason: 'reconnect', filledBy: 'rec-1' },
};

// @ts-expect-error a gap names one of the three reasons a record can be missing
export const badGap: SyncChange = { op: 'gap', reason: 'because' };
// @ts-expect-error an idle frame says where the device is caught up to
export const noVersion: SyncFrame = { t: 'sync-idle', object: 'a' };

// A source is contributed to the kernel through one hook; its guard answers for one caller and one object.
export const source: SyncSource = {
  kind: 'ferret',
  allows: () => true,
  head: () => version,
  since: () => [{ version, change: { op: 'text', text: 'x' } }],
  snapshot: () => ({ version, page: { rows: [] }, more: false }),
  follow: () => () => undefined,
};
