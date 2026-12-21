import { InstantSchema } from '@ferretry/std';
import { expect, it } from 'bun:test';
import { guestMode } from '../../../daemon/adapters/guest-mode.ts';
import { LiveGuestSessions } from '../../../daemon/lib/registry-public/sessions.ts';
import type { HolderId, SessionId } from '@ferretry/kernel/contract';

it('admits only a public registry, records bounded opening events, and watches revocation', async () => {
  let isPublic = false;
  let now = 0;
  const events: unknown[] = [];
  const timers: (() => void)[] = [];
  const live = new LiveGuestSessions();
  const guest = guestMode({
    registries: {
      publicRegistry: async id => id === 'one' && isPublic,
      publicRegistryNow: id => id === 'one' && isPublic,
      publicGeneration: () => (isPublic ? 1 : 0),
    },
    live,
    now: () => now,
    after: run => {
      timers.push(run);
    },
    audit: {
      record: async e => {
        events.push(e);
      },
    },
  });
  const proof = { mode: 'guest', body: { registryId: 'one', appSession: 'page' } } as const;
  expect(await guest.mode.admit?.(proof)).toBeUndefined();
  expect(await guest.mode.admit?.({ mode: 'guest', body: { registryId: 'unknown' } })).toBeUndefined();
  isPublic = true;
  expect((await guest.mode.admit?.(proof))?.holder as string).toBe('guest:one');
  const holder = 'guest:one' as HolderId;
  expect(guest.credentials.standing(holder, InstantSchema.parse('2026-12-21T00:00:00.000Z'))).toEqual({
    kind: 'member',
    holder,
    registries: ['one'],
  });
  let closed = 0;
  const watch = {
    session: 's' as SessionId,
    appSession: 'page',
    lapsed: () => undefined,
    regranted: () => undefined,
    revoked: () => {
      closed++;
    },
  };
  const release = guest.mode.watch?.(holder, watch);
  expect(live.size).toBe(1);
  await guest.mode.admit?.(proof);
  expect(events).toHaveLength(1);
  now = 60000;
  timers[0]?.();
  await Promise.resolve();
  expect(events).toHaveLength(2);
  isPublic = false;
  live.closeRegistry('one');
  expect(closed).toBe(1);
  expect(live.size).toBe(0);
  release?.();
  expect(guest.credentials.standing(holder, InstantSchema.parse('2026-12-21T00:00:00.000Z'))).toBe('unknown');
});

it('counts each session separately and releases its rate-limit state', () => {
  const live = new LiveGuestSessions();
  const release = live.track('one', 's', () => undefined);
  for (let n = 0; n < 30; n++) expect(live.allow('s', 0)).toBe(true);
  expect(live.allow('s', 0)).toBe(false);
  expect(live.allow('s', 60000)).toBe(true);
  expect(live.allow('other', 60000)).toBe(false);
  release();
  release();
  expect(live.size).toBe(0);
  expect(live.allow('s', 60000)).toBe(false);
});

it('keeps the credential generation stable between registry writes', () => {
  let generation = 1;
  const guest = guestMode({
    registries: {
      publicRegistry: async () => false,
      publicRegistryNow: () => false,
      publicGeneration: () => generation,
    },
    live: new LiveGuestSessions(),
    now: () => 0,
    after: () => undefined,
    audit: { record: async () => undefined },
  });
  expect(guest.credentials.generation()).toBe(1);
  expect(guest.credentials.generation()).toBe(1);
  generation++;
  expect(guest.credentials.generation()).toBe(2);
});

it('refuses malformed proofs and unknown standing or watches, without writing an opening', async () => {
  const guest = guestMode({
    registries: { publicRegistry: async () => false, publicRegistryNow: () => false, publicGeneration: () => 0 },
    live: new LiveGuestSessions(),
    now: () => 0,
    after: () => undefined,
    audit: {
      record: async () => {
        throw new Error('no opening should be written');
      },
    },
  });
  for (const proof of [
    { mode: 'guest', body: null },
    { mode: 'guest', body: 1 },
    { mode: 'guest', body: {} },
    { mode: 'member', body: {} },
  ])
    expect(await guest.mode.admit?.(proof as never)).toBeUndefined();
  expect(guest.credentials.standing('mk_other' as HolderId, InstantSchema.parse('2026-12-21T00:00:00.000Z'))).toBe(
    'unknown',
  );
  expect(guest.mode.watch?.('guest:gone' as HolderId, {} as never)).toBeUndefined();
  expect(guest.mode.watch?.('mk_other' as HolderId, {} as never)).toBeUndefined();
});
