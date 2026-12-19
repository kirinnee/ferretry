import type { DeviceCodeAmber, DeviceCodeService } from '../../../contract/routes/index.ts';

/**
 * WHICH SERVICE A DEVICE CODE IS FOR (W3-2, RFC 8628), as one table and one pure reader. Nothing here runs a program or reads a
 * terminal: it is handed the text of a screen.
 *
 * NO TERMINAL CODE IS TRUSTED. Text in a pane cannot be tied to a source a ferret does not control: any process of the ferret's own
 * user can write to the pane's /dev/pts/N, and the proved program's own output can echo ferret-controlled text (a log tail, a
 * queue). So every reading is AMBER and carries no one-tap button; the table only NAMES the service the address belongs to
 * (https, no user, no port, an exact host and path) and flags an address it does not know. The amber reason is `several` when the
 * text holds more than one code or more than one address, `host` when the address is not in the table (the generic reading), and
 * `program` otherwise: the owner reads the code and the address and decides.
 */

interface ServiceRow {
  readonly id: Exclude<DeviceCodeService, 'other'>;
  readonly label: string;
  /** Whether this exact https host and path is the service's device page. */
  readonly owns: (host: string, path: string) => boolean;
}

const startsWith = (path: string, prefix: string): boolean => path === prefix || path.startsWith(`${prefix}/`);

const SERVICES: readonly ServiceRow[] = [
  {
    id: 'github',
    label: 'GitHub',
    owns: (host, path) => host === 'github.com' && startsWith(path, '/login/device'),
  },
  {
    id: 'aws',
    label: 'AWS',
    // `aws sso login`: device.sso.<region>.amazonaws.com ONLY. `<id>.awsapps.com` is any organisation's own portal (anyone can
    // create one), so it is never trusted here: it reads as an unknown address, amber.
    owns: host => /^device\.sso\.[a-z0-9-]+\.amazonaws\.com$/u.test(host),
  },
  {
    id: 'gcloud',
    label: 'Google Cloud',
    owns: (host, path) =>
      (host === 'accounts.google.com' && startsWith(path, '/o/oauth2/device')) ||
      ((host === 'google.com' || host === 'www.google.com') && startsWith(path, '/device')),
  },
  {
    id: 'azure',
    label: 'Azure',
    owns: (host, path) =>
      ((host === 'microsoft.com' || host === 'www.microsoft.com') && startsWith(path, '/devicelogin')) ||
      (host === 'login.microsoftonline.com' && startsWith(path, '/common/oauth2/deviceauth')),
  },
];

/** What a screen showed: the code, the address (host and path only) and what the owner should be told about it. */
export interface DeviceCodeReading {
  readonly code: string;
  readonly host: string;
  readonly path: string;
  readonly service: DeviceCodeService;
  readonly label: string;
  /** Always set: no code read from a terminal is known. */
  readonly amber: DeviceCodeAmber;
}

const URL_AT = /https:\/\/[^\s"'<>)\]\\]+/gu;
/** AB12-CD34 (also three groups), or one uppercase run of 8 to 12 (Azure's); the hyphen form may be all letters (AWS's). */
const GROUPED = /\b[A-Z0-9]{4}(?:-[A-Z0-9]{4}){1,2}\b/u;
const RUN = /\b(?=[A-Z0-9]*[A-Z])[A-Z0-9]{8,12}\b/u;

/** An address as the card may show it: https, a plain host, no user, no port. `undefined` for anything else. */
function plainAddress(
  raw: string,
): { readonly host: string; readonly path: string; readonly query: URLSearchParams } | undefined {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.port !== '') return undefined;
    return { host: url.hostname, path: url.pathname.replace(/\/+$/u, '') || '/', query: url.searchParams };
  } catch {
    return undefined;
  }
}

const tokenIn = (text: string): string | undefined => GROUPED.exec(text)?.[0] ?? RUN.exec(text)?.[0];

/** Every distinct code the text prints (by a `user_code=` in an address, or by the word "code" with the token after it or on the next line), in order. */
function codesOf(
  lines: readonly string[],
  addresses: readonly { readonly query: URLSearchParams }[],
): readonly string[] {
  const found = new Set<string>();
  for (const address of addresses) {
    const fromQuery = tokenIn(address.query.get('user_code')?.toUpperCase() ?? '');
    if (fromQuery !== undefined) found.add(fromQuery);
  }
  for (const [at, line] of lines.entries()) {
    const word = /\bcode\b/iu.exec(line);
    if (word === null) continue;
    const same = tokenIn(line.slice(word.index + word[0].length));
    if (same !== undefined) {
      found.add(same);
      continue;
    }
    const next = lines.slice(at + 1).find(each => each.trim() !== '');
    const after = next === undefined ? undefined : tokenIn(next);
    if (after !== undefined) found.add(after);
  }
  return [...found];
}

/**
 * Reads the device code the text shows, or `undefined` when it shows none. Every reading is amber (see the head of this file).
 */
export function readDeviceCode(text: string): DeviceCodeReading | undefined {
  const lines = text.split('\n').map(line => line.replaceAll(/\p{Cc}/gu, ' '));
  const addresses = [...text.matchAll(URL_AT)]
    .map(match => plainAddress(match[0].replace(/[.,;:]+$/u, '')))
    .filter(address => address !== undefined);
  const shown = addresses[addresses.length - 1];
  if (shown === undefined) return undefined;
  const codes = codesOf(lines, addresses);
  const code = codes[codes.length - 1];
  if (code === undefined) return undefined;
  const places = new Set(addresses.map(address => `${address.host}\0${address.path}`));
  const several = codes.length > 1 || places.size > 1;
  const row = SERVICES.find(each => each.owns(shown.host, shown.path));
  const base = { code, host: shown.host.slice(0, 253), path: shown.path.slice(0, 200) };
  if (row === undefined)
    return {
      ...base,
      service: 'other',
      label: 'a service Ferretry does not know',
      amber: several ? 'several' : 'host',
    };
  return { ...base, service: row.id, label: row.label, amber: several ? 'several' : 'program' };
}
