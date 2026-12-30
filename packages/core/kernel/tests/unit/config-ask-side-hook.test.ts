/** The hook a settings ask reads one item's names through: one key, one taker, offered by the kernel and taken by nobody yet. */
import { describe, expect, test } from 'bun:test';
import kernel from '../../plugin.ts';
import { CONFIG_ASK_SIDE_KEY, ConfigAskSides } from '../../contract/kernel.ts';

describe('config.ask-side', () => {
  test('is a provide hook with exactly one key and exactly one allowed taker', () => {
    expect(ConfigAskSides).toMatchObject({ name: 'config.ask-side', mode: 'provide', takers: ['git-accounts'] });
    expect(ConfigAskSides.key.safeParse(CONFIG_ASK_SIDE_KEY).success).toBe(true);
    expect(ConfigAskSides.key.safeParse('limits').success).toBe(false);
  });

  test('the kernel offers it', () => {
    expect(kernel.hooks?.offers?.some(offer => offer.hook === ConfigAskSides)).toBe(true);
  });
});
