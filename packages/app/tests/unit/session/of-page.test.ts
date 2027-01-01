import { describe, expect, test } from 'bun:test';
import { waitedForOn } from '../../../src/session/of-page.ts';

describe('what a page waits for', () => {
  test('the page of a ferret waits for the requests about that ferret', () => {
    for (const address of [
      '/d/home/ferrets/f1/chat',
      '/app/d/home/ferrets/f1/chat',
      '/d/home/ferrets/f1/terminals/t2',
    ]) {
      const waited = waitedForOn(address, 'home');
      expect(waited?.('/v1/ferrets/f1/conversation-rows')).toBe(true);
      expect(waited?.('/v1/ferrets/f1')).toBe(true);
      expect(waited?.('/v1/ferrets/f2/prompt')).toBe(false);
      expect(waited?.('/v1/ferrets')).toBe(false);
      expect(waited?.('/v1/board/f1')).toBe(false);
    }
  });
  test('every other page waits for nothing by name, so nothing is held back for it', () => {
    for (const address of [
      '/',
      '/settings',
      '/d/home',
      '/d/home/agenda',
      '/d/home/ferrets',
      '/d/home/task/F12',
      '/d/home/topic/T3',
    ])
      expect(waitedForOn(address, 'home')).toBeUndefined();
  });
  test('the page of a ferret on another machine keeps nothing back on this one', () => {
    expect(waitedForOn('/d/other/ferrets/f1/chat', 'home')).toBeUndefined();
  });
});
