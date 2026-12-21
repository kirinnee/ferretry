import { randomBytes } from 'node:crypto';

/**
 * THE ONE-RUN NONCES THE DOCKER HELPER ANSWERS TO (W3-3a). A nonce lives in the memory of this daemon and in the
 * environment of ONE docker child. It answers only:
 *   - its own registry,
 *   - once (a second ask for the same registry is refused),
 *   - while the pid it was bound to is that run's live child, and the run has not ended.
 * An unbound, ended, spent or unknown nonce is refused the same way, so nothing tells a guesser which it was.
 */
interface Run {
  readonly registry: string;
  readonly token: () => Promise<string>;
  pid: number | undefined;
  spent: boolean;
}

export type NonceAnswer = { readonly ok: true; readonly secret: string } | { readonly ok: false };

export class RunNonces {
  readonly #runs = new Map<string, Run>();

  constructor(
    private readonly alive: (pid: number) => boolean,
    private readonly random: () => string = () => randomBytes(24).toString('base64url'),
  ) {}

  /** A fresh nonce for a run that may be answered only for `registry`; `token` is read at the moment of the one answer. */
  mint(registry: string, token: () => Promise<string>): string {
    const nonce = this.random();
    this.#runs.set(nonce, { registry, token, pid: undefined, spent: false });
    return nonce;
  }

  /** The run's child has started: from now the nonce answers while this pid lives. */
  bind(nonce: string, pid: number): void {
    const run = this.#runs.get(nonce);
    if (run !== undefined && run.pid === undefined) run.pid = pid;
  }

  /** The run ended (or failed to start): the nonce is dead. */
  end(nonce: string): void {
    this.#runs.delete(nonce);
  }

  async answer(nonce: string, registry: string): Promise<NonceAnswer> {
    const run = this.#runs.get(nonce);
    if (run === undefined || run.spent || run.pid === undefined || run.registry !== registry || !this.alive(run.pid))
      return { ok: false };
    run.spent = true;
    try {
      return { ok: true, secret: await run.token() };
    } catch {
      return { ok: false };
    }
  }
}
