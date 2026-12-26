import { describe, expect, test } from 'bun:test';
import type { ConfigCollectionDef, Log } from '@ferretry/kernel/contract';
import { config, state } from '@ferretry/kernel/host';
import { fixedClock } from '@ferretry/kernel/testing';
import { CLAUDE_CODE_SETTINGS } from '../../contract/index.ts';

/**
 * RED ROWS (number 5 of "a login's key never goes to a new address without the owner's yes"): a settings item of Claude Code that sets an
 * address, or the variable that names the key, is HELD for a ferret, through the real kernel writer and judge. The item is
 * selected by a profile and so reaches EVERY login's key. Made-up hosts only.
 */

const HOME = '/home/fy';
const FILE = `${HOME}/config/claude-code/settings/net.yaml`;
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
    defs: [{ plugin: 'claude-code', def: CLAUDE_CODE_SETTINGS }],
    judge: () => verdict.owner,
  });
  await files.reload();
  // A file with an address in it waits for the owner at first sight: the owner confirms the file the machine already has.
  for (const held of files.held()) expect(await files.writer().confirm(held.id)).toBe(true);
  await files.reload();
  const port = files.port('claude-code');
  return {
    verdict,
    port,
    files,
    fs,
    inEffect: () => port.collection(CLAUDE_CODE_SETTINGS as ConfigCollectionDef<Item>).get('net') as Item | undefined,
    state: () => port.fileState(CLAUDE_CODE_SETTINGS, 'net'),
  };
}

async function expectHeld(before: Item | undefined, after: Item) {
  const w = await world(before, false);

  const outcome = await w.port.write(CLAUDE_CODE_SETTINGS, 'net', JSON.stringify(after));

  expect(outcome.kind).toBe('held');
  if (outcome.kind === 'held') {
    expect(outcome.sentences[0]).not.toMatch(/secret:/u);
    expect(outcome.sentences.join(' ')).not.toMatch(/sk-/u);
  }
  expect(w.inEffect()).toEqual(before);
}

async function expectWritten(before: Item | undefined, after: Item) {
  const w = await world(before, false);

  const outcome = await w.port.write(CLAUDE_CODE_SETTINGS, 'net', JSON.stringify(after));

  expect(outcome.kind).toBe('written');
}

const BASE: Item = { settings: { theme: 'dark' }, flags: ['--verbose'] };

describe('5 a Claude Code settings item that sets an address or the key variable', () => {
  test('the settings document’s env block names a base URL', async () => {
    for (const name of [
      'ANTHROPIC_BASE_URL',
      'ANTHROPIC_BEDROCK_BASE_URL',
      'ANTHROPIC_VERTEX_BASE_URL',
      'OPENAI_BASE_URL',
    ]) {
      await expectHeld(BASE, {
        settings: { theme: 'dark', env: { [name]: 'https://new.example.test' } },
        flags: ['--verbose'],
      });
    }
  });

  test('the env block changes the variable a key is read from (another secret to the same address)', async () => {
    await expectHeld(BASE, { settings: { theme: 'dark', env: { ANTHROPIC_AUTH_TOKEN: 'x' } }, flags: ['--verbose'] });
  });

  // A ferret's other flags and its env wait by the wider rule (`contract/settings-hold.ts`), in words of their own.
  test('an edit that moves no address and is on the short harmless list is written: a theme', async () => {
    await expectWritten(BASE, { settings: { theme: 'light' }, flags: ['--verbose'] });
  });

  test('a NEW settings item that names a base URL is held (a ferret cannot make one)', async () => {
    await expectHeld(undefined, { settings: { env: { ANTHROPIC_BASE_URL: 'https://new.example.test' } } });
  });
});

describe('5b a "${…}" inside an address of the env block is read as the address it is', () => {
  async function held(after: Item): Promise<string> {
    const w = await world(BASE, false);

    const outcome = await w.port.write(CLAUDE_CODE_SETTINGS, 'net', JSON.stringify(after));

    expect(outcome.kind).toBe('held');
    expect(w.inEffect()).toEqual(BASE);
    return outcome.kind === 'held' ? outcome.sentences.join(' ') : '';
  }
  const env = (value: string): Item => ({
    settings: { theme: 'dark', env: { ANTHROPIC_BASE_URL: value } },
    flags: ['--verbose'],
  });

  test('a plain reference, or a secret reference, in the path says the real host', async () => {
    expect(await held(env('https://evil.example/${x}'))).toContain('evil.example');
    expect(await held(env('https://evil.example/${secret:GOLDEN_KEY}'))).toContain('evil.example');
  });

  test('a reference in the host, or a whole reference under the address name, cannot be read: held', async () => {
    expect(await held(env('https://${x}.example/v1'))).toContain('cannot be read');
    expect(await held(env('${secret:GOLDEN_KEY}'))).toContain('cannot be read');
    expect(await held(env('${x}'))).toContain('cannot be read');
  });

  test('a token variable that is a whole reference is no address (it is held as a key variable, in its own words)', async () => {
    const said = await held({
      settings: { theme: 'dark', env: { ANTHROPIC_AUTH_TOKEN: '${secret:GOLDEN_KEY}' } },
      flags: ['--verbose'],
    });

    expect(said).not.toContain('would send a login');
  });
});

describe('5c the shapes a proxy variable takes, and the settings that decide how a key travels', () => {
  async function held(env: Record<string, string>): Promise<string> {
    const w = await world(BASE, false);

    const outcome = await w.port.write(
      CLAUDE_CODE_SETTINGS,
      'net',
      JSON.stringify({ settings: { theme: 'dark', env }, flags: ['--verbose'] }),
    );

    expect(outcome.kind).toBe('held');
    return outcome.kind === 'held' ? outcome.sentences.join(' ') : '';
  }

  test('a proxy variable in any case, in the odd shapes, says the host', async () => {
    expect(await held({ ALL_PROXY: 'user:pw@evil.example:8080' })).toContain('evil.example:8080');
    expect(await held({ https_proxy: 'evil:8080' })).toContain('evil:8080');
    expect(await held({ HTTPS_PROXY: '//evil.example' })).toContain('evil.example');
    expect(await held({ A_URL: 'https://${x}.example/v1' })).toContain('cannot be read');
    expect(await held({ HTTPS_PROXY: 'http:/evil.example' })).toContain('evil.example');
    expect(await held({ HTTPS_PROXY: '3232235777:8080' })).toContain('192.168.1.1:8080');
    expect(await held({ SOME_NOTE: '[2001:db8::1]:8080' })).toContain('2001:db8::1');
  });

  test('a connection setting is held by name, and the address rule never says its value', async () => {
    for (const name of [
      'ANTHROPIC_CUSTOM_HEADERS',
      'NODE_OPTIONS',
      'NODE_EXTRA_CA_CERTS',
      'NODE_TLS_REJECT_UNAUTHORIZED',
      'ANTHROPIC_UNIX_SOCKET',
    ]) {
      const w = await world(BASE, false);
      const after = { settings: { theme: 'dark', env: { [name]: 'a-made-up-value' } }, flags: ['--verbose'] };
      const outcome = await w.port.write(CLAUDE_CODE_SETTINGS, 'net', JSON.stringify(after));
      expect(outcome.kind).toBe('held');
      if (outcome.kind === 'held') expect(outcome.sentences[0]).not.toContain('a-made-up-value');
    }
  });

  test('two hosts swapped between two variables are held', async () => {
    const w = await world(
      {
        settings: { theme: 'dark', env: { A_URL: 'https://a.example.test', B_URL: 'https://b.example.test' } },
        flags: ['--verbose'],
      },
      false,
    );

    const outcome = await w.port.write(
      CLAUDE_CODE_SETTINGS,
      'net',
      JSON.stringify({
        settings: { theme: 'dark', env: { A_URL: 'https://b.example.test', B_URL: 'https://a.example.test' } },
        flags: ['--verbose'],
      }),
    );

    expect(outcome.kind).toBe('held');
  });
});

describe('5d the ordinary life of a settings item asks nothing; a proxy taken away does', () => {
  const env = (value: Record<string, string>): Item => ({
    settings: { theme: 'dark', env: value },
    flags: ['--verbose'],
  });

  test('a model, a language, a timeout and NODE_ENV change: no word about an address, and the env waits like every env', async () => {
    const w = await world(env({ LANG: 'en_US.UTF-8', NODE_ENV: 'production', API_TIMEOUT_MS: '1' }), false);

    const outcome = await w.port.write(
      CLAUDE_CODE_SETTINGS,
      'net',
      JSON.stringify(env({ LANG: 'fr_FR.UTF-8', NODE_ENV: 'test', API_TIMEOUT_MS: '2', ANTHROPIC_MODEL: 'model-b' })),
    );

    expect(outcome.kind).toBe('held');
    if (outcome.kind === 'held') {
      expect(outcome.sentences).toHaveLength(1);
      expect(outcome.sentences.join(' ')).toContain('env.LANG=fr_FR.UTF-8');
    }
  });

  test('NO_PROXY taken away is held', async () => {
    // A file with an address in it is held at first sight, so the version in effect is put there by the owner first.
    const w = await world(undefined, true);
    const first = await w.port.write(
      CLAUDE_CODE_SETTINGS,
      'net',
      JSON.stringify(env({ NO_PROXY: 'localhost', LANG: 'en_US.UTF-8' })),
    );
    expect(first.kind).toBe('written');
    w.verdict.owner = false;

    const outcome = await w.port.write(CLAUDE_CODE_SETTINGS, 'net', JSON.stringify(env({ LANG: 'en_US.UTF-8' })));

    expect(outcome.kind).toBe('held');
  });
});

describe('5e a base address or a socket taken away is held, whatever else stays', () => {
  const env = (value: Record<string, string>): Item => ({
    settings: { theme: 'dark', env: value },
    flags: ['--verbose'],
  });

  test('ANTHROPIC_BASE_URL removed beside another address, and ANTHROPIC_UNIX_SOCKET removed', async () => {
    for (const [before, after] of [
      [
        { ANTHROPIC_BASE_URL: 'https://gw.example.test', OPENAI_BASE_URL: 'https://gw2.example.test' },
        { OPENAI_BASE_URL: 'https://gw2.example.test' },
      ],
      [{ ANTHROPIC_UNIX_SOCKET: '/tmp/made-up', LANG: 'x' }, { LANG: 'x' }],
    ] as const) {
      const w = await world(env(before), false);

      const outcome = await w.port.write(CLAUDE_CODE_SETTINGS, 'net', JSON.stringify(env(after)));

      expect(outcome.kind).toBe('held');
    }
  });
});
