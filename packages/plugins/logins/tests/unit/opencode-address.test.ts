import { describe, expect, test } from 'bun:test';
import { secretReference } from '@ferretry/core-vault/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import { Logins } from '@ferretry/core-ferrets/contract';
import { FakeGate } from '@ferretry/core-gate/contract/testing';
import {
  atOwnAddress,
  LoginsPort,
  offeredFor,
  opencodeAddressChanged,
  opencodeAddressSentence,
  opencodeNativeEnv,
  standsAtPresetAddress,
  type LoginFile,
} from '../../contract/index.ts';
import daemon from '../../daemon/index.ts';
import { builtInPresets } from '../../daemon/lib/presets/catalog.ts';
import { credentialFromPreset, presetLoginRefusal } from '../../daemon/lib/presets/login.ts';
import { emptyVault } from '../support/fake-vault.ts';
import { presetDefaultEnv } from '../support/preset-env.ts';

/**
 * OPENCODE'S HALF CARRIES NO ADDRESS: it always talks to the maker's own. A login that stands at ANOTHER address (Kimi's China host,
 * MiniMax's minimaxi.com, an own gateway) must therefore never hand OpenCode its key: that key may belong to somebody else.
 * "Standing at the preset's own address" is ONE pure question in the contract; every place that hands the key asks it.
 */
const KEY = secretReference('DEEPSEEK_API_KEY');
const presetOf = (id: string) => {
  const found = builtInPresets().find(entry => entry.id === id);
  if (found === undefined) throw new Error(`no preset ${id}`);
  return found;
};

/** A login of the DeepSeek preset made BEFORE the opencode half existed, standing at `address` (or at the preset's own when absent). */
const oldDeepseek = (address?: string) =>
  ({
    harness: 'claude-code',
    store: 'environment',
    preset: 'deepseek',
    claude: {
      env: {
        ANTHROPIC_AUTH_TOKEN: KEY,
        ...(address === undefined ? {} : { ANTHROPIC_BASE_URL: address }),
      },
    },
  }) as unknown as LoginFile;

const SIX = [
  { preset: 'deepseek', own: 'https://api.deepseek.com/anthropic', other: 'https://gateway.example.com/anthropic' },
  { preset: 'minimax', own: 'https://api.minimax.io/anthropic', other: 'https://api.minimaxi.com/anthropic' },
  { preset: 'kimi', own: 'https://api.moonshot.ai/anthropic', other: 'https://api.moonshot.cn/anthropic' },
  { preset: 'openrouter', own: 'https://openrouter.ai/api', other: 'https://gateway.example.com/api' },
  { preset: 'qwen-coding-plan', own: 'https://coding-intl.dashscope.aliyuncs.com/apps/anthropic', other: 'https://coding.dashscope.aliyuncs.com/apps/anthropic' },
] as const;

describe('does this login stand at its preset’s own address?', () => {
  test('an address is compared as a WHOLE origin: scheme, host and port', () => {
    const own = 'https://api.deepseek.com/anthropic';
    expect(atOwnAddress(undefined, own)).toBe(true);
    expect(atOwnAddress('', own)).toBe(true);
    expect(atOwnAddress('https://api.deepseek.com/anthropic', own)).toBe(true);
    expect(atOwnAddress('https://API.deepseek.com/some/other/path', own)).toBe(true);
    expect(atOwnAddress('https://api.deepseek.com:443/anthropic', own)).toBe(true);
    // a host that only LOOKS alike, another port, another scheme, an address that cannot be read: NO
    expect(atOwnAddress('https://api.deepseek.com.example/anthropic', own)).toBe(false);
    expect(atOwnAddress('https://example.com/api.deepseek.com', own)).toBe(false);
    expect(atOwnAddress('https://api.deepseek.com@evil.example/anthropic', own)).toBe(false);
    expect(atOwnAddress('https://api.deepseek.com:8443/anthropic', own)).toBe(false);
    expect(atOwnAddress('http://api.deepseek.com/anthropic', own)).toBe(false);
    expect(atOwnAddress('${secret:GATEWAY_URL}', own)).toBe(false);
    expect(atOwnAddress('not an address', own)).toBe(false);
  });

  for (const row of SIX) {
    test(`${row.preset}: its own address yes, absent yes, ${row.other} no`, () => {
      const login = (address?: string) =>
        ({
          preset: row.preset,
          claude: { env: address === undefined ? {} : { ANTHROPIC_BASE_URL: address } },
        }) as never;
      expect(standsAtPresetAddress(login(row.own))).toBe(true);
      expect(standsAtPresetAddress(login(undefined))).toBe(true);
      expect(standsAtPresetAddress(login(row.other))).toBe(false);
    });
  }

  test('a Codex provider base counts the same way, and a preset outside the table claims nothing', () => {
    const codex = (baseUrl: string) => ({ preset: 'mistral', codex: { env: {}, codexProvider: { baseUrl } } }) as never;
    expect(standsAtPresetAddress(codex('https://api.mistral.ai/v1'))).toBe(true);
    expect(standsAtPresetAddress(codex('https://gateway.example.com/v1'))).toBe(false);
    expect(standsAtPresetAddress({ preset: 'litellm', claude: { env: { ANTHROPIC_BASE_URL: 'https://x.example' } } } as never)).toBe(true);
    expect(standsAtPresetAddress({ claude: { env: { ANTHROPIC_BASE_URL: 'https://x.example' } } } as never)).toBe(true);
  });
});

describe('an OLD login (no opencode half) at another address gives OpenCode nothing', () => {
  test('at its own address: the key goes, as before', () => {
    expect(opencodeNativeEnv(oldDeepseek())).toEqual({ DEEPSEEK_API_KEY: KEY });
    expect(opencodeNativeEnv(oldDeepseek('https://api.deepseek.com/anthropic'))).toEqual({ DEEPSEEK_API_KEY: KEY });
    expect(opencodeAddressChanged(oldDeepseek('https://api.deepseek.com/anthropic'))).toBe(false);
  });

  test('at a gateway, a lookalike host or another port: no key, and the change is named', () => {
    for (const address of [
      'https://gateway.example.com/anthropic',
      'https://api.deepseek.com.example/anthropic',
      'https://api.deepseek.com:8443/anthropic',
    ]) {
      const login = oldDeepseek(address);
      expect(opencodeNativeEnv(login)).toBeUndefined();
      expect(opencodeAddressChanged(login)).toBe(true);
    }
    expect(opencodeAddressSentence(oldDeepseek('https://gateway.example.com/anthropic'))).toBe(
      "OpenCode uses DeepSeek's own address, this login uses another one.",
    );
  });

  test('the three hosts of the review: Kimi .cn, MiniMax minimaxi.com and an own proxy', () => {
    for (const [preset, address] of [
      ['kimi', 'https://api.moonshot.cn/anthropic'],
      ['minimax', 'https://api.minimaxi.com/anthropic'],
      ['deepseek', 'https://proxy.example.com/anthropic'],
    ] as const) {
      const login = { harness: 'claude-code', store: 'environment', preset, claude: { env: { ANTHROPIC_BASE_URL: address, ANTHROPIC_AUTH_TOKEN: KEY, ANTHROPIC_API_KEY: KEY } } } as never;
      expect(opencodeNativeEnv(login)).toBeUndefined();
      expect(opencodeAddressChanged(login)).toBe(true);
    }
  });

  test('OpenCode is not offered for it (the one offer rule asks the same question)', () => {
    const preset = presetOf('deepseek');
    const offeredAt = (address?: string) =>
      offeredFor({
        harnesses: ['claude-code', 'codex', 'opencode'],
        catalog: preset.catalog,
        opencodeHalf: standsAtPresetAddress(oldDeepseek(address) as never),
      });
    expect(offeredAt()).toBeUndefined();
    expect(offeredAt('https://gateway.example.com/anthropic')).toEqual(['claude-code', 'codex']);
  });

  test('a half the person WROTE BY HAND stays, beside a changed address: that is their choice', () => {
    const byHand = { ...oldDeepseek('https://gateway.example.com/anthropic'), opencode: { env: { DEEPSEEK_API_KEY: KEY } } } as never;
    expect(opencodeNativeEnv(byHand)).toEqual({ DEEPSEEK_API_KEY: KEY });
    expect(opencodeAddressChanged(byHand)).toBe(false);
  });
});

describe('a NEW login made from the preset at another address gets no opencode half', () => {
  for (const row of SIX) {
    test(`${row.preset}: own address gets the half, ${row.other} does not (and asking for it says why)`, () => {
      const preset = presetOf(row.preset);
      const urlName = 'ANTHROPIC_BASE_URL';
      const env = presetDefaultEnv(preset);
      expect(credentialFromPreset(preset, { env }).opencode).toBeDefined();
      expect(credentialFromPreset(preset, { env: { ...env, [urlName]: row.own } }).opencode).toBeDefined();
      const moved = { ...env, [urlName]: row.other };
      expect(credentialFromPreset(preset, { env: moved }).opencode).toBeUndefined();
      expect(presetLoginRefusal(preset, { env: moved, opencode: 'with' })).toBe(
        `OpenCode uses ${preset.label}'s own address, this login uses another one.`,
      );
      expect(presetLoginRefusal(preset, { env: moved })).toBeUndefined();
    });
  }
});

describe('a launch on such a login says the sentence, and the runtime stays', () => {
  const owner = implementDaemon(
    definePlugin({
      id: 'ferrets',
      title: 'Login owner',
      version: '5.0.0',
      api: 5,
      core: true,
      kinds: [],
      hooks: { offers: [{ hook: Logins }] },
    }),
    { build: () => ({}) },
  );

  test('launchRefusal: the changed-address login is refused with the one sentence; at its own address, and by hand, it starts', async () => {
    const host = await testHost({
      plugins: [owner, daemon],
      fakes: { gate: new FakeGate(), vault: emptyVault() },
      config: {
        logins: {
          'ds-own': oldDeepseek(),
          'ds-gateway': oldDeepseek('https://gateway.example.com/anthropic'),
          'ds-hand': { ...oldDeepseek('https://gateway.example.com/anthropic'), opencode: { env: { DEEPSEEK_API_KEY: KEY } } },
        },
      },
    });
    try {
      const api = host.provided(LoginsPort);
      expect(await api.launchRefusal('ds-own', 'opencode')).toBeUndefined();
      expect(await api.launchRefusal('ds-gateway', 'opencode')).toBe(
        "OpenCode uses DeepSeek's own address, this login uses another one.",
      );
      expect(await api.launchRefusal('ds-hand', 'opencode')).toBeUndefined();
    } finally {
      await host.stop();
    }
  });
});
