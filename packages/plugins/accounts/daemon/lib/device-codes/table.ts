import type { DeviceCodeAmber, DeviceCodeService } from '../../../contract/routes/index.ts';

/**
 * WHICH SERVICE A DEVICE CODE IS FOR (W3-2, RFC 8628), as one table and one pure reader. Nothing here runs a program or reads a
 * terminal: it is handed the text of a screen and the program the kernel PROVED at it.
 *
 * A code is "known" only when ALL hold: the address it prints is the service's own (https, no user, no port, an exact host and
 * path from the table), the proved program is one of that service's, and the text read is ATTRIBUTED to that program (the caller
 * proved it first appeared after the program took the front and that no ferret input reached the pane since: see
 * `service.ts`). Anything else is amber (no one-tap button): `several` when the text holds more than one code or more than one
 * address, `host` when the address is not in the table (the generic reading, always), `program` when the address is a
 * service's own but the program is unproved, another program's, or the text cannot be attributed to it. A ferret can print any
 * text into its pane, so the screen proves nothing by itself.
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
    // `aws sso login`: device.sso.<region>.amazonaws.com ONLY. `<id>.awsapps.com` is any organisation's own portal (anyone can
    // create one), so it is never trusted here: it reads as an unknown address, amber.
    owns: host => /^device\.sso\.[a-z0-9-]+\.amazonaws\.com$/u.test(host),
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
 * Reads the device code the text shows, or `undefined` when it shows none. `text` is the output block to read (the caller cuts it
 * from the pane: only what appeared after the program took the front). `program` is the program the kernel proved at the terminal
 * (never argv text); `undefined` when nothing was proved. `attributed` is the caller's proof that this text was printed by that
 * program and not typed or printed by a ferret; when it is false, no code is known, whatever the address.
 */
export function readDeviceCode(
  text: string,
  program: string | undefined,
  attributed: boolean,
): DeviceCodeReading | undefined {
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
  const proved = attributed && program !== undefined && row.programs.includes(program);
  const amber = several ? ('several' as const) : proved ? undefined : ('program' as const);
  return { ...base, service: row.id, label: row.label, ...(amber === undefined ? {} : { amber }) };
}

/** The pane's lines with the ends of the lines and the blank lines at the bottom taken off, so a pane and its later self compare. */
const trimmed = (screen: string): readonly string[] => {
  const lines = screen.split('\n').map(line => line.trimEnd());
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines;
};

/** What a pane showed after an earlier look at it. `aligned` is false when the earlier look cannot be found at the top of it. */
export interface OutputBlock {
  readonly text: string;
  readonly aligned: boolean;
}

/**
 * ONLY WHAT APPEARED AFTER `baseline`: the pane may have scrolled, so the earlier look is found as the longest tail of it that is
 * the top of the pane now, and what follows is the block. A pane that no longer holds the earlier look (cleared, redrawn in
 * place) is not aligned: all of it is returned and the caller cannot attribute any of it.
 */
export function blockAfter(baseline: string, screen: string): OutputBlock {
  const before = trimmed(baseline);
  const now = trimmed(screen);
  if (before.length === 0) return { text: now.join('\n'), aligned: true };
  for (let drop = 0; drop < before.length; drop += 1) {
    const tail = before.slice(drop);
    if (tail.length <= now.length && tail.every((line, at) => line === now[at]))
      return { text: now.slice(tail.length).join('\n'), aligned: true };
  }
  return { text: now.join('\n'), aligned: false };
}
