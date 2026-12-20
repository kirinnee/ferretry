/**
 * What one declaration becomes when it is adopted, pure: what a person is SHOWN of it, why it cannot be added, and the
 * MCP item it would be written as. A header value is always a secret. So is a variable's value, filed in the secret
 * store and never shown, unless it is one of the closed harmless forms (`./env-forms.ts`): `plain` names those, and the
 * functions here take it so that one reading decides what is shown, refused and written. A command line or an address
 * that may hold a key is refused (`./suspects.ts`).
 */
import { MAX_SECRET_VALUE_LENGTH, MIN_SECRET_VALUE_LENGTH } from '@ferretry/core-vault/contract';
import { knownShapeRanges } from '@ferretry/std/credential-words';
import { sha256Hex, type McpItem, McpItemSchema } from '../../../contract/index.ts';
import type { McpDeclaration } from '../inventory/declarations.ts';
import { addressField, addressSuspects, suspectWords } from './suspects.ts';

/** Control and format characters make what is shown differ from what runs. */
const INVISIBLE = /[\p{Cc}\p{Cf}]/u;
const SECRET_NAME_MAX = 64;
const KEPT = '‹kept secret›';

export interface ShownDefinition {
  readonly command?: string;
  readonly args?: readonly string[];
  readonly url?: string;
  /** The variables, each with its value only when that value stays plain. */
  readonly env: readonly { readonly name: string; readonly value?: string }[];
  /** Header names; their values are never shown. */
  readonly headers: readonly string[];
}

/** The whole address, each part that may hold a key replaced. */
function shownAddress(text: string): string {
  const url = URL.parse(text);
  if (url === null) return '‹an address that does not parse›';
  const found = addressSuspects(url);
  const user = found.signIn ? `${KEPT}@` : '';
  const path = url.pathname
    .split('/')
    .map(segment => (found.path.has(segment) ? KEPT : segment))
    .join('/');
  const query = [...url.searchParams]
    .map(([name, value]) => `${name}=${found.query.has(name) ? KEPT : value}`)
    .join('&');
  const hash = found.fragment ? `#${KEPT}` : url.hash;
  const shown = `${url.protocol}//${user}${url.host}${path}${query === '' ? '' : `?${query}`}${hash}`;
  return knownShapeRanges(shown).reduceRight(
    (masked, range) => `${masked.slice(0, range.start)}${KEPT}${masked.slice(range.end)}`,
    shown,
  );
}

const sorted = (record: Readonly<Record<string, string>>): string[] => Object.keys(record).sort();

/** The declaration as the person sees it before the yes: the full command and arguments, or the full address. */
export function shownDefinition(declaration: McpDeclaration, plain: ReadonlySet<string>): ShownDefinition {
  if (declaration.transport !== 'stdio')
    return { url: shownAddress(declaration.url), env: [], headers: sorted(declaration.headers) };
  const words = [declaration.command, ...declaration.args];
  const hidden = suspectWords(words);
  const [command = '', ...args] = words.map((word, index) => (hidden.has(index) ? KEPT : word));
  const env = sorted(declaration.env).map(name =>
    plain.has(name) ? { name, value: declaration.env[name] as string } : { name },
  );
  return { command, args, env, headers: [] };
}

const BY_HAND =
  'To add it by hand, save the key with `fy secret set NAME`, then write the server under Settings › MCP servers with ${secret:NAME} in a variable.';

/** Which variable cannot be written or moved into the secret store, and why; `undefined` when all can. */
function envReason(env: Readonly<Record<string, string>>, plain: ReadonlySet<string>): string | undefined {
  for (const [name, value] of Object.entries(env)) {
    if (value.includes('${'))
      return `Its variable ${name} reads another variable, which cannot be carried over. Save its value with \`fy secret set NAME\` and add the server by hand under Settings › MCP servers.`;
    if (plain.has(name)) continue;
    if (value.length < MIN_SECRET_VALUE_LENGTH)
      return `Its variable ${name} is too short to be kept as a secret. Add the server by hand under Settings › MCP servers.`;
    if (value.length > MAX_SECRET_VALUE_LENGTH)
      return `Its variable ${name} is too long to be kept as a secret. Add the server by hand under Settings › MCP servers.`;
  }
  return undefined;
}

/** Why this declaration cannot be written as an MCP server, in one sentence that names no value; `undefined` when it can. */
export function blockedReason(declaration: McpDeclaration, plain: ReadonlySet<string>): string | undefined {
  if (declaration.unapprovable !== undefined) return declaration.unapprovable;
  if (declaration.transport === 'stdio') {
    const words = [declaration.command, ...declaration.args];
    if (words.some(word => INVISIBLE.test(word)))
      return 'Its command holds an invisible character, so what is shown could differ from what runs.';
    const [first] = suspectWords(words);
    if (first !== undefined) {
      const [index, flag] = first;
      const field = index === 0 ? 'command' : `argument ${String(index)}${flag === '' ? '' : ` (after ${flag})`}`;
      return `Its ${field} may hold a key, so it is not added. ${BY_HAND}`;
    }
    const reason = envReason(declaration.env, plain);
    if (reason !== undefined) return reason;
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
    const field = addressField(url);
    if (field !== undefined) return `It may hold a key in ${field}, so it is not added. ${BY_HAND}`;
  }
  const parsed = McpItemSchema.safeParse(itemOf(declaration, 'server', false, plain).item);
  // The field's path only: a parser's own words can quote what it refused.
  return parsed.success
    ? undefined
    : `Ferretry cannot add it as written: check ${parsed.error.issues.map(issue => issue.path.join('.') || 'the entry').join(', ')}.`;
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
  /** The values to file, by the name the item reads each under. */
  readonly secrets: readonly { readonly name: string; readonly value: string }[];
}

/** The declaration as the MCP item `server`, each value that is not plain replaced by a secret reference. */
export function itemOf(
  declaration: McpDeclaration,
  server: string,
  signsIn: boolean,
  plain: ReadonlySet<string>,
): AdoptedItem {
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
      if (plain.has(variable)) return [variable, value];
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
