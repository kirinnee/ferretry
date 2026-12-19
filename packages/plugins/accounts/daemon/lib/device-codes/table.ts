import type { DeviceCodeAmber, DeviceCodeService } from '../../../contract/routes/index.ts';

/**
 * WHICH SERVICE A DEVICE CODE IS FOR (W3-2, RFC 8628), as one table and one pure reader. Nothing here runs a program or reads a
 * terminal: it is handed the text of a screen and the program the kernel PROVED at it.
 *
 * A code is "known" only when BOTH hold: the address it prints is the service's own (https, no user, no port, an exact host and
 * path from the table), and the proved program is one of that service's. Anything else is amber (no one-tap button):
 * `host` when the address is not in the table (the generic reading, always), `program` when the address is a service's own but
 * the program that printed it is unproved or another program's. A ferret can print any text into its pane, so the screen
 * proves nothing by itself.
 */

interface ServiceRow {
  readonly id: Exclude<DeviceCodeService, 'other'>;
  readonly label: string;
  /** The programs (proved names) that sign in to it. */
  readonly programs: readonly string[];
  /** Whether this exact https host and path is the service's device page. */
  readonly owns: (host: string, path: string) => boolean;
}

const startsWith = (path: string, prefix: string): boolean => path === prefix || path.startsWith(`${prefix}/`);

const SERVICES: readonly ServiceRow[] = [
  {
    id: 'github',
    label: 'GitHub',
    programs: ['gh', 'git-credential-manager'],
    owns: (host, path) => host === 'github.com' && startsWith(path, '/login/device'),
  },
  {
    id: 'aws',
    label: 'AWS',
    programs: ['aws'],
    // `aws sso login`: device.sso.<region>.amazonaws.com; the start page of an IAM Identity Center is <id>.awsapps.com.
    owns: host => /^device\.sso\.[a-z0-9-]+\.amazonaws\.com$/u.test(host) || /^[a-z0-9-]+\.awsapps\.com$/u.test(host),
  },
  {
    id: 'gcloud',
    label: 'Google Cloud',
    programs: ['gcloud'],
    owns: (host, path) =>
      (host === 'accounts.google.com' && startsWith(path, '/o/oauth2/device')) ||
      ((host === 'google.com' || host === 'www.google.com') && startsWith(path, '/device')),
  },
  {
    id: 'azure',
    label: 'Azure',
    programs: ['az'],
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
  readonly amber?: DeviceCodeAmber;
}

const URL_AT = /https:\/\/[^\s"'<>)\]]+/gu;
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

/** The code printed last, by its `user_code=` in an address, or by the word "code" with the token after it or on the next line. */
function codeOf(
  lines: readonly string[],
  addresses: readonly { readonly query: URLSearchParams }[],
): string | undefined {
  for (const address of [...addresses].reverse()) {
    const fromQuery = tokenIn(address.query.get('user_code')?.toUpperCase() ?? '');
    if (fromQuery !== undefined) return fromQuery;
  }
  for (let at = lines.length - 1; at >= 0; at -= 1) {
    const line = lines[at] ?? '';
    const word = /\bcode\b/iu.exec(line);
    if (word === null) continue;
    const same = tokenIn(line.slice(word.index + word[0].length));
    if (same !== undefined) return same;
    const next = lines.slice(at + 1).find(each => each.trim() !== '');
    const after = next === undefined ? undefined : tokenIn(next);
    if (after !== undefined) return after;
  }
  return undefined;
}

/**
 * Reads the device code a screen shows, or `undefined` when it shows none. `program` is the program the kernel proved at the
 * terminal (never argv text); `undefined` when nothing was proved.
 */
export function readDeviceCode(screen: string, program: string | undefined): DeviceCodeReading | undefined {
  const lines = screen.split('\n').map(line => line.replaceAll(/\p{Cc}/gu, ' '));
  const addresses = [...screen.matchAll(URL_AT)]
    .map(match => plainAddress(match[0].replace(/[.,;:]+$/u, '')))
    .filter(address => address !== undefined);
  const known = addresses.find(address => SERVICES.some(row => row.owns(address.host, address.path)));
  const shown = known ?? addresses[addresses.length - 1];
  if (shown === undefined) return undefined;
  const code = codeOf(lines, addresses);
  if (code === undefined) return undefined;
  const row = SERVICES.find(each => each.owns(shown.host, shown.path));
  const base = { code, host: shown.host.slice(0, 253), path: shown.path.slice(0, 200) };
  if (row === undefined) return { ...base, service: 'other', label: 'a service Ferretry does not know', amber: 'host' };
  const proved = program !== undefined && row.programs.includes(program);
  return { ...base, service: row.id, label: row.label, ...(proved ? {} : { amber: 'program' as const }) };
}
