import {
  EXIT_NOT_THE_BUILD,
  EXIT_UPDATED_AGAIN,
  HAND_BACK_PREFIX,
  HAND_OVER_CLOSE_MS,
  HAND_OVER_COOL_MS,
  HAND_OVER_READY_MS,
  type Handshake,
  type HandOverShell,
  REPLAY_ID,
  type SuccessorProcess,
} from './hand-over.ts';

/**
 * THE RELAY: the outer process's line to a fresh tools server. Loaded only when a refusal first means another build.
 *
 * What it keeps true:
 * - A request that was refused never left this process, so handing it on is sending it once. A request already given to a
 *   successor that ends before answering is NEVER given to another: it is answered, in plain words, as one that may have run.
 * - From the first hand-over every line the harness sends goes to the successor in the order it was read, and every line the
 *   successor writes goes to the harness unchanged. The answer to the replayed `initialize` is the only line swallowed.
 * - One successor at a time. When it ends because the machine was updated again, this process starts the next one; no chain
 *   of processes grows. Any other end (or a start that fails) is a plain answer to what it held, and the next try waits.
 */

const RESPONSE_ID = /^\{"jsonrpc":"2\.0","id":(\d+|"(?:[^"\\]|\\.)*")/u;

interface Wire {
  readonly id?: unknown;
  readonly method?: unknown;
}

const parsed = (line: string): Wire | undefined => {
  try {
    const value: unknown = JSON.parse(line);
    return typeof value === 'object' && value !== null ? (value as Wire) : undefined;
  } catch {
    return undefined;
  }
};

/** The id key of a response a writer spelled another way than {@link RESPONSE_ID} expects; notifications and requests have none. */
const idOfResponse = (line: string): string | undefined => {
  const message = parsed(line);
  if (message === undefined || message.method !== undefined) return undefined;
  return typeof message.id === 'string' || typeof message.id === 'number' ? JSON.stringify(message.id) : undefined;
};

/** The key a request id is kept under (its JSON text), or nothing for a notification. */
const requestKey = (line: string): string | undefined => {
  const message = parsed(line);
  if (message === undefined || typeof message.method !== 'string') return undefined;
  return typeof message.id === 'string' || typeof message.id === 'number' ? JSON.stringify(message.id) : undefined;
};

export class Relay {
  #child: SuccessorProcess | undefined;
  #starting: Promise<boolean> | undefined;
  #ready = false;
  #closing = false;
  #coolUntil = 0;
  /** When the running successor was started (the shell's clock). */
  #startedAt = 0;
  /** Lines the harness sent that wait for the successor to be ready. */
  #outbox: string[] = [];
  /** Requests given to the successor and not yet answered, by id key. */
  readonly #pending = new Map<string, string>();
  /** Ids the successor handed back: refused by it, so never sent. */
  #handedBack = new Set<string>();

  constructor(
    private readonly shell: HandOverShell,
    private readonly write: (line: string) => void,
    private readonly handshake: Handshake,
  ) {}

  /** Whether the harness's lines go to a successor now (one is running or being started). */
  get active(): boolean {
    return this.#child !== undefined || this.#starting !== undefined;
  }

  async pass(message?: unknown): Promise<true | string> {
    if (this.#closing) return this.shell.plain;
    if (!this.active && this.shell.now() < this.#coolUntil) return this.shell.plain;
    if (!(await this.#up())) return this.shell.plain;
    if (message !== undefined) this.#forward(JSON.stringify(message));
    return true;
  }

  divert(line: string): boolean {
    if (!this.active) return false;
    this.#forward(line);
    return true;
  }

  async close(): Promise<void> {
    this.#closing = true;
    await this.#starting?.catch(() => undefined);
    const child = this.#child;
    if (child === undefined) return;
    child.closeInput();
    await Promise.race([child.exited, this.shell.sleep(HAND_OVER_CLOSE_MS)]);
    child.kill();
    await Promise.race([child.exited, this.shell.sleep(HAND_OVER_CLOSE_MS)]);
  }

  #up(): Promise<boolean> {
    if (this.#child !== undefined && this.#ready) return Promise.resolve(true);
    this.#starting ??= this.#start().finally(() => {
      this.#starting = undefined;
    });
    return this.#starting;
  }

  async #start(): Promise<boolean> {
    let child: SuccessorProcess;
    try {
      child = await this.shell.start();
    } catch (error) {
      return this.#failed(
        `could not start a fresh tools server: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    this.#child = child;
    this.#startedAt = this.shell.now();
    this.#ready = false;
    this.#handedBack = new Set();
    let replayed: () => void = () => undefined;
    const answered = new Promise<void>(resolve => {
      replayed = resolve;
    });
    child.onLine(line => {
      this.#fromChild(line, replayed);
    });
    child.onNote(line => {
      this.#noted(line);
    });
    void child.exited.then(code => {
      this.#ended(child, code);
    });
    const { initialize, initialized } = this.handshake;
    if (initialize !== undefined) {
      child.write(JSON.stringify({ ...(initialize as object), id: REPLAY_ID }));
      const ok = await Promise.race([
        answered.then(() => true),
        this.shell.sleep(HAND_OVER_READY_MS).then(() => false),
        child.exited.then(() => false),
      ]);
      if (this.#child !== child) return false;
      if (!ok) {
        this.#child = undefined;
        child.kill();
        return this.#failed('the fresh tools server did not answer the handshake');
      }
    }
    if (initialized !== undefined) child.write(JSON.stringify(initialized));
    this.#ready = true;
    for (const line of this.#outbox.splice(0)) child.write(line);
    return true;
  }

  /** Nothing could be started: whatever was queued for it was never sent, and the next try waits. */
  #failed(why: string): false {
    this.shell.note(why);
    this.#coolUntil = this.shell.now() + HAND_OVER_COOL_MS;
    for (const line of this.#outbox.splice(0)) this.#answer(line, this.shell.plain);
    return false;
  }

  #forward(line: string): void {
    const key = requestKey(line);
    if (key !== undefined) this.#pending.set(key, line);
    if (this.#ready && this.#child !== undefined) this.#child.write(line);
    else this.#outbox.push(line);
  }

  #fromChild(line: string, replayed: () => void): void {
    if (line.includes(REPLAY_ID) && parsed(line)?.id === REPLAY_ID) {
      replayed();
      return;
    }
    const answered = RESPONSE_ID.exec(line.slice(0, 200))?.[1] ?? idOfResponse(line);
    if (answered !== undefined) this.#pending.delete(answered);
    this.write(`${line}\n`);
  }

  #noted(line: string): void {
    if (!line.startsWith(HAND_BACK_PREFIX)) {
      this.shell.note(line);
      return;
    }
    try {
      const ids: unknown = JSON.parse(line.slice(HAND_BACK_PREFIX.length));
      if (Array.isArray(ids)) for (const id of ids) this.#handedBack.add(JSON.stringify(id));
    } catch {
      // not a hand-back this process understands: the successor's requests are then answered as ones that may have run
    }
  }

  /** The successor ended. What it refused was never sent; what it held may have run. */
  #ended(child: SuccessorProcess, code: number): void {
    if (this.#child !== child) return;
    this.#child = undefined;
    this.#ready = false;
    const handed = this.#handedBack;
    this.#handedBack = new Set();
    const notSent = [...this.#outbox.splice(0)];
    for (const [key, line] of this.#pending) {
      if (handed.has(key)) notSent.push(line);
      else this.#answer(line, this.shell.unknown);
    }
    this.#pending.clear();
    if (this.#closing) return;
    // "Not the daemon's build" from a successor that had lived a full cool-down is no start loop: one package's contract may
    // have changed that it never used, so the next try is the first in 30 s and may find the right `fy`.
    const lived = this.shell.now() - this.#startedAt;
    if (code === EXIT_UPDATED_AGAIN || (code === EXIT_NOT_THE_BUILD && lived >= HAND_OVER_COOL_MS)) {
      // The machine was updated again: the outer process starts the next one, with what the last one refused.
      this.#outbox = notSent;
      for (const line of notSent) {
        const key = requestKey(line);
        if (key !== undefined) this.#pending.set(key, line);
      }
      void this.#up();
      return;
    }
    this.#coolUntil = this.shell.now() + HAND_OVER_COOL_MS;
    this.shell.note(`the fresh tools server ended (${String(code)})`);
    for (const line of notSent) this.#answer(line, this.shell.plain);
  }

  /** The one plain answer to a request that cannot be served; a notification has none. */
  #answer(line: string, words: string): void {
    const message = parsed(line);
    const key = requestKey(line);
    if (message === undefined || key === undefined) return;
    this.#pending.delete(key);
    const response =
      message.method === 'tools/call'
        ? { jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: words }], isError: true } }
        : { jsonrpc: '2.0', id: message.id, error: { code: -32_603, message: words } };
    this.write(`${JSON.stringify(response)}\n`);
  }
}
