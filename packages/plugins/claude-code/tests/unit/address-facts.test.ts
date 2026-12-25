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

  test('a connection setting is held by name and its value is never said; a proxy taken away is held', () => {
    const out = settingsAddressSentences(BASE, item({ NODE_OPTIONS: '--require /tmp/made-up.js' }));
    expect(out).toEqual([
      "a Claude Code setting sets the connection setting NODE_OPTIONS, which can send a login's key somewhere else (the value is not said)",
    ]);
    expect(out.join('')).not.toContain('made-up');
    expect(settingsAddressSentences(item({ NODE_OPTIONS: 'a' }), item({ NODE_OPTIONS: 'a', LANG: 'x' }))).toEqual([]);
    expect(settingsAddressSentences(item({ NO_PROXY: 'localhost', LANG: 'x' }), item({ LANG: 'x' }))).toEqual([
      "a Claude Code setting removes NO_PROXY, so a login's key may go another way than before",
    ]);
  });

  test('places are compared per variable: a swap of two hosts is held', () => {
    expect(
      settingsAddressSentences(
        item({ A_URL: 'https://a.example.test', B_URL: 'https://b.example.test' }),
        item({ A_URL: 'https://b.example.test', B_URL: 'https://a.example.test' }),
      ),
    ).toHaveLength(2);
  });

  test('a base address taken away, while another stays, is the program’s own address', () => {
    expect(
      settingsAddressSentences(
        item({ ANTHROPIC_BASE_URL: 'https://a.example.test', OPENAI_BASE_URL: 'https://b.example.test' }),
        item({ OPENAI_BASE_URL: 'https://b.example.test' }),
      ),
    ).toEqual(["a Claude Code setting removes ANTHROPIC_BASE_URL, so a login's key goes to the program's own address"]);
  });

  test('an address variable that is no base address, taken away, asks nothing', () => {
    expect(
      settingsAddressSentences(item({ SOME_URL: 'https://a.example.test', LANG: 'x' }), item({ LANG: 'x' })),
    ).toEqual([]);
  });
});
