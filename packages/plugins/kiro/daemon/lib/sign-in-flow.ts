import { addDuration, instantFromEpochMs, milliseconds, type Instant } from '@ferretry/std';
import {
  KIRO_SCREEN_CHANGED,
  KIRO_SIGN_IN_WINDOW_MS,
  type KiroSignInFlowView,
  type KiroSignInLook,
  type KiroSignInWay,
} from '../../contract/index.ts';
import type { KiroSignInChild } from './sign-in-child.ts';
import { appendScreenText, kiroMenuKey, readKiroGrant, readKiroMenu, screenLines } from './sign-in-screen.ts';
import type { SettingAnswer } from './sign-in-setting.ts';

/**
 * ONE KIRO SIGN-IN AT A TIME, driven from the app (the contract is `contract/sign-in.ts`).
 *
 * - The link and the code go to the presser alone ({@link KiroSignInFlow.view}); they live in one field, gone when the flow ends, and
 *   are in no log, no error and no file. Kiro writes its own sign-in; whether it did is asked of Kiro itself, for yes or no.
 * - Whatever ends the flow, Kiro is ended with its whole group and asked ONCE MORE: a person may have confirmed in the very second it was
 *   ended. "Yes" after a bad end is said (`not-in-use`), never kept quiet.
 * - The setting is turned on at the press, inside the act the person allowed, and taken back unless the flow ends well.
 * - A sign-in for an OWN ACCOUNT moves no setting: who spends it is chosen at a runtime, and nothing spends it by being signed in.
 */
export interface KiroSignInPorts {
  readonly program: () => Promise<{ readonly binary: string; readonly version: string } | undefined>;
  readonly spawn: (binary: string, onOutput: (chunk: string) => void, account?: string) => Promise<KiroSignInChild>;
  /** Kiro's own yes or no (its exit code alone), about this computer's sign-in or one own account. */
  readonly ask: (account?: string) => Promise<KiroSignInLook['signedIn']>;
  /** Told when Kiro said yes at the end of a sign-in of this computer. */
  readonly signedIn: () => void;
  readonly setting: {
    press(): Promise<SettingAnswer>;
    keep(): Promise<void>;
    takeBack(): Promise<boolean>;
    readonly spends: 'this-computer' | 'key';
  };
  readonly nowMs: () => number;
  /** A one-shot timer; the returned function cancels it. */
  readonly after: (milliseconds: number, run: () => void) => () => void;
  /** Names and versions only. */
  readonly warn: (message: string, fields?: Readonly<Record<string, string>>) => void;
}

/** Kiro has stopped writing for this long: what stands on the screen is whole. */
const SETTLED_MS = 150;
/** How long Kiro may take from its start to the link. */
const FIRST_SCREEN_MS = 20_000;
/** Words nobody has read before, after the link: Kiro may be through, so it is asked, this many times at most. */
const ASKS_AFTER_NEW_WORDS = 6;

type Cause = 'exit' | 'new-words' | 'cancelled' | 'window' | 'slow' | 'screen' | 'link' | 'stopping';

interface Run {
  readonly by: string;
  readonly way: KiroSignInWay;
  readonly account: string | undefined;
  readonly expiresAt: Instant;
  binary: string;
  version: string;
  child?: KiroSignInChild;
  tail: string;
  /** How often the menu had been drawn when a key was last pressed: the next key waits for the next drawing. */
  drawn: number;
  picked: boolean;
  grant: { readonly url: string; readonly code: string } | undefined;
  readonly words: Set<string>;
  asks: number;
  readonly timers: (() => void)[];
  settle?: () => void;
  /** The start itself, over once Kiro runs or never will: an end waits for it, so nothing is turned on behind its back. */
  begun?: Promise<unknown>;
  ending?: Promise<void>;
}

type Failed = Extract<KiroSignInFlowView, { readonly state: 'failed' }>;
const failed = (reason: string, remedy: string, terminal?: true): Failed => ({
  state: 'failed',
  reason,
  remedy,
  ...(terminal === undefined ? {} : { terminal }),
});

const AT_A_TERMINAL = 'Sign in at a terminal on this computer';
const NOT_ASKED = 'Ferretry could not ask Kiro whether it is signed in';

/** `script`, the program that gives a terminal, is not on this computer (some Fedora machines). */
const isMissing = (error: unknown): boolean =>
  error instanceof Error &&
  ((error as { readonly code?: unknown }).code === 'ENOENT' || /executable not found/iu.test(error.message));

const ENDS: Readonly<Record<Exclude<Cause, 'cancelled' | 'stopping'>, Failed>> = {
  exit: failed('Kiro stopped before the sign-in finished', 'Press again for a new code.'),
  'new-words': failed('Kiro stopped before the sign-in finished', 'Press again for a new code.'),
  window: failed('Nobody confirmed the code within 10 minutes', 'Press again for a new code.'),
  slow: failed('Kiro did not show its sign-in screen', AT_A_TERMINAL, true),
  screen: failed(KIRO_SCREEN_CHANGED, AT_A_TERMINAL, true),
  link: failed('Kiro showed a link Ferretry does not know, so it is not shown', AT_A_TERMINAL, true),
};

const NO_SCREEN = failed(
  'Kiro ended before it showed its sign-in screen. Signing in from here is not ready on a Mac yet',
  AT_A_TERMINAL,
  true,
);

export class KiroSignInFlow {
  readonly #ports: KiroSignInPorts;
  #run: Run | undefined;
  /** How the last flow ended, for the device that pressed it. */
  #last: { readonly by: string; readonly account: string | undefined; readonly view: KiroSignInFlowView } | undefined;

  constructor(ports: KiroSignInPorts) {
    this.#ports = ports;
  }

  view(by: string): KiroSignInFlowView {
    const run = this.#run;
    if (run === undefined) return this.#last?.by === by ? this.#last.view : { state: 'idle' };
    if (run.by !== by) return { state: 'elsewhere', expiresAt: run.expiresAt };
    if (run.ending !== undefined) return { state: 'finishing' };
    const { way, expiresAt, grant } = run;
    return grant === undefined
      ? { state: 'starting', with: way, expiresAt }
      : { state: 'awaiting-approval', with: way, expiresAt, verificationUrl: grant.url, userCode: grant.code };
  }

  /** Whose sign-in runs now, if any. */
  get runningFor(): string | undefined {
    return this.#run?.by;
  }

  /** Whether a sign-in to this account runs; without one, to this computer's. */
  runsFor(account?: string): boolean {
    return this.#run !== undefined && this.#run.account === account;
  }

  /** The own account what {@link view} tells `by` is about. */
  accountFor(by: string): string | undefined {
    const about = this.#run ?? this.#last;
    return about?.by === by ? about.account : undefined;
  }

  /**
   * Starts one for `by`. `permit` is asked once everything else is ready and before anything is written: `undefined` refuses (the person
   * has not said yes yet), else what it answers closes the act. A start while one runs changes nothing.
   */
  async start(
    by: string,
    way: KiroSignInWay,
    permit: () => { end(): void } | undefined,
    account?: string,
  ): Promise<void> {
    if (this.#run !== undefined) return;
    const now = instantFromEpochMs(this.#ports.nowMs());
    const run: Run = {
      by,
      way,
      account,
      expiresAt: addDuration(now, milliseconds(KIRO_SIGN_IN_WINDOW_MS)),
      binary: '',
      version: '',
      tail: '',
      drawn: 0,
      picked: false,
      grant: undefined,
      words: new Set(),
      asks: 0,
      timers: [],
    };
    // Taken before the first wait: two presses never start two.
    this.#run = run;
    this.#last = undefined;
    try {
      const begun = this.#begin(run, permit);
      run.begun = begun.catch(() => undefined);
      const said = await begun;
      if (said !== undefined) this.#over(run, said);
    } catch (error) {
      this.#over(run, undefined);
      throw error;
    }
  }

  /** Answers how it ended when it never got going, else nothing (it runs). */
  async #begin(run: Run, permit: () => { end(): void } | undefined): Promise<KiroSignInFlowView | undefined> {
    const found = await this.#ports.program();
    if (found === undefined) return failed('Kiro is not installed on this computer yet', 'Install it, then sign in.');
    run.binary = found.binary;
    run.version = found.version;
    const before = await this.#ports.ask(run.account);
    if (before === 'yes')
      return run.account !== undefined || this.#ports.setting.spends === 'this-computer'
        ? { state: 'signed-in' }
        : { state: 'not-in-use', why: 'already' };
    // Cancelled, or the daemon is stopping, while Kiro was asked.
    if (run.ending !== undefined) return undefined;
    const act = permit();
    if (act === undefined) return { state: 'idle' };
    try {
      if (run.account === undefined) {
        const written = await this.#ports.setting.press();
        if (!written.ok) return failed(written.reason, 'Nothing was changed.');
      }
    } finally {
      act.end();
    }
    if (run.ending !== undefined) {
      await this.#takeBack(run);
      return undefined;
    }
    try {
      run.child = await this.#ports.spawn(found.binary, chunk => this.#onOutput(run, chunk), run.account);
    } catch (error) {
      await this.#takeBack(run);
      return isMissing(error)
        ? failed(
            'This sign-in needs the small program "script", and this computer has none',
            'Install it (Fedora: sudo dnf install util-linux-script), then press again.',
            true,
          )
        : failed('Kiro could not be started here', AT_A_TERMINAL, true);
    }
    run.timers.push(
      this.#ports.after(KIRO_SIGN_IN_WINDOW_MS, () => void this.#end(run, 'window')),
      this.#ports.after(FIRST_SCREEN_MS, () => {
        if (run.grant === undefined) void this.#end(run, 'slow');
      }),
    );
    void run.child.exited.then(() => this.#end(run, 'exit'));
    return undefined;
  }

  /** How the last sign-in ended, only to be handed back to {@link KiroSignInFlow.forget}. */
  get ended(): object | undefined {
    return this.#last;
  }

  /**
   * Kiro says "not signed in" since, of this account (none: this computer's own): a kept good end is not true any more. `ended` was read
   * before Kiro was asked, so a newer end stays.
   */
  forget(ended: object | undefined, account?: string): void {
    const last = this.#last;
    if (last === undefined || last !== ended || last.account !== account) return;
    if (last.view.state === 'signed-in' || last.view.state === 'not-in-use') this.#last = undefined;
  }

  /** Ends a sign-in to this account, when one runs, and forgets how the last one ended: the account goes away. */
  async release(account: string): Promise<void> {
    if (this.runsFor(account)) await this.cancel();
    if (this.#last?.account === account) this.#last = undefined;
  }

  /** Ends whichever sign-in runs. Any device that may set this computer up may do it: ending is the stricter side. */
  async cancel(): Promise<void> {
    const run = this.#run;
    if (run !== undefined) await this.#end(run, 'cancelled');
    else this.#last = undefined;
  }

  /** The daemon is stopping: Kiro is ended and the setting taken back; nobody is left to be told more. */
  async shutdown(): Promise<void> {
    const run = this.#run;
    if (run !== undefined) await this.#end(run, 'stopping');
  }

  #onOutput(run: Run, chunk: string): void {
    if (this.#run !== run || run.ending !== undefined) return;
    if (run.grant !== undefined) {
      this.#newWords(run, chunk);
      return;
    }
    run.tail = appendScreenText(run.tail, chunk);
    run.settle?.();
    if (run.picked) this.#readGrant(run, screenLines(run.tail).whole);
    if (run.grant !== undefined || run.ending !== undefined) return;
    run.settle = this.#ports.after(SETTLED_MS, () => this.#settled(run));
  }

  /** Kiro has stopped writing: the menu is whole, or the last line of the link is. */
  #settled(run: Run): void {
    if (this.#run !== run || run.ending !== undefined || run.grant !== undefined) return;
    const { whole, last } = screenLines(run.tail);
    const lines = last.trim() === '' ? whole : [...whole, last];
    if (run.picked) {
      this.#readGrant(run, lines);
      return;
    }
    const menu = readKiroMenu(lines);
    if (menu.kind === 'changed') void this.#end(run, 'screen');
    // Exactly one key for each drawing of the menu, so a slow Kiro is never sent a key it did not show the place of.
    if (menu.kind !== 'menu' || menu.drawn <= run.drawn) return;
    run.drawn = menu.drawn;
    const key = kiroMenuKey(menu.marked, run.way);
    run.picked = key === '\r';
    run.child?.write(key);
  }

  #readGrant(run: Run, lines: readonly string[]): void {
    const read = readKiroGrant(lines, run.way);
    if (read.kind === 'refused') void this.#end(run, 'link');
    if (read.kind !== 'grant') return;
    run.grant = { url: read.url, code: read.code };
    run.tail = '';
  }

  /**
   * After the link Kiro only draws "waiting". A line that was not seen before may mean it is through but has more to say, so it is asked;
   * its own exit is the usual way. The words themselves are looked at for being new and dropped with the flow.
   */
  #newWords(run: Run, chunk: string): void {
    const fresh = screenLines(chunk)
      .whole.map(line => line.replace(/^\P{L}+/u, ''))
      .filter(line => line !== '' && !run.words.has(line));
    if (fresh.length === 0 || run.asks >= ASKS_AFTER_NEW_WORDS) return;
    for (const line of fresh) run.words.add(line);
    run.asks += 1;
    void this.#ports.ask(run.account).then(answer => {
      if (answer !== 'yes' || run.ending !== undefined) return;
      // Kiro usually ends by itself a moment later; it is given that moment.
      run.timers.push(this.#ports.after(FIRST_SCREEN_MS / 10, () => void this.#end(run, 'new-words')));
    });
  }

  #end(run: Run, cause: Cause): Promise<void> {
    run.ending ??= this.#finish(run, cause).catch(async () => {
      this.#ports.warn('a Kiro sign-in could not be ended cleanly', { cause });
      // Whatever went wrong, a key is the stricter side; not now, and the next start of the daemon does it.
      await this.#takeBack(run).catch(() => false);
      this.#over(run, failed('Kiro’s sign-in did not end cleanly', 'Look again before you start a new one.'));
    });
    return run.ending;
  }

  async #finish(run: Run, cause: Cause): Promise<void> {
    for (const cancel of run.timers.splice(0)) cancel();
    run.settle?.();
    run.tail = '';
    run.grant = undefined;
    run.words.clear();
    if (cause === 'screen' || cause === 'link' || cause === 'slow')
      this.#ports.warn('Kiro’s sign-in screen is not the one Ferretry knows', { cause, version: run.version });
    await run.begun;
    await run.child?.end();
    const signedIn = cause === 'stopping' ? 'unknown' : await this.#ports.ask(run.account);
    if (signedIn === 'yes' && run.account === undefined) this.#ports.signedIn();
    if (signedIn === 'yes' && (cause === 'exit' || cause === 'new-words')) {
      // Its mark may be of an earlier sign-in of this computer that was cancelled: an own account's good end never confirms that one.
      if (run.account === undefined) await this.#ports.setting.keep();
      this.#over(run, { state: 'signed-in' });
      return;
    }
    if (!(await this.#takeBack(run)))
      this.#ports.warn('Kiro’s setting could not be taken back now; the next start does it');
    this.#over(run, this.#after(run, signedIn, cause));
  }

  /** Only a sign-in of this computer turned the setting on, so only that one takes it back. */
  async #takeBack(run: Run): Promise<boolean> {
    return run.account !== undefined || (await this.#ports.setting.takeBack());
  }

  #after(run: Run, signedIn: KiroSignInLook['signedIn'], cause: Cause): KiroSignInFlowView {
    if (cause === 'stopping') return { state: 'idle' };
    if (signedIn === 'yes')
      return run.account !== undefined || this.#ports.setting.spends === 'this-computer'
        ? { state: 'signed-in' }
        : { state: 'not-in-use', why: 'after-the-end' };
    // Linux only: `script` of a Mac takes other words and ends at once.
    if (cause === 'exit' && run.drawn === 0) return NO_SCREEN;
    if (signedIn === 'unknown' && (cause === 'cancelled' || cause === 'exit' || cause === 'window'))
      return failed(NOT_ASKED, 'Look again before you start a new one.');
    return cause === 'cancelled' ? { state: 'idle' } : ENDS[cause];
  }

  #over(run: Run, view: KiroSignInFlowView | undefined): void {
    if (this.#run !== run) return;
    this.#run = undefined;
    this.#last = view === undefined || view.state === 'idle' ? undefined : { by: run.by, account: run.account, view };
  }
}
