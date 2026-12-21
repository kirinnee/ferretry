/**
 * Adopting a server this machine declares (`GET`/`POST /v1/mcp/servers/adopt`; the MCP first run): into every ferret, or
 * into the profiles the person picks.
 *
 * The request names a ROW and a layer. The daemon reads the declaration itself, again, and the row's id is a keyed digest
 * of the whole of it: a file edited since the person looked matches nothing and is refused. Every value that is not one
 * of the plain forms (`./env-forms.ts`) is filed in the secret store first and the item then names it; when the item is not written, the secrets THIS call created are taken back. A
 * secret already held under a name with another value is never replaced. A repository's server is offered only once it
 * was approved (the existing trust step), and its file is never touched. Adding the same server twice changes nothing.
 */
import { createHmac } from 'node:crypto';
import { cap, type CallerGovernance } from '@ferretry/core-gate/contract';
import { secretReferencesIn } from '@ferretry/core-vault/contract';
import type { ConfigWriteOutcome } from '@ferretry/kernel/contract';
import { ITEM_NAME_PATTERN, mcpServerAddress } from '@ferretry/std';
import {
  checkIdOfItem,
  MCP_ADOPT_PROFILES_MAX,
  type McpAdoptCandidate,
  type McpAdopted,
  type McpAdoptList,
  type McpAdoptRequest,
  type McpItem,
} from '../../../contract/index.ts';
import { canonical } from '../catalog/digest.ts';
import { sameServerKey } from '../catalog/merge.ts';
import type { McpDeclaration } from '../inventory/declarations.ts';
import type { McpChallengeProbe } from '../probe-challenge.ts';
import { type McpLoginProfile, SessionMcpRefusal } from '../session/service.ts';
import { blockedReason, itemOf, shownDefinition } from './definition.ts';
import { type PathExists, plainVariables } from './env-forms.ts';

const CHANGED = 'This changed since you looked. Read the list again.';
const CANDIDATES_MAX = 1000;
const SHOWN_MAX = 8192;
const LIST_MAX = 256;
const PROBLEMS_MAX = 100;

/** One server a repository file or a runtime declares, as read NOW. */
export interface AdoptFound {
  readonly from: 'repo' | 'ferret' | 'host';
  readonly name: string;
  readonly file: string;
  readonly repo?: string;
  readonly declaration: McpDeclaration;
  /** A repository server nobody approved as it reads now: it goes through the trust step first. */
  readonly untrusted?: true;
}

/**
 * The secret store as an adopt may use it: create a name, ask whether it is still ours, take back BY NAME what it
 * created. Nothing here reads a value back.
 */
export interface AdoptSecrets {
  create(name: string, value: string): Promise<'stored' | 'exists'>;
  filedSame(name: string, value: string): Promise<boolean>;
  remove(name: string): Promise<void>;
}

export interface McpAdoptDeps {
  /** Private, random key held for one daemon process: row ids are digests under it. */
  readonly key: Uint8Array;
  found(): Promise<{ readonly servers: readonly AdoptFound[]; readonly problems: readonly string[] }>;
  items(): ReadonlyMap<string, McpItem>;
  redact(text: string): Promise<string>;
  profiles(): Promise<readonly McpLoginProfile[]>;
  /** Adds `mcp/<name>` to one profile under the caller's standing; throws a `SessionMcpRefusal`. */
  layer(profile: McpLoginProfile, layer: string, governance: unknown): Promise<void>;
  /** Writes the item file: `create` only where there is none. */
  write(name: string, patch: Readonly<Record<string, unknown>>, create: boolean): Promise<ConfigWriteOutcome>;
  /** The sentences of a write of this item that waits for the owner. */
  waiting(name: string): readonly string[] | undefined;
  remove(name: string, etag: string): Promise<boolean>;
  readonly secrets: AdoptSecrets;
  /** Whether something is at an absolute path: one of the forms a value may stay plain in. */
  readonly exists: PathExists;
  readonly probe: McpChallengeProbe;
}

type Row =
  | { readonly candidate: McpAdoptCandidate; readonly found: AdoptFound }
  | { readonly candidate: McpAdoptCandidate; readonly item: McpItem };

/** The digest of a row under this daemon's key: what a yes is bound to. */
const rowDigest = (key: Uint8Array, parts: unknown): string =>
  createHmac('sha256', key).update(canonical(parts)).digest('hex');

/** An added server's digest: its whole item, so any edit since it was shown is another digest. */
export const itemDigest = (key: Uint8Array, name: string, item: McpItem): string =>
  rowDigest(key, ['added', name, item]);

/** An item read as a declaration, so it is shown by the same rules as a file's entry. */
export const declarationOfItem = (name: string, item: McpItem): McpDeclaration =>
  item.url === undefined
    ? { name, transport: 'stdio', command: item.command ?? '', args: item.args ?? [], env: item.env ?? {} }
    : { name, transport: 'http', url: item.url, headers: {} };

const serverKey = (declaration: McpDeclaration): string =>
  declaration.transport === 'stdio'
    ? sameServerKey({ command: declaration.command, args: declaration.args })
    : sameServerKey({ url: declaration.url });

/** What a server IS, apart from where it is carried: two items that agree on this are one. */
const definitionOf = (item: McpItem): string =>
  canonical({
    command: item.command ?? null,
    args: item.args ?? [],
    env: item.env ?? {},
    url: item.url === undefined ? null : mcpServerAddress(item.url),
    auth: item.auth ?? null,
    oauth: item.oauth ?? null,
  });

const secretsOf = (item: McpItem): string[] => [
  ...new Set(Object.values(item.env ?? {}).flatMap(value => [...secretReferencesIn(value)])),
];

/** Throws, before anything is written, when there are keys to file and this caller may not add secrets. */
function assertMayAddSecrets(governance: unknown): void {
  const decision = (governance as CallerGovernance | undefined)?.decide(cap('secrets', 'configure'));
  if (decision?.allowed === true) return;
  throw new SessionMcpRefusal(
    409,
    'mcp_adopt_secrets',
    decision?.refusal === 'step-up-required'
      ? 'Adding secrets from this device needs a passkey confirmation. Unlock this machine and try again; nothing was changed.'
      : 'This server has a key, and this device may not add secrets to the secret store. Nothing was changed.',
  );
}

const writeRefusal = (outcome: ConfigWriteOutcome): SessionMcpRefusal => {
  if (outcome.kind === 'conflict') return new SessionMcpRefusal(409, 'mcp_adopt_changed', CHANGED);
  const issues = 'issues' in outcome ? outcome.issues.map(issue => `${issue.path}: ${issue.message}`).join(' ') : '';
  return new SessionMcpRefusal(409, 'mcp_item_refused', `The server was not written. ${issues}`.trim());
};

export class McpAdoptService {
  constructor(private readonly deps: McpAdoptDeps) {}

  async #candidate(
    declaration: McpDeclaration,
    plain: ReadonlySet<string>,
    base: Omit<McpAdoptCandidate, 'command' | 'args' | 'url' | 'env' | 'headers'>,
  ): Promise<McpAdoptCandidate> {
    const shown = await shownCandidate(declaration, plain, async text => await this.deps.redact(text));
    return { ...shown, ...base };
  }

  /** `GET /v1/mcp/servers/adopt`: everything that can be added or re-placed, shown in full, keys by name. */
  async list(): Promise<McpAdoptList> {
    const [{ rows, problems }, profiles] = await Promise.all([this.#rows(), this.deps.profiles()]);
    return {
      candidates: rows.slice(0, CANDIDATES_MAX).map(row => row.candidate),
      profiles: profiles.map(profile => profile.name).slice(0, MCP_ADOPT_PROFILES_MAX),
      problems: problems.slice(0, PROBLEMS_MAX).map(problem => problem.slice(0, 1024)),
    };
  }

  /** `POST /v1/mcp/servers/adopt`. */
  async adopt(request: McpAdoptRequest, governance: unknown): Promise<McpAdopted> {
    const adopted = await this.#adopt(request, governance);
    const item = adopted.held.length === 0 ? this.deps.items().get(adopted.name) : undefined;
    return item === undefined
      ? adopted
      : { ...adopted, check: checkIdOfItem(itemDigest(this.deps.key, adopted.name, item)) };
  }

  async #adopt(request: McpAdoptRequest, governance: unknown): Promise<McpAdopted> {
    const { rows } = await this.#rows();
    const row = rows.find(candidate => candidate.candidate.id === request.id);
    if (row === undefined) throw new SessionMcpRefusal(409, 'mcp_adopt_changed', CHANGED);
    if (row.candidate.blocked !== undefined)
      throw new SessionMcpRefusal(409, 'mcp_adopt_blocked', row.candidate.blocked);
    if (governance === undefined)
      throw new SessionMcpRefusal(
        409,
        'mcp_profile_refused',
        'this daemon cannot say whether this caller may change the fleet',
      );
    const chosen = request.layer === 'personal' ? await this.#chosen(request.profiles ?? []) : [];
    if ('item' in row)
      return await this.#place(row.candidate.name, row.item, request.layer, chosen, governance, undefined);

    const { declaration } = row.found;
    const name = request.name ?? row.found.name;
    if (!ITEM_NAME_PATTERN.test(name))
      throw new SessionMcpRefusal(
        400,
        'mcp_name_unusable',
        `“${name}” cannot be a server name here. Give it another: letters, digits and single dashes.`,
      );
    const waiting = this.deps.waiting(name);
    if (waiting !== undefined) return answer(name, request.layer, [], [], true, [...waiting]);
    const signsIn =
      declaration.transport !== 'stdio' &&
      (declaration.oauth !== undefined || (await this.deps.probe.challenge(declaration.url)) === 'oauth');
    const built = itemOf(declaration, name, signsIn, await this.#plain(declaration));
    const existing = this.deps.items().get(name);
    if (existing !== undefined) {
      if (definitionOf(existing) !== definitionOf(built.item))
        throw new SessionMcpRefusal(
          409,
          'mcp_name_taken',
          `A server named “${name}” is already added and is not this one. Choose another name.`,
        );
      return await this.#place(name, existing, request.layer, chosen, governance, undefined);
    }
    const item: McpItem = request.layer === 'global' ? { ...built.item, everywhere: true } : built.item;
    if (built.secrets.length > 0) assertMayAddSecrets(governance);
    const created: string[] = [];
    let written: ConfigWriteOutcome;
    try {
      for (const secret of built.secrets) {
        const outcome = await this.deps.secrets.create(secret.name, secret.value).catch(() => {
          // The store's own words are not repeated: they are about the value.
          throw new SessionMcpRefusal(409, 'mcp_adopt_secrets', `The secret ${secret.name} could not be saved.`);
        });
        if (outcome === 'stored') created.push(secret.name);
        else if (!(await this.deps.secrets.filedSame(secret.name, secret.value)))
          throw new SessionMcpRefusal(
            409,
            'mcp_secret_taken',
            `A secret named ${secret.name} already exists and was left as it is. Add the server under another name.`,
          );
      }
      written = await this.deps.write(name, { ...item }, true);
      if (written.kind !== 'written' && written.kind !== 'held') throw writeRefusal(written);
    } catch (error) {
      await this.#takeBack(created);
      throw error;
    }
    if (written.kind === 'held') return answer(name, request.layer, [], secretsOf(item), false, [...written.sentences]);
    return await this.#place(name, item, request.layer, chosen, governance, { etag: written.etag, created });
  }

  async #plain(declaration: McpDeclaration): Promise<ReadonlySet<string>> {
    return declaration.transport === 'stdio'
      ? await plainVariables(declaration.env, this.deps.exists)
      : new Set<string>();
  }

  async #takeBack(names: readonly string[]): Promise<void> {
    for (const name of names) await this.deps.secrets.remove(name).catch(() => undefined);
  }

  async #chosen(names: readonly string[]): Promise<readonly McpLoginProfile[]> {
    if (names.length === 0) throw new SessionMcpRefusal(400, 'mcp_profile_needed', 'Pick at least one profile.');
    const profiles = await this.deps.profiles();
    return [...new Set(names)].map(name => {
      const found = profiles.find(profile => profile.name === name);
      if (found === undefined)
        throw new SessionMcpRefusal(409, 'mcp_profile_unknown', `There is no profile named “${name}”.`);
      return found;
    });
  }

  /**
   * Puts an item where the person chose. `fresh` is this call's own write: when NO profile takes it, the item and the
   * secrets made for it are taken back.
   */
  async #place(
    name: string,
    item: McpItem,
    layer: McpAdoptRequest['layer'],
    chosen: readonly McpLoginProfile[],
    governance: unknown,
    fresh: { readonly etag: string; readonly created: readonly string[] } | undefined,
  ): Promise<McpAdopted> {
    if (layer === 'global') {
      if (fresh !== undefined || item.everywhere === true)
        return answer(name, layer, [], secretsOf(item), fresh === undefined, []);
      const outcome = await this.deps.write(name, { everywhere: true }, false);
      if (outcome.kind === 'held') return answer(name, layer, [], secretsOf(item), false, [...outcome.sentences]);
      if (outcome.kind !== 'written') throw writeRefusal(outcome);
      return answer(name, layer, [], secretsOf(item), false, []);
    }
    if (item.everywhere === true)
      throw new SessionMcpRefusal(409, 'mcp_already_global', `“${name}” is already on for every ferret.`);
    const reference = `mcp/${name}`;
    const carried: string[] = [];
    const held: string[] = [];
    let added = fresh !== undefined;
    for (const profile of chosen) {
      if (profile.layers.includes(reference)) {
        carried.push(profile.name);
        continue;
      }
      try {
        await this.deps.layer(profile, reference, governance);
        carried.push(profile.name);
        added = true;
      } catch (error) {
        if (!(error instanceof SessionMcpRefusal)) throw error;
        if (error.code === 'mcp_change_held') {
          held.push(error.message);
          added = true;
          continue;
        }
        if (fresh !== undefined && carried.length === 0 && held.length === 0) {
          if (await this.deps.remove(name, fresh.etag)) await this.#takeBack(fresh.created);
          throw error;
        }
        throw new SessionMcpRefusal(
          error.status,
          error.code,
          `“${name}” is added${carried.length === 0 ? '' : ` to ${carried.join(', ')}`}, but not to ${profile.name}: ${error.message}`,
        );
      }
    }
    return answer(name, layer, carried, secretsOf(item), !added, held);
  }

  async #rows(): Promise<{ readonly rows: readonly Row[]; readonly problems: readonly string[] }> {
    const [{ servers, problems }, profiles] = await Promise.all([this.deps.found(), this.deps.profiles()]);
    const items = this.deps.items();
    const carrying = (name: string): string[] =>
      profiles.filter(profile => profile.layers.includes(`mcp/${name}`)).map(profile => profile.name);
    const id = (parts: unknown): string => rowDigest(this.deps.key, parts);
    const rows: Row[] = [];
    for (const found of servers) {
      const same = [...items].find(
        ([name, item]) => serverKey(declarationOfItem(name, item)) === serverKey(found.declaration),
      );
      const plain = await this.#plain(found.declaration);
      const blocked =
        found.untrusted === true
          ? `Not trusted yet. Open a ferret in ${found.repo ?? 'its folder'} and approve ${found.name} there.`
          : blockedReason(found.declaration, plain);
      rows.push({
        found,
        candidate: await this.#candidate(found.declaration, plain, {
          // Which values are plain is part of what was shown: a path that came or went asks again.
          id: id([found.from, found.file, found.name, found.declaration, [...plain].sort()]),
          name: found.name.slice(0, 256),
          from: found.from,
          file: found.file,
          ...(found.repo === undefined ? {} : { repo: found.repo }),
          everywhere: same?.[1].everywhere === true,
          profiles: same === undefined ? [] : carrying(same[0]),
          ...(blocked === undefined ? {} : { blocked: blocked.slice(0, 1024) }),
        }),
      });
    }
    for (const [name, item] of items) {
      const declaration = declarationOfItem(name, item);
      rows.push({
        item,
        candidate: await this.#candidate(declaration, await this.#plain(declaration), {
          id: itemDigest(this.deps.key, name, item),
          name,
          from: 'added',
          everywhere: item.everywhere === true,
          profiles: carrying(name),
        }),
      });
    }
    return { rows, problems };
  }
}

/** What a candidate or a stored server shows of its definition. */
export type ShownCandidate = Pick<McpAdoptCandidate, 'command' | 'args' | 'url' | 'env' | 'headers' | 'blocked'>;

/** The shown parts, masked of every stored secret; one that cannot be shown in full cannot be added. */
export async function shownCandidate(
  declaration: McpDeclaration,
  plain: ReadonlySet<string>,
  redact: (text: string) => Promise<string>,
): Promise<ShownCandidate> {
  const shown = shownDefinition(declaration, plain);
  let cut = false;
  const mask = async (text: string): Promise<string> => {
    const masked = await redact(text);
    if (masked.length > SHOWN_MAX) cut = true;
    return masked.slice(0, SHOWN_MAX);
  };
  const command = shown.command === undefined ? undefined : await mask(shown.command);
  const args = shown.args === undefined ? undefined : await Promise.all(shown.args.slice(0, LIST_MAX).map(mask));
  const url = shown.url === undefined ? undefined : await mask(shown.url);
  const names = (all: readonly string[]): string[] => all.slice(0, LIST_MAX).map(name => name.slice(0, 256));
  if ((shown.args?.length ?? 0) > LIST_MAX || shown.env.length > LIST_MAX || shown.headers.length > LIST_MAX)
    cut = true;
  return {
    ...(command === undefined ? {} : { command }),
    ...(args === undefined ? {} : { args }),
    ...(url === undefined ? {} : { url }),
    env: await Promise.all(
      shown.env.slice(0, LIST_MAX).map(async pair => ({
        name: pair.name.slice(0, 256),
        ...(pair.value === undefined ? {} : { value: await mask(pair.value) }),
      })),
    ),
    headers: names(shown.headers),
    ...(cut ? { blocked: 'It is too long to show in full, so it is not added.' } : {}),
  };
}

const answer = (
  name: string,
  layer: McpAdoptRequest['layer'],
  profiles: string[],
  secrets: string[],
  unchanged: boolean,
  held: string[],
): McpAdopted => ({ name, layer, profiles, secrets, unchanged, held });
