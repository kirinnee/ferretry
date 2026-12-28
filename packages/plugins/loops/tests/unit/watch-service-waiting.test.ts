import { describe, expect, test } from 'bun:test';
import type { Asker } from '../../daemon/lib/watch/approval.ts';
import { WatchService } from '../../daemon/lib/watch/service.ts';
import { spec, timerRig } from '../support/watch-rig.ts';

const OWNER: Asker = {
  caller: { kind: 'owner' },
  governance: { governed: true, decide: () => ({ allowed: true, refusal: 'granted' }) } as never,
};
/** A person who may start a watch but whose grants are not read: it is stored waiting. */
const LIMITED: Asker = { caller: { kind: 'owner' }, governance: undefined };

async function rig() {
  const r = await timerRig();
  const service = new WatchService({
    store: r.store,
    clock: r.time.clock,
    github: undefined,
    resolveFerret: async () => ({ kind: 'ferret', id: 'fy-lead' as never }),
    folderOf: r.folderOf,
    leadMode: async () => 'ask' as const,
    taskIsOwnedBy: async () => true,
    abort: () => undefined,
    started: () => undefined,
  });
  return { ...r, service };
}

describe('the watches the owner would still be asked about', () => {
  test('a watch waiting for his yes is listed; one he approved is not', async () => {
    const r = await rig();
    await r.service.start(LIMITED, 'req-1', 'F1', { spec: spec() });
    await r.service.start(OWNER, 'req-2', 'F2', { spec: spec() });
    const waiting = await r.service.waiting();
    expect(waiting.map(each => each.task)).toEqual(['F1']);
    expect(waiting[0]).toMatchObject({ approval: 'pending', lead: 'fy-lead', folder: '/lead-folder' });
    const { digest } = await r.service.show('F1');
    await r.service.approve(OWNER, 'req-3', 'F1', { digest });
    expect(await r.service.waiting()).toEqual([]);
  });

  test('a lead whose folder cannot be read now asks nobody: its watch is left out until the folder can be read', async () => {
    const r = await rig();
    await r.service.start(LIMITED, 'req-1', 'F1', { spec: spec() });
    r.folder.current = undefined;
    expect(await r.service.waiting()).toEqual([]);
    r.folder.current = '/lead-folder';
    expect((await r.service.waiting()).map(each => each.task)).toEqual(['F1']);
  });

  test('a stopped watch is never asked about', async () => {
    const r = await rig();
    await r.service.start(LIMITED, 'req-1', 'F1', { spec: spec() });
    await r.service.stop({ kind: 'owner' }, 'F1');
    expect(await r.service.waiting()).toEqual([]);
  });
});
