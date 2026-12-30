/**
 * THE STATUS LINE A FERRET'S CLAUDE IS LAUNCHED WITH: it hands the subscription's usage number to Ferretry.
 *
 * Claude calls its `statusLine.command` after every turn with the turn's JSON on stdin (`rate_limits` included). The command
 * built here records that block as the login's passive reading by running `fy statusline`, and runs the person's OWN status
 * line command with the same stdin, so what they see is what they saw before (the same output; the exit code is theirs).
 *
 * THE LOGIN IS BAKED IN BY THE DAEMON, from the launch it is making, in the command's own environment. It never comes from
 * the ferret's environment or from the payload, so a ferret cannot name another login by what it sets or says. (A login's own
 * environment cannot carry it: the kernel drops every `FY_` name from it.)
 *
 * THE LOAD: Claude calls the line often and every call would start a program. A small stamp file (the epoch second of the last
 * start, in the ferret's own home, never in the person's `~/.claude`) lets at most one `fy` start through per 30 seconds and login (the
 * first answer after a move brings the number of the new login, however short ago the old one's was told); the
 * person's own line runs every time regardless. Only a call whose input carries a number (`rate_limits`) can start `fy` or spend
 * the stamp: Claude also runs the line at the start of a session, before any answer, with no number in it, and that call must not
 * use up the 30 seconds the first real number needs. (A number that arrives inside 30 seconds of a start waits for the next turn's.) Any fault reading or writing the stamp lets the start through: the number is
 * a convenience, the line is never held back for it.
 */

/** The name of a login's stamp file, beside the other files of the ferret's home. */
export const usageStampFile = (login: string): string => `usage-stamp-${login}`;

/** The fewest seconds between two starts of `fy` for one ferret. */
export const USAGE_MIN_SECONDS = 30;

const quote = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`;

export interface UsageStatusLineInput {
  /** The `fy` executable, as the tools server is run. */
  readonly fyCommand: string;
  /** The login this ferret was started on: the one the daemon resolved for the launch. */
  readonly login: string;
  /** The absolute path of the stamp file. */
  readonly stamp: string;
  /** The person's own status line command, when their settings name one. */
  readonly own?: string | undefined;
  /** The other keys of the person's own `statusLine` (`padding`, `refreshInterval`, ...), carried along so the line looks the same. */
  readonly extra?: Readonly<Record<string, unknown>> | undefined;
}

/** The `statusLine` setting: a shell command (Claude runs it through `sh`). */
export function usageStatusLine(input: UsageStatusLineInput): Readonly<Record<string, unknown>> & {
  readonly type: 'command';
  readonly command: string;
} {
  const own = input.own?.trim() ?? '';
  const chain = own === '' ? '' : ` --then ${quote(own)}`;
  // No number or throttled: only the person's own line runs (its stdin and exit code pass through), or nothing when they have none.
  const skipped = own === '' ? 'exit 0' : `printf '%s' "$P" | sh -c ${quote(own)}\nexit $?`;
  const command = [
    `S=${quote(input.stamp)}`,
    // The whole input is read first, EXACTLY (a marker keeps its last newline from being cut off): the call at the start of a
    // session carries no number, and must not spend the stamp.
    'P=$(cat; printf x)',
    'P=${P%x}',
    'case "$P" in *rate_limits*)',
    'N=$(date +%s)',
    'L=$(cat "$S" 2>/dev/null)',
    'case "$L" in ""|*[!0-9]*) L=0;; esac',
    `if [ $((N-L)) -ge ${USAGE_MIN_SECONDS} ] || [ $((N-L)) -lt 0 ]; then`,
    'echo "$N" >"$S" 2>/dev/null',
    `printf '%s' "$P" | FY_CREDENTIAL=${quote(input.login)} ${quote(input.fyCommand)} statusline${chain}`,
    'exit $?',
    'fi;;',
    'esac',
    skipped,
  ].join('\n');
  return { ...input.extra, type: 'command', command };
}

/** The `statusLine` a settings document names (with a command), when it names one. */
export function ownStatusLine(
  document: unknown,
): { readonly command: string; readonly extra: Record<string, unknown> } | undefined {
  if (typeof document !== 'object' || document === null) return undefined;
  const line = (document as { statusLine?: unknown }).statusLine;
  if (typeof line !== 'object' || line === null || Array.isArray(line)) return undefined;
  const { command, type: _type, ...extra } = line as Record<string, unknown>;
  return typeof command === 'string' && command.trim() !== '' ? { command, extra } : undefined;
}
