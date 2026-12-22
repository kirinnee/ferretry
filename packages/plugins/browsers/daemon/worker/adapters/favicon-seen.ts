import { type DocumentPolicy, FAVICON_SVG_MAX_BYTES, type SeenIcon, policiesOfHeaders } from '../favicon.ts';

/**
 * WHAT CHROME ALREADY FETCHED FOR A PAGE. Worker-only, like its neighbours.
 *
 * A page's tab icon is fetched by Chrome itself, in the page's own session, a moment after the page loads. This watches the
 * page's DevTools Network events (Chrome's own record of what it fetched) and, when the page's document names an icon address,
 * reads the body Chrome already holds for it. It asks the network for NOTHING: `Network.getResponseBody` answers from Chrome's
 * own buffer or not at all (no network fallback, unlike Playwright's `response.body()`), and an icon Chrome no longer holds is
 * simply not shown. So there is no destination, route, proxy, local-network or window question for this to get wrong.
 *
 * What is kept, and what is not:
 * - Only a request of type `Other` (what Chrome uses for an icon: not a prefetch, an image the page loads, a script or a
 *   fetch) made by the MAIN frame for the CURRENT committed main-frame document (its `loaderId`) is a candidate. A response of
 *   an iframe, or of a document that has since been replaced, is ignored; a navigation drops everything kept and any read still
 *   in flight is discarded when it ends.
 * - It must answer 200 with an `image/*` type, and its completion counts only after that answer. Its DECODED size is counted as it
 *   arrives (`Network.dataReceived`): none counted at completion and it is dropped (a body of unknown size is never asked for), and
 *   past {@link FAVICON_SVG_MAX_BYTES} (the most of an SVG that is ever drawn; a raster is held to its own, smaller limit later, `../favicon.ts`) it is only "too large": its body is never asked for. Chrome is also told to buffer at most
 *   {@link BUFFER_LIMITS} of any one response for this watcher (on a DevTools session of its own, `./favicon-watch.ts`, so nothing
 *   else's `Network.enable` can lift that), so a body it can hand over is small whatever was counted.
 * - A body is read only AFTER the document named that address as its icon (the caller asks for it by address), only once
 *   Chrome says the response finished, one read at a time, with at most {@link READS_MAX} waiting.
 * - Entries are keyed by the address the request chain STARTED at (the address the page named, before any redirect).
 *
 * What it holds is still a stranger's data: `../favicon.ts` checks every byte before anything leaves.
 */

/** The part of a page's DevTools session this needs (Playwright's `CDPSession` has both). */
export interface IconSession {
  on(event: string, listener: (params: never) => void): unknown;
  send(method: string, params?: Readonly<Record<string, unknown>>): Promise<unknown>;
}

/** The most documents' policies kept (the current one is always the newest). */
export const POLICIES_MAX = 4;
/** The most requests one document keeps; the oldest is forgotten first. */
export const SEEN_ICONS_MAX = 16;
/** The most body reads waiting behind the one running. */
export const READS_MAX = 4;
/** What this watcher asks Chrome to buffer of any one response, and in all: far more than an icon, far less than a page. */
export const BUFFER_LIMITS = { maxTotalBufferSize: 1024 * 1024, maxResourceBufferSize: 36 * 1024 } as const;

const MAX_BASE64_CHARS = Math.ceil(FAVICON_SVG_MAX_BYTES / 3) * 4;

const withoutFragment = (address: string): string | undefined => {
  try {
    const parsed = new URL(address);
    parsed.hash = '';
    return parsed.href;
  } catch {
    return undefined;
  }
};

interface Candidate {
  readonly requestId: string;
  readonly root: string;
  readonly loaderId: string;
  decoded: number;
  /** A qualifying response (200, an image type, type Other) was reported for it. */
  answered: boolean;
  phase: 'loading' | 'finished';
  tooLarge: boolean;
  /** The type Chrome reported for the response, once it did. */
  mime?: string;
  icon?: SeenIcon;
}

const text = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);
const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};

export class SeenIcons {
  readonly #candidates = new Map<string, Candidate>();
  #frameId: string | undefined;
  #loaderId: string | undefined;
  #chain: Promise<unknown> = Promise.resolve();
  readonly #policies = new Map<string, DocumentPolicy>();
  #waiting = 0;

  constructor(private readonly session: IconSession) {}

  /** Starts watching (listeners first, then Chrome is told to report). Never throws: a page it cannot watch has no icon read. */
  async attach(): Promise<void> {
    const on = (event: string, handler: (params: Record<string, unknown>) => void): void => {
      this.session.on(event, ((params: unknown) => {
        try {
          handler(record(params));
        } catch {
          // A broken event is not kept.
        }
      }) as never);
    };
    on('Page.frameNavigated', params => this.#navigated(record(params.frame)));
    on('Network.requestWillBeSent', params => this.#requested(params));
    on('Network.responseReceived', params => {
      this.#documentPolicy(params);
      this.#responded(params);
    });
    on('Network.dataReceived', params => this.#data(params));
    on('Network.loadingFinished', params => {
      const id = text(params.requestId) ?? '';
      const candidate = this.#candidates.get(id);
      if (candidate === undefined) return;
      // Readable only after Chrome reported a qualifying response and counted bytes for it: a body of unknown size is never asked for.
      if (candidate.answered && candidate.decoded > 0) candidate.phase = 'finished';
      else this.#candidates.delete(id);
    });
    on('Network.loadingFailed', params => this.#candidates.delete(text(params.requestId) ?? ''));
    try {
      await this.session.send('Page.enable');
      await this.session.send('Network.enable', BUFFER_LIMITS);
      const tree = record(record((await this.session.send('Page.getFrameTree')) as unknown).frameTree);
      this.#navigated(record(tree.frame));
    } catch {
      // Not watched: the tab shows the remembered icon or the globe.
    }
  }

  /** The id of the main frame's current committed document, once known. */
  loaderId(): string | undefined {
    return this.#loaderId;
  }

  #navigated(frame: Record<string, unknown>): void {
    if (frame.parentId !== undefined) return;
    const id = text(frame.id);
    const loader = text(frame.loaderId);
    if (id === undefined || loader === undefined) return;
    this.#frameId = id;
    if (loader !== this.#loaderId) this.#candidates.clear();
    this.#loaderId = loader;
  }

  /** The policy headers of a main-frame DOCUMENT response, by the document's loader (a later hop of a redirect replaces an earlier one). */
  #documentPolicy(params: Record<string, unknown>): void {
    const loader = text(params.loaderId);
    if (params.type !== 'Document' || loader === undefined || params.frameId !== this.#frameId) return;
    this.#policies.delete(loader);
    this.#policies.set(loader, policiesOfHeaders(record(record(params.response).headers)));
    for (const oldest of this.#policies.keys()) {
      if (this.#policies.size <= POLICIES_MAX) break;
      this.#policies.delete(oldest);
    }
  }

  /** The content security policies the document `loaderId` was served with, or nothing when its response was not seen (then no one knows). */
  policy(loaderId: string): DocumentPolicy | undefined {
    return loaderId === this.#loaderId ? this.#policies.get(loaderId) : undefined;
  }

  #requested(params: Record<string, unknown>): void {
    const id = text(params.requestId);
    if (id === undefined || this.#candidates.has(id)) return; // a redirect hop keeps the first address
    if (params.type !== 'Other' || params.frameId !== this.#frameId || params.loaderId !== this.#loaderId) return;
    const root = withoutFragment(text(record(params.request).url) ?? '');
    if (root === undefined || this.#loaderId === undefined) return;
    this.#candidates.set(id, {
      requestId: id,
      root,
      loaderId: this.#loaderId,
      decoded: 0,
      answered: false,
      phase: 'loading',
      tooLarge: false,
    });
    for (const oldest of this.#candidates.keys()) {
      if (this.#candidates.size <= SEEN_ICONS_MAX) break;
      this.#candidates.delete(oldest);
    }
  }

  #responded(params: Record<string, unknown>): void {
    const id = text(params.requestId) ?? '';
    const candidate = this.#candidates.get(id);
    if (candidate === undefined) return;
    const response = record(params.response);
    const mime = (text(response.mimeType) ?? '').toLowerCase();
    if (params.type !== 'Other' || response.status !== 200 || !mime.startsWith('image/')) this.#candidates.delete(id);
    else {
      candidate.answered = true;
      candidate.mime = mime.split(';')[0]?.trim();
    }
  }

  #data(params: Record<string, unknown>): void {
    const candidate = this.#candidates.get(text(params.requestId) ?? '');
    if (candidate === undefined) return;
    candidate.decoded += typeof params.dataLength === 'number' && params.dataLength > 0 ? params.dataLength : 0;
    if (candidate.decoded > FAVICON_SVG_MAX_BYTES) candidate.tooLarge = true;
  }

  /**
   * What Chrome fetched at the icon address `href` for the document `loaderId`, or nothing when it has not (yet), fetched it for
   * another document, or no longer holds it. A response over the cap is "too large" and its body is never asked for.
   */
  async read(href: string, loaderId: string): Promise<SeenIcon | undefined> {
    const root = withoutFragment(href);
    if (root === undefined || loaderId !== this.#loaderId) return undefined;
    const found = [...this.#candidates.values()]
      .reverse()
      .find(item => item.root === root && item.loaderId === loaderId);
    if (found === undefined) return undefined;
    if (found.tooLarge) return { bytes: new Uint8Array(), tooLarge: true };
    if (found.icon !== undefined) return found.icon;
    if (found.phase !== 'finished' || this.#waiting >= READS_MAX) return undefined;
    this.#waiting += 1;
    const job = this.#chain.then(async () => await this.#body(found));
    this.#chain = job.catch(() => undefined);
    try {
      return await job;
    } catch {
      return undefined;
    } finally {
      this.#waiting -= 1;
    }
  }

  async #body(candidate: Candidate): Promise<SeenIcon | undefined> {
    if (this.#loaderId !== candidate.loaderId || this.#candidates.get(candidate.requestId) !== candidate)
      return undefined;
    if (candidate.icon !== undefined) return candidate.icon;
    const answer = record(await this.session.send('Network.getResponseBody', { requestId: candidate.requestId }));
    // The document may have been replaced while Chrome answered: what it held is no longer this page's.
    if (this.#loaderId !== candidate.loaderId || this.#candidates.get(candidate.requestId) !== candidate)
      return undefined;
    const body = text(answer.body);
    if (body === undefined) return undefined;
    const base64 = answer.base64Encoded === true;
    const tooLarge = base64 ? body.length > MAX_BASE64_CHARS : body.length > FAVICON_SVG_MAX_BYTES;
    const bytes = tooLarge ? new Uint8Array() : base64 ? Buffer.from(body, 'base64') : new TextEncoder().encode(body);
    const icon: SeenIcon = { bytes, tooLarge: tooLarge || bytes.length > FAVICON_SVG_MAX_BYTES, mime: candidate.mime };
    if (icon.tooLarge) return { bytes: new Uint8Array(), tooLarge: true };
    candidate.icon = icon;
    return icon;
  }
}
