import { describe, expect, it } from 'bun:test';
import type { ListClient } from '../../../app/features/list/api.ts';
import { overviewStoreOf } from '../../../app/features/list/overview-store.ts';
import { overview } from '../../fixtures/pulls-list-views.ts';

const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 8; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
};

/** A daemon that answers every read and remembers which were passive, and whether it is made to fail. */
const daemon = () => {
  const reads: Array<'active' | 'passive'> = [];
  let failing = false;
  const client: ListClient = {
    call: (async (route: string, init?: { query?: Record<string, string> }) => {
      if (route === 'GET /v1/projects') return [];
      reads.push(init?.query?.passive === '1' ? 'passive' : 'active');
      if (failing) throw new Error('daemon unreachable');
      return overview();
    }) as ListClient['call'],
  };
  return {
    client,
    reads,
    fail: (value: boolean) => {
      failing = value;
    },
  };
};

describe('the kept overview reading', () => {
  it('is one store per client, read once for any number of holders, and stops when the last lets go', async () => {
    const { client, reads } = daemon();
    const store = overviewStoreOf(client);
    expect(overviewStoreOf(client)).toBe(store);
    expect(store.snapshot().status).toBe('loading');
    const first = store.retain('passive');
    const second = store.retain('passive');
    await settle();
    expect(reads).toEqual(['passive']);
    expect(store.snapshot().status).toBe('ready');
    first();
    first();
    store.refresh();
    await settle();
    expect(reads).toEqual(['passive', 'passive']);
    second();
    store.refresh();
    await settle();
    expect(reads.length).toBe(2);
  });

  it('keeps the last good reading for the next holder, who draws it before its own read lands', async () => {
    const { client } = daemon();
    const store = overviewStoreOf(client);
    const hold = store.retain('passive');
    await settle();
    hold();
    const kept = store.snapshot();
    expect(kept.status).toBe('ready');
    const again = store.retain('passive');
    expect(store.snapshot()).toBe(kept);
    again();
  });

  it('reads actively (telling the watch a screen is open) only while an active holder is there, at once on arrival', async () => {
    const { client, reads } = daemon();
    const store = overviewStoreOf(client);
    const strip = store.retain('passive');
    await settle();
    const screen = store.retain('active');
    await settle();
    expect(reads).toEqual(['passive', 'active']);
    screen();
    store.refresh();
    await settle();
    expect(reads).toEqual(['passive', 'active', 'passive']);
    strip();
  });

  it('keeps the rows and says so when a refresh fails after a good read, and says failed when the first one does', async () => {
    const broken = daemon();
    broken.fail(true);
    const first = overviewStoreOf(broken.client);
    const hold = first.retain('passive');
    await settle();
    expect(first.snapshot()).toEqual({ status: 'failed', message: 'daemon unreachable' });
    hold();

    const { client, fail } = daemon();
    const store = overviewStoreOf(client);
    const release = store.retain('passive');
    await settle();
    fail(true);
    store.refresh();
    await settle();
    const reading = store.snapshot();
    expect(reading.status === 'ready' && reading.stale).toBe('daemon unreachable');
    release();
  });
});
