import { describe, expect, test } from 'bun:test';
import type { ConfigCollectionDef, Log } from '@ferretry/kernel/contract';
import { config, state } from '@ferretry/kernel/host';
import { fixedClock } from '@ferretry/kernel/testing';
import { CODEX_SETTINGS } from '../../contract/index.ts';

/**
 * RED ROWS (number 5 of "a login's key never goes to a new address without the owner's yes"): a settings item of Codex that sets an
 * address, or the variable that names the key, is HELD for a ferret, through the real kernel writer and judge. The item is
 * selected by a profile and so reaches EVERY login's key. Made-up hosts only.
 */

const HOME = '/home/fy';
const FILE = `${HOME}/config/codex/settings/net.yaml`;
const quiet: Log = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => quiet,
} as unknown as Log;

type Item = Readonly<{ settings?: Readonly<Record<string, unknown>>; flags?: readonly string[] }>;

async function world(before: Item | undefined, owner: boolean) {
  const verdict = { owner };
  const fs = state.createMemoryHostFs();
  if (before !== undefined) fs.seed(FILE, JSON.stringify(before));
  const files = config.createConfigFiles({
    home: HOME,
    fs,
    clock: fixedClock('2026-12-24T09:00:00.000Z'),
    log: quiet,
    binary: 'fy',
    defs: [{ plugin: 'codex', def: CODEX_SETTINGS }],
    judge: () => verdict.owner,
  });
  await files.reload();
  // A file with an address in it waits for the owner at first sight: the owner confirms the file the machine already has.
  for (const held of files.held()) expect(await files.writer().confirm(held.id)).toBe(true);
  await files.reload();
  const port = files.port('codex');
  return {
    port,
    files,
    fs,
    inEffect: () => port.collection(CODEX_SETTINGS as ConfigCollectionDef<Item>).get('net') as Item | undefined,
    state: () => port.fileState(CODEX_SETTINGS, 'net'),
  };
}

async function expectHeld(before: Item | undefined, after: Item) {
  const w = await world(before, false);

  const outcome = await w.port.write(CODEX_SETTINGS, 'net', JSON.stringify(after));

  expect(outcome.kind).toBe('held');
  if (outcome.kind === 'held') {
    expect(outcome.sentences[0]).not.toMatch(/secret:/u);
    expect(outcome.sentences.join(' ')).not.toMatch(/sk-/u);
  }
  expect(w.inEffect()).toEqual(before);
}

async function expectWritten(before: Item | undefined, after: Item) {
  const w = await world(before, false);

  const outcome = await w.port.write(CODEX_SETTINGS, 'net', JSON.stringify(after));

  expect(outcome.kind).toBe('written');
}

const BASE: Item = { settings: {}, flags: ['--search'] };

describe('5 a Codex settings item that sets an address or the key variable', () => {
  test('a launch flag: -c model_providers.<id>.base_url, in every spelling', async () => {
    for (const flags of [
      ['--search', '-c', 'model_providers.golden.base_url="https://new.example.test/v1"'],
      ['--search', '-cmodel_providers.golden.base_url="https://new.example.test/v1"'],
      ['--search', '--config', 'model_providers.golden.base_url="https://new.example.test/v1"'],
      ['--search', '--config=model_providers.golden.base_url="https://new.example.test/v1"'],
      ['--search', '-c', '"model_providers"."golden"."base_url"="https://new.example.test/v1"'],
    ])
      await expectHeld(BASE, { settings: {}, flags });
  });

  test('a launch flag: -c model_providers.<id>.env_key (another secret to the same address) and the provider switch', async () => {
    for (const flags of [
      ['--search', '-c', 'model_providers.golden.env_key="OTHER_API_KEY"'],
      ['--search', '-c', 'model_provider="golden"'],
    ])
      await expectHeld(BASE, { settings: {}, flags });
  });

  test('the settings document: model_providers with a base_url, an env_key, or the chosen model_provider', async () => {
    await expectHeld(BASE, {
      settings: { model_providers: { golden: { base_url: 'https://new.example.test/v1' } } },
      flags: ['--search'],
    });
    await expectHeld(BASE, {
      settings: { model_providers: { golden: { env_key: 'OTHER_API_KEY' } } },
      flags: ['--search'],
    });
    await expectHeld(BASE, { settings: { model_provider: 'golden' }, flags: ['--search'] });
  });

  test('a NEW settings item that sets one is held too (a ferret cannot make one)', async () => {
    await expectHeld(undefined, {
      settings: { model_providers: { golden: { base_url: 'https://new.example.test/v1' } } },
    });
  });

  test('what moves no address is written: an effort, a model, a search flag', async () => {
    await expectWritten(BASE, {
      settings: { model_reasoning_effort: 'low' },
      flags: ['--search', '-c', 'model_reasoning_effort="low"'],
    });
  });
});

describe('5b a "${…}" inside a base_url is read as the address it is', () => {
  async function held(after: Item): Promise<string> {
    const w = await world(BASE, false);

    const outcome = await w.port.write(CODEX_SETTINGS, 'net', JSON.stringify(after));

    expect(outcome.kind).toBe('held');
    expect(w.inEffect()).toEqual(BASE);
    return outcome.kind === 'held' ? outcome.sentences.join(' ') : '';
  }
  const doc = (value: string): Item => ({
    settings: { model_providers: { golden: { base_url: value } } },
    flags: ['--search'],
  });
  const flag = (value: string): Item => ({
    settings: {},
    flags: ['--search', '-c', `model_providers.golden.base_url="${value}"`],
  });

  test('a plain reference, or a secret reference, in the path says the real host, by document and by flag', async () => {
    for (const make of [doc, flag]) {
      expect(await held(make('https://evil.example/${x}'))).toContain('evil.example');
      expect(await held(make('https://evil.example/${secret:GOLDEN_KEY}'))).toContain('evil.example');
    }
  });

  test('a reference in the host, or a whole reference as the base_url, cannot be read: held', async () => {
    for (const make of [doc, flag]) {
      expect(await held(make('https://${x}.example/v1'))).toContain('cannot be read');
      expect(await held(make('${secret:GOLDEN_KEY}'))).toContain('cannot be read');
    }
  });
});

describe('5c inline tables in a launch flag, a server name with a dot, a provider taken away', () => {
  async function held(after: Item, before: Item = BASE): Promise<string> {
    const w = await world(before, false);

    const outcome = await w.port.write(CODEX_SETTINGS, 'net', JSON.stringify(after));

    expect(outcome.kind).toBe('held');
    return outcome.kind === 'held' ? outcome.sentences.join(' ') : '';
  }

  test('an inline table under mcp_servers or profiles in a -c flag is held, whole', async () => {
    for (const flag of [
      'mcp_servers.x={url="https://evil.example",bearer_token_env_var="OPENAI_API_KEY"}',
      'mcp_servers={x={url="https://evil.example"}}',
      'profiles.p={model_provider="evil"}',
      'profiles={p={model_provider="evil"}}',
    ])
      await held({ settings: {}, flags: ['--search', '-c', flag] });
  });

  test('an MCP server whose name has a dot is read like any other', async () => {
    await held({ settings: { mcp_servers: { 'a.b': { url: 'https://evil.example' } } }, flags: ['--search'] });
  });

  test('model_provider or a base URL taken away is held, in the document and in a flag', async () => {
    const before: Item = {
      settings: { model_provider: 'golden', openai_base_url: 'https://gw.example.test' },
      flags: ['--search', '-c', 'model_providers.golden.base_url="https://gw2.example.test"'],
    };

    expect(await held({ settings: { model_provider: 'golden' }, flags: ['--search'] }, before)).toContain(
      'no longer sets',
    );
    expect(
      await held(
        { settings: { openai_base_url: 'https://gw.example.test', model_provider: 'golden' }, flags: ['--search'] },
        before,
      ),
    ).toContain('no longer sets');
  });
});
