import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';
import { secretReference } from '@ferretry/core-vault/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import { Logins } from '@ferretry/core-ferrets/contract';
import { FakeGate } from '@ferretry/core-gate/contract/testing';
import {
  atMakerHost,
  atOpencodeHost,
  hasMaker,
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
const own = (name: string) => secretReference(name);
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
  {
    preset: 'baseten',
    variable: 'BASETEN_API_KEY',
    key: own('BASETEN_API_KEY'),
    own: 'https://inference.baseten.co',
    other: 'https://other.example.com',
  },
  {
    preset: 'fireworks',
    variable: 'FIREWORKS_API_KEY',
    key: own('FIREWORKS_API_KEY'),
    own: 'https://api.fireworks.ai/inference',
    other: 'https://other.example.com/inference',
  },
  {
    preset: 'novita',
    variable: 'NOVITA_API_KEY',
    key: own('NOVITA_API_KEY'),
    own: 'https://api.novita.ai/anthropic',
    other: 'https://other.example.com/anthropic',
  },
  {
    preset: 'synthetic',
    variable: 'SYNTHETIC_API_KEY',
    key: own('SYNTHETIC_API_KEY'),
    own: 'https://api.synthetic.new/anthropic',
    other: 'https://other.example.com/anthropic',
  },
  {
    preset: 'deepseek',
    variable: 'DEEPSEEK_API_KEY',
    key: own('DEEPSEEK_API_KEY'),
    own: 'https://api.deepseek.com/anthropic',
    other: 'https://other.example.com/anthropic',
  },
  {
    preset: 'minimax',
    variable: 'MINIMAX_API_KEY',
    // MiniMax's Claude half sends its key as x-api-key, so it sits under ANTHROPIC_API_KEY.
    claudeVariable: 'ANTHROPIC_API_KEY',
    key: own('MINIMAX_API_KEY'),
    own: 'https://api.minimax.io/anthropic',
    other: 'https://other.example.com/anthropic',
  },
  {
    preset: 'kimi',
    variable: 'MOONSHOT_API_KEY',
    key: own('MOONSHOT_API_KEY'),
    own: 'https://api.moonshot.ai/anthropic',
    other: 'https://other.example.com/anthropic',
  },
  {
    preset: 'openrouter',
    variable: 'OPENROUTER_API_KEY',
    key: own('OPENROUTER_API_KEY'),
    own: 'https://openrouter.ai/api',
    other: 'https://other.example.com/api',
  },
] as const;

/** The variable the maker's Claude half holds its key under (most use the token; MiniMax sends it as x-api-key). */
const claudeVariableOf = (maker: (typeof MAKERS)[number]): string =>
  'claudeVariable' in maker ? maker.claudeVariable : 'ANTHROPIC_AUTH_TOKEN';

/** A login made before the opencode half existed, standing at `address` (or at the preset's own when absent). */
const oldLogin = (maker: (typeof MAKERS)[number], address?: string) =>
  ({
    harness: 'claude-code',
    store: 'environment',
    preset: maker.preset,
    claude: {
      env: {
        [claudeVariableOf(maker)]: maker.key,
        ...(address === undefined ? {} : { ANTHROPIC_BASE_URL: address }),
      },
    },
  }) as never;

/**
 * A login made for Codex alone, made by the preset's own code: the Codex provider stands AT THE TOP of the file, in no half. (GLM's
 * Codex half is switched off in the shipped data, so the row switches it on in a copy of the preset.)
 */
const codexAlone = (baseUrl?: string) => {
  const zai = presetOf('zai-glm');
  const preset = {
    ...zai,
    halves: { ...zai.halves, codex: { ...zai.halves.codex, unavailable: undefined } },
  } as typeof zai;
  const made = credentialFromPreset(preset, { env: presetDefaultEnv(preset), halves: ['codex'] }) as unknown as Record<
    string,
    any
  >;
  return (baseUrl === undefined ? made : { ...made, codexProvider: { ...made.codexProvider, baseUrl } }) as never;
};

/** A login as the preset makes it with every half it offers (Claude, Copilot, OpenCode), at `address` (the preset's own when absent). */
const madeAt = (address?: string) => {
  const preset = presetOf('zai-glm');
  const made = credentialFromPreset(preset, { env: presetDefaultEnv(preset) }) as unknown as Record<string, any>;
  const file: Record<string, any> = { ...made, harness: 'claude-code' };
  return address === undefined
    ? file
    : { ...file, claude: { ...file.claude, env: { ...file.claude.env, ANTHROPIC_BASE_URL: address } } };
};

describe('EVERY address the login holds is asked, each by itself', () => {
  test('a login for Codex alone keeps its provider at the top: another address = other address, the own one = key', () => {
    const own = codexAlone() as unknown as Record<string, any>;
    expect(own.codexProvider?.baseUrl).toBeDefined();
    expect(own.codex).toBeUndefined();
    expect(opencodeKeyAnswer(codexAlone()).kind).toBe('key');
    expect(opencodeKeyAnswer(codexAlone('https://other.example.com/api/v1'))).toEqual({ kind: 'other-address' });
    expect(opencodeKeyAnswer(codexAlone('https://API.z.ai/api/v1/'))).toMatchObject({ kind: 'key' });
  });

  test('OPENAI_BASE_URL elsewhere in the Codex half, an address in the Copilot half, and an empty one that hides another at the top', () => {
    const base = { preset: 'zai-glm', claude: { env: { ANTHROPIC_AUTH_TOKEN: ZAI_KEY } } };
    expect(
      standsAtPresetAddress({ ...base, codex: { env: { OPENAI_BASE_URL: 'https://other.example.com/v1' } } } as never),
    ).toBe(false);
    expect(
      standsAtPresetAddress({
        ...base,
        copilot: { env: { COPILOT_PROVIDER_BASE_URL: 'https://other.example.com/v1' } },
      } as never),
    ).toBe(false);
    expect(
      standsAtPresetAddress({
        ...base,
        claude: { env: { ANTHROPIC_BASE_URL: '' } },
        codexProvider: { baseUrl: 'https://other.example.com/v1' },
      } as never),
    ).toBe(false);
    expect(standsAtPresetAddress({ ...base, claude: { env: { ANTHROPIC_BASE_URL: '' } } } as never)).toBe(true);
  });
});

describe('the address of a login is compared as a whole origin', () => {
  test('scheme, host and port; case and a trailing slash do not count; an address that cannot be read is another one', () => {
    expect(atMakerHost('zai-glm', 'https://API.z.ai/', {})).toBe(true);
    expect(atMakerHost('zai-glm', 'https://api.z.ai', {})).toBe(true);
    expect(atMakerHost('zai-glm', 'https://api.z.ai:443/x', {})).toBe(true);
    expect(atMakerHost('zai-glm', 'https://api.z.ai.example/x', {})).toBe(false);
    expect(atMakerHost('zai-glm', 'https://example.com/api.z.ai', {})).toBe(false);
    expect(atMakerHost('zai-glm', 'https://api.z.ai@other.example/x', {})).toBe(false);
    expect(atMakerHost('zai-glm', 'https://api.z.ai:8443/x', {})).toBe(false);
    expect(atMakerHost('zai-glm', 'http://api.z.ai/x', {})).toBe(false);
    expect(atMakerHost('zai-glm', '${secret:ADDRESS}', {})).toBe(false);
    expect(atMakerHost('zai-glm', 'not an address', {})).toBe(false);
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

describe('EVERY preset whose OpenCode half spends the same secret as another half has a row, so the next maker cannot forget it', () => {
  const baseUrlsAt = (value: unknown, address: string): unknown => {
    if (Array.isArray(value)) return value.map(each => baseUrlsAt(each, address));
    if (value === null || typeof value !== 'object') return value;
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([name, each]) => [
        name,
        name.endsWith('_BASE_URL') || name === 'baseUrl' ? address : baseUrlsAt(each, address),
      ]),
    );
  };
  const secretsOf = (env: Record<string, string> | undefined): string[] =>
    Object.values(env ?? {}).flatMap(value =>
      [...value.matchAll(/\$\{secret:([A-Za-z0-9_]+)\}/gu)].map(found => found[1] ?? ''),
    );

  test('each such preset, made at another address, gives OpenCode no key: other address, never a key', () => {
    const checked: string[] = [];
    for (const preset of builtInPresets()) {
      const made = credentialFromPreset(preset, { env: presetDefaultEnv(preset) }) as unknown as Record<string, any>;
      const half = made.opencode as { env?: Record<string, string> } | undefined;
      if (half === undefined) continue;
      const sent = new Set(
        [made.env, made.claude?.env, made.codex?.env, made.copilot?.env].flatMap(env => secretsOf(env)),
      );
      if (!secretsOf(half.env).some(name => sent.has(name))) continue;
      const moved = baseUrlsAt(made, 'https://other.example.com/x') as Record<string, any>;
      expect(
        opencodeKeyAnswer({ ...moved, harness: 'claude-code' } as never),
        `${preset.id} at another address`,
      ).toEqual({
        kind: 'other-address',
      });
      checked.push(preset.id);
    }
    // Every maker the table knows, and the ones added with it: none may fall out of this list.
    for (const id of [
      'zai-glm',
      'baseten',
      'fireworks',
      'novita',
      'synthetic',
      'deepseek',
      'minimax',
      'kimi',
      'openrouter',
      'mistral',
    ])
      expect(checked).toContain(id);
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

    test('no key to take over is its own answer', () => {
      expect(opencodeKeyAnswer({ preset: maker.preset, claude: { env: {} } } as never)).toEqual({ kind: 'no-key' });
    });

    test('the half the preset wrote carries the SAME secret: another address = other address; the own address = key; a key of its own choice = key', () => {
      const own = oldLogin(maker, maker.own) as Record<string, any>;
      const half = { env: { [maker.variable]: maker.key } };
      expect(opencodeKeyAnswer({ ...own, opencode: half } as never)).toEqual({ kind: 'key', env: half.env });
      const moved = oldLogin(maker, maker.other) as Record<string, any>;
      expect(opencodeKeyAnswer({ ...moved, opencode: half } as never)).toEqual({ kind: 'other-address' });
      expect(opencodeAddressChanged({ ...moved, opencode: half } as never)).toBe(true);
      const chosen = { env: { [maker.variable]: secretReference('MY_OWN_OPENCODE_KEY') } };
      expect(opencodeKeyAnswer({ ...moved, opencode: chosen } as never)).toEqual({ kind: 'key', env: chosen.env });
      expect(opencodeAddressChanged({ ...moved, opencode: chosen } as never)).toBe(false);
    });

    test('a half of several keys: EVERY key must be of its own choice; a mixed half at another address = other address, the same half at the own address = key', () => {
      const mixed = {
        env: { [maker.variable]: maker.key, SECOND_PROVIDER_API_KEY: secretReference('MY_OWN_OPENCODE_KEY') },
      };
      const bothOwn = {
        env: {
          [maker.variable]: secretReference('MY_OTHER_KEY'),
          SECOND_PROVIDER_API_KEY: secretReference('MY_OWN_OPENCODE_KEY'),
        },
      };
      const moved = oldLogin(maker, maker.other) as Record<string, any>;
      const own = oldLogin(maker, maker.own) as Record<string, any>;
      expect(opencodeKeyAnswer({ ...moved, opencode: mixed } as never)).toEqual({ kind: 'other-address' });
      expect(opencodeKeyAnswer({ ...moved, opencode: bothOwn } as never)).toEqual({ kind: 'key', env: bothOwn.env });
      expect(opencodeKeyAnswer({ ...own, opencode: mixed } as never)).toEqual({ kind: 'key', env: mixed.env });
      expect(opencodeKeyAnswer({ ...moved, opencode: { env: {} } } as never)).toEqual({ kind: 'other-address' });
    });

    test('made at the own address by the preset, THEN its address changed in the file = other address', () => {
      const preset = presetOf(maker.preset);
      const made = credentialFromPreset(preset, { env: presetDefaultEnv(preset) }) as unknown as Record<string, any>;
      // (a preset without an opencode half makes none, at any address)
      if (made.opencode === undefined) return;
      expect(opencodeKeyAnswer(made as never).kind).toBe('key');
      const changed = {
        ...made,
        claude: { ...made.claude, env: { ...made.claude.env, ANTHROPIC_BASE_URL: maker.other } },
      };
      expect(opencodeKeyAnswer(changed as never)).toEqual({ kind: 'other-address' });
    });

    test('the addresses the preset itself writes are the maker’s own (one fact, the code and the data agree)', () => {
      const preset = presetOf(maker.preset);
      const made = credentialFromPreset(preset, { env: presetDefaultEnv(preset) });
      expect(standsAtPresetAddress(made as never)).toBe(true);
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
      // The other address keeps the tools the maker's catalog serves (Claude Code, and Codex where it has a catalog) and drops OpenCode.
      const moved = offeredAt(maker.other);
      expect(moved).toBeDefined();
      expect(moved).not.toContain('opencode');
      expect(moved).toContain('claude-code');
    });
  });
}

/**
 * A maker with two hosts: OpenCode's shop talks to ONE of them (models.dev names it), so a login at the other is at "another address" for
 * OpenCode, while the tools' halves and the pages still take both. Kimi's and MiniMax's second host is their China side, with accounts and
 * keys of its own; that one key opens Baseten's second host as well is not verified, so the strict rule holds without an exception.
 */
const SECOND_HOSTS = [
  { preset: 'kimi', other: 'https://api.moonshot.cn/anthropic', codex: 'https://api.moonshot.cn/v1' },
  { preset: 'minimax', other: 'https://api.minimaxi.com/anthropic', codex: 'https://api.minimaxi.com/v1' },
  { preset: 'baseten', other: 'https://api.baseten.co', codex: 'https://api.baseten.co/v1' },
] as const;

for (const second of SECOND_HOSTS) {
  const maker = MAKERS.find(entry => entry.preset === second.preset);
  if (maker === undefined) throw new Error(`no row for ${second.preset}`);
  describe(`${second.preset}: its second host is not the host OpenCode talks to`, () => {
    test('another address for OpenCode, whichever half holds it; the tools and the pages still take the host', () => {
      const moved = oldLogin(maker, second.other);
      expect(standsAtPresetAddress(moved)).toBe(false);
      expect(opencodeKeyAnswer(moved)).toEqual({ kind: 'other-address' });
      expect(opencodeNativeEnv(moved)).toBeUndefined();
      expect(opencodeKeyMissing(moved)).toBe(false);
      const inCodex = { ...(oldLogin(maker) as object), codex: { env: {}, codexProvider: { baseUrl: second.codex } } };
      expect(opencodeKeyAnswer(inCodex as never)).toEqual({ kind: 'other-address' });
      expect(atOpencodeHost(maker.preset, second.other, {})).toBe(false);
      expect(atMakerHost(maker.preset, second.other, {})).toBe(true);
    });

    test('not offered OpenCode, the other tools stay; a key of its own still starts it', () => {
      const preset = presetOf(maker.preset);
      const offeredAt = (login: unknown) =>
        offeredFor({
          harnesses: ['claude-code', 'codex', 'opencode'],
          catalog: preset.catalog,
          opencodeHalf: standsAtPresetAddress(login as never),
        });
      const moved = offeredAt(oldLogin(maker, second.other));
      expect(moved).not.toContain('opencode');
      expect(moved).toContain('claude-code');
      const chosen = { env: { [maker.variable]: secretReference('MY_OWN_OPENCODE_KEY') } };
      expect(opencodeKeyAnswer({ ...(oldLogin(maker, second.other) as object), opencode: chosen } as never)).toEqual({
        kind: 'key',
        env: chosen.env,
      });
    });

    test('a new login typed at that host gets no OpenCode half, and asking for one says so', () => {
      const preset = presetOf(maker.preset);
      const env = { ...presetDefaultEnv(preset), ANTHROPIC_BASE_URL: second.other };
      expect(credentialFromPreset(preset, { env }).opencode).toBeUndefined();
      expect(presetLoginRefusal(preset, { env, opencode: 'with' })).toBe(
        `OpenCode uses ${preset.label}'s own address, this login uses another one.`,
      );
    });
  });
}

describe('OpenCode talks to ONE host per maker: every maker with an OpenCode half has exactly that host, so a next maker with two hosts cannot slip in', () => {
  const shops = (
    JSON.parse(readFileSync(join(import.meta.dir, '../../daemon/data/suggestions/models-dev.json'), 'utf8')) as {
      providers: Record<string, { api?: string }>;
    }
  ).providers;
  // The shop OpenCode starts each maker on (opencode/daemon/lib/models.ts), for the shops the checked-in models-dev.json holds.
  const SHOP: Readonly<Record<string, string>> = {
    'zai-glm': 'zai-coding-plan',
    'qwen-coding-plan': 'alibaba-coding-plan',
    deepseek: 'deepseek',
    minimax: 'minimax-coding-plan',
    kimi: 'moonshotai',
    openrouter: 'openrouter',
  };
  const addressesIn = (value: unknown): string[] => {
    if (Array.isArray(value)) return value.flatMap(addressesIn);
    if (value === null || typeof value !== 'object') return [];
    return Object.entries(value as Record<string, unknown>).flatMap(([name, each]) =>
      typeof each === 'string' && (name.endsWith('_BASE_URL') || name === 'baseUrl') && each.startsWith('https://')
        ? [each]
        : addressesIn(each),
    );
  };
  for (const preset of builtInPresets().filter(entry => hasMaker(entry.id) && entry.opencode !== undefined))
    test(`${preset.id}: exactly one host is OpenCode's own, and it is the one models-dev.json names for its shop`, () => {
      const made = credentialFromPreset(preset, { env: presetDefaultEnv(preset) });
      const probes = new Set([...preset.detect.hosts, ...addressesIn(made).map(address => new URL(address).host)]);
      const own = [...probes].filter(host => atOpencodeHost(preset.id, `https://${host}`, {}));
      expect(own, preset.id).toHaveLength(1);
      const shop = SHOP[preset.id];
      if (shop !== undefined) {
        const named = shops[shop]?.api;
        expect(named, `${preset.id}: the checked-in models-dev.json holds shop ${shop}`).toBeDefined();
        expect(own, preset.id).toEqual([new URL(named ?? '').host]);
      }
    });
});

describe('mistral: made for Codex alone, its key and its address sit in no Claude half', () => {
  const preset = presetOf('mistral');
  const made = () => credentialFromPreset(preset, { env: presetDefaultEnv(preset) }) as unknown as Record<string, any>;
  const withoutHalf = () => {
    const { opencode: _half, ...old } = made();
    return old;
  };
  /** The same login with the base address of its Codex provider (at the top and inside a Codex half) set to `baseUrl`. */
  const movedTo = (login: Record<string, any>, baseUrl: string) => ({
    ...login,
    ...(login.codexProvider === undefined ? {} : { codexProvider: { ...login.codexProvider, baseUrl } }),
    ...(login.codex?.codexProvider === undefined
      ? {}
      : { codex: { ...login.codex, codexProvider: { ...login.codex.codexProvider, baseUrl } } }),
  });
  const key = secretReference('MISTRAL_API_KEY');

  test('at its own address (case and a trailing slash do not count) the key is mapped; at another address or scheme: other address', () => {
    expect(made().opencode).toBeDefined();
    expect(standsAtPresetAddress(made() as never)).toBe(true);
    for (const address of ['https://api.mistral.ai/v1', 'https://api.mistral.ai/v1/', 'https://API.mistral.ai/v1'])
      expect(opencodeKeyAnswer(movedTo(withoutHalf(), address) as never), address).toEqual({
        kind: 'key',
        env: { MISTRAL_API_KEY: key },
      });
    for (const address of ['https://other.example.com/v1', 'http://api.mistral.ai/v1']) {
      const moved = movedTo(withoutHalf(), address);
      expect(opencodeKeyAnswer(moved as never), address).toEqual({ kind: 'other-address' });
      expect(opencodeNativeEnv(moved as never), address).toBeUndefined();
      // the half the preset wrote carries the same secret: not a choice either
      expect(opencodeKeyAnswer(movedTo(made(), address) as never), address).toEqual({ kind: 'other-address' });
    }
  });

  test('a half of a key of its own choice stays a choice at another address', () => {
    const chosen = { env: { MISTRAL_API_KEY: secretReference('MY_OWN_OPENCODE_KEY') } };
    const moved = { ...movedTo(withoutHalf(), 'https://other.example.com/v1'), opencode: chosen };
    expect(opencodeKeyAnswer(moved as never)).toEqual({ kind: 'key', env: chosen.env });
  });

  test('the offer rule asks the same question', () => {
    const offeredAt = (login: unknown) =>
      offeredFor({
        harnesses: ['codex', 'opencode'],
        catalog: preset.catalog,
        opencodeHalf: standsAtPresetAddress(login as never),
      });
    expect(offeredAt(withoutHalf())).toBeUndefined();
    expect(offeredAt(movedTo(withoutHalf(), 'https://other.example.com/v1'))).toEqual(['codex']);
  });
});

describe('a launch on such a login says one sentence', () => {
  const deepseekAt = (address: string) => ({
    harness: 'claude-code',
    store: 'environment',
    preset: 'deepseek',
    claude: { env: { ANTHROPIC_BASE_URL: address, ANTHROPIC_AUTH_TOKEN: secretReference('DEEPSEEK_API_KEY') } },
  });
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

  test('the makers added with the first: the own address starts, another address is refused with its maker named, a key of its own starts', async () => {
    const added = MAKERS.filter(maker => ['deepseek', 'minimax', 'kimi', 'openrouter'].includes(maker.preset));
    const names: Record<string, string> = {
      deepseek: 'DeepSeek',
      minimax: 'MiniMax',
      kimi: 'Kimi',
      openrouter: 'OpenRouter',
    };
    const logins: Record<string, LoginFile> = {};
    for (const maker of added) {
      logins[`${maker.preset}-own`] = oldLogin(maker) as unknown as LoginFile;
      logins[`${maker.preset}-other`] = oldLogin(maker, maker.other) as unknown as LoginFile;
      logins[`${maker.preset}-chosen`] = {
        ...(oldLogin(maker, maker.other) as object),
        opencode: { env: { [maker.variable]: secretReference('MY_OWN_OPENCODE_KEY') } },
      } as unknown as LoginFile;
    }
    const host = await testHost({
      plugins: [owner, daemon],
      fakes: { gate: new FakeGate(), vault: emptyVault() },
      config: { logins },
    });
    try {
      const api = host.provided(LoginsPort);
      for (const maker of added) {
        expect(await api.launchRefusal(`${maker.preset}-own`, 'opencode'), maker.preset).toBeUndefined();
        expect(await api.launchRefusal(`${maker.preset}-other`, 'opencode'), maker.preset).toBe(
          `OpenCode uses ${names[maker.preset]}'s own address, this login uses another one. To use OpenCode anyway, give its part a key of its own.`,
        );
        expect(await api.launchRefusal(`${maker.preset}-chosen`, 'opencode'), maker.preset).toBeUndefined();
      }
    } finally {
      await host.stop();
    }
  });

  test("a maker's second host is another address for OpenCode: the sentence names the maker, a key of its own starts", async () => {
    const hosts = SECOND_HOSTS.map(second => {
      const maker = MAKERS.find(entry => entry.preset === second.preset);
      if (maker === undefined) throw new Error(`no row for ${second.preset}`);
      return { second, maker };
    });
    const logins: Record<string, LoginFile> = {};
    for (const { second, maker } of hosts) {
      logins[`${second.preset}-second`] = oldLogin(maker, second.other) as unknown as LoginFile;
      logins[`${second.preset}-second-own-key`] = {
        ...(oldLogin(maker, second.other) as object),
        opencode: { env: { [maker.variable]: secretReference('MY_OWN_OPENCODE_KEY') } },
      } as unknown as LoginFile;
    }
    const host = await testHost({
      plugins: [owner, daemon],
      fakes: { gate: new FakeGate(), vault: emptyVault() },
      config: { logins },
    });
    try {
      const api = host.provided(LoginsPort);
      const names: Record<string, string> = { kimi: 'Kimi', minimax: 'MiniMax', baseten: 'Baseten' };
      for (const { second } of hosts) {
        expect(await api.launchRefusal(`${second.preset}-second`, 'opencode'), second.preset).toBe(
          `OpenCode uses ${names[second.preset]}'s own address, this login uses another one. To use OpenCode anyway, give its part a key of its own.`,
        );
        expect(await api.launchRefusal(`${second.preset}-second-own-key`, 'opencode'), second.preset).toBeUndefined();
        expect(await api.launchRefusal(`${second.preset}-second`, 'claude-code'), second.preset).toBeUndefined();
      }
    } finally {
      await host.stop();
    }
  });

  test('launchRefusal: another address is refused with its sentence; the own address and a half written by hand start', async () => {
    const [zai] = MAKERS;
    const host = await testHost({
      plugins: [owner, daemon],
      fakes: { gate: new FakeGate(), vault: emptyVault() },
      config: {
        logins: {
          'glm-own': oldLogin(zai) as unknown as LoginFile,
          'glm-other': oldLogin(zai, zai.other) as unknown as LoginFile,
          'glm-chosen': {
            ...(oldLogin(zai, zai.other) as object),
            opencode: { env: { ZHIPU_API_KEY: secretReference('MY_OWN_OPENCODE_KEY') } },
          } as unknown as LoginFile,
          'glm-preset-half': {
            ...(oldLogin(zai, zai.other) as object),
            opencode: { env: { ZHIPU_API_KEY: ZAI_KEY } },
          } as unknown as LoginFile,
          'glm-codex-alone': codexAlone('https://other.example.com/api/v1') as unknown as LoginFile,
          'glm-made-moved': madeAt(zai.other) as unknown as LoginFile,
          'glm-made-own': madeAt(undefined) as unknown as LoginFile,
          'deepseek-own': deepseekAt('https://api.deepseek.com/anthropic') as unknown as LoginFile,
          'deepseek-other': deepseekAt('https://other.example.com/anthropic') as unknown as LoginFile,
        },
      },
    });
    try {
      const api = host.provided(LoginsPort);
      expect(await api.launchRefusal('glm-own', 'opencode')).toBeUndefined();
      const sentence =
        "OpenCode uses Z.ai's own address, this login uses another one. To use OpenCode anyway, give its part a key of its own.";
      expect(await api.launchRefusal('glm-other', 'opencode')).toBe(sentence);
      expect(await api.launchRefusal('glm-preset-half', 'opencode')).toBe(sentence);
      expect(await api.launchRefusal('glm-codex-alone', 'opencode')).toBe(sentence);
      // a login as the preset makes it (several halves: Claude, Codex, Copilot, OpenCode) is asked the same way
      expect(await api.launchRefusal('glm-made-moved', 'opencode')).toBe(sentence);
      expect(await api.launchRefusal('glm-made-own', 'opencode')).toBeUndefined();
      expect(await api.launchRefusal('glm-chosen', 'opencode')).toBeUndefined();
      // a maker with no OpenCode half of its own, and the tool that talks to DeepSeek alone
      for (const tool of ['opencode', 'dsh', 'claude-code'])
        expect(await api.launchRefusal('deepseek-own', tool), tool).toBeUndefined();
      expect(await api.launchRefusal('deepseek-other', 'opencode')).toBe(sentence.replace('Z.ai', 'DeepSeek'));
      expect(await api.launchRefusal('deepseek-other', 'dsh')).toBe(
        "dsh uses DeepSeek's own address, this login uses another one. To use dsh, add a login at DeepSeek's own address.",
      );
      expect(await api.launchRefusal('deepseek-other', 'claude-code')).toBeUndefined();
    } finally {
      await host.stop();
    }
  });
});
