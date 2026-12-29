import { describe, expect, test } from 'bun:test';
import type { FerretId, FerretRecord } from '../../../../contract/index.ts';
import { T0 } from '../../../../contract/testing/index.ts';
import { archivedAccess, revivingService } from '../../../../daemon/lib/registry/archived-access.ts';
import { FerretRegistry } from '../../../../daemon/lib/registry/registry.ts';

const id = (value: string): FerretId => value as FerretId;
const record = (name: string, state: FerretRecord['state'] = 'working'): FerretRecord => ({
  format: 1,
  id: id(name),
  name,
  role: 'lead',
  mode: 'auto',
  harness: 'claude-code',
  runner: 'tmux',
  folder: `/w/${name}`,
  state,
  createdAt: T0,
  stateAt: T0,
});

function world(archived: readonly { id: string; name: string }[] = []) {
  const registry = new FerretRegistry([record('live-1'), record('gone-1', 'stopped')]);
  registry.evict(id('gone-1'));
  const calls: string[] = [];
  const access = archivedAccess({
    registry,
    archive: {
      addressed: reference =>
        archived.filter(entry => entry.id === reference || entry.name.toLowerCase() === reference.toLowerCase()),
    },
    retain: async ferret => void calls.push(`retain ${ferret}`),
    revive: async ferret => (calls.push(`revive ${ferret}`), registry.put(record(ferret, 'stopped')), true),
  });
  return { access, registry, calls };
}

describe('how an archived ferret is reached', () => {
  test('a live ferret is resolved by the held ones, and the archive is not asked', () => {
    const w = world([{ id: 'gone-1', name: 'live-1' }]);
    expect(w.access.resolve('live-1')).toEqual({ kind: 'session', id: 'live-1' });
  });

  test('an archived ferret is addressed by id, by name (any case, with or without the composer’s colon)', () => {
    const w = world([{ id: 'gone-1', name: 'Mika' }]);
    expect(w.access.resolve('gone-1')).toEqual({ kind: 'session', id: 'gone-1' });
    expect(w.access.resolve('mika')).toEqual({ kind: 'session', id: 'gone-1' });
    expect(w.access.resolve(':MIKA')).toEqual({ kind: 'session', id: 'gone-1' });
    expect(w.access.resolve('nobody')).toEqual({ kind: 'unknown' });
  });

  test('two archived ferrets that hold one name are refused, not guessed between', () => {
    const w = world([
      { id: 'gone-1', name: 'mika' },
      { id: 'gone-2', name: 'mika' },
    ]);
    expect(w.access.resolve('mika').kind).toBe('ambiguous');
  });

  test('a READ does not bring it back; a WRITE does, retention first, then the record', async () => {
    const w = world();
    await w.access.reviveForWrite(id('gone-1'), 'GET');
    await w.access.reviveForWrite(id('gone-1'), 'HEAD');
    expect(w.calls).toEqual([]);
    await w.access.reviveForWrite(id('gone-1'), 'POST');
    expect(w.calls).toEqual(['retain gone-1', 'revive gone-1']);
    expect(w.registry.get(id('gone-1'))).toBeDefined();
  });

  test('what an open page asks again and again brings nothing back; taking the turns to write does; a deleted one refuses both', async () => {
    const w = world();
    const service = revivingService(
      { prompt: async (ferret: FerretId) => `prompt ${ferret}`, turns: async (ferret: FerretId) => `turns ${ferret}` },
      w.access.reviveForWrite,
    );
    expect(await service.prompt(id('gone-1'))).toBe('prompt gone-1');
    expect(w.calls).toEqual([]);
    expect(await service.turns(id('gone-1'))).toBe('turns gone-1');
    expect(w.calls).toEqual(['retain gone-1', 'revive gone-1']);
    w.registry.lineage.setPurge(id('gone-1'), 'done');
    for (const ask of [service.prompt, service.turns])
      await expect(ask(id('gone-1'))).rejects.toMatchObject({ code: 'ferret_purged' });
  });

  test('a ferret that is held, or was never archived, is left alone by a write', async () => {
    const w = world();
    await w.access.reviveForWrite(id('live-1'), 'POST');
    await w.access.reviveForWrite(id('ghost'), 'POST');
    expect(w.calls).toEqual([]);
  });
});

describe('a purged ferret is gone for every door (CORE-20)', () => {
  test('reads and writes alike answer 410 ferret_purged, and nothing is revived', async () => {
    const w = world();
    w.registry.lineage.set({
      id: id('gone-1'),
      state: 'stopped',
      mode: 'auto',
      createdAtMs: 0,
      endedAtMs: 1,
      archived: true,
    });
    w.registry.lineage.setPurge(id('gone-1'), 'done');
    for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'DELETE']) {
      await expect(w.access.reviveForWrite(id('gone-1'), method)).rejects.toMatchObject({
        status: 410,
        code: 'ferret_purged',
      });
    }
    expect(w.calls).toEqual([]);
  });

  test('an address nobody is known by: the id of a deleted ferret says that it was deleted, any other that there is none', () => {
    const w = world();
    w.registry.lineage.setPurge(id('gone-1'), 'done');
    expect(w.access.resolve('gone-1')).toEqual({ kind: 'unknown' });
    const answer = (reference: string): unknown => {
      try {
        return w.access.refuseUnknown(reference);
      } catch (error) {
        return error;
      }
    };
    for (const reference of ['gone-1', ':gone-1'])
      expect(answer(reference)).toMatchObject({ status: 410, code: 'ferret_purged' });
    expect(answer('ghost')).toMatchObject({ status: 404, code: 'not-found', message: 'no ferret ghost' });
  });

  test('a purge that begins while the ferret is being brought back wins: the write answers 410, never half-alive', async () => {
    const registry = new FerretRegistry();
    registry.lineage.set({
      id: id('gone-1'),
      state: 'stopped',
      mode: 'auto',
      createdAtMs: 0,
      endedAtMs: 1,
      archived: true,
    });
    const access = archivedAccess({
      registry,
      archive: { addressed: () => [] },
      retain: async () => undefined,
      revive: async ferret => {
        registry.lineage.setPurge(ferret, 'started');
        return true;
      },
    });
    await expect(access.reviveForWrite(id('gone-1'), 'POST')).rejects.toMatchObject({
      status: 410,
      code: 'ferret_purged',
    });
  });
});
