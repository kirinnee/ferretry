/**
 * Claude's own remote login. Nothing here is shared with Codex, and that is the design.
 *
 * ## What this flow actually is, observed rather than inferred
 *
 * Read by running `claude auth login --claudeai` with **piped** stdio at claude-code 2.1.220:
 *
 *     Opening browser to sign in…
 *     If the browser didn't open, visit: <OSC8 link>https://claude.com/cai/oauth/authorize?…<OSC8 end>
 *     Paste code here if prompted >
 *
 * Three facts follow, and each one shapes this file:
 *
 * 1. **The paste prompt is reached with piped stdio.** That is the entire remote leg: the daemon does
 *    not have to make the harness do anything new, only stop inheriting a terminal.
 * 2. **There is no localhost callback in this path.** `redirect_uri` is
 *    `https://platform.claude.com/oauth/code/callback` — a hosted page that SHOWS the reader a code. So
 *    what comes back is a CODE off a web page, not a redirected address, and a surface that asked for
 *    "the URL you were redirected to" would be describing a different flow.
 * 3. **The code is PKCE-bound, and this can now be cited.** The printed URL carries
 *    `code_challenge=…&code_challenge_method=S256`, so the verifier is inside this child and the daemon
 *    could not redeem the code it forwards even if it kept one. `docs/design/harness-login.md` §4.2
 *    recorded this as an assumption it could not cite; the observation above is the citation.
 *
 * ## Why the argv is `auth login` and not `/login`
 *
 * `packages/fleet/src/adapters/process-login.ts` launches `<wrapper> /login`, which hands a slash
 * command to the interactive TUI. That is right for a person at a terminal and it is not what was
 * verified above. `auth login` is the subcommand observed to print a URL and read a paste with piped
 * stdio, so the daemon-side flow uses it. **The CLI path is not changed** — it keeps inheriting a
 * terminal and stays the fallback for everything this flow cannot do.
 *
 * `--claudeai` is explicit rather than left to the default: a credential signed in here is a
 * subscription account, and `--console` is the API-billing login, which is a different credential for a
 * kind of login this flow never applies to.
 *
 * ## Everything here is PURE
 *
 * A stage in, a stage out. The child, the clock, the deadline and the write all belong to the service,
 * so nothing in this module can hold output, hold a code, or reach a running program. The one value a
 * person brings back never enters this file at all: `decideClaudeSubmit` answers whether a write is
 * allowed
 * and the service performs it, which is what makes "the submitted value is write-only" a property of
 * the shape rather than a rule somebody has to remember.
 */
import type { ClaudeLoginFlow, HarnessLoginLastCode } from '../../../contract/index.ts';
import { HarnessLoginVerificationUrlSchema } from '../../../contract/index.ts';
import { stripTerminalEscapes, verificationUrlIn } from './output.ts';
import type { HarnessLoginFlowBase, HarnessLoginSubmitDecision } from './ports.ts';

/** What to run after the harness command (and the credential's own arguments). */
export const CLAUDE_LOGIN_ARGV: readonly string[] = ['auth', 'login', '--claudeai'];

/**
 * Hosts whose sign-in page this flow will send a person to.
 *
 * Declared, and deliberately short. `claude.com` is what 2.1.220 prints; `claude.ai` and
 * `anthropic.com` are the same product's other names. A URL on any other host is not published — see
 * {@link verificationUrlIn} for why that refusal is worth more than the convenience of accepting
 * anything a child prints.
 */
export const CLAUDE_VERIFICATION_HOSTS: readonly string[] = ['claude.com', 'claude.ai', 'anthropic.com'];

/**
 * What one Claude login is waiting for.
 *
 * Four stages, and none of them is a device code: Claude has no device grant, so there is no state in
 * which a person types a code at the provider rather than bringing one back.
 */
export type ClaudeLoginStage =
  | { readonly stage: 'starting' }
  | {
      readonly stage: 'awaiting-code';
      readonly verificationUrl: string;
      /** Claude refused the last code and is waiting for another. Published, so a person can see it. */
      readonly lastCode?: 'rejected';
      /**
       * A code went to the child and Claude has not refused it on sight. Published as `checking`, so a page shows
       * the code was taken; it is also what lets an exit after a submission be read as the provider refusing it.
       */
      readonly codeSent?: true;
    }
  | { readonly stage: 'complete' }
  | ClaudeLoginFailure;

/** How a Claude login ended badly. `lastCode` is set only when the code itself is why. */
export interface ClaudeLoginFailure {
  readonly stage: 'failed';
  readonly reason: string;
  readonly remedy: string;
  readonly lastCode?: HarnessLoginLastCode;
  /** Claude's program is not on this machine. */
  readonly missingTool?: true;
}

/** Where every Claude login starts. */
export const CLAUDE_LOGIN_START: ClaudeLoginStage = { stage: 'starting' };

/**
 * The lines Claude writes to stderr when a pasted value is not a code, and then keeps reading: the words changed once.
 *
 * Quoted from the installed CLI's own `auth login` handler (claude-code 2.1.281, and the same words
 * `docs/design/harness-login.md` §6 captured at 2.1.220): a paste that does not split into `code#state`
 * gets exactly the first, and 2.1.353 and 2.1.357 say the second (both seen); the prompt stays open. Matched as a line PREFIX, never a search, so no other
 * output — and nothing a provider page could put in a URL — can contribute a match.
 */
const CLAUDE_INVALID_CODE_LINES = [
  'Invalid code. Please make sure the full code was copied',
  "That doesn't look like the full code",
];

/**
 * The stage one raw output line moves this flow to.
 *
 * The URL is validated through the SHARED wire schema before it is held rather than after: a value the
 * daemon would not be allowed to publish is a value it must not hold as though it could. A line that
 * yields nothing leaves the stage exactly as it was and is dropped — never stored, never journaled.
 *
 * `starting` is advanced by a URL; `awaiting-code` only by Claude's refusal of a code, which becomes the
 * recognised value `rejected` and carries none of the child's text. Any other output after the URL is
 * Claude's own prompt text and progress chatter, and a second recognised URL would move a flow a person
 * is already acting on.
 */
export function observeClaudeLine(stage: ClaudeLoginStage, rawLine: string): ClaudeLoginStage {
  if (stage.stage === 'awaiting-code') {
    const line = stripTerminalEscapes(rawLine).trimStart();
    if (!CLAUDE_INVALID_CODE_LINES.some(words => line.startsWith(words))) return stage;
    // The value never reached the provider, so nothing is in flight any more: the prompt is open again.
    return { stage: 'awaiting-code', verificationUrl: stage.verificationUrl, lastCode: 'rejected' };
  }
  if (stage.stage !== 'starting') return stage;
  const found = verificationUrlIn(stripTerminalEscapes(rawLine), CLAUDE_VERIFICATION_HOSTS);
  if (found === undefined) return stage;
  const checked = HarnessLoginVerificationUrlSchema.safeParse(found);
  return checked.success ? { stage: 'awaiting-code', verificationUrl: checked.data } : stage;
}

/**
 * The stage once a code has been written to the child.
 *
 * Clearing `lastCode` here is what stops the previous refusal being read as a verdict on the NEW code
 * while Claude is still deciding. Called before the write, so a refusal that races back cannot be
 * overwritten by it.
 */
export function claudeCodeSent(stage: ClaudeLoginStage): ClaudeLoginStage {
  return stage.stage === 'awaiting-code'
    ? { stage: 'awaiting-code', verificationUrl: stage.verificationUrl, codeSent: true }
    : stage;
}

/** How this login ends when a code is why, or nothing when the ordinary ending applies. */
export function claudeEnding(
  stage: ClaudeLoginStage,
  cause: 'window' | { readonly exit: number },
): ClaudeLoginFailure | undefined {
  if (stage.stage !== 'awaiting-code') return undefined;
  if (cause === 'window') {
    return {
      stage: 'failed',
      reason: 'the sign-in link expired before Claude accepted a code',
      remedy: 'Start a new sign-in to get a fresh link.',
      lastCode: 'expired',
    };
  }
  // Claude exits only after a well-formed code went to the provider and the exchange failed — its own
  // `Login failed:` path. "Could not sign in with that code" is true whatever the provider's reason was.
  if (cause.exit === 0 || stage.codeSent !== true) return undefined;
  return {
    stage: 'failed',
    reason: 'Claude could not sign in with that code',
    remedy: 'Start a new sign-in for a fresh link, then paste the whole code Claude shows you.',
    lastCode: 'rejected',
  };
}

/**
 * Whether the person's value may be written to the child now.
 *
 * The three refusals are three different next actions. `refused` before a URL is published means "wait,
 * there is nothing to bring back yet"; `conflict` on a settled flow means "this login is over, start
 * another"; and neither is a retry invitation the way a bare failure would read.
 */
export function decideClaudeSubmit(stage: ClaudeLoginStage): HarnessLoginSubmitDecision {
  if (stage.stage === 'complete') return { decision: 'conflict', reason: 'this login has already finished' };
  if (stage.stage === 'failed') {
    return { decision: 'conflict', reason: `this login is no longer running: ${stage.reason}` };
  }
  if (stage.stage === 'starting') {
    return {
      decision: 'refused',
      reason: 'this login has not published a sign-in link yet, so there is nothing to bring a code back for',
    };
  }
  return { decision: 'write' };
}

/** The wire projection for this stage, in Claude's own state names. */
export function claudeProjection(base: HarnessLoginFlowBase, stage: ClaudeLoginStage): ClaudeLoginFlow {
  if (stage.stage === 'awaiting-code') {
    return {
      harness: 'claude-code',
      ...base,
      state: 'awaiting-code',
      verificationUrl: stage.verificationUrl,
      ...(stage.lastCode === undefined ? {} : { lastCode: stage.lastCode }),
      ...(stage.codeSent === undefined ? {} : { checking: stage.codeSent }),
    };
  }
  if (stage.stage === 'complete') {
    return { harness: 'claude-code', ...base, state: 'complete' };
  }
  if (stage.stage === 'failed') {
    return {
      harness: 'claude-code',
      ...base,
      state: 'failed',
      reason: stage.reason,
      remedy: stage.remedy,
      ...(stage.lastCode === undefined ? {} : { lastCode: stage.lastCode }),
      ...(stage.missingTool === undefined ? {} : { missingTool: stage.missingTool }),
    };
  }
  return { harness: 'claude-code', ...base, state: 'starting' };
}
