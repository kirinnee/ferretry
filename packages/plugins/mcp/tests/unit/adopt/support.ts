import type { ConfigWriteOutcome } from '@ferretry/kernel/contract';
import type { McpItem } from '../../../contract/index.ts';
import { type AdoptFound, McpAdoptService } from '../../../daemon/lib/adopt/service.ts';
import type { McpDeclaration } from '../../../daemon/lib/inventory/declarations.ts';
import type { McpChallenge } from '../../../daemon/lib/probe-challenge.ts';
import { type McpLoginProfile, SessionMcpRefusal } from '../../../daemon/lib/session/service.ts';

/** A made-up value in the shape of a provider key, built here so that no file holds one. */
export const fakeKey = (letter: string): string => ['sk', 'fake', letter.repeat(8), 'Q7w2Zp9Lm4'].join('-');
export const KEY = fakeKey('a');

/** A caller that may do anything; `refusal` makes one that may not add secrets. */
export const OWNER = { governed: false, decide: () => ({ allowed: true, refusal: 'granted' }) };
export const refused = (refusal: string) => ({ governed: true, decide: () => ({ allowed: false, refusal }) });

export const command = (
  name: string,
  env: Record<string, string> = {},
  args: readonly string[] = ['acme-server'],
): McpDeclaration => ({ name, transport: 'stdio', command: 'npx', args, env });

export const address = (
  name: string,
  url: string,
  extra: Partial<Extract<McpDeclaration, { transport: 'http' | 'sse' }>> = {},
): McpDeclaration => ({ name, transport: 'http', url, headers: {}, ...extra });

export const repoServer = (declaration: McpDeclaration, extra: Partial<AdoptFound> = {}): AdoptFound => ({
  from: 'repo',
  name: declaration.name,
  file: '/work/app/.mcp.json',
  repo: 'app',
  declaration,
  ...extra,
});

export interface World {
  readonly servers: AdoptFound[];
  readonly items: Map<string, McpItem>;
  readonly profiles: McpLoginProfile[];
  readonly secrets: Map<string, string>;
  readonly writes: { name: string; patch: Readonly<Record<string, unknown>>; create: boolean }[];
  readonly layered: { profile: string; layer: string }[];
  readonly removedItems: string[];
  /** What the next writes answer, in order; then `written`. */
  outcomes: (ConfigWriteOutcome | Error)[];
  /** What layering one profile throws, by profile. */
  layerFails: Map<string, Error>;
  waiting: readonly string[] | undefined;
  challenge: McpChallenge;
  removeItem: boolean;
  secretFails: Error | undefined;
  /** The absolute paths this machine has. */
  readonly paths: Set<string>;
}

export function world(start: Partial<Pick<World, 'servers' | 'profiles'>> = {}) {
  const state: World = {
    servers: start.servers ?? [],
    items: new Map(),
    profiles: start.profiles ?? [],
    secrets: new Map(),
    writes: [],
    layered: [],
    removedItems: [],
    outcomes: [],
    layerFails: new Map(),
    waiting: undefined,
    challenge: 'open',
    removeItem: true,
    paths: new Set(),
    secretFails: undefined,
  };
  const service = new McpAdoptService({
    key: new Uint8Array(32).fill(7),
    found: async () => ({ servers: state.servers, problems: ['/work/app/.codex/config.toml: not read'] }),
    items: () => state.items,
    redact: async text => text,
    profiles: async () => state.profiles,
    layer: async (profile, layer) => {
      const failure = state.layerFails.get(profile.name);
      if (failure !== undefined) throw failure;
      state.layered.push({ profile: profile.name, layer });
    },
    write: async (name, patch, create) => {
      state.writes.push({ name, patch, create });
      const outcome = state.outcomes.shift() ?? { kind: 'written' as const, etag: 'e1', loosened: [] };
      if (outcome instanceof Error) throw outcome;
      if (outcome.kind === 'written') state.items.set(name, { ...state.items.get(name), ...patch } as McpItem);
      return outcome;
    },
    waiting: () => state.waiting,
    remove: async name => {
      state.removedItems.push(name);
      if (state.removeItem) state.items.delete(name);
      return state.removeItem;
    },
    secrets: {
      create: async (name, value) => {
        if (state.secretFails !== undefined) throw state.secretFails;
        if (state.secrets.has(name)) return 'exists';
        state.secrets.set(name, value);
        return 'stored';
      },
      filedSame: async (name, value) => state.secrets.get(name) === value,
      remove: async name => {
        state.secrets.delete(name);
      },
    },
    exists: async path => state.paths.has(path),
    probe: { challenge: async () => state.challenge },
  });
  return { state, service };
}

export const profile = (name: string, layers: string[] = []): McpLoginProfile => ({ name, layers, etag: `${name}-1` });

export async function refusalOf(work: Promise<unknown>): Promise<SessionMcpRefusal> {
  const error = await work.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  if (!(error instanceof SessionMcpRefusal)) throw new Error(`expected a refusal, got ${String(error)}`);
  return error;
}

/** The id of the one row with this name (and source). */
export async function idOf(service: McpAdoptService, name: string, from = 'repo'): Promise<string> {
  const row = (await service.list()).candidates.find(entry => entry.name === name && entry.from === from);
  if (row === undefined) throw new Error(`no row ${name}`);
  return row.id;
}
