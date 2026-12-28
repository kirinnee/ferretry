/**
 * ONE QUESTION for every place that puts a login's key on a request of its own (the Test, the list of models, the quota and the
 * allowance behind it): "may this login's key go to this host?" ({@link keyMayGoTo}). EVERY address the login holds decides, never
 * one of them: a login may name one address for Claude Code and another for Codex, and its one key belongs to one of the two.
 *
 *   - Every address is the maker's own: a built-in maker is asked, at any host its preset pairs with the key.
 *   - Every address is at the host asked: the login itself sends its key there.
 *   - Anything else: no key is sent.
 *
 * The maker's hosts are read from the preset itself, so no maker can be forgotten. An address that cannot be read (a `${secret:…}`,
 * a hidden value, a name and password in it, a `{NAME}` nobody filled) is another address: in doubt no key is sent. A whole host
 * is compared, never a part of the text: `api.deepseek.com.example` is another host.
 *
 * Pure.
 */
import { isBaseAddressName } from '@ferretry/std';
import { PROVIDER_URL_PLACEHOLDER } from './codex-provider.ts';
import type { LoginEnvironmentVariable } from './wire.ts';

type Values = Readonly<Record<string, string>>;

/** What a `{NAME}` in an address may be filled with: the same rule Codex's launch flags keep (`codexProviderArgs`). */
const HOST_LIKE = /^[A-Za-z0-9.-]+$/u;

/** A variable that holds the address a key is sent to; a proxy or a telemetry address is not one. */
export const holdsAddress = (name: string): boolean => isBaseAddressName(name) || /API_BASE$/iu.test(name);

/** The variables with ONE plain value; a name that two halves set to different values fills nothing. */
export function plainValuesOf(variables: readonly LoginEnvironmentVariable[]): Values {
  const plain = new Map<string, string>();
  const unclear = new Set<string>();
  for (const variable of variables) {
    if (variable.kind !== 'plain' || (plain.get(variable.name) ?? variable.value) !== variable.value)
      unclear.add(variable.name);
    else plain.set(variable.name, variable.value);
  }
  return Object.fromEntries([...plain].filter(([name]) => !unclear.has(name)));
}

/** The host (with a port that is not the default) of an `http(s)` address, its `{NAME}`s filled; `undefined` when it cannot be read. */
export function hostOfAddress(address: string, plain: Values): string | undefined {
  const filled = address.replace(PROVIDER_URL_PLACEHOLDER, (open, name: string) => {
    const value = plain[name];
    return value !== undefined && HOST_LIKE.test(value) ? value : open;
  });
  const url = /[${}]/u.test(filled) ? null : URL.parse(filled);
  if (url === null || !/^https?:$/u.test(url.protocol) || url.username !== '' || url.password !== '') return undefined;
  return url.host.toLowerCase();
}

/** The hosts a maker is at: its detection hosts, and the host of every address its preset writes out. */
export function makerHostsOf(
  detectHosts: readonly string[],
  writtenAddresses: readonly (string | undefined)[],
  plain: Values = {},
): readonly string[] {
  const written = writtenAddresses.flatMap(address =>
    address === undefined ? [] : (hostOfAddress(address, plain) ?? []),
  );
  return [...new Set([...detectHosts.map(host => host.toLowerCase()), ...written])];
}

/**
 * The host of every address a login holds, `null` for one that cannot be read: each address variable of any half, row by row (two
 * halves may name one variable with two values), and its Codex provider's. An empty one is no address.
 */
export function loginAddressHosts(
  variables: readonly LoginEnvironmentVariable[],
  codexBaseUrl: string | undefined,
): readonly (string | null)[] {
  const plain = plainValuesOf(variables);
  const written = variables
    .filter(variable => holdsAddress(variable.name))
    .map(variable => (variable.kind === 'plain' ? variable.value : null));
  return [...written, codexBaseUrl ?? '']
    .filter(address => address === null || address.trim() !== '')
    .map(address => (address === null ? null : (hostOfAddress(address, plain) ?? null)));
}

/** `api.minimax.io` → `minimax.io`; a host of two labels or fewer is its own parent. */
const parentDomain = (host: string): string => {
  const labels = host.split('.');
  return labels.length > 2 ? labels.slice(1).join('.') : host;
};

/** Whether two hosts share a parent domain: a maker's quota page beside its API (`www.minimax.io`, `api.minimax.io`). */
export const sameDomain = (left: string, right: string): boolean => parentDomain(left) === parentDomain(right);

/** What decides where a login's key may go. */
export interface KeyRoute {
  /** Whether its preset ships with Ferretry, so the hosts it pairs with the key are vouched for. */
  readonly builtIn: boolean;
  readonly makerHosts: readonly string[];
  /** Every address the login holds ({@link loginAddressHosts}). */
  readonly addresses: readonly (string | null)[];
  /** The hosts the login's own plain values name. */
  readonly ownHosts: ReadonlySet<string>;
}

/** Whether a built-in maker's login stands at its maker: every address is the maker's own, or it holds none. */
export const standsAtMaker = (route: Omit<KeyRoute, 'ownHosts'>): boolean =>
  route.builtIn && route.addresses.every(address => address !== null && route.makerHosts.includes(address));

/**
 * Whether the key may go to `host`. `near` says when two hosts are one place: the same host, and for a quota {@link sameDomain}. A login that names no address at all has no host of its own.
 */
export const keyMayGoTo = (
  host: string,
  route: KeyRoute,
  near: (left: string, right: string) => boolean = (left, right) => left === right,
): boolean =>
  standsAtMaker(route) ||
  ([...route.ownHosts].some(own => near(own, host)) &&
    route.addresses.every(address => address !== null && near(address, host)));
