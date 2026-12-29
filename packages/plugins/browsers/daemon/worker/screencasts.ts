import { createHash } from 'node:crypto';
import type { CDPSession, Page } from 'playwright-core';
import type { BrowserCapture, CaptureFrameEvent } from './capture/index.ts';
import { AckPacer } from './ack-pacer.ts';
import { CastRearm } from './cast-rearm.ts';
import type { PageDocuments } from './page-documents.ts';
import { SharpSettle, type SharpSettlePorts } from './sharp-settle.ts';

interface Viewport {
  readonly width: number;
  readonly height: number;
  readonly scale?: number;
}
interface Cast {
  readonly page: Page;
  readonly session: CDPSession;
  readonly listener: (event: CaptureFrameEvent) => void;
  readonly frames: SharpSettle<CaptureFrameEvent>;
  /** Holds each frame's acknowledgement until the cast's pace is due. */
  readonly acks: AckPacer;
}
interface ScreencastPorts {
  readonly now: () => number;
  readonly timers: SharpSettlePorts<CaptureFrameEvent>['timers'];
  readonly capture: BrowserCapture;
  readonly documents: PageDocuments;
  readonly id: (page: Page) => string;
  readonly session: (page: Page) => Promise<CDPSession>;
  readonly viewport: (id: string) => Viewport;
  readonly applyViewport: (page: Page, viewport: Viewport) => Promise<void>;
  readonly queue: (id: string, work: () => Promise<void>) => Promise<unknown>;
  readonly send: (value: Record<string, unknown>) => void;
}

/**
 * How much older than the newest a picture's stamp may be and still be one that was overtaken inside Chrome. A bigger step back is the computer's
 * clock being set back, and starts a new line instead: dropping everything after it would freeze the picture for good.
 */
const OVERTAKEN_STAMP_S = 2;
/** A new document no picture of which has gone out by then is asked for. */
const NEW_DOCUMENT_MS = 2_000;
/** Pictures of one other size, and none of the page's, for so long and so many times: that is the size the page has. A ferret may take several screenshots in a row. */
const ODD_MS = 2_000;
const ODD_TIMES = 3;

/** Chrome/session plumbing; all scheduling and held-frame decisions belong to one SharpSettle per cast. */
export class Screencasts {
  private readonly casts = new Map<string, Cast>();
  private readonly epochs = new Map<string, number>();
  /** The newest start of each page, while it is being prepared: whether somebody watched before it, and whether the last viewer left meanwhile. */
  private readonly starting = new Map<string, { readonly watched: boolean; left: boolean }>();
  /** Pages somebody watches whose picture could not be started again: no cast, until an ask or a newer start brings one back. */
  private readonly lost = new Map<string, Page>();
  private readonly rearm: CastRearm;
  /** The time between pictures each watched page's cast is paced to (the daemon says it); nothing until it does, and then every frame is acknowledged at once as before. */
  private readonly paces = new Map<string, number>();
  /** Pages whose viewers all wish every picture at the full pixels of their screen, also while the page moves. */
  private readonly crisp = new Set<string>();

  /** The size of the last pictures that were not the page's own, since when and how many came, by page, until one of the page's size comes. */
  private readonly odd = new Map<string, { readonly size: string; readonly since: number; readonly times: number }>();

  constructor(private readonly ports: ScreencastPorts) {
    this.rearm = new CastRearm({
      restart: async (page, id) => await this.start(page, ports.viewport(id)),
      epoch: id => this.epochs.get(id),
      pace: id => this.paces.get(id) ?? 0,
      queue: ports.queue,
      usedUp: id => ports.send({ type: 'screencast-stopped', pageId: id }),
      timers: ports.timers,
    });
  }

  has(id: string): boolean {
    return this.casts.has(id);
  }

  /** Somebody watches this page, whether or not its picture is running at the moment. */
  watched(id: string): boolean {
    return this.casts.has(id) || this.lost.has(id);
  }

  /** The time between pictures the cast of this page wants: Chrome is held to it, so what it renders, encodes and hands over follows the quickest viewer. */
  setPace(id: string, castMs: number, crisp: boolean): void {
    this.paces.set(id, castMs);
    if (crisp) this.crisp.add(id);
    else this.crisp.delete(id);
    const cast = this.casts.get(id);
    cast?.acks.changed();
  }

  touched(id: string): void {
    this.casts.get(id)?.frames.touched();
  }
  changed(id: string): void {
    this.casts.get(id)?.frames.changed();
  }

  documentChanged(id: string): void {
    this.casts.get(id)?.frames.documentChanged();
  }

  /** The page's main frame shows another document: every screen is told so before the first picture of it. */
  documentReplaced(page: Page): void {
    const id = this.ports.id(page);
    this.ports.documents.replaced(id, this.watched(id));
    // A picture of the document before that is still being checked is refused, whatever Chrome tells of the two first.
    this.ports.capture.documentReplaced(page);
    this.casts.get(id)?.frames.documentReplaced();
    if (!this.watched(id)) return;
    this.tellDocument(id);
    // Chrome may have nothing more to send by itself. Asked for, the picture comes or the screens hear that it stopped. Only for a document
    // that stays: a page that goes on by itself again and again gets no fresh asks each time.
    const document = this.ports.documents.number(id);
    this.ports.timers.set(() => {
      const { documents } = this.ports;
      if (this.watched(id) && documents.number(id) === document && documents.isUnseen(id)) {
        this.rearm.renew(id);
        this.rearm.withheld(page, id, this.epochs.get(id) ?? 0);
      }
    }, NEW_DOCUMENT_MS);
  }

  private tellDocument(id: string): void {
    this.ports.send({ type: 'screencast-document', pageId: id, document: this.ports.documents.number(id) });
  }

  async start(page: Page, viewport: Viewport): Promise<void> {
    const id = this.ports.id(page);
    const before = this.starting.get(id);
    // A first start that fails is its viewer's failure alone. One that was to replace a picture has somebody waiting for it.
    const own = { watched: this.watched(id) || (before?.watched === true && !before.left), left: false };
    this.starting.set(id, own);
    // Whoever joins is told before the first picture; one who knows is not told again (`client.ts`).
    this.tellDocument(id);
    try {
      await this.begin(page, id, viewport);
    } finally {
      // Nothing to settle when a newer start has taken over: that one still needs the guard.
      if (this.starting.get(id) === own) {
        this.starting.delete(id);
        if (this.casts.has(id)) this.lost.delete(id);
        else if (own.watched && !own.left && !page.isClosed()) {
          // Refused while somebody watches: asked for again, and the guard stays awake, also once the asks are used up, until they leave.
          this.lost.set(id, page);
          this.rearm.withheld(page, id, this.epochs.get(id) ?? 0);
        } else {
          // No cast and no viewer, however it ended: the guard it kept or woke may sleep.
          this.lost.delete(id);
          this.rearm.settled(id);
          this.ports.capture.framesEnded(page);
        }
      }
    }
  }

  private async begin(page: Page, id: string, viewport: Viewport): Promise<void> {
    const { capture } = this.ports;
    await this.end(id, false);
    const epoch = this.epochs.get(id);
    const session = await this.ports.session(page);
    const alive = () => this.epochs.get(id) === epoch && this.casts.get(id)?.session === session;
    const frames = new SharpSettle<CaptureFrameEvent>({
      now: this.ports.now,
      alive,
      guarded: () => capture.paintsOwnPixels(page),
      scale: () => this.ports.viewport(id).scale ?? 1,
      spacing: () => this.paces.get(id) ?? 0,
      crisp: () => this.crisp.has(id),
      native: async event => await capture.frame(page, String(event.data), event.metadata?.timestamp, event.receivedAt),
      take: async () => await capture.sharpFrame(page),
      send: (pixels, sharp, event) => {
        const current = this.ports.viewport(id);
        // Native events are CSS-sized. A guarded or sharp picture is a screenshot of the CURRENT viewport, not the triggering event's.
        const width =
          !sharp && typeof event?.metadata?.deviceWidth === 'number' ? event.metadata.deviceWidth : current.width;
        const height =
          !sharp && typeof event?.metadata?.deviceHeight === 'number' ? event.metadata.deviceHeight : current.height;
        this.ports.send({
          type: 'screencast-frame',
          pageId: id,
          dataBase64: pixels,
          width: Math.max(1, Math.round(width)),
          height: Math.max(1, Math.round(height)),
          ...(sharp && current.scale !== undefined ? { scale: current.scale } : {}),
        });
        this.rearm.settled(id);
        this.ports.documents.seen(id);
      },
      withheld: () => this.rearm.withheld(page, id, epoch ?? 0),
      timers: this.ports.timers,
    });
    /** The newest stamp Chrome put on a picture of this cast (seconds, set before the picture is made into a jpeg). */
    let newestStamp: number | undefined;
    const acks = new AckPacer({
      now: this.ports.now,
      timers: this.ports.timers,
      send: sessionId => void session.send('Page.screencastFrameAck', { sessionId }).catch(() => undefined),
      castMs: () => this.paces.get(id) ?? 0,
    });
    const listener = (event: CaptureFrameEvent) => {
      if (!alive()) return;
      // Acknowledged once, when the cast's pace allows: no Chrome ID survives in a held event or reaches a viewer.
      if (typeof event.sessionId === 'number') acks.arrived(event.sessionId);
      if (typeof event.data !== 'string') return;
      if (this.isOdd(id, event.metadata)) {
        this.rearm.withheld(page, id, epoch ?? 0);
        return;
      }
      // Chrome makes several jpegs at once and hands each over when IT is done, so a small picture taken later can arrive before a big one
      // taken earlier. The older one is then not the page any more: it is acknowledged (above) and dropped, never taken for a new change.
      const stamp = event.metadata?.timestamp;
      if (typeof stamp === 'number' && Number.isFinite(stamp)) {
        if (newestStamp !== undefined && stamp < newestStamp && newestStamp - stamp < OVERTAKEN_STAMP_S) return;
        newestStamp = stamp;
      }
      const hash = createHash('sha256').update(event.data).digest('hex');
      // The guarded path retains only a hash and metadata. Its native pixels can never be sent or retained by the scheduler.
      frames.arrived(
        capture.paintsOwnPixels(page) ? { metadata: event.metadata } : { ...event, receivedAt: this.ports.now() },
        hash,
        event.metadata?.timestamp,
      );
    };
    // Install the listener ONLY after the new metrics and first-frame scan. Previously a frame could start a guarded shot at the old
    // scale during resize, then be labelled with the new scale when it finished (the intermittent decoded-width failure).
    await session.send('Page.enable');
    await capture.write(page, async () => await this.ports.applyViewport(page, viewport));
    await capture.prepareFrames(page).catch(() => this.rearm.refused());
    // The tab can close (or a newer start win) while the cast is prepared: its stop() found nothing to stop, so nothing is registered.
    if (page.isClosed()) throw new Error('The page closed before its picture started.');
    if (this.epochs.get(id) !== epoch) return;
    const cast: Cast = { page, session, listener, frames, acks };
    this.casts.set(id, cast);
    session.on('Page.screencastFrame', listener);
    try {
      const start = {
        format: 'jpeg' as const,
        quality: 50,
        maxWidth: viewport.width,
        maxHeight: viewport.height,
        everyNthFrame: 1,
      };
      // Chrome keeps at most a few pictures on the way and sends nothing by itself after a late acknowledgement, so a page that stands still would be
      // left on an older picture when the acknowledgements are held to a pace. `sendLastFrame` makes Chrome keep the newest and send it with the next
      // acknowledgement. A Chrome that does not know the option refuses the start or ignores it: refused, the cast starts again without it.
      try {
        await session.send('Page.startScreencast', Object.assign({}, start, { sendLastFrame: true }));
      } catch {
        await session.send('Page.startScreencast', start);
      }
    } catch (error) {
      if (this.casts.get(id) === cast) await this.end(id, false);
      throw error;
    }
  }

  /**
   * Chrome draws a page at another size for the moment of a ferret's screenshot, and a picture of the cast can come out of that moment. It is not
   * what the page looks like, so another is asked for. A size that stays is the size the page has, and is sent.
   */
  private isOdd(id: string, metadata: CaptureFrameEvent['metadata']): boolean {
    const { deviceWidth: width, deviceHeight: height } = metadata ?? {};
    if (typeof width !== 'number' || typeof height !== 'number') return false;
    const own = this.ports.viewport(id);
    const size = `${Math.round(width)}x${Math.round(height)}`;
    if (size === `${own.width}x${own.height}`) {
      this.odd.delete(id);
      return false;
    }
    const before = this.odd.get(id);
    const now = this.ports.now();
    const next = before?.size === size ? { ...before, times: before.times + 1 } : { size, since: now, times: 1 };
    this.odd.set(id, next);
    return next.times < ODD_TIMES || now - next.since < ODD_MS;
  }

  async stop(id: string): Promise<void> {
    await this.end(id, true);
  }

  /** `left`: nobody watches the page any more. Otherwise a new cast of it follows at once, and the guard must stay awake in between. */
  private async end(id: string, left: boolean): Promise<void> {
    this.epochs.set(id, (this.epochs.get(id) ?? 0) + 1);
    const cast = this.casts.get(id);
    this.casts.delete(id);
    cast?.frames.stop();
    cast?.acks.end();
    if (left) {
      this.paces.delete(id);
      this.odd.delete(id);
      this.crisp.delete(id);
      const page = cast?.page ?? this.lost.get(id);
      const starting = this.starting.get(id);
      if (starting !== undefined) starting.left = true;
      this.lost.delete(id);
      this.rearm.settled(id);
      if (page !== undefined) this.ports.capture.framesEnded(page);
    }
    if (cast === undefined) return;
    cast.session.off('Page.screencastFrame', cast.listener);
    await cast.session.send('Page.stopScreencast').catch(() => undefined);
  }

  async close(): Promise<void> {
    // A page whose start is still being prepared too: refused after this, it would be asked for again.
    for (const id of new Set([...this.casts.keys(), ...this.lost.keys(), ...this.starting.keys()])) await this.stop(id);
  }
}
