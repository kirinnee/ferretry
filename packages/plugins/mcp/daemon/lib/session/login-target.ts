/**
 * The login half of "add a server for one ferret" (R-0351, R-0352): the runtime a ferret launches on, the profile that
 * runtime launches with, and the two reviewed writes — the MCP item (`config/mcp/<name>.yaml`, this plugin's own file,
 * written through the kernel's config writer) and the one `mcp/<name>` layer in that profile (Runtimes' act, which
 * edits only the profile files that name it). No plugin writes another plugin's file, and Runtimes judges the caller.
 */
import type { ConfigWriteOutcome } from '@ferretry/kernel/contract';
import type { ProfileLayerOutcome, RuntimeId, RuntimesApi } from '@ferretry/plugin-runtimes/contract';
import type { McpItem } from '../../../contract/index.ts';
import { type McpLoginProfile, type McpLoginTarget, SessionMcpRefusal } from './service.ts';

/** What the login target reads of Runtimes: the runtime, the profiles and the one layer act. */
type LoginRuntimes = Pick<RuntimesApi, 'get' | 'profiles' | 'changeProfileLayers'>;

export interface LoginTargetDeps {
  /** Runtimes, when that plugin is on; `undefined` makes every login add refuse in words (`mcp_runtime_unknown`). */
  readonly runtimes: () => LoginRuntimes | undefined;
  /** Whether `config/mcp/<name>.yaml` holds an item now. */
  readonly hasItem: (name: string) => boolean;
  /** This plugin's own item file, through the kernel's config writer. `ifMatch: 'absent'` is a create. */
  readonly writeItem: (
    name: string,
    patch: Readonly<Record<string, unknown>>,
    ifMatch: 'absent' | undefined,
  ) => Promise<ConfigWriteOutcome>;
  /** The sentences of an edit of `config/mcp/<name>.yaml` that waits for the owner, or `undefined` when none does. */
  readonly held: (name: string) => readonly string[] | undefined;
  /** Takes back the item this add just created: only while the file is still the one the add wrote (`ifMatch`). */
  readonly removeItem: (name: string, ifMatch: string) => Promise<ConfigWriteOutcome>;
}

/** The keys that SAY what a server is: a replaced item loses the old ones, so a url never keeps a stale command. */
const DEFINITION_KEYS = ['command', 'args', 'env', 'url', 'auth', 'oauth'] as const;

const NO_RUNTIMES = 'No runtime can be asked about on this machine yet, so there is no login to add the server to.';

/** The item as a config patch: what it names, and an explicit `undefined` for every definition key it does not. */
function patchOf(item: McpItem): Readonly<Record<string, unknown>> {
  const patch: Record<string, unknown> = {};
  for (const key of DEFINITION_KEYS) patch[key] = item[key];
  // Where the server is carried, not what it is: only a machine add sets it, and a login add that replaces the item keeps it.
  if (item.everywhere !== undefined) patch.everywhere = item.everywhere;
  return patch;
}

/** An item edit that waits for the owner: not in effect, and the profile was not changed. */
const heldRefusal = (sentences: readonly string[]): SessionMcpRefusal =>
  new SessionMcpRefusal(
    409,
    'mcp_change_held',
    `The server is not in effect and the profile was not changed: the owner has to confirm it first. ${sentences.join(' ')}`.trim(),
  );

function itemRefusal(
  outcome: Exclude<ConfigWriteOutcome, { readonly kind: 'written' }>,
  waiting: readonly string[] | undefined,
): SessionMcpRefusal {
  if (outcome.kind === 'held') return heldRefusal(outcome.sentences);
  // A retry against an edit still waiting for the owner is that same answer, not "preview again" (which says the same).
  if (outcome.kind === 'conflict' && waiting !== undefined) return heldRefusal(waiting);
  if (outcome.kind === 'conflict')
    return new SessionMcpRefusal(409, 'mcp_item_changed', 'This server changed since you looked. Preview again.');
  const issues = 'issues' in outcome ? outcome.issues.map(issue => `${issue.path}: ${issue.message}`).join(' ') : '';
  return new SessionMcpRefusal(409, 'mcp_item_refused', `The server was not written. ${issues}`.trim());
}

function layerRefusal(outcome: Exclude<ProfileLayerOutcome, { readonly kind: 'written' }>): SessionMcpRefusal {
  if (outcome.kind === 'held')
    return new SessionMcpRefusal(
      409,
      'mcp_change_held',
      `The profile change is held for the owner to confirm: ${outcome.sentence}`,
    );
  if (outcome.kind === 'conflict')
    return new SessionMcpRefusal(
      409,
      'mcp_profile_changed',
      `The profile ${outcome.profile} changed since you looked. Preview again.`,
    );
  return new SessionMcpRefusal(409, 'mcp_profile_refused', outcome.sentence);
}

/** Adds one `mcp/<name>` layer to one profile under the caller's standing; anything but written is a refusal. */
export async function addLayer(
  runtimes: Pick<RuntimesApi, 'changeProfileLayers'>,
  profile: McpLoginProfile,
  layer: string,
  governance: unknown,
): Promise<void> {
  const outcome = await runtimes.changeProfileLayers(
    { kind: 'add', profile: profile.name, layer: layer as `mcp/${string}`, ifMatch: profile.etag },
    governance,
  );
  if (outcome.kind !== 'written') throw layerRefusal(outcome);
}

/** {@link McpLoginTarget} over Runtimes (reads and the layer act) and this plugin's own item file. */
export function runtimesLoginTarget(deps: LoginTargetDeps): McpLoginTarget {
  const runtimes = (): LoginRuntimes => {
    const held = deps.runtimes();
    if (held === undefined) throw new SessionMcpRefusal(409, 'mcp_runtime_unknown', NO_RUNTIMES);
    return held;
  };
  return {
    runtime: async name => {
      const found = await deps.runtimes()?.get(name as RuntimeId);
      return found === undefined ? undefined : { name: found.id, profile: found.profile };
    },
    profile: async name => {
      const found = (await deps.runtimes()?.profiles())?.find(profile => profile.name === name);
      return found === undefined ? undefined : { name: found.name, layers: found.layers, etag: found.etag };
    },
    hasItem: async name => deps.hasItem(name),
    putItem: async (name, item, create) => {
      const outcome = await deps.writeItem(name, patchOf(item), create ? 'absent' : undefined);
      if (outcome.kind !== 'written') throw itemRefusal(outcome, deps.held(name));
      return outcome.etag;
    },
    removeItem: async (name, etag) => (await deps.removeItem(name, etag)).kind === 'written',
    layerProfile: async (profile, layer, governance) => await addLayer(runtimes(), profile, layer, governance),
  };
}
