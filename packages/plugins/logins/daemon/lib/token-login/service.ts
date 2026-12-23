/**
 * The Claude 1-year token login: `claude setup-token` driven from a browser or `fy`, with the daemon holding the token for
 * exactly as long as it takes to hand it to the Vault.
 *
 * ## Its own spawn, NOT the harness-login service
 *
 * The harness sign-in service shows every output line to a per-line callback on the main thread and writes the harness's
 * own credential into the harness's own store; neither fits a flow whose OUTPUT is the credential. This flow has its own
 * child, its own reader ({@link TokenOutputReader}: two recognisers, a 4 KiB window, zeroed at the end) and ONE
 * destination for the token: `vault.put`. Nothing else reads, logs, answers, audits or keeps it.
 *
 * ## The login file
 *
 * `store: environment`, `harness: claude`, `provider: anthropic`, `token: ${secret:CLAUDE_TOKEN_<ID>}`, `tokenIssuedAt`.
 * The file names the secret; the value is in the Vault. A login that already exists as anything but a token login is
 * refused (a token would silently replace its sign-in).
 *
 * ## Windows
 *
 * The whole flow has 10 minutes ({@link TOKEN_LOGIN_WINDOW_MS}); the link must appear within
 * {@link URL_WAIT_MS}; a code is answered within {@link TOKEN_WAIT_MS}.
 */
import { AsyncResource } from 'node:async_hooks';
import type { LoginTokenCodeResponse, LoginTokenStartResponse } from '../../../contract/index.ts';
import { HarnessLoginVerificationUrlSchema } from '../../../contract/index.ts';
import { harnessKey } from '../shared/harness.ts';
import type { LocatedProgram } from '../shared/located-program.ts';
import { TokenOutputReader } from './capture.ts';

export const TOKEN_LOGIN_WINDOW_MS = 10 * 60_000;
export const URL_WAIT_MS = 20_000;
export const TOKEN_WAIT_MS = 60_000;

/** Fixed prefix of the Vault name a token login's token is filed under. */
const TOKEN_SECRET_PREFIX = 'CLAUDE_TOKEN_';

/** The Vault name for a login id: `work-2` → `CLAUDE_TOKEN_WORK_2`. */
export const tokenSecretName = (loginId: string): string =>
  `${TOKEN_SECRET_PREFIX}${loginId.toUpperCase().replaceAll('-', '_')}`;

/** A refusal in a sentence. Never carries a token, a code or any child output. */
export class TokenLoginRefusal extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
    this.name = 'TokenLoginRefusal';
  }
}

/** One running `setup-token` child, as the service sees it. */
export interface TokenChild {
  /** Write to the child's terminal. `false` once it has stopped reading. */
  write(value: string): boolean;
  kill(): void;
  /** Settled when the child has ended AND its output has been read to the end. */
  readonly exited: Promise<number>;
}

export interface TokenChildHandlers {
  /** A chunk of the child's terminal output (stdout and the pty's merged stderr). */
  readonly output: (chunk: Uint8Array) => void;
  /** Bytes of the wrapper's own stderr: counted by the reader, never stored. */
  readonly stderr: (bytes: number) => void;
}

interface ExistingLogin {
  readonly harness: string;
  readonly token?: string;
}

export type LoginWriteResult = 'written' | 'held' | 'conflict' | 'refused';

export interface TokenLoginDeps {
  readonly spawn: (handlers: TokenChildHandlers, program: string) => TokenChild;
  /** Where Claude Code is now, asked at every start by the rule its ferrets' starts use. */
  readonly locate: () => Promise<LocatedProgram>;
  /** `vault.put`: the one destination of the token. */
  readonly putSecret: (name: string, value: string) => Promise<void>;
  /** The login file as it is in effect, or nothing. */
  readonly existing: (loginId: string) => ExistingLogin | undefined;
  /** Writes `config/logins/<id>.yaml` as the caller; never carries a value, only the secret reference. */
  readonly writeLogin: (loginId: string, patch: Readonly<Record<string, unknown>>) => Promise<LoginWriteResult>;
  readonly now: () => number;
  readonly after: (ms: number, run: () => void) => () => void;
  /** Counts only: how many bytes of child stderr went by (the one thing logged about it). */
  readonly note: (
    loginId: string,
    what: 'started' | 'link' | 'stored' | 'ended',
    detail?: Record<string, number>,
  ) => void;
}

/**
 * The caller a later callback runs for. The token arrives from the child's output, long after the request that started or
 * answered the sign-in has returned, and the login file is written then ON THAT PERSON'S BEHALF (`writeAsCaller`). The
 * kernel asks, for a file an agent's edit would hold, whether the ambient call is a person's; a callback that ran with no
 * call in progress would count as a ferret's and the person's own sign-in would wait for an approval. So the flow keeps who
 * started it and who answered it (`AsyncResource.bind` captures the ambient call now and restores it when run) instead of
 * hoping the context survives the child's output. It carries a call, never a credential: a ferret's own call, carried the
 * same way, is still a ferret's and still waits.
 */
const carryCall = (run: (token: string) => void): ((token: string) => void) => AsyncResource.bind(run);

type Phase = 'starting' | 'awaiting-code' | 'exchanging' | 'finished';

interface Flow {
  readonly loginId: string;
  readonly child: TokenChild;
  readonly reader: TokenOutputReader;
  readonly cancelWindow: () => void;
  phase: Phase;
  url?: string;
  waitUrl: Deferred<string>;
  waitToken: Deferred<'stored' | { readonly failed: string }> | undefined;
  codeSent: boolean;
  /** Runs the finish as the call that started (and then answered) this sign-in; see {@link carryCall}. */
  finish: (token: string) => void;
}

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(settle => {
    resolve = settle;
  });
  return { promise, resolve };
}

const raceTimer = async <T>(
  deps: Pick<TokenLoginDeps, 'after'>,
  promise: Promise<T>,
  ms: number,
): Promise<T | 'timeout'> => {
  const timeout = deferred<'timeout'>();
  const cancel = deps.after(ms, () => timeout.resolve('timeout'));
  try {
    return await Promise.race([promise, timeout.promise]);
  } finally {
    cancel();
  }
};

export class TokenLoginService {
  #flow: Flow | undefined;
  #stopped = false;

  constructor(private readonly deps: TokenLoginDeps) {}

  async start(loginId: string): Promise<LoginTokenStartResponse> {
    const secret = tokenSecretName(loginId);
    if (!/^[a-z0-9][a-z0-9-]*$/u.test(loginId) || secret.length > 64)
      throw new TokenLoginRefusal(
        'that login id is not usable (lowercase letters, digits and dashes, up to 50)',
        'bad_login_id',
      );
    const existing = this.deps.existing(loginId);
    if (existing !== undefined && (existing.harness !== harnessKey('claude') || existing.token === undefined))
      throw new TokenLoginRefusal(
        `the login ${loginId} already exists and is not a Claude token login; choose a new id`,
        'login_exists',
      );
    const program = await this.deps.locate();
    if (!program.found) throw new TokenLoginRefusal(`${program.reason} ${program.remedy}`, 'no_link');
    if (this.#stopped) throw new TokenLoginRefusal('this daemon is stopping, so it starts no sign-in', 'no_link');
    // Any flow still running is ended first: its link is bound to ITS child, and one pty at a time is plenty.
    this.#end(this.#flow);

    const waitUrl = deferred<string>();
    const reader = new TokenOutputReader({
      url: found => {
        flow.url = found;
        if (flow.phase === 'starting') flow.phase = 'awaiting-code';
        this.deps.note(loginId, 'link');
        waitUrl.resolve(found);
      },
      token: found => {
        flow.finish(found);
      },
    });
    const child = this.deps.spawn(
      { output: chunk => reader.feed(chunk), stderr: bytes => reader.countStderr(bytes) },
      program.path,
    );
    const flow: Flow = {
      loginId,
      child,
      reader,
      cancelWindow: this.deps.after(TOKEN_LOGIN_WINDOW_MS, () => this.#end(flow)),
      phase: 'starting',
      waitUrl,
      waitToken: undefined,
      codeSent: false,
      finish: carryCall(found => {
        void this.#finish(flow, found);
      }),
    };
    this.#flow = flow;
    this.deps.note(loginId, 'started');
    void child.exited.then(() => {
      // The child is gone: whoever waits for a link or a token is told, and the window is released.
      if (flow.phase !== 'finished') {
        flow.waitToken?.resolve({ failed: 'Claude ended before it gave a token' });
        waitUrl.resolve('');
      }
      this.#end(flow);
    });

    const url = await raceTimer(this.deps, waitUrl.promise, URL_WAIT_MS);
    const checked = url === 'timeout' || url === '' ? undefined : HarnessLoginVerificationUrlSchema.safeParse(url);
    if (checked === undefined || !checked.success) {
      this.#end(flow);
      throw new TokenLoginRefusal(
        'Claude did not offer a sign-in link; check that Claude Code is installed (a 1-year token sign-in works on Linux only for now), or sign in the usual way',
        'no_link',
      );
    }
    return { url: checked.data };
  }

  async submitCode(loginId: string, code: string): Promise<LoginTokenCodeResponse> {
    const flow = this.#flow;
    if (flow === undefined || flow.loginId !== loginId || flow.phase === 'finished')
      throw new TokenLoginRefusal('there is no token sign-in running for this login; start one first', 'no_flow');
    if (flow.phase === 'starting')
      throw new TokenLoginRefusal(
        'this sign-in has not published a link yet, so there is no code to bring back',
        'not_ready',
      );
    if (flow.phase === 'exchanging')
      throw new TokenLoginRefusal('a code is already being exchanged; wait for the answer', 'busy');
    flow.phase = 'exchanging';
    // The person who brings the code back is the caller the login file is written for.
    flow.finish = carryCall(found => {
      void this.#finish(flow, found);
    });
    flow.waitToken = deferred();
    const waiting = flow.waitToken;
    // The code is typed and Enter pressed. It is held nowhere: not in a field, a log or the answer.
    const written = flow.child.write(`${code}\r`);
    flow.codeSent = true;
    if (!written) {
      this.#end(flow);
      return { ok: false, reason: 'Claude has stopped listening; start a new sign-in' };
    }
    const result = await raceTimer(this.deps, waiting.promise, TOKEN_WAIT_MS);
    if (result === 'stored') return { ok: true };
    if (result === 'timeout') {
      // Claude is still waiting for a code (it refuses a bad one and asks again): the person may try another.
      if (flow.phase === 'exchanging') {
        flow.phase = 'awaiting-code';
        flow.waitToken = undefined;
      }
      return {
        ok: false,
        reason: 'Claude did not accept that code; paste the whole code Claude shows you, or start again',
      };
    }
    return { ok: false, reason: result.failed };
  }

  cancel(loginId: string): void {
    if (this.#flow?.loginId === loginId) this.#end(this.#flow);
  }

  shutdown(): void {
    this.#stopped = true;
    this.#end(this.#flow);
  }

  /** The token is here. It goes to the Vault, the login file is written, the child ends. */
  async #finish(flow: Flow, token: string): Promise<void> {
    if (flow.phase === 'finished') return;
    const waiting = flow.waitToken;
    const loginId = flow.loginId;
    flow.phase = 'finished';
    const answer = async (): Promise<'stored' | { readonly failed: string }> => {
      try {
        await this.deps.putSecret(tokenSecretName(loginId), token);
      } catch {
        return { failed: 'the token could not be stored in the Vault, so nothing was changed' };
      }
      // The token has done its one job; from here only the secret's NAME is used.
      const reference = `\${secret:${tokenSecretName(loginId)}}`;
      const outcome = await this.deps
        .writeLogin(loginId, {
          harness: harnessKey('claude'),
          store: 'environment',
          provider: 'anthropic',
          token: reference,
          tokenIssuedAt: new Date(this.deps.now()).toISOString(),
        })
        .catch(() => 'refused' as const);
      this.deps.note(loginId, 'stored');
      if (outcome === 'written') return 'stored';
      if (outcome === 'held')
        return { failed: 'the token is stored, and the login is waiting for the owner to approve it' };
      return { failed: 'the token is stored, but the login file could not be written; try again' };
    };
    const result = await answer();
    // Answered BEFORE the end, so the waiter hears the outcome and not the generic "ended".
    waiting?.resolve(result);
    this.#end(flow);
  }

  #end(flow: Flow | undefined): void {
    if (flow === undefined) return;
    flow.phase = 'finished';
    flow.cancelWindow();
    flow.reader.dispose();
    try {
      flow.child.kill();
    } catch {
      // already gone
    }
    if (this.#flow === flow) this.#flow = undefined;
    this.deps.note(flow.loginId, 'ended', { stderrBytes: flow.reader.stderrBytes });
    flow.waitUrl.resolve('');
    flow.waitToken?.resolve({ failed: 'the sign-in ended; start a new one' });
  }
}
