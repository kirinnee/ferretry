/**
 * THE LOGINS A SETUP IMPORT TOOK OVER AND NOTHING HAS ANSWERED ON YET. Such a login was made from what the person's own tool had in its
 * settings: Ferretry copied it and never saw it work, so it says "Not tried yet", never Ready, until an answer came back on it. An answer is
 * a ferret's reply that a model wrote (a line the tool wrote itself, such as an API error, is none) or a Test that passed.
 *
 * Asked only while the list holds a login: a computer that took nothing over reads no transcript here.
 */

/** What is asked about the ferrets of a login. */
export interface LoginAnswers {
  /** Whether a model has answered a ferret that runs on this login. */
  answeredOn(login: string): Promise<boolean>;
}

export interface UntriedStore {
  read(): Promise<readonly string[]>;
  /** Changes the list in one step; the answer is what stands afterwards. */
  update(change: (logins: readonly string[]) => readonly string[]): Promise<void>;
}

export class UntriedLogins {
  #seen: ReadonlySet<string> = new Set();
  constructor(
    private readonly store: UntriedStore,
    private readonly ferrets: LoginAnswers,
  ) {}

  /** Whether nothing has answered on this login yet, as of the last {@link settle}. */
  has(login: string): boolean {
    return this.#seen.has(login);
  }

  async add(login: string): Promise<void> {
    await this.store.update(logins => (logins.includes(login) ? logins : [...logins, login]));
    this.#seen = new Set([...this.#seen, login]);
  }

  async tried(login: string): Promise<void> {
    await this.store.update(logins => logins.filter(other => other !== login));
    this.#seen = new Set([...this.#seen].filter(other => other !== login));
  }

  /** Reads the list, and takes off every login a model has answered on since. Never throws: what cannot be read stays "not tried". */
  async settle(): Promise<void> {
    try {
      this.#seen = new Set(await this.store.read());
      for (const login of this.#seen)
        if (await this.ferrets.answeredOn(login).catch(() => false)) await this.tried(login);
    } catch {
      // The list could not be read or written: the last known one stands.
    }
  }
}
