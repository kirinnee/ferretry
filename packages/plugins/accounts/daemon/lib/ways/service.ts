import { isSignInOrigin, type SignInWay, SignInWaySchema } from '@ferretry/core-vault/contract';
import { bareWay, MAX_SIGN_IN_WAYS, type StoredSignInWay } from './document.ts';
import type { SignInWaysStore } from './store.ts';

/**
 * THE WAYS OF THE SITES THE OWNER SIGNS IN TO, one per exact start address, as the daemon saw each one work. It answers the
 * Vault's `way`, `keepWay` and `forgetWay`, and the owner's own list and forget (two person routes): no ferret tool reads it, and
 * no function here returns a value or says anything but addresses and kinds.
 *
 * A file that cannot be used means NO WAYS, never a refused sign-in: `way` answers nothing and the sign-in is asked step by
 * step. It is also never written over, because what is in it may be the owner's: `keepWay` and `forgetWay` raise, as the
 * other Accounts files do, and the Vault drops the lesson.
 */
export class SignInWays {
  /** Writes wait for each other, so two sign-ins ending together cannot lose one another's way. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly deps: {
      readonly store: SignInWaysStore;
      readonly clock: { now(): string };
    },
  ) {}

  /** The way kept for this exact start, or nothing: for a bad address, a site without one, or a file that cannot be used. */
  async way(start: string): Promise<SignInWay | undefined> {
    if (!isSignInOrigin(start)) return undefined;
    try {
      const found = (await this.deps.store.read()).ways.find(each => each.start === start);
      return found === undefined ? undefined : bareWay(found);
    } catch {
      return undefined;
    }
  }

  /** Replaces the way of this start: its worked date moves to now; its learned date stays while the steps stay the same. */
  async keep(way: unknown): Promise<void> {
    const kept = SignInWaySchema.parse(way);
    await this.change(ways => {
      const now = this.deps.clock.now();
      const before = ways.find(each => each.start === kept.start);
      const same = before !== undefined && JSON.stringify(before.steps) === JSON.stringify(kept.steps);
      const next: StoredSignInWay = {
        start: kept.start,
        steps: kept.steps,
        learnedAt: same ? before.learnedAt : (now as StoredSignInWay['learnedAt']),
        workedAt: now as StoredSignInWay['workedAt'],
      };
      const others = ways.filter(each => each.start !== kept.start);
      // The one that worked longest ago goes out, so a long-used site is never pushed off by a new one.
      const room = [...others]
        .sort((a, b) => Date.parse(b.workedAt) - Date.parse(a.workedAt))
        .slice(0, MAX_SIGN_IN_WAYS - 1);
      return [...room, next];
    });
  }

  /** Drops the way of this start. A site with none is not an error and writes nothing. */
  async forget(start: string): Promise<void> {
    await this.remove(start);
  }

  /**
   * EVERY WAY, the one that worked last first, for the owner to see. Unlike `way`, a file that cannot be used RAISES: "no
   * steps kept" and "cannot say" must never look the same on the owner's screen.
   */
  async list(): Promise<readonly StoredSignInWay[]> {
    await this.queue;
    const { ways } = await this.deps.store.read();
    return [...ways].sort((a, b) => Date.parse(b.workedAt) - Date.parse(a.workedAt));
  }

  /** Drops the way of this exact start and says whether there was one. Nothing else is touched, no account included. */
  async remove(start: string): Promise<boolean> {
    if (!isSignInOrigin(start)) throw new Error('A way is kept for an exact web address only.');
    let found = false;
    await this.change(ways => {
      found = ways.some(each => each.start === start);
      return found ? ways.filter(each => each.start !== start) : undefined;
    });
    return found;
  }

  /** One read-change-write under the queue. `undefined` from `change` means nothing to write. */
  private async change(
    change: (ways: readonly StoredSignInWay[]) => readonly StoredSignInWay[] | undefined,
  ): Promise<void> {
    const run = this.queue.then(async () => {
      const document = await this.deps.store.read();
      const next = change(document.ways);
      if (next !== undefined) await this.deps.store.write({ ways: [...next] });
    });
    // The next write waits for this one whether it worked or not.
    this.queue = run.catch(() => undefined);
    await run;
  }
}
