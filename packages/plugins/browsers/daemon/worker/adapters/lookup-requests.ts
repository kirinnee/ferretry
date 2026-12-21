/**
 * WHICH REQUESTS ARE THE WORKER'S OWN LOOKUPS, by provenance and not by guess.
 *
 * The tab-icon reader asks the page's own network for one address. That request is an owner-only convenience, so it must not
 * show up in what an agent can read about the page: the network record (`NetworkLog.get` can show a response's text), the
 * challenge observer. The worker says, around the one request, which address it is about to ask for ({@link expect}); the
 * first request the page's session then reports for exactly that address as a script fetch is the lookup's, and so is every
 * redirect of it. Anything else (a page's own request to the same address a moment earlier or later, any other type, any
 * other address, a page that is not the one being read) is not claimed and is recorded as ever.
 */

/** The part of a Playwright request this needs. */
interface LookupRequestLike {
  url(): string;
  resourceType(): string;
  redirectedFrom(): LookupRequestLike | null;
}

export class LookupRequests {
  readonly #expected = new WeakMap<object, string>();
  readonly #claimed = new WeakSet<object>();

  /** The reader is about to ask `page`'s network for `url`. */
  expect(page: object, url: string): void {
    this.#expected.set(page, url);
  }

  /** The reader's request is over (answered, failed or timed out); an unclaimed expectation lapses with it. */
  done(page: object): void {
    this.#expected.delete(page);
  }

  /** Whether `request` is the reader's own, or a redirect of it. Claimed once: the same request answers `true` ever after. */
  claims(page: object, request: LookupRequestLike): boolean {
    if (this.#claimed.has(request)) return true;
    const origin = request.redirectedFrom();
    if (origin !== null && this.#claimed.has(origin)) {
      this.#claimed.add(request);
      return true;
    }
    const wanted = this.#expected.get(page);
    const kind = request.resourceType();
    if (wanted === undefined || request.url() !== wanted || (kind !== 'fetch' && kind !== 'other')) return false;
    this.#expected.delete(page);
    this.#claimed.add(request);
    return true;
  }
}
