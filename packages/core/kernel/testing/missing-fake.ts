/**
 * What a test host says when a plugin under test `needs` a port nobody provided and the test passed no fake.
 *
 * The kernel cannot import a core port's stub (every core package depends on the kernel, so that import would be a
 * cycle), and a silent default stub would hide a real wiring bug — a plugin that forgot its provider would still pass.
 * So the sentence names the port, its token AND the ready-made stub with its import path as text, and the test adds it.
 */

/** A core port's token name → the ready-made stub (class and the file that exports it). */
const READY_MADE_STUBS: Readonly<Record<string, { readonly stub: string; readonly from: string }>> = {
  'asks.v2': { stub: 'StubAsksV2', from: 'packages/core/asks/contract/testing/v2.ts' },
  vault: { stub: 'FakeVault', from: 'packages/core/vault/contract/testing/index.ts' },
  ferrets: { stub: 'FakeFerrets', from: 'packages/core/ferrets/contract/testing/index.ts' },
  mailbox: { stub: 'FakeMailbox', from: 'packages/core/mailbox/contract/testing/index.ts' },
  gate: { stub: 'FakeGate', from: 'packages/core/gate/contract/testing/index.ts' },
};

/** `testHost: mcp needs asks (asks.v2): pass fakes.asks = new StubAsksV2() from packages/core/asks/contract/testing/v2.ts`. */
export function missingFakeSentence(plugin: string, field: string, tokenName: string): string {
  const ready = READY_MADE_STUBS[tokenName];
  const head = `testHost: ${plugin} needs ${field} (${tokenName}): pass`;
  return ready === undefined
    ? `${head} a fake as fakes.${field}, or a plugin that provides ${tokenName}`
    : `${head} fakes.${field} = new ${ready.stub}() from ${ready.from}`;
}
