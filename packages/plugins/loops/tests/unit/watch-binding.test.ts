import { describe, expect, test } from 'bun:test';
import { ApiError } from '@ferretry/kernel/contract';
import type { Asker } from '../../daemon/lib/watch/approval.ts';
import { specDigest } from '../../daemon/lib/watch/approval.ts';
import { WatchService } from '../../daemon/lib/watch/service.ts';
import { spec, timerRig } from '../support/watch-rig.ts';

const MIN = 60_000;
const OWNER: Asker = {
  caller: { kind: 'owner' },
  governance: { governed: true, decide: () => ({ allowed: true, refusal: 'granted' }) } as never,
};
/** A person who may start a watch but whose grants are not read (a limited device): it is stored waiting. */
const LIMITED: Asker = { caller: { kind: 'owner' }, governance: undefined };

async function rig(options: { lead?: () => string } = {}) {
  const r = await timerRig();
  const service = new WatchService({
    store: r.store,
    clock: r.time.clock,
    github: undefined,
    resolveFerret: async () => ({ kind: 'ferret', id: (options.lead?.() ?? 'fy-lead') as never }),
    folderOf: r.folderOf,
    leadMode: async () => 'ask' as const,
    taskIsOwnedBy: async () => true,
    abort: () => undefined,
    started: () => undefined,
  });
  return { ...r, service };
}

const refusal = async (promise: Promise<unknown>): Promise<ApiError> => {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
};

describe('an approval is bound to the command, the lead, the lead’s folder and this start', () => {
  test('the digest on the wire is not the spec alone, and it names the folder', async () => {
    const r = await rig();
    await r.service.start(LIMITED, 'req-1', 'F1', { spec: spec() });
    const shown = await r.service.show('F1');
    expect(shown.digest).not.toBe(specDigest(spec()));
    expect(shown.folder).toBe('/lead-folder');
    expect(shown.approval).toBe('pending');
  });

  test('approving the digest that was read approves it, and the check then runs', async () => {
    const r = await rig();
    await r.service.start(LIMITED, 'req-1', 'F1', { spec: spec() });
    const { digest } = await r.service.show('F1');
    expect((await r.service.approve(OWNER, 'req-2', 'F1', { digest })).approval).toBe('approved');
    await r.fire();
    expect(r.ran).toEqual(['F1']);
  });

  test('the old spec-only digest no longer approves anything', async () => {
    const r = await rig();
    await r.service.start(LIMITED, 'req-1', 'F1', { spec: spec() });
    const refused = await refusal(r.service.approve(OWNER, 'req-2', 'F1', { digest: specDigest(spec()) }));
    expect(refused.status).toBe(409);
    expect((await r.store.get('F1'))?.approvedDigest).toBeNull();
  });

  test('a digest read before a stop and a restart of the same command approves nothing', async () => {
    const r = await rig();
    await r.service.start(LIMITED, 'req-1', 'F1', { spec: spec() });
    const before = (await r.service.show('F1')).digest;
    await r.service.stop({ kind: 'owner' }, 'F1');
    r.time.advance(MIN);
    await r.service.start(LIMITED, 'req-2', 'F1', { spec: spec() });
    const after = (await r.service.show('F1')).digest;
    expect(after).not.toBe(before);
    const refused = await refusal(r.service.approve(OWNER, 'req-3', 'F1', { digest: before }));
    expect(refused.status).toBe(409);
    expect((await r.store.get('F1'))?.approvedDigest).toBeNull();
  });

  test('the same command with another lead is another digest', async () => {
    let lead = 'fy-lead';
    const r = await rig({ lead: () => lead });
    await r.service.start(LIMITED, 'req-1', 'F1', { spec: spec() });
    const first = (await r.service.show('F1')).digest;
    await r.service.stop({ kind: 'owner' }, 'F1');
    lead = 'fy-other-lead';
    await r.service.start(LIMITED, 'req-2', 'F1', { spec: spec() });
    expect((await r.service.show('F1')).digest).not.toBe(first);
  });

  test('a lead whose folder moves after approval stops being run, and runs again only when it moves back', async () => {
    const r = await rig();
    await r.service.start(OWNER, 'req-1', 'F1', { spec: spec() });
    expect((await r.service.show('F1')).approval).toBe('approved');
    r.folder.current = '/another-folder';
    expect((await r.service.show('F1')).approval).toBe('pending');
    await r.fire();
    expect(r.ran).toEqual([]);
    r.folder.current = '/lead-folder';
    await r.fire();
    expect(r.ran).toEqual(['F1']);
  });

  test('a folder that cannot be read is not the folder that was approved', async () => {
    const r = await rig();
    await r.service.start(OWNER, 'req-1', 'F1', { spec: spec() });
    r.folder.current = undefined;
    await r.fire();
    expect(r.ran).toEqual([]);
  });

  test('an approval stored before the binding digest (the spec alone) still runs until the watch stops', async () => {
    const r = await rig();
    await r.start('F1', spec(), false);
    r.db.exec(`UPDATE watches SET approved_digest = '${specDigest(spec())}', approved_by = 'owner' WHERE task = 'F1'`);
    expect((await r.service.show('F1')).approval).toBe('approved');
    await r.fire();
    expect(r.ran).toEqual(['F1']);
  });

  test('the approval write lands only on the start that was read: a restart in between loses it', async () => {
    const r = await rig();
    await r.service.start(LIMITED, 'req-1', 'F1', { spec: spec() });
    const first = await r.store.get('F1');
    const { digest } = await r.service.show('F1');
    await r.service.stop({ kind: 'owner' }, 'F1');
    r.time.advance(MIN);
    await r.service.start(LIMITED, 'req-2', 'F1', { spec: spec() });
    expect(await r.store.approve('owner', 'req-3', 'F1', digest, first!.generation)).toBe('stale');
    expect((await r.store.get('F1'))?.approvedDigest).toBeNull();
  });
});

describe('the start has an identity that does not depend on the clock', () => {
  test('two starts at the very same instant (or a clock that went back) have different digests', async () => {
    const r = await rig();
    await r.service.start(LIMITED, 'req-1', 'F1', { spec: spec() });
    const first = (await r.service.show('F1')).digest;
    await r.service.stop({ kind: 'owner' }, 'F1');
    r.time.set(r.time.clock.nowMs() - 5 * MIN);
    const before = r.time.clock.nowMs();
    await r.service.start(LIMITED, 'req-2', 'F1', { spec: spec() });
    expect(r.time.clock.nowMs()).toBe(before);
    const second = (await r.service.show('F1')).digest;
    expect(second).not.toBe(first);
    // starts 2 and 3 are at the very same instant: only the stored start number tells them apart
    await r.service.stop({ kind: 'owner' }, 'F1');
    await r.service.start(LIMITED, 'req-3', 'F1', { spec: spec() });
    expect(r.time.clock.nowMs()).toBe(before);
    expect((await r.service.show('F1')).digest).not.toBe(second);
    expect((await r.store.get('F1'))?.generation).toBe(3);
  });

  test('a stop that names the start it was shown stops only that start; an out-of-date card stops nothing', async () => {
    const r = await rig();
    await r.service.start(LIMITED, 'req-1', 'F1', { spec: spec() });
    const stale = (await r.service.show('F1')).digest;
    await r.service.stop({ kind: 'owner' }, 'F1');
    await r.service.start(LIMITED, 'req-2', 'F1', { spec: spec() });
    const refused = await refusal(r.service.stop({ kind: 'owner' }, 'F1', stale));
    expect(refused.status).toBe(409);
    expect((await r.store.get('F1'))?.state).toBe('active');
    const current = (await r.service.show('F1')).digest;
    expect((await r.service.stop({ kind: 'owner' }, 'F1', current)).state).toBe('stopped');
  });
});

describe('a folder that cannot be read is its own state', () => {
  test('it is never approved at the start, and an approval of it is refused', async () => {
    const r = await rig();
    r.folder.current = undefined;
    await r.service.start(OWNER, 'req-1', 'F1', { spec: spec() });
    const shown = await r.service.show('F1');
    expect(shown.approval).toBe('pending');
    expect(shown.folder).toBeUndefined();
    const refused = await refusal(r.service.approve(OWNER, 'req-2', 'F1', { digest: shown.digest }));
    expect(refused.status).toBe(409);
    expect(refused.message).toContain('cannot be read');
  });

  test('a lead that is gone stops its approved watch even while its folder cannot be read', async () => {
    const r = await timerRig({ leadExists: false });
    await r.start('F1', spec(), true);
    r.folder.current = undefined;
    await r.fire();
    expect(r.ran).toEqual([]);
    expect((await r.store.get('F1'))?.state).toBe('stopped');
  });

  test('a lead that exists but whose folder cannot be read runs nothing, stays active, and keeps its approval', async () => {
    const r = await timerRig();
    await r.start('F1', spec(), true);
    r.folder.current = undefined;
    await r.fire();
    expect(r.ran).toEqual([]);
    const row = await r.store.get('F1');
    expect(row?.state).toBe('active');
    expect(row?.approvedDigest).not.toBeNull();
    r.folder.current = '/lead-folder';
    r.time.advance(MIN);
    await r.fire();
    expect(r.ran).toEqual(['F1']);
  });
});

describe('what is SHOWN of an approved watch whose folder cannot be read (through the service, no made-up row)', () => {
  test('he approves it, the folder becomes unreadable: the shown row is still approved, the facts for the items too, nothing runs', async () => {
    const r = await rig();
    await r.service.start(LIMITED, 'req-1', 'F1', { spec: spec() });
    const { digest } = await r.service.show('F1');
    expect((await r.service.approve(OWNER, 'req-2', 'F1', { digest })).approval).toBe('approved');
    r.folder.current = undefined;
    const shown = await r.service.show('F1');
    expect(shown.folder).toBeUndefined();
    expect(shown.approval).toBe('approved');
    expect((await r.service.facts('F1'))?.approval).toBe('approved');
    // a new start clears the stored approval: it is shown waiting again
    await r.service.stop({ kind: 'owner' }, 'F1');
    r.folder.current = '/lead-folder';
    await r.service.start(LIMITED, 'req-3', 'F1', { spec: spec() });
    r.folder.current = undefined;
    expect((await r.service.show('F1')).approval).toBe('pending');
  });
});
