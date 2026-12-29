import { describe, expect, test } from 'bun:test';
import { SSH_GRANT_CAP_MS, type SshGrantAsksPort, SshGrants } from '../../../daemon/lib/ssh-keys/grants.ts';

/** Asks as the grants see it: cards with a revision, closed by the owner's answer or by a stop. */
function fakeAsks(options: { refuse?: boolean } = {}) {
  const open = new Map<string, number>();
  const closed: string[] = [];
  const answered: string[] = [];
  const raised: string[] = [];
  let next = 0;
  const asks: SshGrantAsksPort = {
    raise: async (_ferret, card) => {
      if (options.refuse === true) return { ok: false, message: 'asks is off' };
      raised.push(`${card.ferretDoes}|${card.why}|${card.context}`);
      const id = `ask-${String(next++)}`;
      open.set(id, 1);
      return { ok: true, id };
    },
    close: async (id, reason) => {
      closed.push(`${id}:${reason}`);
      open.delete(id);
    },
    closeIfRevision: async (id, revision, reason) => {
      if (open.get(id) !== revision) return false;
      answered.push(reason);
      open.delete(id);
      return true;
    },
    read: async id => (open.has(id) ? { revision: open.get(id) as number, raisedAt: `t${id}` } : undefined),
  };
  return { asks, open, closed, answered, raised };
}

const need = { ferret: 'ferret-a', account: 'DEPLOY', server: 'ss_00000001', target: 'deploy@box' };

describe('the Ask-first yes for an SSH key', () => {
  test('a reload start refuses fresh grants and pending answers until its barrier is released', async () => {
    const f = fakeAsks();
    let blocked = false;
    const grants = new SshGrants({ asks: f.asks, nowMs: () => 0, allowed: () => !blocked });
    await grants.need(need);
    blocked = true;
    expect(await grants.need({ ...need, ferret: 'new-ferret' })).toMatchObject({ kind: 'unavailable' });
    expect(await grants.answer('ask-0', 1, true)).toBe('no-card');
    expect(grants.lease(need)).toBeUndefined();
    blocked = false;
    expect(await grants.need(need)).toMatchObject({ kind: 'asked' });
    const card = (await grants.cards())[0];
    expect(await grants.answer(card!.ask, card!.revision, true)).toBe('granted');
  });

  test('its card closes as the yes or the no it got, which is what every other place says of it', async () => {
    const f = fakeAsks();
    const grants = new SshGrants({ asks: f.asks, nowMs: () => 0 });
    await grants.need(need);
    await grants.answer('ask-0', 1, false);
    await grants.need(need);
    await grants.answer('ask-1', 1, true);
    expect(f.answered).toEqual(['refused', 'approved']);
  });

  test('invalidating an old failed lease cannot remove a newer approval or another ferret’s approval', async () => {
    const f = fakeAsks();
    const grants = new SshGrants({ asks: f.asks, nowMs: () => 0 });
    await grants.need(need);
    await grants.answer('ask-0', 1, true);
    const first = grants.lease(need);
    if (first === undefined) throw new Error('missing approved lease');
    grants.invalidate(first);
    await grants.need(need);
    await grants.answer('ask-1', 1, true);
    const fresh = grants.lease(need);
    const other = { ...need, ferret: 'ferret-b' };
    await grants.need(other);
    await grants.answer('ask-2', 1, true);
    grants.invalidate(first);
    expect(grants.lease(need)).toBe(fresh);
    expect(await grants.need(need)).toEqual({ kind: 'clear' });
    expect(await grants.need(other)).toEqual({ kind: 'clear' });
  });

  test('the first ask raises one card that names the target and never the account; a repeat finds the same card', async () => {
    const f = fakeAsks();
    const grants = new SshGrants({ asks: f.asks, nowMs: () => 0 });
    const first = await grants.need(need);
    const again = await grants.need(need);
    expect(first).toEqual({ kind: 'asked', ask: 'ask-0' });
    expect(again).toEqual({ kind: 'asked', ask: 'ask-0' });
    expect(f.raised).toHaveLength(1);
    expect(f.raised[0]).toContain('deploy@box');
    expect(f.raised[0]).not.toContain('DEPLOY');
    expect((await Promise.all([grants.need(need), grants.need(need)])).every(v => v.kind === 'asked')).toBe(true);
  });

  test('a yes to the card the owner saw lets that ferret use that server until the cap, and no other', async () => {
    const f = fakeAsks();
    let now = 0;
    const grants = new SshGrants({ asks: f.asks, nowMs: () => now });
    await grants.need(need);
    const [card] = await grants.cards();
    expect(card).toMatchObject({ ask: 'ask-0', ferret: 'ferret-a', target: 'deploy@box', revision: 1 });
    expect(await grants.answer('ask-0', 1, true)).toBe('granted');
    expect(await grants.need(need)).toEqual({ kind: 'clear' });
    expect(await grants.need({ ...need, ferret: 'ferret-b' })).toMatchObject({ kind: 'asked' });
    expect(await grants.need({ ...need, server: 'ss_00000002' })).toMatchObject({ kind: 'asked' });
    now = SSH_GRANT_CAP_MS + 1;
    expect(await grants.need(need)).toMatchObject({ kind: 'asked' });
  });

  test('a no grants nothing; a card the owner did not see, one edited since, or none at all, grants nothing', async () => {
    const f = fakeAsks();
    const grants = new SshGrants({ asks: f.asks, nowMs: () => 0 });
    await grants.need(need);
    expect(await grants.answer('ask-0', 1, false)).toBe('declined');
    expect(await grants.need(need)).toMatchObject({ kind: 'asked', ask: 'ask-1' });
    expect(await grants.answer('ask-1', 7, true)).toBe('changed');
    expect(await grants.answer('ask-9', 1, true)).toBe('no-card');
    f.open.delete('ask-1');
    expect(await grants.answer('ask-1', 1, true)).toBe('no-card');
    expect(await grants.cards()).toEqual([]);
  });

  test('a ferret that stops takes its yes and its card with it', async () => {
    const f = fakeAsks();
    const grants = new SshGrants({ asks: f.asks, nowMs: () => 0 });
    await grants.need(need);
    await grants.need({ ...need, ferret: 'ferret-b' });
    await grants.answer('ask-1', 1, true);
    await grants.ferretEnded('ferret-a');
    await grants.ferretEnded('ferret-b');
    expect(f.closed).toEqual(['ask-0:source-gone']);
    expect(await grants.need(need)).toMatchObject({ kind: 'asked' });
    expect(await grants.need({ ...need, ferret: 'ferret-b' })).toMatchObject({ kind: 'asked' });
  });

  test('an answer that was in flight when the ferret stopped grants nothing, and a raise that was in flight is taken down', async () => {
    const f = fakeAsks();
    const grants = new SshGrants({ asks: f.asks, nowMs: () => 0 });
    await grants.need(need);
    const slow = f.asks.closeIfRevision;
    f.asks.closeIfRevision = async (...args) => {
      const consumed = await slow(...args);
      await grants.ferretEnded('ferret-a');
      return consumed;
    };
    expect(await grants.answer('ask-0', 1, true)).toBe('no-card');
    expect(await grants.need(need)).toMatchObject({ kind: 'asked' });
    const raising = fakeAsks();
    const late = new SshGrants({ asks: raising.asks, nowMs: () => 0 });
    const slowRaise = raising.asks.raise;
    raising.asks.raise = async (...args) => {
      const made = await slowRaise(...args);
      await late.ferretEnded('ferret-a');
      return made;
    };
    expect(await late.need(need)).toEqual({
      kind: 'unavailable',
      message: 'The ferret stopped, so nothing was asked.',
    });
    expect(raising.closed).toEqual(['ask-0:source-gone']);
  });

  test('an Asks that cannot raise says so and nothing is granted', async () => {
    const grants = new SshGrants({ asks: fakeAsks({ refuse: true }).asks, nowMs: () => 0 });
    expect(await grants.need(need)).toEqual({ kind: 'unavailable', message: 'asks is off' });
  });
});

test('leases are grant generations, revoked on archive, expiry and ferret stop', async () => {
  const f = fakeAsks();
  let now = 0;
  const grants = new SshGrants({ asks: f.asks, nowMs: () => now });
  expect(grants.lease(need)).toBeUndefined();
  await grants.need(need);
  await grants.answer('ask-0', 1, true);
  const lease = grants.lease(need);
  if (lease === undefined) throw new Error('missing grant');
  expect(grants.isLive(lease)).toBe(true);
  await grants.need({ ...need, server: 'other' });
  await grants.need({ ...need, account: 'OTHER' });
  await grants.accountEnded('DEPLOY');
  expect(grants.isLive(lease)).toBe(false);
  expect(grants.lease(need)).toBeUndefined();
  expect((await grants.cards()).every(card => card.ask !== 'ask-1')).toBe(true);
  await grants.need(need);
  const card = (await grants.cards()).find(card => card.ferret === need.ferret && card.ask !== 'ask-2');
  if (card === undefined) throw new Error('missing new card');
  await grants.answer(card.ask, card.revision, true);
  const renewed = grants.lease(need);
  expect(renewed?.id).not.toBe(lease.id);
  now = SSH_GRANT_CAP_MS + 1;
  expect(grants.lease(need)).toBeUndefined();
});

test('archive invalidates a pending raise and an answer already in flight', async () => {
  const f = fakeAsks();
  const grants = new SshGrants({ asks: f.asks, nowMs: () => 0 });
  await grants.need(need);
  const close = f.asks.closeIfRevision;
  f.asks.closeIfRevision = async (...args) => {
    const consumed = await close(...args);
    await grants.accountEnded('DEPLOY');
    return consumed;
  };
  expect(await grants.answer('ask-0', 1, true)).toBe('no-card');
  expect(grants.lease(need)).toBeUndefined();
  const raising = fakeAsks();
  const late = new SshGrants({ asks: raising.asks, nowMs: () => 0 });
  const raise = raising.asks.raise;
  raising.asks.raise = async (...args) => {
    const result = await raise(...args);
    await late.accountEnded('DEPLOY');
    return result;
  };
  expect(await late.need(need)).toMatchObject({ kind: 'unavailable' });
  expect(raising.closed).toEqual(['ask-0:source-gone']);
});

test('card-service failure cannot preserve a grant when its ferret stops or account is archived', async () => {
  for (const ended of ['ferret', 'account'] as const) {
    const f = fakeAsks();
    const grants = new SshGrants({ asks: f.asks, nowMs: () => 0 });
    await grants.need(need);
    await grants.answer('ask-0', 1, true);
    const lease = grants.lease(need);
    if (lease === undefined) throw new Error('missing grant');
    await grants.need({ ...need, server: 'another-server' });
    f.asks.close = async () => {
      throw new Error('cards unavailable');
    };
    if (ended === 'ferret') await grants.ferretEnded(need.ferret);
    else await grants.accountEnded(need.account);
    expect(grants.isLive(lease)).toBe(false);
    expect(grants.lease(need)).toBeUndefined();
  }
});
