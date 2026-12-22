import { expect, it } from 'bun:test';
import { LiveGuestSessions } from '../../../daemon/lib/registry-public/sessions.ts';

it('releases a guest session once, however many times it is released', () => {
  const live = new LiveGuestSessions();
  const release = live.track('one', 's', () => undefined);
  release();
  release();
  expect(live.size).toBe(0);
});

it('ends every live guest of the registry that closed, and nobody else', () => {
  const live = new LiveGuestSessions();
  const ended: string[] = [];
  live.track('one', 'a', () => ended.push('a'));
  live.track('one', 'b', () => ended.push('b'));
  live.track('two', 'c', () => ended.push('c'));
  live.closeRegistry('one');
  expect(ended).toEqual(['a', 'b']);
  expect(live.size).toBe(1);
});
