import { createHash } from 'node:crypto';
import type { CDPSession, Page } from 'playwright-core';
import type { BrowserCapture, CaptureFrameEvent } from './capture/index.ts';
import { CastRearm } from './cast-rearm.ts';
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
}
interface ScreencastPorts {
  readonly now: () => number;
  readonly timers: SharpSettlePorts<CaptureFrameEvent>['timers'];
  readonly capture: BrowserCapture;
  readonly id: (page: Page) => string;
  readonly session: (page: Page) => Promise<CDPSession>;
  readonly viewport: (id: string) => Viewport;
  readonly applyViewport: (page: Page, viewport: Viewport) => Promise<void>;
  readonly queue: (id: string, work: () => Promise<void>) => Promise<unknown>;
  readonly send: (value: Record<string, unknown>) => void;
}

/** Chrome/session plumbing; all scheduling and held-frame decisions belong to one SharpSettle per cast. */
export class Screencasts {
  private readonly casts = new Map<string, Cast>();
  private readonly epochs = new Map<string, number>();
  /** The newest start of each page, while it is being prepared. */
  private readonly starting = new Map<string, symbol>();
  private readonly rearm: CastRearm;

  constructor(private readonly ports: ScreencastPorts) {
    this.rearm = new CastRearm({
      restart: async (page, id) => await this.start(page, ports.viewport(id)),
      epoch: id => this.epochs.get(id),
      queue: ports.queue,
      timers: ports.timers,
    });
  }

  has(id: string): boolean {
    return this.casts.has(id);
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

  async start(page: Page, viewport: Viewport): Promise<void> {
    const id = this.ports.id(page);
    const own = Symbol(id);
    this.starting.set(id, own);
    try {
      await this.begin(page, id, viewport);
    } finally {
      // However it ended (refused, failed half way, stopped or its tab closed meanwhile): a start that leaves no cast leaves no viewer, and
      // the guard it kept or woke may sleep. Not when a newer start has taken over: that one still needs it.
      if (this.starting.get(id) === own) {
        this.starting.delete(id);
        if (!this.casts.has(id)) {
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
      },
      withheld: () => this.rearm.withheld(page, id, epoch ?? 0),
      timers: this.ports.timers,
    });
    const listener = (event: CaptureFrameEvent) => {
      if (!alive()) return;
      // Acknowledged once, on receipt: no Chrome ID survives in a held event or reaches a viewer.
      if (typeof event.sessionId === 'number')
        void session.send('Page.screencastFrameAck', { sessionId: event.sessionId }).catch(() => undefined);
      if (typeof event.data !== 'string') return;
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
    const cast: Cast = { page, session, listener, frames };
    this.casts.set(id, cast);
    session.on('Page.screencastFrame', listener);
    try {
      await session.send('Page.startScreencast', {
        format: 'jpeg',
        quality: 50,
        maxWidth: viewport.width,
        maxHeight: viewport.height,
        everyNthFrame: 1,
      });
    } catch (error) {
      if (this.casts.get(id) === cast) await this.end(id, false);
      throw error;
    }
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
    if (left) this.rearm.settled(id);
    if (cast === undefined) return;
    if (left) this.ports.capture.framesEnded(cast.page);
    cast.session.off('Page.screencastFrame', cast.listener);
    await cast.session.send('Page.stopScreencast').catch(() => undefined);
  }

  async close(): Promise<void> {
    for (const id of this.casts.keys()) await this.stop(id);
  }
}
