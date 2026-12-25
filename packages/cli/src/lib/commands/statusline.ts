/**
 * `fy statusline`: what every Claude runtime's `statusLine.command` runs (`'fy' statusline [--then '<own>']`, the one
 * spelling Runtimes materialises).
 *
 * Claude hands that command the turn's JSON on stdin, `rate_limits` included. This records that block as the login's
 * PASSIVE usage reading (`<home>/state/logins/credentials/<FY_CREDENTIAL>/usage.json`, the file Logins' daemon reads), then runs the
 * person's OWN status line command with the same stdin, so what they see is what they saw before. A status line must
 * never break a session: input that is not JSON, no `FY_CREDENTIAL` or a failed write skip the recording and still
 * exit 0; with `--then` the exit code is theirs.
 *
 * It never opens the daemon connection: it runs after every turn, and it must work with no daemon up.
 *
 * The record's shape and the percentage/reset rules are Logins' (`plugins/logins/daemon/lib/credentials/usage.ts` and
 * `quota.ts`), whose daemon library is not part of its contract: like Runtimes' copy of the statusLine spelling, this
 * is a small copy of the one reading, kept to the same rules.
 */
import { optionText } from '../argv.ts';
import type { ShellContext, ShellVerb } from '../shell-context.ts';

/** The environment variable naming the login a runtime spends (`CREDENTIAL_ENV`, set by materialisation). */
const CREDENTIAL_ENV = 'FY_CREDENTIAL';
/** The most of stdin a status line reads. Claude's payload is a few kilobytes. */
const INPUT_LIMIT = 1024 * 1024;
/** A window's reset further ahead than this is not a real reset (a forged or broken number): the whole window is dropped. */
const MAX_RESET_AHEAD_MS = 8 * 24 * 60 * 60 * 1000;

interface StatuslineWindow {
  readonly usedPercent?: number;
  readonly resetAt?: number;
}

/** One passive reading, exactly as `usage.json` holds it (`PassiveUsageRecordSchema`). */
export interface StatuslineUsageRecord {
  readonly version: 1;
  readonly source: 'claude-statusline';
  readonly at: number;
  readonly fiveHour?: StatuslineWindow;
  readonly weekly?: StatuslineWindow;
}

/** What `fy statusline` needs from the machine beyond stdin and the environment. */
export interface StatuslinePorts {
  /** Writes the login's passive reading atomically (temp file, then rename), `0600`. */
  writeUsage(credentialId: string, record: StatuslineUsageRecord): Promise<void>;
  /** Runs the person's own command through `sh -c` with this stdin; its output goes straight to ours. Answers its exit code. */
  chain(command: string, stdin: string): Promise<number>;
  now(): number;
}

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

function percent(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : undefined;
}

/** ISO timestamps, epoch seconds and epoch milliseconds, as milliseconds. */
function resetAt(value: unknown): number | undefined {
  let milliseconds: number | undefined;
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) milliseconds = parsed;
  } else if (typeof value === 'number' && Number.isFinite(value)) {
    milliseconds = Math.abs(value) < 100_000_000_000 ? value * 1000 : value;
  }
  if (milliseconds === undefined || !Number.isFinite(milliseconds) || milliseconds < 0) return undefined;
  return Math.trunc(milliseconds);
}

/** Two resets this close (one minute) are the same window: the provider's own stamp moves by a little between calls. */
const SAME_WINDOW_MS = 60_000;

/**
 * INSIDE ONE WINDOW USAGE ONLY GROWS. A ferret that has been idle redraws its status line (a resize, a mode change, a restart)
 * and hands over its LAST answer's number under a NEW time, which would read as fresh over what a working ferret on the same
 * login wrote a minute ago. So, each window on its own: the same reset and a LOWER percent keeps what is stored; an EARLIER
 * reset is an old window and is dropped; a LATER reset is the new window and is taken. A window with no reset or no stored
 * counterpart is taken as it comes.
 */
function growingWindow(
  kept: StatuslineWindow | undefined,
  next: StatuslineWindow | undefined,
): { readonly window: StatuslineWindow | undefined; readonly taken: boolean } {
  if (next === undefined) return { window: undefined, taken: false };
  if (kept?.resetAt === undefined || next.resetAt === undefined) return { window: next, taken: true };
  if (next.resetAt < kept.resetAt - SAME_WINDOW_MS) return { window: kept, taken: false };
  const same = Math.abs(next.resetAt - kept.resetAt) <= SAME_WINDOW_MS;
  if (same && kept.usedPercent !== undefined && (next.usedPercent === undefined || next.usedPercent < kept.usedPercent))
    return { window: kept, taken: false };
  return { window: next, taken: true };
}

/**
 * What to store when `next` arrives over `kept`: each window decided alone ({@link growingWindow}). `undefined`: nothing of
 * `next` is taken, so the file stays as it is and its time is not renewed. A window `next` does not carry is not carried.
 */
export function growingUsage(
  kept: StatuslineUsageRecord | undefined,
  next: StatuslineUsageRecord,
): StatuslineUsageRecord | undefined {
  if (kept === undefined) return next;
  if (kept.at >= next.at) return undefined;
  const short = growingWindow(kept.fiveHour, next.fiveHour);
  const long = growingWindow(kept.weekly, next.weekly);
  if (!short.taken && !long.taken) return undefined;
  return {
    version: 1,
    source: 'claude-statusline',
    at: next.at,
    ...(short.window === undefined ? {} : { fiveHour: short.window }),
    ...(long.window === undefined ? {} : { weekly: long.window }),
  };
}

function windowOf(raw: unknown, at: number): { readonly window?: StatuslineWindow; readonly measured: boolean } {
  const record = asRecord(raw);
  const usedPercent = percent(record.used_percentage);
  const claimed = resetAt(record.resets_at);
  if (claimed !== undefined && claimed > at + MAX_RESET_AHEAD_MS) return { measured: false };
  const reset = claimed;
  if (usedPercent === undefined && reset === undefined) return { measured: false };
  return {
    window: {
      ...(usedPercent === undefined ? {} : { usedPercent }),
      ...(reset === undefined ? {} : { resetAt: reset }),
    },
    measured: usedPercent !== undefined,
  };
}

/** The passive record one statusLine payload yields, or nothing when it measured nothing. */
function statuslineUsageRecord(payload: string, at: number): StatuslineUsageRecord | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload) as unknown;
  } catch {
    return undefined;
  }
  const limits = asRecord(asRecord(parsed).rate_limits);
  const short = windowOf(limits.five_hour, at);
  const long = windowOf(limits.seven_day, at);
  if (!short.measured && !long.measured) return undefined;
  return {
    version: 1,
    source: 'claude-statusline',
    at,
    ...(short.window === undefined ? {} : { fiveHour: short.window }),
    ...(long.window === undefined ? {} : { weekly: long.window }),
  };
}

/** The whole of stdin, bounded; an unreadable stdin is empty. */
async function readInput(stream: AsyncIterable<Uint8Array>): Promise<string> {
  const decoder = new TextDecoder();
  let text = '';
  let kept = 0;
  try {
    for await (const chunk of stream) {
      if (kept >= INPUT_LIMIT) continue;
      const slice = chunk.byteLength > INPUT_LIMIT - kept ? chunk.slice(0, INPUT_LIMIT - kept) : chunk;
      kept += slice.byteLength;
      text += decoder.decode(slice, { stream: true });
    }
  } catch {
    return text;
  }
  return text + decoder.decode();
}

export const statuslineVerb: ShellVerb = async (context: ShellContext): Promise<number> => {
  const { world, invocation } = context;
  const ports = world.statusline;
  const payload = await readInput(world.host.stdin());
  const id = world.environment[CREDENTIAL_ENV]?.trim();
  if (ports !== undefined && id !== undefined && id !== '') {
    const record = statuslineUsageRecord(payload, ports.now());
    if (record !== undefined) {
      try {
        await ports.writeUsage(id, record);
      } catch {
        /* a status line never fails over its own bookkeeping */
      }
    }
  }
  const own = optionText(invocation, 'then')?.trim() ?? '';
  if (own === '' || ports === undefined) return 0;
  return await ports.chain(own, payload);
};
