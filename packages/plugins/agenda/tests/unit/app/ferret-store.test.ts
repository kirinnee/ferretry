import { describe, expect, it } from 'bun:test';
import { AgendaFerretStore } from '../../../app/lib/ferret-store.ts';
import { ferretViews } from '../../../app/lib/ferret-view.ts';
import { daemonConnection, daemonId } from '../../../app/lib/machine.ts';
import { askWorld } from '../../support/app/ask-world.ts';

const D = daemonId('daemon-a');
const immediate = {
  now: () => Date.now(),
  schedule: (run: () => void) => {
    setImmediate(run);
    return () => undefined;
  },
};
const settle = async (): Promise<void> => {
  for (let i = 0; i < 8; i += 1) await new Promise(resolve => setImmediate(resolve));
};

describe('the ferret views', () => {
  it('reads each row of the list as a view, with where it stands and why it ended', () => {
    const views = ferretViews([
      {
        id: 'f1',
        title: 'Work',
        name: 'ms-98',
        label: 'L',
        parent: 'p',
        projectId: 'proj',
        mode: 'auto',
        folder: '/w',
        createdAt: '2026-12-09T10:00:00.000Z',
        state: 'stopped',
        stateAt: '2026-12-09T11:00:00.000Z',
        cause: { kind: 'agent_crashed', exitCode: 1 },
      },
      { id: 'f2', state: 'bogus', cause: { kind: 'agent_crashed', exitCode: 1 }, mode: 'wild' },
      { id: 'f3', state: 'working', cause: 'junk' },
      { nope: 1 },
      null,
    ]);
    expect(views.map(view => view.config.id)).toEqual(['f1', 'f2', 'f3']);
    expect(views[0]).toEqual({
      config: {
        id: 'f1',
        name: 'Work',
        teammate: 'ms-98',
        label: 'L',
        parent: 'p',
        projectId: 'proj',
        mode: 'auto',
        cwd: '/w',
        createdAt: '2026-12-09T10:00:00.000Z',
      },
      state: {
        id: 'f1',
        status: 'stopped',
        lastActivityAt: '2026-12-09T11:00:00.000Z',
        cause: { kind: 'agent_crashed', exitCode: 1 },
      },
    });
    expect(views[1]?.state).toEqual({ id: 'f2', status: 'idle' });
    expect(views[2]?.state).toEqual({ id: 'f3', status: 'working' });
    expect(ferretViews({ ferrets: [{ id: 'f9' }] })).toHaveLength(1);
    expect(ferretViews('x')).toEqual([]);
  });
});

describe('the store the notification watch reads', () => {
  it('reads the list when watched, says null before, and tells listeners', async () => {
    const world = askWorld();
    const client = {
      ...world.client(),
      conditional: async () => ({ status: 200, etag: '"x"', body: [{ id: 'f1', state: 'working' }] }),
    } as never;
    const store = new AgendaFerretStore(client, daemonConnection({ daemonId: D }), immediate);
    expect(store.getSnapshot().daemons.get(D)?.sessions).toBeNull();
    let heard = 0;
    const stop = store.subscribe(() => (heard += 1));
    await settle();
    expect(
      store
        .getSnapshot()
        .daemons.get(D)
        ?.sessions?.map(view => view.config.id),
    ).toEqual(['f1']);
    expect(heard).toBeGreaterThan(0);
    stop();
    store.ferretChanged();
    await store.refresh();
    store.stop();
    // A stopped store answers no change and no watcher: a refused read is not an unhandled one.
    store.ferretChanged();
    store.subscribe(() => undefined)();
    await settle();
  });

  it('reads nothing after it is stopped, whoever asks', async () => {
    const store = new AgendaFerretStore(askWorld().client() as never, daemonConnection({ daemonId: D }), immediate);
    store.stop();
    await expect(store.refresh()).rejects.toThrow();
    store.subscribe(() => undefined)();
    await settle();
  });

  it('keeps the last good list and says a read failed, never "no ferrets"', async () => {
    let fail = false;
    let later = Date.now();
    const client = {
      ...askWorld().client(),
      conditional: async () => {
        if (fail) throw new Error('down');
        return { status: 200, etag: '"x"', body: [{ id: 'f1' }] };
      },
    } as never;
    const store = new AgendaFerretStore(client, daemonConnection({ daemonId: D }), { ...immediate, now: () => later });
    await store.refresh();
    fail = true;
    // The store reads the failure only after its throttle; the clock it is given moves past it, no time is spent.
    later += 1_100;
    await store.refresh();
    expect(store.getSnapshot().daemons.get(D)).toMatchObject({ listFailed: true });
    expect(store.getSnapshot().daemons.get(D)?.sessions).toHaveLength(1);
    store.stop();
  });

  it('says a first read that failed is an empty list that failed', async () => {
    const client = {
      ...askWorld().client(),
      conditional: async () => {
        throw new Error('down');
      },
    } as never;
    const store = new AgendaFerretStore(client, daemonConnection({ daemonId: D }), immediate);
    await store.refresh();
    expect(store.getSnapshot().daemons.get(D)).toEqual({ sessions: [], listFailed: true });
    store.stop();
  });
});
