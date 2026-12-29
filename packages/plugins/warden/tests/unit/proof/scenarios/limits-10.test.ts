import { expect } from 'bun:test';
import type { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import type { LaunchPart, LaunchSpec } from '@ferretry/core-ferrets/contract';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { SecretName } from '@ferretry/core-vault/contract';
import {
  EMPTY_MCP_SIGN_IN_ASKS,
  mcpOAuthSecretNames,
  type McpItem,
  type McpSignInAsksFile,
} from '@ferretry/plugin-mcp/contract';
import { signInAsksFeature } from '../../../../../mcp/daemon/features/sign-in-asks/index.ts';
import { McpLaunchParts } from '../../../../../mcp/daemon/lib/launch-parts.ts';
import { wardenAsks } from '../../../support/asks.ts';
import { exactlyOneRequest, expectOwnerHeard, OwnerSink } from '../owner-sink.ts';
import { proofScenario, proofTest } from '../proof-kit.ts';

/**
 * Case limits-10, "MCP token breaks starts" (site-warden limits.mdx). Test: "an MCP server with no token. The ferret
 * starts; one request." In 5.0 a missing MCP token never blocks a start: the launch leaves that one server out and the
 * "Sign in again" request is raised once, whatever the number of starts.
 *
 * The launch parts and the request reconciler are MCP's real ones (`McpLaunchParts`, `signInAsksFeature` over the real
 * Asks stub). Only the edges are stood in for: the Vault's held names, the state file, and the sign-in store's answer to
 * "which servers need a sign-in" (a server with no access token held).
 */

const LINEAR = 'https://linear.example.test/mcp';
const DOCS = 'https://docs.example.test/mcp';
const ITEMS: ReadonlyMap<string, McpItem> = new Map<string, McpItem>([
  ['linear', { url: LINEAR, auth: 'oauth' }],
  ['docs', { url: DOCS, auth: 'oauth' }],
]);
const LINEAR_ACCESS = mcpOAuthSecretNames('linear', LINEAR).access;
const DOCS_ACCESS = mcpOAuthSecretNames('docs', DOCS).access;

const specFor = (harness: 'claude-code' | 'codex', ferret: string): Omit<LaunchSpec, 'parts'> =>
  ({
    ferret: ferretId(ferret),
    runtime: `${harness}-default`,
    name: ferret,
    role: 'lead',
    harness,
    folder: '/work/app',
    home: `/homes/${harness}/${ferret}`,
    instructions: [],
  }) as unknown as Omit<LaunchSpec, 'parts'>;

const mcpNames = (parts: readonly LaunchPart[]): readonly string[] =>
  parts.flatMap(part => (part.kind === 'mcp' ? [part.name] : []));

/** One machine: a Vault that holds names, the request file on disk, and Asks. A restart builds a new daemon over the same three. */
function machine(asks: ReturnType<StubAsksV2Store['view']>) {
  const held = new Set<SecretName>([DOCS_ACCESS]);
  let file: McpSignInAsksFile = EMPTY_MCP_SIGN_IN_ASKS;
  const state = {
    read: async () => ({ ok: true, value: file }),
    write: async (_definition: unknown, next: McpSignInAsksFile) => {
      file = next;
    },
  };
  /** The sign-in store's answer, for the one fact the launch also reads: an OAuth server whose access token is not held. */
  const needs = async () =>
    [...ITEMS]
      .filter(([name, item]) => item.auth === 'oauth' && !held.has(mcpOAuthSecretNames(name, item.url!).access))
      .map(([server]) => ({ server, generation: 'unsigned', reason: 'no-token' as const }));
  const boot = () => {
    const requests = signInAsksFeature({
      kernel: { state, log: { warn: () => undefined } } as never,
      asks: () => asks,
      desired: needs,
      nameOf: server => server,
    });
    const launch = new McpLaunchParts({
      client: 'fy',
      items: () => ITEMS,
      held: async () => new Set(held),
      renewal: { refreshForLaunch: async () => undefined },
      mcpFormat: harness => (harness === 'codex' ? 'toml' : harness === 'claude-code' ? 'json' : undefined),
      layered: async () => new Set(ITEMS.keys()),
      signIn: requests,
    });
    return { requests, launch };
  };
  return { boot, held };
}

/** The debounced trigger runs on the next tick; `retry` then waits for the serialized pass that follows it. */
const settle = async (requests: { retry(): Promise<void> }): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, 0));
  await requests.retry();
};

proofScenario('limits-10', 'MCP token breaks starts', () => {
  proofTest(
    'should start a Claude and a Codex ferret without the server that has no token, raise one sign-in request across starts and a restart, and close it when the sign-in finishes',
    async () => {
      const sink = new OwnerSink();
      const { store, asks } = wardenAsks();
      const world = machine(store.view('mcp'));
      const open = (): number => [...store.asks.values()].filter(ask => ask.full.state === 'open').length;
      let daemon = world.boot();

      // 1. Both starts are produced, carry the healthy server, and leave the other out.
      const claude = await daemon.launch.parts(specFor('claude-code', 'f1'));
      const codex = await daemon.launch.parts(specFor('codex', 'f2'));
      expect(mcpNames(claude)).toEqual(['docs']);
      expect(mcpNames(codex)).toEqual(['docs']);

      // 2. One request after both starts, after a third, and after a daemon restart.
      await settle(daemon.requests);
      expect([store.asks.size, open()]).toEqual([1, 1]);
      expect(mcpNames(await daemon.launch.parts(specFor('claude-code', 'f3')))).toEqual(['docs']);
      await settle(daemon.requests);
      expect([store.asks.size, open()]).toEqual([1, 1]);
      daemon = world.boot();
      await daemon.requests.retry();
      expect(mcpNames(await daemon.launch.parts(specFor('codex', 'f4')))).toEqual(['docs']);
      await settle(daemon.requests);
      expect([store.asks.size, open()]).toEqual([1, 1]);

      // 3. The sign-in finishes: the request closes and the next launch carries the server.
      world.held.add(LINEAR_ACCESS);
      daemon.requests.signedIn('linear');
      await settle(daemon.requests);
      expect(open()).toBe(0);
      expect(store.asks.size).toBe(1);
      expect(mcpNames(await daemon.launch.parts(specFor('claude-code', 'f5')))).toEqual(['docs', 'linear']);
      expect(mcpNames(await daemon.launch.parts(specFor('codex', 'f6')))).toEqual(['docs', 'linear']);
      await settle(daemon.requests);
      expect(store.asks.size).toBe(1);

      // The one request the owner ever heard (it is closed now, and a closed one was still heard).
      await sink.fromAsks(asks);
      expectOwnerHeard(sink, exactlyOneRequest('task'));
    },
  );
});
