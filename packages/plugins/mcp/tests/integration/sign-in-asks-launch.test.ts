import { describe, expect, test } from 'bun:test';
import type { KnownHarnessKey, LaunchSpec } from '@ferretry/core-ferrets/contract';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import type { SecretName } from '@ferretry/core-vault/contract';
import type { RuntimeId } from '@ferretry/plugin-runtimes/contract';
import {
  type McpItem,
  mcpOAuthSecretNames,
  type McpSignInAsksFile,
  EMPTY_MCP_SIGN_IN_ASKS,
} from '../../contract/index.ts';
import { signInAsksFeature } from '../../daemon/features/sign-in-asks/index.ts';
import { McpLaunchParts } from '../../daemon/lib/launch-parts.ts';

/**
 * CASE 10 AND 11 OF limits.mdx, with the real launch, the real request and a real Asks store (the conformance stub the Asks suite runs):
 * a server with no token never blocks a start, and its request is raised once, however many launches follow and whatever a daemon
 * restart does; a sign-in that finishes withdraws it, and a later refusal asks again. Fake hosts and names only.
 */
const SERVER = 'https://mcp.example.test/mcp';
const NAMES = mcpOAuthSecretNames('linear', SERVER);
const ITEMS: ReadonlyMap<string, McpItem> = new Map([
  ['linear', { url: SERVER, auth: 'oauth' }],
  ['lint', { command: 'npx', args: ['lint-mcp'] }],
]);

function machine(loseRaiseAcknowledgement = false) {
  const store = new StubAsksV2Store();
  let file: McpSignInAsksFile = EMPTY_MCP_SIGN_IN_ASKS;
  let held: readonly SecretName[] = [];
  let generation = 0;
  let refused = false;
  const state = {
    read: async () => ({ ok: true, value: file }),
    write: async (_def: unknown, value: McpSignInAsksFile) => {
      if (loseRaiseAcknowledgement && Object.keys(value.open).length > 0) {
        loseRaiseAcknowledgement = false;
        throw new Error('daemon stopped after Asks accepted the raise');
      }
      file = value;
    },
  };
  /** One daemon: its launch source and its request, over the machine's one ledger file and one Asks store. */
  const boot = () => {
    const signIn = signInAsksFeature({
      kernel: { clock: { nowMs: () => 1_000 }, log: { warn: () => undefined }, state } as never,
      asks: () => store.view('mcp'),
      desired: async () =>
        held.includes(NAMES.access) && !refused
          ? []
          : [{ server: 'linear', generation: String(generation), reason: refused ? 'refused' : 'no-token' }],
      nameOf: server => server,
    });
    const launch = new McpLaunchParts({
      client: 'fy',
      items: () => ITEMS,
      held: async () => new Set(held),
      renewal: { refreshForLaunch: async () => undefined },
      mcpFormat: () => 'json',
      layered: async () => new Set(ITEMS.keys()),
      wrappers: { endpoint: async () => 'http://127.0.0.1:41000/w/x' },
      signIn,
    });
    const start = async (ferret: string) =>
      await launch.parts({
        ferret: ferretId(ferret),
        runtime: 'rt' as RuntimeId,
        name: 'one',
        role: 'lead',
        harness: 'claude-code' as KnownHarnessKey,
        folder: '/work/app',
        home: '/homes/f1',
        instructions: [],
      } as unknown as Omit<LaunchSpec, 'parts'>);
    return { signIn, start };
  };
  const open = () => [...store.asks.values()].filter(ask => ask.full.state === 'open');
  return {
    store,
    boot,
    refuse: () => {
      refused = true;
    },
    sign: (names: readonly SecretName[]) => {
      held = names;
      generation++;
      refused = false;
    },
    open,
    ledger: () => file,
  };
}

const settle = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 10));

describe('a server with no token', () => {
  test('recovers an accepted raise after losing its id, without creating another request to withdraw it', async () => {
    const m = machine(true);
    const daemon = m.boot();
    await daemon.start('f1');
    await settle();
    expect(m.open()).toHaveLength(1);
    expect(m.ledger().open).toEqual({});
    m.sign([NAMES.access]);
    await m.boot().signIn.retry();
    expect(m.open()).toHaveLength(0);
    expect(m.store.asks.size).toBe(1);
    expect(m.ledger().open).toEqual({});
  });
  test('never blocks a start, and exactly one request exists after three launches and a daemon restart', async () => {
    const m = machine();
    const first = m.boot();
    for (const ferret of ['f1', 'f2', 'f3']) {
      const parts = await first.start(ferret);
      // The ferret STARTS: the launch resolves with the server absent and every other server present.
      expect(JSON.stringify(parts)).not.toContain('mcp.example.test');
      expect(JSON.stringify(parts)).toContain('lint-mcp');
    }
    await settle();
    // The daemon restarts: a new launch source over the same ledger and the same Asks store.
    await m.boot().start('f4');
    await settle();
    expect(m.open()).toHaveLength(1);
    expect(m.store.asks.size).toBe(1);
    const ask = [...m.store.asks.values()][0]!.full;
    expect(ask.title).toBe('Sign in again: linear');
    expect(JSON.stringify(ask)).not.toMatch(/Bearer|token=|mcp\.example\.test/u);
  });

  test('a sign-in withdraws the request, and a later refusal is a new episode with a new request', async () => {
    const m = machine();
    const daemon = m.boot();
    await daemon.start('f1');
    await settle();
    expect(m.open()).toHaveLength(1);
    // The sign-in finishes (the route calls this), and from then on the launch carries the server.
    m.sign([NAMES.access]);
    daemon.signIn.signedIn('linear');
    await daemon.signIn.retry();
    expect(m.open()).toHaveLength(0);
    expect(JSON.stringify(await daemon.start('f2'))).toContain('/w/x');
    // The provider later refuses a renewal: a new episode, a new request.
    m.refuse();
    daemon.signIn.refused('linear');
    await settle();
    expect(m.open()).toHaveLength(1);
    expect(m.store.asks.size).toBe(2);
    // A second refusal in the same episode asks nothing.
    daemon.signIn.refused('linear');
    await settle();
    expect(m.store.asks.size).toBe(2);
  });
});
