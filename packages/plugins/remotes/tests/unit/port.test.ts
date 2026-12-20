import { describe, expect, test } from 'bun:test';
import { LINK_CLOSES } from '../../contract/index.ts';
import { remotesApi } from '../../daemon/lib/port.ts';
import { type LinkClose, type LiveWorker, WorkerRegistry } from '../../daemon/lib/registry.ts';

function worker(id: string, ended: LinkClose[] = []): LiveWorker {
  return {
    id,
    name: `box ${id}`,
    capabilities: ['android'],
    linkedAt: '2026-12-19T09:00:00.000Z',
    bytes: { marker: id } as unknown as LiveWorker['bytes'],
    end: close => ended.push(close),
  };
}

describe('the port other plugins see of the registry', () => {
  test('lists the live workers as read-only views: who, what it offers, its bytes, and nothing of the registry’s own ends', () => {
    const registry = new WorkerRegistry();
    const a = worker('a');
    registry.admit(a, () => undefined);
    const [view] = remotesApi(registry).linked();
    expect(view).toBeDefined();
    expect(Object.keys(view ?? {}).sort()).toEqual([
      'bytes',
      'capabilities',
      'endBadChannel',
      'id',
      'linkedAt',
      'name',
    ]);
    expect(view?.bytes).toBe(a.bytes);
    // The capabilities are a copy: a reader cannot widen what the worker offered.
    expect(view?.capabilities).toEqual(['android']);
    expect(view?.capabilities).not.toBe(a.capabilities);
  });

  test('says which capabilities a worker offered, and nothing for one that is not linked', () => {
    const registry = new WorkerRegistry();
    registry.admit(worker('a'), () => undefined);
    const api = remotesApi(registry);
    expect(api.offers('a')).toEqual(['android']);
    expect(api.offers('nobody')).toBeUndefined();
  });

  test('a listener hears each worker that links, as the same view, until it stops listening', () => {
    const registry = new WorkerRegistry();
    const api = remotesApi(registry);
    const heard: string[] = [];
    const stop = api.onLinked(view => heard.push(view.id));
    registry.admit(worker('a'), () => undefined);
    stop();
    registry.admit(worker('b'), () => undefined);
    expect(heard).toEqual(['a']);
  });

  test('a bad channel ends that worker’s link with the bad-channel close, but an older view cannot end the link that replaced it', () => {
    const registry = new WorkerRegistry();
    const endedOlder: LinkClose[] = [];
    const endedNewer: LinkClose[] = [];
    registry.admit(worker('a', endedOlder), () => undefined);
    const [older] = remotesApi(registry).linked();
    registry.admit(worker('a', endedNewer), () => undefined);
    older?.endBadChannel();
    expect(endedNewer).toEqual([]);
    const [newer] = remotesApi(registry).linked();
    newer?.endBadChannel();
    expect(endedNewer).toEqual([LINK_CLOSES.badChannel]);
    expect(registry.list()).toEqual([]);
  });
});
