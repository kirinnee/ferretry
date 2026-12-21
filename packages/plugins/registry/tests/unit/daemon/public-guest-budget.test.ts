import { expect, it } from 'bun:test';
import { GuestBudget, guestSourceOf } from '../../../daemon/lib/registry-public/budget.ts';

it('holds one source to its budget however many sessions it opens', () => {
  const budget = new GuestBudget();
  let allowed = 0;
  for (let session = 0; session < 100; session += 1)
    for (let n = 0; n < 30; n += 1) if (budget.take('r', '203.0.113.7', 0)) allowed += 1;
  expect(allowed).toBe(30);
  expect(budget.take('r', '203.0.113.7', 59_999)).toBe(false);
  expect(budget.take('r', '203.0.113.7', 60_000)).toBe(true);
});

it('holds a whole registry to its own budget across many sources, and other registries are untouched', () => {
  const budget = new GuestBudget();
  let allowed = 0;
  for (let source = 0; source < 100; source += 1)
    for (let n = 0; n < 30; n += 1) if (budget.take('r', `10.0.0.${String(source)}`, 0)) allowed += 1;
  expect(allowed).toBe(120);
  expect(budget.take('other', '10.9.9.9', 0)).toBe(true);
});

it('does not remember an unbounded number of sources', () => {
  const budget = new GuestBudget({ perSource: 1, perRegistry: 1_000_000, windowMs: 60_000, maxSources: 4 });
  for (let source = 0; source < 50; source += 1) budget.take('r', `s${String(source)}`, 0);
  expect(budget.size).toBeLessThanOrEqual(5);
  // Past the bound, a stranger shares one overflow bucket rather than getting a fresh budget.
  expect(budget.take('r', 'brand-new-a', 0)).toBe(false);
  expect(budget.take('r', 'brand-new-b', 0)).toBe(false);
  // A window that ended is forgotten, so an honest source is admitted again.
  expect(budget.take('r', 'late', 60_000)).toBe(true);
});

it('names the source by address, and every relay session as one source', () => {
  const direct = { arrival: { kind: 'carried', carrier: 'direct' }, clientAddress: '198.51.100.4' };
  const relayA = { arrival: { kind: 'carried', carrier: 'relay' }, clientAddress: 'relay-session:aaa' };
  const relayB = { arrival: { kind: 'carried', carrier: 'relay' }, clientAddress: 'relay-session:bbb' };
  expect(guestSourceOf(direct as never)).toBe('198.51.100.4');
  expect(guestSourceOf(relayA as never)).toBe(guestSourceOf(relayB as never));
  expect(guestSourceOf(relayA as never)).not.toBe(guestSourceOf(direct as never));
  expect(guestSourceOf({ arrival: { kind: 'carried', carrier: 'tunnel' } } as never)).toBe('tunnel');
});

it('names a direct IPv6 source by its /64, so one subscriber is one source however many addresses it holds', () => {
  const at = (clientAddress: string, carrier = 'direct') => ({ arrival: { kind: 'carried', carrier }, clientAddress });
  expect(guestSourceOf(at('2001:db8:1:2::7') as never)).toBe('2001:db8:1:2::/64');
  expect(guestSourceOf(at('2001:db8:1:2:aaaa:bbbb:cccc:dddd') as never)).toBe('2001:db8:1:2::/64');
  expect(guestSourceOf(at('2001:db8:1:3::7') as never)).toBe('2001:db8:1:3::/64');
  // A tunnel arrival already carries its network, and stays one source.
  expect(guestSourceOf(at('2001:db8:1:2::/64', 'tunnel') as never)).toBe('2001:db8:1:2::/64');
  expect(guestSourceOf(at('tunnel', 'tunnel') as never)).toBe('tunnel');
  expect(guestSourceOf({ arrival: { kind: 'carried', carrier: 'direct' } } as never)).toBe('direct');
});

it('holds a source and a registry to their encoded bytes, however few requests carry them', () => {
  const budget = new GuestBudget({
    perSource: 1_000,
    perRegistry: 1_000,
    windowMs: 60_000,
    maxSources: 16,
    bytesPerSource: 100,
    bytesPerRegistry: 150,
  });
  expect(budget.take('r', 'a', 0)).toBe(true);
  expect(budget.debit('r', 'a', 100, 0)).toBe(true);
  // One source has had its bytes; another source of the same registry has not.
  expect(budget.take('r', 'a', 1)).toBe(false);
  expect(budget.take('r', 'b', 1)).toBe(true);
  expect(budget.debit('r', 'b', 50, 1)).toBe(true);
  // The registry as a whole is now past its own.
  expect(budget.take('r', 'c', 2)).toBe(false);
  expect(budget.take('other', 'c', 2)).toBe(true);
  // A window that ended forgets its bytes.
  expect(budget.take('r', 'a', 60_000)).toBe(true);
});

it('refuses an answer that would cross either allowance, spends nothing for it, and cannot be raced past', () => {
  const budget = new GuestBudget({
    perSource: 1_000,
    perRegistry: 1_000,
    windowMs: 60_000,
    maxSources: 16,
    bytesPerSource: 100,
    bytesPerRegistry: 150,
  });
  // Ten reads all pass the cheap start check before any answer is sized.
  for (let n = 0; n < 10; n += 1) expect(budget.take('r', 'a', 0)).toBe(true);
  // ... but the answers are checked and debited one by one: only what fits is let out.
  const sent = Array.from({ length: 10 }, () => budget.debit('r', 'a', 40, 0));
  expect(sent.filter(Boolean)).toHaveLength(2);
  // A refused answer spent nothing: 20 bytes still fit the source, and the registry's 150 caps another source.
  expect(budget.debit('r', 'a', 20, 0)).toBe(true);
  expect(budget.debit('r', 'b', 50, 0)).toBe(true);
  expect(budget.debit('r', 'b', 1, 0)).toBe(false);
  // A new window forgets all of it.
  expect(budget.debit('r', 'a', 100, 60_000)).toBe(true);
});
