/**
 * The one sentence under the install card when a tool did not end up usable. It says what the card says, once: a daemon reason that
 * already names the tool or already says "could not be installed" is a whole sentence and is never wrapped again, and a tool that WAS
 * installed but cannot be found is never called "not installed".
 */
import type { ToolInstallOutcome } from '../../../contract/index.ts';

type Failed = Extract<ToolInstallOutcome, { readonly outcome: 'failed' }>;

const opensWith = (text: string, label: string): boolean => text.toLowerCase().startsWith(label.toLowerCase());

/** The codes of a system network error: a name that could not be looked up, and a connection that was refused, dropped, timed out or had no route. */
const NETWORK_CODES: ReadonlySet<string> = new Set([
  'EAI_AGAIN',
  'EAI_NONAME',
  'EAI_NODATA',
  'ENOTFOUND',
  'ESERVFAIL',
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'ENETUNREACH',
  'EHOSTUNREACH',
]);
const CODE = '(E[A-Z_]+)';
/**
 * What Bun's network call (the daemon's download) really throws, read on Bun 1.4.4 (a name that cannot be looked up, a refused and a dropped
 * connection) and the system's own one-line forms. The reason must BE that and nothing more: one line, nothing before or after.
 */
const BARE_NETWORK_ERRORS: readonly RegExp[] = [
  // `getaddrinfo EAI_AGAIN storage.googleapis.com`
  new RegExp(`^getaddrinfo ${CODE}(?: ([A-Za-z0-9._-]+))?$`, 'u'),
  // `connect ECONNREFUSED 203.0.113.7:443`
  new RegExp(`^connect ${CODE}(?: ([A-Za-z0-9._:\\[\\]-]+))?$`, 'u'),
  // `ECONNREFUSED: Unable to connect. Is the computer able to access the url?` / `ECONNRESET: The socket connection was closed unexpectedly. ...`
  new RegExp(
    `^${CODE}: (?:Unable to connect\\. Is the computer able to access the url\\?|The socket connection was closed unexpectedly\\.[^\\n]*)$`,
    'u',
  ),
  // only the code
  new RegExp(`^${CODE}$`, 'u'),
];

/**
 * The daemon puts its own "<tool> could not be installed: " in front of an installer's raw error (runtimes/daemon/lib/generic-runtime.ts),
 * so the reason the card gets is that wrapper plus the raw text. One leading wrapper is taken off before the forms are compared.
 */
const WRAPPED = /^[^\n:]{1,60}? could not be installed: /u;
const withoutWrapper = (label: string, reason: string): string => {
  const own = `${label} could not be installed: `;
  if (reason.toLowerCase().startsWith(own.toLowerCase())) return reason.slice(own.length);
  return reason.replace(WRAPPED, '');
};

/** The sentence for a reason that is a bare system network error (wrapped by the daemon or not), or undefined for every other reason (which stays word for word). */
function networkSentence(label: string, reason: string): string | undefined {
  const bare = withoutWrapper(label, reason);
  for (const form of BARE_NETWORK_ERRORS) {
    const match = form.exec(bare);
    const code = match?.[1];
    if (code === undefined || !NETWORK_CODES.has(code)) continue;
    const address = match?.[2];
    const where = address === undefined ? 'the download server' : address;
    return `${label} could not be installed: this computer could not reach ${where}. Check its internet connection, or whether a firewall or proxy blocks that address, then try again. (${code})`;
  }
  return undefined;
}

export function installFailureSentence(label: string, outcome: Failed, pinned: boolean): string {
  const reason = outcome.reason.trim();
  if (outcome.cause === 'not-found-after-install') {
    // Installed, so no "to do it yourself, run" clause: running the same install again is not the way out.
    return opensWith(reason, label) ? reason : `${label}: ${reason}`;
  }
  const whole = opensWith(reason, label) || /could not be installed/i.test(reason);
  const said = networkSentence(label, reason) ?? (whole ? reason : `${label} could not be installed: ${reason}`);
  // A pinned plan's text describes Ferretry's own download (it names npm and is not runnable): no "run:" clause for it.
  return pinned ? said : `${said} To do it yourself, run: ${outcome.manualCommand}`;
}

/** An install that left tools not installed: the whole text (for a caller that shows one line) and each tool's own sentence (for its card). */
export class InstallFailure extends Error {
  override readonly name = 'InstallFailure';
  readonly byHarness: Readonly<Record<string, string>>;
  constructor(failed: readonly { readonly harness: string; readonly sentence: string }[]) {
    super(failed.map(one => one.sentence).join('\n'));
    this.byHarness = Object.fromEntries(failed.map(one => [one.harness, one.sentence]));
  }
}
