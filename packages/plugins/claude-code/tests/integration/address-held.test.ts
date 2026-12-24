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
  const port = files.port('claude-code');
  return {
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
  if (outcome.kind === 'held') expect(outcome.sentences.join(' ')).not.toMatch(/secret:|sk-/u);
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

  test('a proxy-free edit that moves no address is written: a theme, a verbose flag', async () => {
    await expectWritten(BASE, { settings: { theme: 'light' }, flags: ['--verbose', '--debug'] });
  });

  test('a NEW settings item that names a base URL is held (a ferret cannot make one)', async () => {
    await expectHeld(undefined, { settings: { env: { ANTHROPIC_BASE_URL: 'https://new.example.test' } } });
  });
});
