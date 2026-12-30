/**
 * A READ FOR A CHANGE. The transport lets a read join an equal one that is on its way, and that one may have left before the change this one is
 * asked for: it would bring back what was true before. So such a read starts AFTER the one on its way, whatever became of it, and everybody who
 * asks in the meantime shares it: many changes during one read make one more read, a change during that one makes a third. A read that does
 * not answer is waited for {@link LONGEST_WAIT_MS}, no longer.
 *
 * Every read through here says whether it must be `anew`. A screen that only opens joins what is on its way: no change made it ask.
 */
/** What a read that does not answer may hold back the one behind it. */
export const LONGEST_WAIT_MS = 20_000;

/** The part of the browser's clock this file uses. */
interface Clock {
  readonly setTimeout: (run: () => void, ms: number) => unknown;
  readonly clearTimeout: (timer: unknown) => void;
}

interface Going {
  readonly now: Promise<unknown>;
  /** The one that starts after it, once somebody asked for that. */
  next?: Promise<unknown>;
}

export class ReadsAnew {
  readonly #going = new Map<string, Going>();
  readonly #clock: Clock;

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  /** Settles when `read` did, well or not, or when it was waited for long enough. */
  #over(read: Promise<unknown>): Promise<void> {
    return new Promise(resolve => {
      const timer = this.#clock.setTimeout(resolve, LONGEST_WAIT_MS);
      const done = (): void => {
        this.#clock.clearTimeout(timer);
        resolve();
      };
      read.then(done, done);
    });
  }

  /** `key` names what is read, so one key always has one kind of answer. */
  read<Answer>(key: string, anew: boolean, send: () => Promise<Answer>): Promise<Answer> {
    const start = (): Promise<Answer> => {
      const now = send();
      const own: Going = { now };
      const over = (): void => {
        if (this.#going.get(key) === own) this.#going.delete(key);
      };
      this.#going.set(key, own);
      now.then(over, over);
      return now;
    };
    const going = this.#going.get(key);
    if (going === undefined) return start();
    if (!anew) return (going.next ?? going.now) as Promise<Answer>;
    going.next ??= this.#over(going.now).then(start);
    return going.next as Promise<Answer>;
  }
}
