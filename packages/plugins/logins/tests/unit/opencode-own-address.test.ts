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
  opencodeKeyAnswer,
  opencodeKeyMissing,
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
 * OpenCode is offered for a login at its maker's own address. OpenCode's half carries no address (it uses the maker's own), so the key a
 * preset maps to OpenCode, the half a preset makes and the offer all ask ONE pure question of the contract: does this login stand at
 * its preset's own address? Compared as a whole origin (scheme, host, port); an address that cannot be read is another address.
 */
const ZAI_KEY = secretReference('ZAI_API_KEY');
const DASH_KEY = secretReference('DASHSCOPE_API_KEY');
const presetOf = (id: string) => {
  const found = builtInPresets().find(entry => entry.id === id);
  if (found === undefined) throw new Error(`no preset ${id}`);
  return found;
};

const MAKERS = [
  {
    preset: 'zai-glm',
    variable: 'ZHIPU_API_KEY',
    key: ZAI_KEY,
    own: 'https://api.z.ai/api/anthropic',
    other: 'https://other.example.com/api/anthropic',
  },
  {
    preset: 'qwen-coding-plan',
    variable: 'ALIBABA_CODING_PLAN_API_KEY',
    key: DASH_KEY,
    own: 'https://coding-intl.dashscope.aliyuncs.com/apps/anthropic',
    other: 'https://other.example.com/apps/anthropic',
  },
] as const;

/** A login made before the opencode half existed, standing at `address` (or at the preset's own when absent). */
const oldLogin = (maker: (typeof MAKERS)[number], address?: string) =>
  ({
    harness: 'claude-code',
    store: 'environment',
    preset: maker.preset,
    claude: {
      env: { ANTHROPIC_AUTH_TOKEN: maker.key, ...(address === undefined ? {} : { ANTHROPIC_BASE_URL: address }) },
    },
  }) as never;

describe('the address of a login is compared as a whole origin', () => {
  test('scheme, host and port; case and a trailing slash do not count; an address that cannot be read is another one', () => {
    const own = 'https://api.z.ai/api/anthropic';
    expect(atOwnAddress(undefined, own)).toBe(true);
    expect(atOwnAddress('', own)).toBe(true);
    expect(atOwnAddress('https://API.z.ai/', own)).toBe(true);
    expect(atOwnAddress('https://api.z.ai', own)).toBe(true);
    expect(atOwnAddress('https://api.z.ai:443/x', own)).toBe(true);
    expect(atOwnAddress('https://api.z.ai.example/x', own)).toBe(false);
    expect(atOwnAddress('https://example.com/api.z.ai', own)).toBe(false);
    expect(atOwnAddress('https://api.z.ai@other.example/x', own)).toBe(false);
    expect(atOwnAddress('https://api.z.ai:8443/x', own)).toBe(false);
    expect(atOwnAddress('http://api.z.ai/x', own)).toBe(false);
    expect(atOwnAddress('${secret:ADDRESS}', own)).toBe(false);
    expect(atOwnAddress('not an address', own)).toBe(false);
  });

  test('the Claude address and the Codex address are each its own question', () => {
    const both = (claude: string, codex: string) =>
      ({
        preset: 'zai-glm',
        claude: { env: { ANTHROPIC_BASE_URL: claude } },
        codex: { env: {}, codexProvider: { baseUrl: codex } },
      }) as never;
    expect(standsAtPresetAddress(both('https://api.z.ai/api/anthropic', 'https://api.z.ai/api/v1'))).toBe(true);
    expect(standsAtPresetAddress(both('https://other.example.com/x', 'https://api.z.ai/api/v1'))).toBe(false);
    expect(standsAtPresetAddress(both('https://api.z.ai/api/anthropic', 'https://other.example.com/x'))).toBe(false);
  });

  test('a preset outside the table, or none, claims nothing', () => {
    expect(
      standsAtPresetAddress({
        preset: 'litellm',
        claude: { env: { ANTHROPIC_BASE_URL: 'https://x.example' } },
      } as never),
    ).toBe(true);
    expect(standsAtPresetAddress({ claude: { env: { ANTHROPIC_BASE_URL: 'https://x.example' } } } as never)).toBe(true);
  });
});

for (const maker of MAKERS) {
  describe(`${maker.preset}: OpenCode is offered for a login at its maker's own address`, () => {
    test('at the own address, or none: the key is mapped; at another address there is one answer: other address', () => {
      expect(opencodeKeyAnswer(oldLogin(maker))).toEqual({ kind: 'key', env: { [maker.variable]: maker.key } });
      expect(opencodeKeyAnswer(oldLogin(maker, maker.own))).toEqual({
        kind: 'key',
        env: { [maker.variable]: maker.key },
      });
      expect(opencodeKeyAnswer(oldLogin(maker, maker.other))).toEqual({ kind: 'other-address' });
      expect(opencodeNativeEnv(oldLogin(maker, maker.other))).toBeUndefined();
      expect(opencodeAddressChanged(oldLogin(maker, maker.other))).toBe(true);
      expect(opencodeKeyMissing(oldLogin(maker, maker.other))).toBe(false);
    });

    test('the key held under the provider’s OWN variable name is asked the same question', () => {
      const own = (address: string) =>
        ({
          preset: maker.preset,
          claude: { env: { ANTHROPIC_BASE_URL: address, [maker.variable]: maker.key } },
        }) as never;
      expect(opencodeKeyAnswer(own(maker.own)).kind).toBe('key');
      expect(opencodeKeyAnswer(own(maker.other))).toEqual({ kind: 'other-address' });
    });

    test('no key to take over is its own answer, and a half written by hand stays', () => {
      expect(opencodeKeyAnswer({ preset: maker.preset, claude: { env: {} } } as never)).toEqual({ kind: 'no-key' });
      const byHand = {
        ...(oldLogin(maker, maker.other) as object),
        opencode: { env: { [maker.variable]: maker.key } },
      } as never;
      expect(opencodeKeyAnswer(byHand)).toEqual({ kind: 'key', env: { [maker.variable]: maker.key } });
      expect(opencodeAddressChanged(byHand)).toBe(false);
    });

    test('a new login from the preset gets the opencode half at the own address only, and asking for it elsewhere says so', () => {
      const preset = presetOf(maker.preset);
      // (a preset that has no opencode half of its own makes none, at any address)
      if (preset.opencode === undefined) return;
      const env = presetDefaultEnv(preset);
      expect(credentialFromPreset(preset, { env }).opencode).toBeDefined();
      expect(credentialFromPreset(preset, { env: { ...env, ANTHROPIC_BASE_URL: maker.own } }).opencode).toBeDefined();
      const moved = { ...env, ANTHROPIC_BASE_URL: maker.other };
      expect(credentialFromPreset(preset, { env: moved }).opencode).toBeUndefined();
      expect(presetLoginRefusal(preset, { env: moved, opencode: 'with' })).toBe(
        `OpenCode uses ${preset.label}'s own address, this login uses another one.`,
      );
      expect(presetLoginRefusal(preset, { env: moved })).toBeUndefined();
    });

    test('the offer rule asks the same question', () => {
      const preset = presetOf(maker.preset);
      const offeredAt = (address?: string) =>
        offeredFor({
          harnesses: ['claude-code', 'codex', 'opencode'],
          catalog: preset.catalog,
          opencodeHalf: standsAtPresetAddress(oldLogin(maker, address)),
        });
      expect(offeredAt()).toBeUndefined();
      expect(offeredAt(maker.other)).toEqual(['claude-code', 'codex']);
    });
  });
}

describe('a launch on such a login says one sentence', () => {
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

  test('launchRefusal: another address is refused with its sentence; the own address and a half written by hand start', async () => {
    const [zai] = MAKERS;
    const host = await testHost({
      plugins: [owner, daemon],
      fakes: { gate: new FakeGate(), vault: emptyVault() },
      config: {
        logins: {
          'glm-own': oldLogin(zai) as unknown as LoginFile,
          'glm-other': oldLogin(zai, zai.other) as unknown as LoginFile,
          'glm-hand': {
            ...(oldLogin(zai, zai.other) as object),
            opencode: { env: { ZHIPU_API_KEY: ZAI_KEY } },
          } as unknown as LoginFile,
        },
      },
    });
    try {
      const api = host.provided(LoginsPort);
      expect(await api.launchRefusal('glm-own', 'opencode')).toBeUndefined();
      expect(await api.launchRefusal('glm-other', 'opencode')).toBe(
        "OpenCode uses Z.ai's own address, this login uses another one. To use its key with OpenCode anyway, write an opencode part for this login.",
      );
      expect(await api.launchRefusal('glm-hand', 'opencode')).toBeUndefined();
    } finally {
      await host.stop();
    }
  });
});
