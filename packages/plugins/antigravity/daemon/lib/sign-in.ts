import { addDuration, instantFromEpochMs, milliseconds, type Instant } from '@ferretry/std';
import {
  ANTIGRAVITY_CODE_REFUSAL,
  AntigravityCodeRequestSchema,
  ANTIGRAVITY_SCREEN_CHANGED,
  ANTIGRAVITY_SIGN_IN_WINDOW_MS,
  type AntigravitySignIn,
} from '../../contract/index.ts';
import { appendScreenText, readSignInScreen, SIGN_IN_SCREEN_VERSION } from './sign-in-screen.ts';

/**
 * ONE agy SIGN-IN AT A TIME, driven from the app (the contract is `contract/sign-in.ts`).
 *
 * What crosses this file, and what does not:
 * - The code a person brings back goes to agy's input in {@link AntigravitySignInFlow.submit} and is held nowhere: it is a
 *   parameter of one write, never a field.
 * - agy writes its own credential. The daemon holds no token, and reads agy's output only as a bounded tail of the screen,
 *   dropped when the flow ends; nothing is logged and no part of the output is stored.
 * - The link is published only when it is Google's own sign-in page (`readSignInScreen`).
 *
 * Ending: the person's cancel, the window running out, agy exiting, and the daemon stopping all kill agy's whole process
 * group. A start while one runs answers the one that runs.
 */

/** A running agy under a pseudo-terminal. `write` is one value in; `kill` ends the whole group; the output arrives as text. */
export interface SignInChild {
  write(value: string): boolean;
  kill(): void;
  readonly exited: Promise<number>;
}

export interface SignInPorts {
  /** The pinned agy that would run, or why it cannot (not installed, or not the version whose screens were read). */
  readonly program: () => Promise<{ readonly binary: string; readonly version: string } | undefined>;
  /** Starts agy in the machine's own sign-in home. The caller gets every chunk of what agy printed. */
  readonly spawn: (binary: string, onOutput: (chunk: string) => void) => Promise<SignInChild>;
  readonly nowMs: () => number;
  /** A one-shot timer; the returned function cancels it. */
  readonly after: (milliseconds: number, run: () => void) => () => void;
  /** A sign-in ended well, maybe with another account: what was read of the one before is not true any more. */
  readonly onSignedIn?: () => void;
}

/** How long agy may take to show a screen this reader knows, before this is "a screen it does not know". */
const FIRST_SCREEN_MS = 20_000;
/** How long agy may take to reach its idle prompt after a code. */
const CONFIRM_MS = 90_000;

type Stage =
  | { readonly stage: 'starting'; readonly expiresAt: Instant }
  | {
      readonly stage: 'awaiting-code';
      readonly expiresAt: Instant;
      readonly verificationUrl: string;
      readonly lastCode?: 'rejected';
    }
  | { readonly stage: 'confirming'; readonly expiresAt: Instant }
  | { readonly stage: 'signed-in' }
  | { readonly stage: 'failed'; readonly reason: string; readonly remedy: string }
  | { readonly stage: 'idle' };

const FAILED = (reason: string, remedy: string): Stage => ({ stage: 'failed', reason, remedy });
/** The way out at a terminal, with the program's own path: Ferretry's copy is on no `PATH`, so a bare `agy` would not be found there. */
const atATerminal = (binary: string): string => `Sign in at a terminal on this machine: ${binary}`;
/** The start failed because `script` (the pseudo-terminal) is not there: some Fedora machines come without it. */
const isScriptMissing = (error: unknown): boolean =>
  error instanceof Error &&
  ((error as { readonly code?: unknown }).code === 'ENOENT' || /executable not found in \$PATH/iu.test(error.message));

export class AntigravitySignInFlow {
  readonly #ports: SignInPorts;
  #stage: Stage = { stage: 'idle' };
  #child: SignInChild | undefined;
  #tail = '';
  #pressed = false;
  /** The program of the running sign-in, for the sentence that sends a person to a terminal. */
  #binary = '';
  #cancelTimers: (() => void)[] = [];

  constructor(ports: SignInPorts) {
    this.#ports = ports;
  }

  /** The state a browser sees. */
  view(): AntigravitySignIn {
    const s = this.#stage;
    if (s.stage === 'idle') return { state: 'idle' };
    if (s.stage === 'signed-in') return { state: 'signed-in' };
    if (s.stage === 'failed') return { state: 'failed', reason: s.reason, remedy: s.remedy };
    if (s.stage === 'awaiting-code') {
      return {
        state: 'awaiting-code',
        expiresAt: s.expiresAt,
        verificationUrl: s.verificationUrl,
        ...(s.lastCode === undefined ? {} : { lastCode: s.lastCode }),
      };
    }
    // `confirming` is a code on its way: nothing for the person to do, so it reads as the start of the wait.
    return { state: 'starting', expiresAt: s.expiresAt };
  }

  get running(): boolean {
    return this.#child !== undefined;
  }

  async start(): Promise<AntigravitySignIn> {
    if (this.running) return this.view();
    const found = await this.#ports.program();
    if (found === undefined) {
      this.#stage = FAILED('Antigravity is not installed on this machine yet', 'Install it, then sign in.');
      return this.view();
    }
    if (found.version !== SIGN_IN_SCREEN_VERSION) {
      this.#stage = FAILED(ANTIGRAVITY_SCREEN_CHANGED, atATerminal(found.binary));
      return this.view();
    }
    this.#binary = found.binary;
    const expiresAt = addDuration(instantFromEpochMs(this.#ports.nowMs()), milliseconds(ANTIGRAVITY_SIGN_IN_WINDOW_MS));
    this.#stage = { stage: 'starting', expiresAt };
    this.#tail = '';
    this.#pressed = false;
    try {
      this.#child = await this.#ports.spawn(found.binary, chunk => this.#onOutput(chunk));
    } catch (error) {
      this.#stage = isScriptMissing(error)
        ? FAILED(
            'This sign-in needs the small program "script", and this computer has none',
            'Install it (Fedora: sudo dnf install util-linux-script), then try again.',
          )
        : FAILED('Antigravity could not be started here', atATerminal(found.binary));
      return this.view();
    }
    const child = this.#child;
    this.#cancelTimers = [
      this.#ports.after(ANTIGRAVITY_SIGN_IN_WINDOW_MS, () => this.#end(child, 'window')),
      this.#ports.after(FIRST_SCREEN_MS, () => {
        if (this.#child === child && this.#stage.stage === 'starting') this.#end(child, 'screen');
      }),
    ];
    void child.exited.then(code => this.#end(child, { exit: code }));
    return this.view();
  }

  /**
   * Writes the one code to agy, then exactly one carriage return. Answers whether it was written; the code is not kept.
   * The route has already parsed it; this checks again so no caller can type anything but a code into agy's terminal.
   */
  submit(raw: string): { readonly written: boolean; readonly reason?: string } {
    const parsed = AntigravityCodeRequestSchema.safeParse({ code: raw });
    if (!parsed.success) return { written: false, reason: ANTIGRAVITY_CODE_REFUSAL };
    const code = parsed.data.code;
    const child = this.#child;
    const stage = this.#stage;
    if (child === undefined || stage.stage !== 'awaiting-code') {
      return { written: false, reason: 'no sign-in is waiting for a code' };
    }
    this.#tail = '';
    this.#stage = { stage: 'confirming', expiresAt: stage.expiresAt };
    if (!child.write(`${code}\r`)) {
      this.#stage = { ...stage, lastCode: 'rejected' };
      return { written: false, reason: 'Antigravity was no longer reading' };
    }
    this.#cancelTimers.push(
      this.#ports.after(CONFIRM_MS, () => {
        if (this.#child === child && this.#stage.stage === 'confirming') this.#end(child, 'unconfirmed');
      }),
    );
    return { written: true };
  }

  cancel(): AntigravitySignIn {
    const child = this.#child;
    if (child !== undefined) this.#end(child, 'cancelled');
    return this.view();
  }

  /** The daemon is stopping. */
  shutdown(): void {
    const child = this.#child;
    if (child !== undefined) this.#end(child, 'cancelled');
  }

  #onOutput(chunk: string): void {
    if (this.#child === undefined) return;
    this.#tail = appendScreenText(this.#tail, chunk);
    const screen = readSignInScreen(this.#tail);
    const stage = this.#stage;
    if (screen.kind === 'signed-in' && (stage.stage === 'starting' || stage.stage === 'confirming')) {
      this.#finish({ stage: 'signed-in' });
      return;
    }
    if (stage.stage === 'starting') {
      if (screen.kind === 'menu' && !this.#pressed) {
        this.#pressed = true;
        this.#child.write('\r');
      } else if (screen.kind === 'menu-changed') {
        this.#finish(FAILED(ANTIGRAVITY_SCREEN_CHANGED, atATerminal(this.#binary)));
      } else if (screen.kind === 'link') {
        this.#stage = { stage: 'awaiting-code', expiresAt: stage.expiresAt, verificationUrl: screen.url };
      }
    }
  }

  #end(child: SignInChild, cause: 'window' | 'screen' | 'unconfirmed' | 'cancelled' | { readonly exit: number }): void {
    if (this.#child !== child) return;
    this.#finish(endingOf(this.#stage, cause, this.#binary));
  }

  /** Settles on `next`, stops agy and drops everything held about the run. */
  #finish(next: Stage): void {
    const child = this.#child;
    this.#child = undefined;
    for (const cancel of this.#cancelTimers) cancel();
    this.#cancelTimers = [];
    this.#tail = '';
    this.#stage = next;
    child?.kill();
    if (next.stage === 'signed-in') this.#ports.onSignedIn?.();
  }
}

/** What a sign-in that was still running becomes when it ends for `cause`. Pure. */
function endingOf(
  stage: Stage,
  cause: 'window' | 'screen' | 'unconfirmed' | 'cancelled' | { readonly exit: number },
  binary: string,
): Stage {
  if (cause === 'cancelled') return { stage: 'idle' };
  if (stage.stage === 'signed-in' || stage.stage === 'failed' || stage.stage === 'idle') return stage;
  if (cause === 'window') {
    return FAILED(
      'the sign-in link expired before Antigravity accepted a code',
      'Start a new sign-in to get a fresh link.',
    );
  }
  if (cause === 'screen') return FAILED(ANTIGRAVITY_SCREEN_CHANGED, atATerminal(binary));
  if (cause === 'unconfirmed' || stage.stage === 'confirming') {
    return FAILED(
      'Antigravity did not confirm that code',
      'Start a new sign-in for a fresh link, then paste the whole code the page shows.',
    );
  }
  // agy ended before it showed any screen. On macOS that is how the Linux-only `script` form fails (BSD `script` has no
  // `-c`), so the sentence says so rather than blaming agy's screens.
  return stage.stage === 'starting'
    ? FAILED(
        'Antigravity ended before it showed its sign-in screen. Signing in from the app is not ready on macOS yet',
        atATerminal(binary),
      )
    : FAILED('Antigravity stopped before the sign-in finished', 'Start a new sign-in.');
}
