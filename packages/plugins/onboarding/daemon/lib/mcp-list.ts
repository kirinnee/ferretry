/**
 * The MCP first run's list step, pure (design: MCP › First run › Onboarding, steps 1-2 and 4).
 *
 * The scan hands over every server a source declares (a {@link FoundServer}); this file turns them into the ONE deduped list: the
 * same address, or the same command with the same arguments, is one entry however many harnesses and repos name it. It keeps
 * the secret VALUES out: a row carries the variable names that hold a key and the files a key still sits in.
 */
import { looksLikeRawSecret } from '@ferretry/std/credential-words';
import type { McpFoundWhere, McpLayer, McpListRow } from '../../contract/index.ts';

/** One server one source declares, as read. Held in the daemon for the import only: the values never reach a wire. */
export interface FoundServer {
  readonly name: string;
  readonly command?: string;
  readonly args?: readonly string[];
  readonly url?: string;
  /** Environment variables (stdio) and headers (web), values as written. */
  readonly env?: Readonly<Record<string, string>>;
  /** What makes this server the same as another when its arguments are not known (a program only): replaces the command and arguments. */
  readonly identity?: string;
  readonly where: Omit<McpFoundWhere, 'keyInFile'>;
}

/** The variable names of `server` whose value looks like a key. A `${secret:NAME}` pointer holds nothing and is not one. */
export const keyNamesOf = (server: FoundServer): readonly string[] =>
  Object.entries(server.env ?? {})
    .filter(([key, value]) => looksLikeRawSecret(key, value))
    .map(([key]) => key);

/** A web address as one spelling: scheme and host in lower case, no fragment, no trailing slash. */
export function normalizedAddress(url: string): string {
  const parsed = URL.parse(url);
  if (parsed === null) return url.trim();
  parsed.hash = '';
  return parsed.toString().replace(/\/+$/u, '');
}

/** What makes two servers one: the address, or the command and its arguments. `undefined` when the server names neither. */
export function dedupeKey(server: FoundServer): string | undefined {
  if (server.identity !== undefined) return `id:${server.identity}`;
  if (server.url !== undefined) return `url:${normalizedAddress(server.url)}`;
  if (server.command !== undefined) return `cmd:${[server.command, ...(server.args ?? [])].join('\u0000')}`;
  return undefined;
}

/** 32-bit FNV-1a as 8 hex digits: a short, stable digest for a row id (it is not a security boundary). */
function digest(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return hash.toString(16).padStart(8, '0');
}

const slug = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, 48) || 'server';

/** The layer a pick lands in unless the person chooses another. */
export const suggestedLayer = (where: readonly McpFoundWhere[]): McpLayer =>
  where.every(w => w.scope === 'repo') ? 'repo' : 'global';

/**
 * The deduped list, in the order the servers were first found. A server that names neither a command nor an address is left out
 * (the caller says so as a problem). The same file named twice for one server is listed once.
 */
export function listServers(found: readonly FoundServer[]): readonly McpListRow[] {
  const rows = new Map<string, { first: FoundServer; names: string[]; where: McpFoundWhere[]; keys: Set<string> }>();
  for (const server of found) {
    const key = dedupeKey(server);
    if (key === undefined) continue;
    const keys = keyNamesOf(server);
    const where: McpFoundWhere = { ...server.where, keyInFile: keys.length > 0 };
    const row = rows.get(key) ?? { first: server, names: [], where: [], keys: new Set<string>() };
    rows.set(key, row);
    if (server.name !== row.first.name && !row.names.includes(server.name)) row.names.push(server.name);
    if (!row.where.some(w => w.harness === where.harness && w.file === where.file && w.repo === where.repo)) {
      row.where.push(where);
    }
    for (const name of keys) row.keys.add(name);
  }
  return [...rows.entries()].map(([key, row]) => ({
    id: `${slug(row.first.name)}-${digest(key)}`,
    name: row.first.name,
    otherNames: row.names,
    kind: row.first.url === undefined ? ('command' as const) : ('address' as const),
    target:
      row.first.url === undefined
        ? (row.first.command ?? '')
        : (URL.parse(row.first.url)?.origin ?? 'an address that does not parse'),
    foundIn: row.where,
    keyNames: [...row.keys],
    suggestedLayer: suggestedLayer(row.where),
  }));
}

/**
 * Where a key still sits after the import, for the list: the files (other than the secret store) whose value is a key. The source
 * file is never edited, so this stays true and the list says "Key also in ~/.claude.json".
 */
export const keyAlsoIn = (row: McpListRow): readonly string[] => row.foundIn.filter(w => w.keyInFile).map(w => w.file);
