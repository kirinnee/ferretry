/** The two hooks a settings ask reads one item through: one key each, one allowed taker each, offered by the kernel and taken by nobody yet. */
import { describe, expect, test } from 'bun:test';
import kernel from '../../plugin.ts';
import { CONFIG_ASK_ITEMS, ConfigAskLists, ConfigAskTitles } from '../../contract/kernel.ts';

describe('config.ask-title and config.ask-list', () => {
  test('are provide hooks with exactly one key and exactly one allowed taker each, and the takers differ', () => {
    expect(ConfigAskTitles).toMatchObject({ name: 'config.ask-title', mode: 'provide', takers: ['projects'] });
    expect(ConfigAskLists).toMatchObject({ name: 'config.ask-list', mode: 'provide', takers: ['git-accounts'] });
    for (const hook of [ConfigAskTitles, ConfigAskLists]) {
      expect(hook.key.safeParse(CONFIG_ASK_ITEMS).success).toBe(true);
      expect(hook.key.safeParse('limits').success).toBe(false);
    }
  });

  test('the kernel offers both', () => {
    const offered = kernel.hooks?.offers?.map(offer => offer.hook) ?? [];
    expect(offered).toContain(ConfigAskTitles);
    expect(offered).toContain(ConfigAskLists);
  });
});
