import { describe, expect, test } from 'bun:test';
import { definePort } from '../../../contract/define.ts';
import { definePlugin, implementDaemon } from '../../../manifest/index.ts';
import { missingFakeSentence } from '../../../testing/missing-fake.ts';
import { testHost } from '../../../testing/index.ts';

describe('missingFakeSentence', () => {
  test.each([
    ['asks.v2', 'StubAsksV2', 'packages/core/asks/contract/testing/v2.ts'],
    ['vault', 'FakeVault', 'packages/core/vault/contract/testing/index.ts'],
    ['ferrets', 'FakeFerrets', 'packages/core/ferrets/contract/testing/index.ts'],
    ['mailbox', 'FakeMailbox', 'packages/core/mailbox/contract/testing/index.ts'],
    ['gate', 'FakeGate', 'packages/core/gate/contract/testing/index.ts'],
  ])('a missing %s names its ready-made stub and where it lives', (token, stub, from) => {
    expect(missingFakeSentence('mcp', 'asks', token)).toBe(
      `testHost: mcp needs asks (${token}): pass fakes.asks = new ${stub}() from ${from}`,
    );
  });

  test('a port with no ready-made stub still says what to pass', () => {
    expect(missingFakeSentence('mcp', 'thing', 'other.port')).toBe(
      'testHost: mcp needs thing (other.port): pass a fake as fakes.thing, or a plugin that provides other.port',
    );
  });
});

describe('testHost with a needed port nobody provided', () => {
  test('refuses with the stub to pass', async () => {
    const Asks = definePort<{ ping(): void }>('asks.v2');
    const needer = implementDaemon(
      definePlugin({
        version: '5.0.0',
        api: 5,
        core: false,
        kinds: [],
        id: 'mcp',
        title: 'Mcp',
        needs: { asks: Asks },
      }),
      { build: () => ({}) },
    );

    await expect(testHost({ plugins: [needer] })).rejects.toThrow(
      'testHost: mcp needs asks (asks.v2): pass fakes.asks = new StubAsksV2() from packages/core/asks/contract/testing/v2.ts',
    );
  });
});
