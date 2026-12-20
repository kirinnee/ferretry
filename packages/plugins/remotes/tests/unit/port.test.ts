import { describe, expect, test } from 'bun:test';
import { LINK_CLOSES } from '../../contract/index.ts';
import { remotesApi } from '../../daemon/lib/port.ts';
import { type LinkClose, type LiveWorker, WorkerRegistry } from '../../daemon/lib/registry.ts';

function worker(id: string, ended: LinkClose[] = []): LiveWorker {
  const lane = { marker: id } as unknown as ReturnType<LiveWorker['lane']>;
  return {
    id,
    name: `box ${id}`,
    capabilities: ['android'],
    linkedAt: '2026-12-19T09:00:00.000Z',
    bytes: { marker: id } as unknown as LiveWorker['bytes'],
    lane: () => lane,
    end: close => ended.push(close),
  };
}

const channels = {
  state: (machine: string) => (machine === 'up' ? ('online' as const) : ('unknown' as const)),
  open: async (machine: string) => ({ ok: false as const, sentence: `asked for ${machine}` }),
};

describe('the port other plugins see of the registry', () => {
  test('lists the live workers as read-only views: who, what it offers, its bytes, and nothing of the registry’s own ends', () => {
    const registry = new WorkerRegistry();
    const a = worker('a');
    registry.admit(a, () => undefined);
    const [view] = remotesApi(registry, channels).linked();
    expect(view).toBeDefined();
    expect(Object.keys(view ?? {}).sort()).toEqual([
      'capabilities',
      'endBadChannel',
      'id',
      'lane',
      'linkToken',
      'linkedAt',
      'name',
    ]);
    expect(view?.lane('phones')).toBe(a.lane('phones'));
    // The capabilities are a copy: a reader cannot widen what the worker offered.
    expect(view?.capabilities).toEqual(['android']);
    expect(view?.capabilities).not.toBe(a.capabilities);
  });

  test('hands the process half (state, open) to the machines the channels know', async () => {
    const api = remotesApi(new WorkerRegistry(), channels);
    expect(api.state('up')).toBe('online');
    expect(await api.open('box', 'browser', '{}')).toEqual({ ok: false, sentence: 'asked for box' });
  });

  test('says which capabilities a worker offered, and nothing for one that is not linked', () => {
    const registry = new WorkerRegistry();
    registry.admit(worker('a'), () => undefined);
    const api = remotesApi(registry, channels);
    expect(api.offers('a')).toEqual(['android']);
    expect(api.offers('nobody')).toBeUndefined();
  });

  test('a listener hears each worker that links, as the same view, until it stops listening', () => {
    const registry = new WorkerRegistry();
    const api = remotesApi(registry, channels);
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
    const [older] = remotesApi(registry, channels).linked();
    registry.admit(worker('a', endedNewer), () => undefined);
    older?.endBadChannel();
    expect(endedNewer).toEqual([]);
    const [newer] = remotesApi(registry, channels).linked();
    newer?.endBadChannel();
    expect(endedNewer).toEqual([LINK_CLOSES.badChannel]);
    expect(registry.list()).toEqual([]);
  });
});
