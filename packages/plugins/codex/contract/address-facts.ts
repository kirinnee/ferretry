/**
 * WHERE A CODEX SETTINGS ITEM SENDS A KEY. A settings item is selected by a profile, so one that names a provider's address, the
 * variable its key is read from, or which provider is chosen reaches EVERY login's key. It does so in two places — the settings
 * document (which becomes `config.toml`) and the launch flags (`-c k=v`, `-ck=v`, `--config k=v`, `--config=k=v`, quoted or dotted
 * keys) — and both are read here, by effect: the same key in either spelling is one fact. An address is compared by what it
 * parses to (scheme, ASCII host, port, path, query), never by its text. Pure; a sentence says the host and the key's path, never a value.
 */
import { readKeyAddress, UNREADABLE_ADDRESS } from '@ferretry/std';
import { configAssignments } from './launch-flags.ts';
import type { SettingsItem } from './wire.ts';

/** A config key that decides where a key goes: the provider choice, a provider's table, a base URL, its key variable or its query. */
const ADDRESS_KEY =
  /^model_providers(?:\..*)?$|(?:^|\.)(?:model_provider|[a-z_]*base_url|env_key|query_params(?:\..*)?)$|^mcp_servers\..+\.(?:url|bearer_token_env_var|(?:env_)?http_headers(?:\..*)?)$/u;

/** A table key a launch flag may set whole (`-c 'mcp_servers.x={url=...}'`, `-c 'profiles.p={model_provider=...}'`): an inline table is one fact of its own. */
const TABLE_KEY = /^(?:mcp_servers|profiles)(?:\..*)?$/u;

interface Fact {
  readonly key: string;
  readonly value: string;
  /** The host the fact sends a key to, when the key is an address. */
  readonly host?: string;
}

/** A fact of a config key and its raw value. */
function factOf(key: string, raw: string): Fact | undefined {
  const value = raw.trim().replace(/^(["'])(.*)\1$/su, '$2');
  // An inline table under a key that decides where a key goes is compared whole: it cannot be walked as dotted leaves.
  if (TABLE_KEY.test(key) && value.startsWith('{')) return { key, value };
  if (!ADDRESS_KEY.test(key)) return undefined;
  if (!/(?:base_url|\.url)$/u.test(key)) return { key, value };
  const place = readKeyAddress(value);
  return { key, value: place.identity, host: place.host ?? UNREADABLE_ADDRESS };
}

/** Every leaf of a settings document as a dotted key and its value. */
function leaves(value: unknown, path: string): readonly (readonly [string, string])[] {
  if (value !== null && typeof value === 'object' && !Array.isArray(value))
    return Object.entries(value).flatMap(([name, child]) => leaves(child, path === '' ? name : `${path}.${name}`));
  return [[path, typeof value === 'string' ? value : JSON.stringify(value)]];
}

/** The facts an item sets, from its document and its flags. */
function factsOf(item: Pick<SettingsItem, 'settings' | 'flags'> | undefined): readonly Fact[] {
  if (item === undefined) return [];
  const flagged = configAssignments(item.flags ?? []).map(word => {
    const equals = word.indexOf('=');
    return [equals > 0 ? word.slice(0, equals).replace(/["'\s]/gu, '') : '', word.slice(equals + 1)] as const;
  });
  return [...leaves(item.settings, ''), ...flagged].flatMap(([key, raw]) => factOf(key, raw) ?? []);
}

/** A key whose REMOVAL puts a login's key on the program's own address: the provider choice and a base URL. */
const REMOVAL_KEY = /(?:^|\.)(?:model_provider|[a-z_]*base_url)$/u;

/** What an edit sends a key to that the item did not before: a new or moved address, another key variable, another provider, or a provider/base URL taken away. */
export function settingsAddressSentences(
  before: Pick<SettingsItem, 'settings' | 'flags'> | undefined,
  after: Pick<SettingsItem, 'settings' | 'flags'>,
): readonly string[] {
  const was = factsOf(before);
  const now = factsOf(after);
  const had = new Set(was.map(fact => `${fact.key}=${fact.value}`));
  const fresh = now.filter(fact => !had.has(`${fact.key}=${fact.value}`));
  const stands = new Set(now.map(fact => fact.key));
  const gone = was.filter(fact => REMOVAL_KEY.test(fact.key) && !stands.has(fact.key));
  return [
    ...new Set([
      ...fresh.map(fact =>
        fact.host === undefined
          ? `a Codex setting changes which provider or key variable logins use (${fact.key})`
          : `a Codex setting would send a login's key to ${fact.host} (${fact.key})`,
      ),
      ...gone.map(
        fact => `a Codex setting no longer sets ${fact.key}, so a login's key may go to the program's own address`,
      ),
    ]),
  ];
}
