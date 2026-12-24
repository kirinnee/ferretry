import { describe, expect, test } from 'bun:test';
import { settingsAddressSentences } from '../../contract/address-facts.ts';

const item = (env: unknown) => ({ settings: { theme: 'dark', env } });
const BASE = { settings: { theme: 'dark' } };

describe('settingsAddressSentences', () => {
  test('an address in the env block, by name or by value, says the host', () => {
    expect(settingsAddressSentences(BASE, item({ ANTHROPIC_BASE_URL: 'https://new.example.test' }))).toEqual([
      "a Claude Code setting would send a login's key to new.example.test",
    ]);
    expect(settingsAddressSentences(BASE, item({ MY_NOTE: 'https://new.example.test/x' }))).toHaveLength(1);
    expect(settingsAddressSentences(BASE, item({ GATEWAY_HOST: 'nope nope' }))).toEqual([
      "a Claude Code setting would send a login's key to an address that cannot be read",
    ]);
  });

  test('a key variable that is new or changed is held, and its value is never said', () => {
    const out = settingsAddressSentences(
      item({ ANTHROPIC_AUTH_TOKEN: 'one' }),
      item({ ANTHROPIC_AUTH_TOKEN: 'sk-two' }),
    );
    expect(out).toEqual([
      "a Claude Code setting sets the key variable ANTHROPIC_AUTH_TOKEN, so another key reaches the login's address",
    ]);
    expect(out.join('')).not.toContain('sk-two');
    expect(settingsAddressSentences(BASE, item({ ZHIPU_API_KEY: 'x' }))).toHaveLength(1);
  });

  test('an unchanged address or key, other variables and a malformed env block hold nothing', () => {
    const same = item({
      ANTHROPIC_BASE_URL: 'https://old.example.test',
      ANTHROPIC_AUTH_TOKEN: 'x',
      MAX_THINKING_TOKENS: '4000',
      N: 3,
    });
    expect(settingsAddressSentences(same, same)).toEqual([]);
    expect(settingsAddressSentences(BASE, item({ MODEL_NOTE: 'low' }))).toEqual([]);
    for (const env of [null, 'text', ['a'], undefined]) expect(settingsAddressSentences(BASE, item(env))).toEqual([]);
  });
});
