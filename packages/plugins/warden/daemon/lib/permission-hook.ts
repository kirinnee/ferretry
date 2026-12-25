/**
 * THE PERMISSION HOOK: Claude asks the Warden itself about the very call it is about to ask a person about.
 *
 * WHY. A Yes pressed by key needs the call in Claude's own file, and a real Claude does not write a call that waits for an answer
 * until after it was answered (seen with a real model: no Bash call in the file for 101 s while the question stood). So on a real
 * Claude every plain read was left standing. Claude's own `PermissionRequest` hook runs only when a question is about to stand, and
 * it carries the tool and its whole input: the judged input IS the executed input. This class judges that input and answers
 * `allow`, or says nothing at all.
 *
 * WHAT IT NEVER DOES (the conditions of this form):
 * - It answers `allow` or NOTHING. Never deny (the No stays as it is), never changed input, never a rule that allows the next one.
 * - Only the `Bash` tool, only a command the fixed rules judge safe ({@link judgeCommand}, the short list of plain reads), and only
 *   the whole input Claude sent: a description, a background run, a sandbox switch, a second tool or a subagent's call (`agent_id`)
 *   is nothing.
 * - Every gate the Yes passes today, asked again here: the Warden is on, this computer is online, the ferret is known and running,
 *   and a ferret a person drives is not held, typed into or watched. Any doubt is nothing.
 * - A body that is too long, not whole JSON or of another shape is nothing. One ferret may ask only so often.
 * - The call is read from a body, never from an argument, and kept nowhere: the only memory is a digest, for ten seconds, so the
 *   screen way of the same question finds nothing to press (one Yes, never two).
 *
 * NOTHING ANSWERED means Claude asks its person as before: a hook that is absent, slow, broken, or a daemon that is away costs
 * nothing. The decision is written down as Activity row like any Yes (who, what kind, never the command).
 *
 * Pure but for its ports.
 */
import { createHash } from 'node:crypto';
import { isPlainCommand, judgeCommand } from './command-judge.ts';

/** `POST /v1/warden/permission-request`: the route Claude's `PermissionRequest` hook posts Claude's own JSON to. */
export const PERMISSION_REQUEST_ROUTE = 'POST /v1/warden/permission-request';

/** The most bytes of Claude's JSON the route reads. A longer one is nothing (a command that long is not on the short list anyway). */
export const PERMISSION_BODY_BYTES = 32 * 1024;

/**
 * What the route answers on yes: the one word `allow`, and nothing else (an empty answer is no). The hook script of Claude's own plugin
 * turns it into Claude's `PermissionRequest` answer: the harness's own format is the harness's alone.
 */
export const PERMISSION_ALLOW = 'allow';

/** How many questions one ferret may ask the Warden in a minute (a person reads one question at a time; this is a runaway's bound). */
const ASKS_PER_MINUTE = 60;
const MINUTE_MS = 60_000;

/** How long an allowed call is remembered so the screen way leaves the same question alone. */
export const HOOK_ALLOWED_MS = 10_000;

/** What a ferret is, as far as this question needs it. */
export interface HookFerret {
  /** Known and not stopped, ended or failed. */
  readonly alive: boolean;
  /** A ferret a person drives (not an autonomous one). */
  readonly driven: boolean;
}

export interface PermissionHookPorts {
  /** The Warden is on. */
  enabled(): Promise<boolean>;
  /** This computer is offline (a provider probe says so). Optional like everywhere else. */
  offlineNow?(): Promise<boolean>;
  /** The ferret behind the credential, or `undefined` when the daemon holds none. */
  ferret(sessionId: string): Promise<HookFerret | undefined>;
  /** A driven ferret's screen is idle and unheld: no person is typing, holding or watching it. */
  screenAllows(sessionId: string): Promise<boolean>;
  nowMs(): number;
  /** The one Activity row of an allowed question. */
  acted(sessionId: string, action: 'approve_command', outcome: 'done', detail: string): void;
  /** A journal line; never carries the command. */
  record(type: string, data: Readonly<Record<string, string>>): void;
}

/** The words of the one row an allowed question leaves. */
export const HOOK_ALLOWED_NOTE = 'Allowed a plain read through Claude’s own permission hook.';

interface Asked {
  readonly command: string;
  readonly detail: string | undefined;
}

const record = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * What Claude's hook JSON asks, or `undefined` for anything that is not a plain Bash question of the ferret itself. The shape is
 * Claude's own (`hook_event_name`, `tool_name`, `tool_input`); a field that makes the call more than one plain line is a refusal
 * to read it.
 */
export function readPermissionRequest(text: string): Asked | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!record(value) || value.hook_event_name !== 'PermissionRequest' || value.tool_name !== 'Bash') return undefined;
  // A subagent's call (Claude names its agent): its question is not this ferret's alone, so it stands as it always did.
  if (value.agent_id !== undefined) return undefined;
  const input = value.tool_input;
  if (!record(input) || typeof input.command !== 'string') return undefined;
  // The call must run now, in the shell Claude shows: not in the background, not outside its sandbox.
  if (input.run_in_background === true || input.dangerouslyDisableSandbox === true) return undefined;
  const description = input.description;
  if (description !== undefined && typeof description !== 'string') return undefined;
  return { command: input.command, detail: description === undefined || description === '' ? undefined : description };
}

const digestOf = (command: string): string => createHash('sha256').update(command).digest('hex');

export class WardenPermissionHook {
  private readonly asks = new Map<string, number[]>();
  private readonly lanes = new Map<string, Promise<void>>();
  private readonly allowed = new Map<string, { readonly digest: string; readonly at: number }>();

  constructor(private readonly ports: PermissionHookPorts) {}

  /**
   * Whether the question of this ferret that stands now was allowed through the hook a moment ago: the screen way then presses
   * nothing for it. After {@link HOOK_ALLOWED_MS} the question is the screen way's again, as before the hook existed.
   */
  allowedNow(sessionId: string, command: string | undefined): boolean {
    const kept = this.allowed.get(sessionId);
    if (kept === undefined || command === undefined) return false;
    if (this.ports.nowMs() - kept.at > HOOK_ALLOWED_MS) {
      this.allowed.delete(sessionId);
      return false;
    }
    return kept.digest === digestOf(command);
  }

  private admit(sessionId: string): boolean {
    const now = this.ports.nowMs();
    const recent = (this.asks.get(sessionId) ?? []).filter(at => now - at < MINUTE_MS);
    if (recent.length >= ASKS_PER_MINUTE) {
      this.asks.set(sessionId, recent);
      return false;
    }
    this.asks.set(sessionId, [...recent, now]);
    return true;
  }

  /**
   * The word `allow`, or `undefined`: nothing, and the question stands. Two questions of ONE ferret (parallel calls) are judged one after
   * the other, each on its own input; ferrets never wait for each other.
   */
  answer(sessionId: string, body: string): Promise<string | undefined> {
    const before = this.lanes.get(sessionId) ?? Promise.resolve();
    const mine = before.then(
      async () => await this.judge(sessionId, body),
      async () => await this.judge(sessionId, body),
    );
    const tail = mine.then(
      () => undefined,
      () => undefined,
    );
    this.lanes.set(sessionId, tail);
    void tail.then(() => {
      if (this.lanes.get(sessionId) === tail) this.lanes.delete(sessionId);
    });
    return mine;
  }

  private async judge(sessionId: string, body: string): Promise<string | undefined> {
    const left = (why: string): undefined => {
      this.ports.record('fleet.warden_permission_hook_left', { sessionId, why });
      return undefined;
    };
    if (body.length > PERMISSION_BODY_BYTES) return left('too-long');
    if (!this.admit(sessionId)) return left('too-often');
    const asked = readPermissionRequest(body);
    if (asked === undefined) return left('not-a-plain-bash-question');
    // The rules judge exactly what Claude will run: the raw input (no trim), with any description as the detail that refuses it.
    if (!isPlainCommand(asked.command)) return left('not-one-plain-line');
    if (!judgeCommand(asked.command, asked.detail, 'transcript').safe) return left('not-on-the-short-list');
    if (!(await this.ports.enabled().catch(() => false))) return left('warden-off');
    if ((await this.ports.offlineNow?.().catch(() => true)) === true) return left('offline');
    const ferret = await this.ports.ferret(sessionId).catch(() => undefined);
    if (ferret === undefined || !ferret.alive) return left('ferret-not-running');
    if (ferret.driven && !(await this.ports.screenAllows(sessionId).catch(() => false))) return left('screen-held');
    // The gates are asked once more right before the answer: what changed while they were read is nothing.
    if ((await this.ports.offlineNow?.().catch(() => true)) === true) return left('offline');
    this.allowed.set(sessionId, { digest: digestOf(asked.command), at: this.ports.nowMs() });
    this.ports.acted(sessionId, 'approve_command', 'done', HOOK_ALLOWED_NOTE);
    this.ports.record('fleet.warden_command_hook_allowed', { sessionId });
    return PERMISSION_ALLOW;
  }
}
