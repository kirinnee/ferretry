/**
 * Stored servers: every `config/mcp/<name>.yaml`, who has it, turning it on or off, and always loading it. A yes is
 * bound to the digest of the item as it was shown, and only `everywhere`, `pinned` and the profile layers are written.
 */
import type { RuntimesApi } from '@ferretry/plugin-runtimes/contract';
import type { ConfigWriteOutcome } from '@ferretry/kernel/contract';
import type { McpItem } from '../../../contract/index.ts';
import type { McpStoredList, McpStoredServer, McpStoredUsed, McpStoredUseRequest } from '../../../contract/stored.ts';
import { declarationOfItem, itemDigest, type ShownCandidate } from '../adopt/service.ts';
import type { McpDeclaration } from '../inventory/declarations.ts';
import { type McpLoginProfile, SessionMcpRefusal } from '../session/service.ts';
import { originLine } from './origin.ts';

const CHANGED = 'This changed since you looked. Read the list again.';

export interface McpStoredDeps {
  /** The same private key the adopt list's ids are made under. */
  readonly key: Uint8Array;
  items(): ReadonlyMap<string, McpItem>;
  /** `undefined`: the Runtimes plugin is off. */
  profiles(): Promise<readonly McpLoginProfile[] | undefined>;
  show(declaration: McpDeclaration): Promise<ShownCandidate>;
  /** The config etag of the item's file on disk right now. */
  etag(name: string): Promise<string>;
  /** The sentences of a write of this item that waits for the owner. */
  waiting(name: string): readonly string[] | undefined;
  write(name: string, patch: Readonly<Record<string, unknown>>, ifMatch: string): Promise<ConfigWriteOutcome>;
  /** Adds `mcp/<name>` to one profile under the caller's standing; throws a `SessionMcpRefusal`. */
  layer(profile: McpLoginProfile, layer: string, governance: unknown): Promise<void>;
  /** Takes `mcp/<name>` out of every profile that names it. */
  unlayer(layer: string, governance: unknown): ReturnType<RuntimesApi['changeProfileLayers']>;
}

const carrying = (profiles: readonly McpLoginProfile[], name: string): string[] =>
  profiles.filter(profile => profile.layers.includes(`mcp/${name}`)).map(profile => profile.name);

const written = (outcome: ConfigWriteOutcome): readonly string[] => {
  if (outcome.kind === 'written') return [];
  if (outcome.kind === 'held') return outcome.sentences;
  if (outcome.kind === 'conflict') throw new SessionMcpRefusal(409, 'mcp_adopt_changed', CHANGED);
  const issues = 'issues' in outcome ? outcome.issues.map(issue => `${issue.path}: ${issue.message}`).join(' ') : '';
  throw new SessionMcpRefusal(409, 'mcp_item_refused', `The server was not changed. ${issues}`.trim());
};

export class McpStoredService {
  constructor(private readonly deps: McpStoredDeps) {}

  /** `GET /v1/mcp/stored`, in name order. */
  async list(): Promise<McpStoredList> {
    const profiles = await this.deps.profiles();
    const items = [...this.deps.items()].sort(([left], [right]) => left.localeCompare(right));
    const servers = await Promise.all(
      items.slice(0, 1000).map(async ([name, item]): Promise<McpStoredServer> => {
        const origin = originLine(item.installedFrom);
        return {
          ...(await this.deps.show(declarationOfItem(name, item))),
          name,
          etag: itemDigest(this.deps.key, name, item),
          everywhere: item.everywhere === true,
          profiles: carrying(profiles ?? [], name),
          pinned: item.pinned === true,
          ...(origin === undefined ? {} : { origin }),
        };
      }),
    );
    return { servers, profiles: (profiles ?? []).map(profile => profile.name), runtimes: profiles !== undefined };
  }

  /** `POST /v1/mcp/stored/:name/use`. */
  async use(name: string, request: McpStoredUseRequest, governance: unknown): Promise<McpStoredUsed> {
    if (governance === undefined)
      throw new SessionMcpRefusal(
        409,
        'mcp_profile_refused',
        'this daemon cannot say whether this caller may change the fleet',
      );
    // Read before the item: a file changed after this is a conflict at the write.
    const etag = await this.deps.etag(name);
    const item = this.deps.items().get(name);
    if (item === undefined || itemDigest(this.deps.key, name, item) !== request.etag)
      throw new SessionMcpRefusal(409, 'mcp_adopt_changed', CHANGED);
    const profiles = (await this.deps.profiles()) ?? [];
    const has = carrying(profiles, name);
    const answer = (everywhere: boolean, after: readonly string[], held: readonly string[]): McpStoredUsed => ({
      name,
      everywhere,
      profiles: [...after],
      held: [...held],
    });
    const on = item.everywhere === true;
    const waiting = this.deps.waiting(name);
    if (waiting !== undefined) return answer(on, has, waiting);

    if ('pinned' in request) {
      const sentences = written(await this.deps.write(name, { pinned: request.pinned ? true : undefined }, etag));
      return answer(on, has, sentences);
    }

    if ('off' in request) {
      const held: string[] = [];
      let left = has;
      if (has.length > 0) {
        const outcome = await this.deps.unlayer(`mcp/${name}`, governance);
        if (outcome.kind === 'written') left = [];
        else if (outcome.kind === 'held') held.push(outcome.sentence);
        else if (outcome.kind === 'conflict') throw new SessionMcpRefusal(409, 'mcp_adopt_changed', CHANGED);
        else throw new SessionMcpRefusal(409, outcome.code, outcome.sentence);
      }
      if (!on) return answer(false, left, held);
      const sentences = written(await this.deps.write(name, { everywhere: undefined }, etag));
      return answer(sentences.length > 0, left, [...held, ...sentences]);
    }

    const shown = await this.deps.show(declarationOfItem(name, item));
    if (shown.blocked !== undefined) throw new SessionMcpRefusal(409, 'mcp_adopt_blocked', shown.blocked);
    if ('everywhere' in request) {
      if (on) return answer(true, has, []);
      const sentences = written(await this.deps.write(name, { everywhere: true }, etag));
      return answer(sentences.length === 0, has, sentences);
    }

    if (on) throw new SessionMcpRefusal(409, 'mcp_already_global', `“${name}” is already on for every ferret.`);
    const chosen = [...new Set(request.profiles)].map(wanted => {
      const found = profiles.find(profile => profile.name === wanted);
      if (found === undefined)
        throw new SessionMcpRefusal(409, 'mcp_profile_unknown', `There is no profile named “${wanted}”.`);
      return found;
    });
    const carried = [...has];
    const held: string[] = [];
    for (const profile of chosen) {
      if (carried.includes(profile.name)) continue;
      try {
        await this.deps.layer(profile, `mcp/${name}`, governance);
        carried.push(profile.name);
      } catch (error) {
        if (!(error instanceof SessionMcpRefusal)) throw error;
        if (error.code === 'mcp_change_held') held.push(error.message);
        else
          throw new SessionMcpRefusal(
            error.status,
            error.code,
            `“${name}” is ${carried.length === 0 ? 'not on' : `on for ${carried.join(', ')}`}, and not for ${profile.name}: ${error.message}`,
          );
      }
    }
    return answer(false, carried, held);
  }
}
