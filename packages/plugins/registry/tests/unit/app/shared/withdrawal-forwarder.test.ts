import { beforeAll, describe, expect, it } from 'bun:test';
import {
  FORWARD_EVERY_MS,
  FORWARD_FIRST_MS,
  FORWARD_MIN_GAP_MS,
  type ForwarderEnvironment,
  localQueueStore,
  whenVisible,
  WithdrawalForwarder,
} from '../../../../app/lib/withdrawals.ts';
import { WithdrawalDelivery } from '../../../../app/features/shared/withdrawal-delivery.ts';
import type { RegistryClient } from '../../../../app/lib/registry-client.ts';
import type { SharedController, SharedRegistryView } from '../../../../app/features/shared/shared-controller.ts';
import type { MemberSubscription } from '../../../../app/lib/member-keys.ts';
import { newIdentity, publish } from '../../../support/registry-fixtures.ts';
import { fakeClient } from '../support/registry-client.ts';

let listed: Awaited<ReturnType<typeof publish>>['signedManifest'];
beforeAll(async () => {
  listed = (await publish(await newIdentity(), [], { withdrawn: [`itm_${'x'.repeat(22)}`], revision: 2 }))
    .signedManifest;
});

const subscription = (status: 'active' | 'refused' = 'active') =>
  ({ status, daemonId: 'fy_daemon_a' }) as unknown as MemberSubscription;
const view = (change: Partial<SharedRegistryView> = {}): SharedRegistryView => ({
  registryId: listed.manifest.registryId,
  name: 'Studio',
  revision: 2,
  signed: listed,
  ...change,
});

function rig(options: { subscriptions?: MemberSubscription[]; views?: SharedRegistryView[]; down?: boolean } = {}) {
  const stored: { text?: string } = {};
  const storage = {
    getItem: () => stored.text ?? null,
    setItem: (_key: string, value: string) => {
      stored.text = value;
    },
  };
  const timers: { every: [() => void, number][]; after: [() => void, number][]; visible: (() => void)[] } = {
    every: [],
    after: [],
    visible: [],
  };
  let now = 1_000_000;
  const env: ForwarderEnvironment = {
    repeat: (work, ms) => void timers.every.push([work, ms]),
    after: (work, ms) => void timers.after.push([work, ms]),
    onVisible: work => void timers.visible.push(work),
    now: () => now,
  };
  const state = { down: options.down ?? false };
  const members = {
    list: async () => options.subscriptions ?? [subscription()],
    browse: async () => ({ kind: 'ok', value: { registries: options.views ?? [view()] } }),
  } as unknown as Pick<SharedController, 'list' | 'browse'>;
  const delivery = new WithdrawalDelivery(localQueueStore(storage), () => now);
  const forwarder = new WithdrawalForwarder(members, delivery, env);
  const fake = fakeClient({
    'POST /v1/registry-pulls/withdrawn': () => {
      if (state.down) throw new Error('offline');
      return { withdrawn: [], parked: 1, incomplete: 0 };
    },
  });
  return {
    forwarder,
    fake,
    timers,
    state,
    stored,
    advance: (ms: number) => (now += ms),
    client: fake.client as RegistryClient,
  };
}

const later = () => new Promise<void>(resolve => setTimeout(resolve, 20));
const posts = (fake: { calls: { method: string }[] }) => fake.calls.filter(call => call.method === 'POST').length;

describe('the app hands a withdrawn list to a machine with no card open', () => {
  it('reads every joined registry and delivers its live, signed list as soon as a machine is attached', async () => {
    const { forwarder, fake, timers, client } = rig();
    forwarder.attach('alpha', client);
    expect(timers.after[0]?.[1]).toBe(FORWARD_FIRST_MS);
    expect(timers.every[0]?.[1]).toBe(FORWARD_EVERY_MS);
    await forwarder.pass();
    expect(posts(fake)).toBe(1);
    expect(fake.calls.find(call => call.method === 'POST')?.body).toMatchObject({ signedManifest: listed });
  });

  it('does it again on every normal refresh, and when the tab comes back after a while', async () => {
    const { forwarder, fake, timers, advance, client } = rig();
    forwarder.attach('alpha', client);
    await forwarder.pass();
    expect(posts(fake)).toBe(1);
    timers.every[0]![0]();
    await later();
    expect(posts(fake)).toBe(2);
    // The tab comes back at once: nothing new to read yet.
    timers.visible[0]!();
    await later();
    expect(posts(fake)).toBe(2);
    advance(FORWARD_MIN_GAP_MS + 1);
    timers.visible[0]!();
    await later();
    expect(posts(fake)).toBe(3);
  });

  it('never delivers a saved copy, an unverified list, or a publisher that refused this browser', async () => {
    const { forwarder, fake, client } = rig({
      subscriptions: [subscription('refused'), subscription()],
      views: [view({ offline: true }), (({ signed: _signed, ...rest }) => rest)(view())],
    });
    forwarder.attach('alpha', client);
    await forwarder.pass();
    expect(posts(fake)).toBe(0);
  });

  it('keeps a list a machine could not take, and delivers it on the next pass even when nothing can be read', async () => {
    const { forwarder, fake, state, stored, client } = rig({ down: true });
    forwarder.attach('alpha', client);
    await forwarder.pass();
    expect(JSON.parse(stored.text ?? '[]')).toHaveLength(1);
    state.down = false;
    // The publisher is unreachable now: the kept list is what gets delivered.
    (forwarder as unknown as { members: unknown }).members = {
      list: async () => [],
      browse: async () => ({ kind: 'failed' }),
    };
    await forwarder.pass();
    expect(fake.calls.filter(call => call.method === 'POST').length).toBeGreaterThanOrEqual(2);
    expect(JSON.parse(stored.text ?? '[]')).toEqual([]);
  });

  it('goes on past a publisher that cannot be read, and past a members list that throws', async () => {
    const thrown = rig();
    (thrown.forwarder as unknown as { members: unknown }).members = {
      list: async () => {
        throw new Error('no database');
      },
      browse: async () => ({ kind: 'ok', value: { registries: [] } }),
    };
    thrown.forwarder.attach('alpha', thrown.client);
    await thrown.forwarder.pass();
    expect(posts(thrown.fake)).toBe(0);
    const browsing = rig();
    (browsing.forwarder as unknown as { members: unknown }).members = {
      list: async () => [subscription(), subscription()],
      browse: async () => {
        throw new Error('unreachable');
      },
    };
    browsing.forwarder.attach('alpha', browsing.client);
    await browsing.forwarder.pass();
    expect(posts(browsing.fake)).toBe(0);
  });

  it('starts its timers once, however many machines attach', () => {
    const { forwarder, timers, client } = rig();
    forwarder.attach('alpha', client);
    forwarder.attach('beta', client);
    expect(timers.every).toHaveLength(1);
    expect(timers.after).toHaveLength(1);
    expect(timers.visible).toHaveLength(1);
  });
});

describe('the tab coming back', () => {
  it('runs the work only when the tab is visible', () => {
    const listeners: (() => void)[] = [];
    const doc = {
      visibilityState: 'hidden' as DocumentVisibilityState,
      addEventListener: (_type: string, listener: () => void) => void listeners.push(listener),
    };
    let ran = 0;
    whenVisible(() => (ran += 1), doc as never);
    listeners[0]!();
    expect(ran).toBe(0);
    doc.visibilityState = 'visible';
    listeners[0]!();
    expect(ran).toBe(1);
  });

  it('a pass whose queue cannot be read ends quietly', async () => {
    const delivery = new WithdrawalDelivery({
      load: () => {
        throw new Error('storage is gone');
      },
      save: () => undefined,
    });
    const { client } = rig();
    const forwarder = new WithdrawalForwarder(
      { list: async () => [], browse: async () => ({ kind: 'refused' }) } as never,
      delivery,
      { repeat: () => undefined, after: () => undefined, onVisible: () => undefined, now: () => 0 },
    );
    forwarder.attach('alpha', client);
    await expect(forwarder.pass()).resolves.toBeUndefined();
  });
});

describe('the queue in local storage', () => {
  it('holds nothing where there is no storage, and survives a storage that throws', () => {
    expect(localQueueStore(undefined).load()).toEqual([]);
    expect(() => localQueueStore(undefined).save([])).not.toThrow();
    const broken = localQueueStore({
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('full');
      },
    });
    expect(broken.load()).toEqual([]);
    expect(() => broken.save([])).not.toThrow();
  });
});

describe('the one delivery and forwarder of this document', () => {
  it('are made once, start no timer without a browser database, and take a machine', async () => {
    const { attachWithdrawals, sharedDelivery, sharedForwarder } = await import('../../../../app/lib/withdrawals.ts');
    expect(sharedDelivery()).toBe(sharedDelivery());
    expect(sharedForwarder()).toBe(sharedForwarder());
    let detach: (() => void) | undefined;
    expect(() => {
      detach = attachWithdrawals('alpha', { call: async () => ({}) } as never);
    }).not.toThrow();
    try {
      expect(sharedForwarder().attached()).toEqual(['alpha']);
      // No database in this document: the timers are never set, and a pass reads nobody.
      await sharedForwarder().pass();
    } finally {
      // The forwarder is the process's one: a machine left attached here would be read by every later file.
      detach?.();
    }
    expect(sharedForwarder().attached()).toEqual([]);
  });
});
