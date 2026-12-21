import { FAVICON_MAX_BYTES, type SeenIcon } from '../favicon.ts';

/**
 * WHAT CHROME ALREADY FETCHED FOR A PAGE. Worker-only, like its neighbours.
 *
 * A page's tab icon is fetched by Chrome itself, in the page's own session, a moment after the page loads; Playwright reports it
 * like any other response, as a resource of type `other` whose type is `image/*`. This keeps, per page, the body of the last few
 * such responses (those of at most {@link FAVICON_MAX_BYTES} bytes on the wire; a larger one only as "too large"), so a tab's
 * icon can be shown with NO request of the worker's own: nothing it could send to a destination the page named, around a proxy,
 * or out of a window. The page's own network record is unchanged (the response is the page's, as ever).
 *
 * Each entry is keyed by the address the REQUEST CHAIN STARTED at (the address the page named, before any redirect). Only
 * icon LINKS are seen this way: Chrome fetches the implicit `/favicon.ico` in the browser process, and no page event reports it
 * (measured), so a page that names no icon link shows its origin's remembered icon (`../icon-memory.ts`) or none.
 * What it holds is still a stranger's data: `../favicon.ts` checks every byte before anything leaves.
 */

/** The part of a Playwright request this needs. */
export interface SeenRequestLike {
  url(): string;
  resourceType(): string;
  redirectedFrom(): SeenRequestLike | null;
  sizes(): Promise<{ readonly responseBodySize: number }>;
}

/** The part of a Playwright response this needs. */
export interface SeenResponseLike {
  status(): number;
  headers(): Readonly<Record<string, string>>;
  request(): SeenRequestLike;
  finished(): Promise<unknown>;
  body(): Promise<Uint8Array>;
}

/** The most icon responses one page keeps; the oldest is forgotten first. */
export const SEEN_ICONS_MAX = 16;

const withoutFragment = (address: string): string => {
  const parsed = new URL(address);
  parsed.hash = '';
  return parsed.href;
};

export class SeenIcons {
  readonly #entries = new Map<string, SeenIcon>();

  /** The response `response` just arrived. Never throws: a response that cannot be read is simply not kept. */
  async note(response: SeenResponseLike): Promise<void> {
    try {
      const request = response.request();
      if (response.status() !== 200 || request.resourceType() !== 'other') return;
      if (!(response.headers()['content-type'] ?? '').toLowerCase().startsWith('image/')) return;
      const urls = [request.url()];
      for (let from = request.redirectedFrom(); from !== null; from = from.redirectedFrom()) urls.push(from.url());
      const root = withoutFragment(urls[urls.length - 1] ?? request.url());
      await response.finished();
      const wire = (await request.sizes()).responseBodySize;
      const body = wire > FAVICON_MAX_BYTES ? undefined : await response.body();
      const tooLarge = body === undefined || body.length > FAVICON_MAX_BYTES;
      this.#entries.delete(root);
      this.#entries.set(root, { bytes: tooLarge ? new Uint8Array() : body, tooLarge });
      for (const oldest of this.#entries.keys()) {
        if (this.#entries.size <= SEEN_ICONS_MAX) break;
        this.#entries.delete(oldest);
      }
    } catch {
      // Not kept: the tab shows the globe and its reason.
    }
  }

  /** What was kept for the icon address `href` (a fragment aside). */
  get(href: string): SeenIcon | undefined {
    try {
      return this.#entries.get(withoutFragment(href));
    } catch {
      return undefined;
    }
  }
}
