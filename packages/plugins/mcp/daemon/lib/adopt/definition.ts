/**
 * What one declaration becomes when it is adopted, pure: which values are keys, what a person may be SHOWN of it, why it
 * cannot be added, and the MCP item it would be written as. A key is never part of what is shown.
 */
import {
  findFlagSecrets,
  knownShapeRanges,
  looksLikeRawSecret,
  looksSecret,
  namesCredential,
  pointsElsewhere,
  shownWords,
} from '@ferretry/std/credential-words';
import { sha256Hex, type McpItem, McpItemSchema } from '../../../contract/index.ts';
import type { McpDeclaration } from '../inventory/declarations.ts';

/** Control and format characters make what is shown differ from what runs. */
const INVISIBLE = /[\p{Cc}\p{Cf}]/u;
const SECRET_NAME_MAX = 64;

/** Whether an environment value is a key: it moves to the secret store. */
export const isKey = (name: string, value: string): boolean =>
  looksSecret(name, value) || (!pointsElsewhere(value) && looksLikeRawSecret(name, value));

/** Whether a value is left out of what is shown: a key, or anything written under a credential's name. */
const isHidden = (name: string, value: string): boolean =>
  isKey(name, value) || (namesCredential(name) && value !== '' && !pointsElsewhere(value));

export interface ShownEnv {
  readonly name: string;
  readonly value?: string;
  readonly key: boolean;
}

export interface ShownDefinition {
  readonly command?: string;
  readonly args?: readonly string[];
  readonly url?: string;
  readonly env: readonly ShownEnv[];
}

/** The parts of an address that hold a key: its password, a query value, a long random path segment. */
function addressKeys(url: URL): { readonly path: readonly string[]; readonly query: ReadonlySet<string> } {
  return {
    path: url.pathname.split('/').filter(segment => looksLikeRawSecret('token', segment)),
    query: new Set([...url.searchParams].filter(([name, value]) => isHidden(name, value)).map(([name]) => name)),
  };
}

const holdsAddressKey = (url: URL): boolean => {
  const { path, query } = addressKeys(url);
  return url.username !== '' || url.password !== '' || path.length > 0 || query.size > 0;
};

/** The whole address, each key replaced by its name. */
export function shownAddress(text: string): string {
  const url = URL.parse(text);
  if (url === null) return '‹an address that does not parse›';
  const keys = addressKeys(url);
  const user = url.username === '' && url.password === '' ? '' : '‹sign-in›@';
  const path = url.pathname
    .split('/')
    .map(segment => (keys.path.includes(segment) ? '‹key›' : segment))
    .join('/');
  const query = [...url.searchParams]
    .map(([name, value]) => `${name}=${keys.query.has(name) ? `‹${name}›` : value}`)
    .join('&');
  const shown = `${url.protocol}//${user}${url.host}${path}${query === '' ? '' : `?${query}`}`;
  return knownShapeRanges(shown).reduceRight(
    (masked, range) => `${masked.slice(0, range.start)}‹key›${masked.slice(range.end)}`,
    shown,
  );
}

/** The declaration as the person sees it before the yes: the full command and arguments, or the full address. */
export function shownDefinition(declaration: McpDeclaration): ShownDefinition {
  if (declaration.transport !== 'stdio') return { url: shownAddress(declaration.url), env: [] };
  const [command = '', ...args] = shownWords([declaration.command, ...declaration.args]).map(word => word.text);
  return {
    command,
    args,
    env: Object.entries(declaration.env)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([name, value]) => (isHidden(name, value) ? { name, key: true } : { name, value, key: false })),
  };
}

/** Why this declaration cannot be written as an MCP server, in one sentence; `undefined` when it can. */
export function blockedReason(declaration: McpDeclaration): string | undefined {
  if (declaration.unapprovable !== undefined) return declaration.unapprovable;
  if (declaration.transport === 'stdio') {
    const words = [declaration.command, ...declaration.args];
    if (words.some(word => INVISIBLE.test(word)))
      return 'Its command holds an invisible character, so what is shown could differ from what runs.';
    if (findFlagSecrets(words).length > 0 || words.some(word => looksLikeRawSecret(undefined, word)))
      return 'A key is written into its command or arguments. Move it to an environment variable in that file first.';
  } else {
    if (INVISIBLE.test(declaration.url))
      return 'Its address holds an invisible character, so what is shown could differ from what runs.';
    const sendsHeaders =
      Object.keys(declaration.headers).length > 0 ||
      declaration.headersHelper !== undefined ||
      declaration.bearerVariable !== undefined;
    if (sendsHeaders) return 'It sends its own headers, which an added server cannot carry yet. Leave it where it is.';
    const url = URL.parse(declaration.url);
    if (url === null) return 'Its address does not parse.';
    if (holdsAddressKey(url))
      return 'A key is written into its address, which would copy it into a settings file. Leave it where it is.';
  }
  const parsed = McpItemSchema.safeParse(itemOf(declaration, 'server', false).item);
  return parsed.success
    ? undefined
    : `Ferretry cannot add it as written: ${parsed.error.issues.map(issue => issue.message).join('; ')}.`;
}

const secretPart = (text: string): string =>
  text
    .toUpperCase()
    .replace(/[^A-Z0-9]+/gu, '_')
    .replace(/^_+|_+$/gu, '');

/** The secret a server's variable is filed under: the server's name and the variable's, within the store's 64. */
export function secretNameFor(server: string, variable: string): string {
  const full = `MCPKEY_${secretPart(server)}_${secretPart(variable)}`;
  return full.length <= SECRET_NAME_MAX
    ? full
    : `${full.slice(0, SECRET_NAME_MAX - 9)}_${sha256Hex(full).slice(0, 8).toUpperCase()}`;
}

export interface AdoptedItem {
  readonly item: McpItem;
  /** The keys to file, by the name the item reads each under. */
  readonly secrets: readonly { readonly name: string; readonly value: string }[];
}

/** The declaration as the MCP item `server`, its keys replaced by secret references. */
export function itemOf(declaration: McpDeclaration, server: string, signsIn: boolean): AdoptedItem {
  if (declaration.transport !== 'stdio') {
    return {
      item: {
        url: declaration.url,
        ...(signsIn ? { auth: 'oauth' as const } : {}),
        ...(signsIn && declaration.oauth !== undefined ? { oauth: { ...declaration.oauth } } : {}),
      },
      secrets: [],
    };
  }
  const secrets: { name: string; value: string }[] = [];
  const env = Object.fromEntries(
    Object.entries(declaration.env).map(([variable, value]) => {
      if (!isKey(variable, value)) return [variable, value];
      const name = secretNameFor(server, variable);
      secrets.push({ name, value });
      return [variable, `\${secret:${name}}`];
    }),
  );
  return {
    item: {
      command: declaration.command,
      ...(declaration.args.length === 0 ? {} : { args: [...declaration.args] }),
      ...(Object.keys(env).length === 0 ? {} : { env }),
    },
    secrets,
  };
}
