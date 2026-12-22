/**
 * THE CALLS IN FLIGHT, counted OUTSIDE any open phone. A call to a tool (`adb`) is a child process that can run for 10 to 20 s, and a
 * daemon can open, ask and close the same phone as fast as it likes: limits that live on an open phone's own record are thrown away
 * with it by `close` while its child still runs. So the count is kept here, by phone id and for the whole worker, and a call is
 * counted until its promise SETTLES (a killed call settles when the kill is SENT and its child ends a moment later: what protects a
 * close or a redial is the kill, not this count). One `Flights` belongs to the worker (`phoneLane`), not to one link: after a redial the next link starts over the old
 * children, never fresh.
 */
export const MAX_FLIGHTS_PER_PHONE = 4;
const MAX_FLIGHTS_IN_ALL = 24;

export class Flights {
  readonly #byPhone = new Map<string, number>();
  #all = 0;

  constructor(
    private readonly perPhone: number = MAX_FLIGHTS_PER_PHONE,
    private readonly inAll: number = MAX_FLIGHTS_IN_ALL,
  ) {}

  /** Calls running now for one phone (a call that was aborted still counts until it has settled). */
  count(phone: string): number {
    return this.#byPhone.get(phone) ?? 0;
  }

  /** Calls running now, all phones. */
  get total(): number {
    return this.#all;
  }

  /** Starts `work` if both limits allow it, and counts it until it settles. `undefined`: refused, nothing was started. */
  start<T>(phone: string, work: () => Promise<T>): Promise<T> | undefined {
    if (this.#all >= this.inAll || this.count(phone) >= this.perPhone) return undefined;
    this.#all += 1;
    this.#byPhone.set(phone, this.count(phone) + 1);
    const done = (): void => {
      this.#all -= 1;
      const left = this.count(phone) - 1;
      if (left <= 0) this.#byPhone.delete(phone);
      else this.#byPhone.set(phone, left);
    };
    let running: Promise<T>;
    try {
      running = work();
    } catch (error) {
      done();
      throw error;
    }
    return running.finally(done);
  }
}
