/**
 * WHO JUST ADDED WHICH LOGIN, in memory only. Removing a login asks for the owner's passkey, because a budget may count on it. Taking
 * back one's own add of a moment ago does not (a key that turned out wrong, a sign-in that was left): the machine is back where it was.
 *
 * It is that only for the same device, for an hour, once per add, in this run of the daemon, and while nobody has written the file since.
 * An ADD is one of a name nobody had: a login taken away in the last hour and added again is no new login, or removing, adding and
 * taking back would be a free removal of an old one. Everything else asks, a restart of the daemon included. Whether anything counts on
 * the login by now (a budget, a running ferret) is the service's to ask, at the removal.
 */
export const TAKE_BACK_MS = 60 * 60_000;
/** The names remembered at once, of each kind; the oldest goes first. */
const MAX_NAMES = 64;

interface Add {
  readonly by: string;
  readonly at: number;
  readonly etag: string;
}

/** Sets `id` as the newest; the oldest goes when there are too many. */
function remember<T>(names: Map<string, T>, id: string, value: T): void {
  names.delete(id);
  names.set(id, value);
  const [oldest] = names.keys();
  if (names.size > MAX_NAMES && oldest !== undefined) names.delete(oldest);
}

export class FreshAdds {
  readonly #adds = new Map<string, Add>();
  readonly #gone = new Map<string, number>();
  /** The add being taken back right now: its own removal is not a login that was taken away. */
  #taking: string | undefined;

  constructor(private readonly now: () => number) {}

  /** Whether `id` was taken away in the last hour. */
  goneJustNow(id: string): boolean {
    const at = this.#gone.get(id);
    return at !== undefined && this.now() - at <= TAKE_BACK_MS;
  }

  /** A new login's file was written by `by`, as the version `etag`. */
  added(id: string, by: string, etag: string): void {
    remember(this.#adds, id, { by, at: this.now(), etag });
  }

  /** The login's file moved, whoever moved it (`ConfigPort.watchState`): any version but the one the add wrote ends the add. */
  moved(id: string, etag: string, absent: boolean): void {
    if (this.#adds.get(id)?.etag !== etag) this.#adds.delete(id);
    if (absent && this.#taking !== id) remember(this.#gone, id, this.now());
  }

  /** Whether removing the version `etag` of this login only takes back what `by` just added. */
  takesBack(id: string, by: string | undefined, etag: string): boolean {
    const add = this.#adds.get(id);
    if (add === undefined || by === undefined) return false;
    const age = this.now() - add.at;
    return add.by === by && add.etag === etag && age >= 0 && age <= TAKE_BACK_MS;
  }

  /** Runs the removal that takes the add back; the add is used up by it, whatever comes of it. */
  async takingBack<T>(id: string, remove: () => Promise<T>): Promise<T> {
    this.#adds.delete(id);
    this.#taking = id;
    try {
      return await remove();
    } finally {
      this.#taking = undefined;
    }
  }
}
