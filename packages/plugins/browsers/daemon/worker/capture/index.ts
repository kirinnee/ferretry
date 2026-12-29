import { createHash } from 'node:crypto';
import type { BrowserContext, CDPSession, Page } from 'playwright-core';
import type { BrowserElementTarget } from '../../../contract/wire/target.ts';
import type { BrowserInputEvent, BrowserPageSummary } from '../../../contract/wire/browser.ts';
import { browserElementOf, type BrowserScreenshotOptions } from '../../pages/page-acts.ts';
import { BrowserInputFactsSchema } from '../../target/lib/contracts.ts';
import { CaptureFields, type CaptureRect, type CaptureCover, type CaptureScan } from './fields.ts';
import { CapturePixels } from './pixels.ts';
import { CaptureValues } from './values.ts';
import { CaptureFrameWindow } from './frame-window.ts';
import { PictureCover } from './cover.ts';
import { PictureWatch } from './picture-watch.ts';
import { hiddenKind } from './hints.ts';
import { WorkerRefused } from '../refusals.ts';

export interface CaptureFrameEvent {
  /** When the worker was handed it (the capture's own clock, ms): it was drawn before that, whatever its stamp says. */
  readonly receivedAt?: number;
  readonly data?: unknown;
  readonly sessionId?: unknown;
  readonly metadata?: { readonly deviceWidth?: unknown; readonly deviceHeight?: unknown; readonly timestamp?: unknown };
}

/** Keep action controls available when observations from a changing context must be withheld. */
export function withheldPageStatus(
  id: string,
  pages: readonly Pick<BrowserPageSummary, 'id' | 'incognito' | 'openerId'>[],
): Record<string, unknown> {
  return {
    url: 'about:blank',
    title: '[capture withheld]',
    activePageId: id,
    actedPageId: id,
    pages: pages.map(page => ({ ...page, url: 'about:blank', title: '[capture withheld]' })),
    pageState: 'ready',
    canGoBack: false,
    canGoForward: false,
  };
}

/** A frame's stamp can be up to two 60 Hz intervals later than the page state it shows (one to draw it, one to show it). */
const STAMP_LEAD_MS = 34;
/** The furthest ahead of the clock a frame's stamp is waited for: a few display intervals, on a slow machine. */
const STAMP_AHEAD_MAX_MS = 100;

/** How many pages of a context are scanned for sensitive fields at the same time. */
export const PAGES_SCANNED_AT_ONCE = 4;
/** How long one page's scan may take, inside the inspection's own 2 s: a page that hangs costs its lane this much and no other page its scan. */
export const PAGE_SCAN_MS = 1500;

/** What a picture stopped in a page or one of its frames, and the command that sets it going again. */
interface SetBack {
  readonly page: Page;
  readonly run: () => Promise<unknown>;
}
/** The session itself ended. "Navigated or closed" and "crashed" are not that: such a page can go on in the same session, still stopped. */
const sessionGone = (error: unknown): boolean =>
  /has been closed|session closed|already detached/iu.test(String(error));
/** The fields of a page and where they are: a picture is only good while neither changes. */
const placesOf = (scan: CaptureScan): string => JSON.stringify([scan.rects, scan.hides]);

/** The one picture a page sends once it has stood still: crisp enough to read small text, and only one. */
export const SHARP_FRAME_QUALITY = 80;
/** A page whose look failed (it puts in elements all the time, say) is not looked at again for a scroll this long: the inputs of a screen wait for one another. */
export const LOOK_AGAIN_MS = 1_000;
/** Every picture of a page in motion. */
export const MOVING_FRAME_QUALITY = 50;

/** Chrome's bits for these keys held down. */
const CTRL = 2;
const META = 4;

const hashOf = (pixels: string): string => createHash('sha256').update(pixels).digest('hex');
/** Far more than the pictures of a page that wait to be sent at one time. */
const MAX_FOR_ALL = 64;

/** One capture boundary for the worker's tools, live stream and recording stream. */
export class BrowserCapture {
  private readonly fields = new WeakMap<Page, CaptureFields>();
  private readonly pixels: CapturePixels;
  private readonly pixelTurns = new WeakMap<BrowserContext, Promise<void>>();
  /** Contexts whose picture in hand is of a frozen page: nothing may move it, not even a scroll. */
  private readonly stillTurns = new WeakSet<BrowserContext>();
  private readonly writers = new WeakMap<BrowserContext, number>();
  /** Input on its way that only passes over a page (`passing-input.ts`). */
  private readonly passers = new WeakMap<BrowserContext, number>();
  /** When a look for a scroll last failed. */
  private readonly failedLooks = new WeakMap<Page, number>();
  /** What a picture could not set back in a page that lives. That page alone gives no picture until it is done. */
  private readonly owed = new WeakMap<Page, SetBack[]>();
  private readonly masksByContext = new WeakMap<BrowserContext, CaptureValues>();
  private readonly protectedContexts = new WeakSet<BrowserContext>();
  /** The newest pictures drawn of a guarded page that show nothing hidden from ferrets, by their hashes. */
  private readonly forAll = new WeakMap<Page, readonly string[]>();
  private readonly contextEpochs = new WeakMap<BrowserContext, number>();
  private readonly sensitiveContexts = new WeakSet<BrowserContext>();
  private readonly frameWindows = new WeakMap<BrowserContext, CaptureFrameWindow>();
  /** The pages of a context whose native pictures somebody watches. */
  private readonly watchedPages = new WeakMap<BrowserContext, Set<Page>>();
  private readonly guardSessions = new WeakMap<Page, Promise<CDPSession>>();
  private readonly pictureWatches = new WeakMap<Page, PictureWatch>();

  /**
   * The guard listens, looks and scans over a session of its OWN. Chrome's DOM.getDocument makes the session it is sent on forget every
   * element that session was told of, and says nothing: one such read by anyone else on the page's shared session, and the guard would hear
   * of no change until the next document (measured on Chrome 154 and 156).
   */
  private guardSession(page: Page): Promise<CDPSession> {
    let session = this.guardSessions.get(page);
    if (session === undefined) {
      session = page.context().newCDPSession(page);
      this.guardSessions.set(page, session);
      // A page that could not be attached to is asked again by the next capture; this one is refused.
      session.catch(() => this.guardSessions.delete(page));
    }
    return session;
  }

  private frameWindow(context: BrowserContext): CaptureFrameWindow {
    let window = this.frameWindows.get(context);
    if (!window) {
      window = new CaptureFrameWindow(this.now);
      this.frameWindows.set(context, window);
    }
    return window;
  }

  private contextChanged(context: BrowserContext): void {
    this.contextEpochs.set(context, (this.contextEpochs.get(context) ?? 0) + 1);
    this.frameWindow(context).invalidate();
  }

  /** What was found clean was the document before. */
  documentReplaced(page: Page): void {
    this.frameWindow(page.context()).invalidate();
    this.fields.get(page)?.documentReplaced();
  }

  /** Told as a person's input goes to the page. A paste says nothing of what it brings. */
  personTypes(page: Page, event: BrowserInputEvent): void {
    if (event.kind === 'mouse') return;
    const isPaste = event.kind === 'key' && ((event.modifiers ?? 0) & (CTRL | META)) !== 0;
    if (isPaste || /\d/u.test(event.kind === 'key' ? (event.text ?? event.key) : event.text))
      this.of(page).figuresTyped();
  }

  private watchContext(context: BrowserContext): void {
    if (this.contextEpochs.has(context)) return;
    this.contextEpochs.set(context, 0);
    const changed = () => this.contextChanged(context);
    const watch = (page: Page) => {
      page.on('close', changed);
      page.on('crash', changed);
      page.on('framenavigated', changed);
      page.on('frameattached', changed);
      page.on('framedetached', changed);
    };
    for (const page of context.pages()) watch(page);
    context.on('page', page => {
      changed();
      watch(page);
    });
  }

  constructor(
    private readonly session: (page: Page) => Promise<CDPSession>,
    makeCompositor: () => Promise<Page>,
    private readonly deadline: <T>(work: Promise<T>, milliseconds?: number) => Promise<T>,
    private readonly now: () => number,
    private readonly wait: (milliseconds: number) => Promise<void>,
    /** The scale a page is drawn at (1 unless a screen watches it sharply): an agent's clipped screenshot is asked for at CSS size regardless. */
    private readonly scaleOf: (page: Page) => number = () => 1,
  ) {
    this.pixels = new CapturePixels(makeCompositor);
  }

  of(page: Page): CaptureFields {
    this.watchContext(page.context());
    let fields = this.fields.get(page);
    if (fields === undefined) {
      const context = page.context();
      fields = new CaptureFields(
        page,
        () => this.guardSession(page),
        this.masks(page),
        {
          mark: () => this.protectedContexts.add(context),
          held: () => this.protectedContexts.has(context),
        },
        () => this.contextChanged(context),
        this.wait,
      );
      this.fields.set(page, fields);
    }
    return fields;
  }

  masks(page: Page): CaptureValues {
    let masks = this.masksByContext.get(page.context());
    if (masks === undefined) {
      masks = new CaptureValues();
      this.masksByContext.set(page.context(), masks);
    }
    return masks;
  }

  rememberInput(page: Page, params: Readonly<Record<string, unknown>>): void {
    const facts = BrowserInputFactsSchema.safeParse(params.expected);
    if (!facts.success || facts.data.kind !== 'page' || !Array.isArray(params.values)) return;
    const values = params.values.flatMap(value =>
      value !== null && typeof value === 'object' && typeof value.field === 'string' && typeof value.text === 'string'
        ? [{ field: value.field, text: value.text }]
        : [],
    );
    this.of(page).remember(facts.data, values);
  }

  async rememberType(page: Page, target: BrowserElementTarget, text: string): Promise<void> {
    const element = await browserElementOf(page, target);
    const type = await element.getAttribute('type', { timeout: 2000 });
    const autocomplete = await element.getAttribute('autocomplete', { timeout: 2000 });
    if (hiddenKind(type, autocomplete) === 'secret') this.of(page).rememberText(text);
  }

  async inspect(pages: readonly Page[]): Promise<void> {
    // A tab can echo a native value held by any other tab in its context. Discover all values first.
    await this.bounded(async () => {
      for (const context of new Set(pages.map(page => page.context()))) await this.inspectContext(context);
    });
  }

  inspectSafely(page: Page): Promise<boolean> {
    return this.inspect([page]).then(
      () => true,
      () => false,
    );
  }

  /**
   * Every page of the context, {@link PAGES_SCANNED_AT_ONCE} side by side. A page that could not be scanned refuses the whole inspection, as
   * a value only it holds may be echoed by any other tab; the others are still scanned first, so what they hold is known. A page that closed,
   * crashed or navigated meanwhile refuses it too: a scan begun before that says nothing about the document that is there now.
   */
  private async inspectContext(context: BrowserContext): Promise<Map<Page, CaptureScan>> {
    this.watchContext(context);
    const epoch = this.contextEpochs.get(context);
    const scans = new Map<Page, CaptureScan>();
    const failures: unknown[] = [];
    const waiting = [...context.pages()];
    const lane = async (): Promise<void> => {
      for (let page = waiting.shift(); page !== undefined; page = waiting.shift())
        try {
          scans.set(page, await this.deadline(this.of(page).scan(), PAGE_SCAN_MS));
          if (this.of(page).hasKnownNodes()) this.sensitiveContexts.add(context);
        } catch (error) {
          failures.push(error);
        }
    };
    await Promise.all(Array.from({ length: PAGES_SCANNED_AT_ONCE }, lane));
    if (failures.length > 0) throw failures[0];
    if (epoch !== this.contextEpochs.get(context)) throw new WorkerRefused('page-changed');
    return scans;
  }

  /**
   * Whether this page's context is protected against binary export (PDF, downloads): it received a native password or one-time
   * code of any length. The same decision withholds the page's tab icon, which is opaque attacker-chosen bytes the text masks
   * cannot judge. Read after `inspect` has scanned the context (a status always does).
   */
  binaryHeld(page: Page): boolean {
    return this.protectedContexts.has(page.context());
  }

  async binary(page: Page): Promise<void> {
    const context = page.context();
    const scans = await this.bounded(async () => await this.inspectContext(context));
    if (this.protectedContexts.has(context)) throw new WorkerRefused('export-held');
    if (scans.get(page)?.holds !== false) throw new WorkerRefused('page-export-held');
  }
  private bounded<T>(work: () => Promise<T>): Promise<T> {
    return this.deadline(work());
  }

  /** A pixel capture owns one short turn with actual input writes; ack, stop and dialog dismissal never take this lock. */
  async write<T>(page: Page, work: () => Promise<T>): Promise<T> {
    return await this.writeContext(page.context(), work);
  }

  async writeContext<T>(context: BrowserContext, work: () => Promise<T>): Promise<T> {
    while (this.pixelTurns.has(context)) await this.pixelTurns.get(context);
    this.frameWindow(context).invalidate();
    this.writers.set(context, (this.writers.get(context) ?? 0) + 1);
    try {
      return await work();
    } finally {
      this.frameWindow(context).invalidate();
      this.writers.set(context, (this.writers.get(context) ?? 1) - 1);
    }
  }

  /**
   * Whether an input may {@link pass} over this page: it was looked at and holds no secret field. One not looked at since its last write or its new
   * document may hold one, so it is looked at now; when that fails, the input is a write,
   * and so is every one after it for {@link LOOK_AGAIN_MS}.
   */
  async passable(page: Page): Promise<boolean> {
    const window = this.frameWindow(page.context());
    if (this.paintsOwnPixels(page)) return false;
    if (window.known()) return true;
    const failedAt = this.failedLooks.get(page);
    if (failedAt !== undefined && this.now() - failedAt < LOOK_AGAIN_MS) return false;
    await this.cleanFrame(page).catch(() => undefined);
    if (!window.known()) this.failedLooks.set(page, this.now());
    return window.known() && !this.paintsOwnPixels(page);
  }

  /**
   * Input that only passes over the page, which has no secret field: it ends no clean interval, and it and the picture of a frozen page alone wait
   * for one another. Any other picture may be of a page that scrolls, as when the page scrolls by itself.
   */
  async pass<T>(page: Page, work: () => Promise<T>): Promise<T> {
    const context = page.context();
    while (this.stillTurns.has(context)) await this.pixelTurns.get(context);
    this.passers.set(context, (this.passers.get(context) ?? 0) + 1);
    try {
      return await work();
    } finally {
      this.passers.set(context, (this.passers.get(context) ?? 1) - 1);
    }
  }

  /** `still`: the page is measured and drawn in two steps, so nothing may move it, not even a scroll. */
  private async pixelTurn<T>(context: BrowserContext, still: boolean, work: () => Promise<T>): Promise<T> {
    while (this.pixelTurns.has(context)) await this.pixelTurns.get(context);
    let release: () => void = () => undefined;
    const turn = new Promise<void>(resolve => {
      release = resolve;
    });
    this.pixelTurns.set(context, turn);
    if (still) this.stillTurns.add(context);
    try {
      if ((this.writers.get(context) ?? 0) > 0 || (still && (this.passers.get(context) ?? 0) > 0))
        throw new Error('a renderer write is in flight; pixels are withheld until it finishes');
      return await work();
    } finally {
      this.pixelTurns.delete(context);
      this.stillTurns.delete(context);
      release();
    }
  }

  /** COVER FIRST, THEN THE PICTURE: from here to the end of `work` the cover is on the fields themselves, whatever the page does meanwhile. */
  private async covered<T>(page: Page, scan: CaptureCover, work: () => Promise<T>): Promise<T> {
    const cover = await PictureCover.place(await this.guardSession(page), scan.hides);
    try {
      await cover.drawn();
      const result = await work();
      if (!(await cover.holds())) throw new WorkerRefused('field-changed');
      return result;
    } finally {
      await cover.lift();
    }
  }

  /** The page measured under its cover: nothing sensitive may be there that the cover was not placed on. */
  private async measured(page: Page, covered: CaptureScan): Promise<CaptureScan> {
    const scan = await this.of(page).scan();
    if (JSON.stringify(scan.hides) !== JSON.stringify(covered.hides)) throw new WorkerRefused('field-changed');
    return scan;
  }

  /** What `work` takes of the page is refused when a sensitive field came into it meanwhile. */
  private async watched<T>(page: Page, work: () => Promise<T>): Promise<T> {
    const values = this.masks(page);
    const watch = this.pictureWatches.get(page) ?? new PictureWatch(text => values.text(text) !== text);
    this.pictureWatches.set(page, watch);
    const picture = await watch.begin(await this.of(page).captureSessions());
    try {
      const result = await work();
      if (!(await watch.clean(picture))) throw new WorkerRefused('field-changed');
      return result;
    } finally {
      watch.end(picture);
    }
  }

  /** Whether it is set back. A page or frame that went away has nothing to set back, but the picture it went away from does not count. */
  private async setBack(each: SetBack): Promise<boolean> {
    if (each.page.isClosed()) return true;
    try {
      await this.bounded(each.run);
      return true;
    } catch (error) {
      if (each.page.isClosed()) return true;
      if (!sessionGone(error)) this.owed.set(each.page, [...(this.owed.get(each.page) ?? []), each]);
      return false;
    }
  }

  /** Before anything else is asked of a page for a picture: what the last one left stopped is set back first, or there is no picture. */
  private async settled(page: Page): Promise<void> {
    const owed = this.owed.get(page);
    if (owed === undefined) return;
    this.owed.delete(page);
    await Promise.all(owed.map(async each => await this.setBack(each)));
    if (this.owed.has(page)) throw new WorkerRefused('not-set-back');
  }

  /** `coverOf`: what of the page is covered while it is drawn, for whoever is to see it. */
  private async frozen<T>(
    page: Page,
    work: (session: CDPSession, scan: CaptureScan) => Promise<T>,
    coverOf: (scan: CaptureScan) => CaptureCover = scan => scan,
  ): Promise<T> {
    return await this.pixelTurn(page.context(), true, async () => {
      await this.settled(page);
      const session = await this.session(page);
      this.watchContext(page.context());
      const epoch = this.contextEpochs.get(page.context());
      const roots = await Promise.all(
        page
          .context()
          .pages()
          .filter(each => !each.isClosed())
          .map(async page => ({ page, session: await this.session(page) })),
      );
      const active = (each: { page: Page; session: CDPSession }): SetBack => ({
        page: each.page,
        run: () => each.session.send('Page.setWebLifecycleState', { state: 'active' }),
      });
      const rates: { session: CDPSession; rate: number }[] = [];
      let result: T;
      let live = true;
      let allSetBack = false;
      try {
        await this.bounded(async () => {
          for (const each of roots) {
            if (!live) return;
            await each.session.send('Page.setWebLifecycleState', { state: 'frozen' });
            if (!live) await this.setBack(active(each));
          }
        });
        result = await this.bounded(async () => {
          if (epoch !== this.contextEpochs.get(page.context())) throw new WorkerRefused('picture-changed');
          for (const each of await this.of(page).captureSessions()) {
            await each.send('Animation.enable');
            if (!live) throw new Error('capture ended');
            const { playbackRate } = await each.send('Animation.getPlaybackRate');
            if (!live) throw new Error('capture ended');
            rates.push({ session: each, rate: playbackRate });
            await each.send('Animation.setPlaybackRate', { playbackRate: 0 });
          }
          const tree = await session.send('Page.getFrameTree');
          const world = await session.send('Page.createIsolatedWorld', {
            frameId: tree.frameTree.frame.id,
            worldName: 'ferretry-capture-render',
            grantUniveralAccess: false,
          });
          await session.send('Runtime.evaluate', {
            contextId: world.executionContextId,
            expression: 'window.scrollTo({left:window.scrollX,top:window.scrollY,behavior:"instant"})',
            returnByValue: true,
          });
          const answer = await this.watched(page, async () => {
            const scan = (await this.inspectContext(page.context())).get(page);
            if (scan === undefined) throw new Error('capture page disappeared during inspection');
            return await this.covered(page, coverOf(scan), async () => await work(session, scan));
          });
          if (epoch !== this.contextEpochs.get(page.context())) throw new WorkerRefused('picture-changed');
          return answer;
        });
      } finally {
        live = false;
        const animated = await Promise.all(
          rates.map(async ({ session, rate }) => {
            // All of it each time, so that trying again never depends on what already went through.
            const run = async () =>
              await Promise.all([
                session.send('Animation.enable'),
                session.send('Animation.setPlaybackRate', { playbackRate: rate }),
                session.send('Animation.disable'),
              ]);
            return await this.setBack({ page, run });
          }),
        );
        const awake = await Promise.all(roots.map(async each => await this.setBack(active(each))));
        allSetBack = [...animated, ...awake].every(Boolean);
      }
      if (!allSetBack)
        throw new WorkerRefused(roots.some(each => this.owed.has(each.page)) ? 'not-set-back' : 'picture-changed');
      return result;
    });
  }

  async screenshot(page: Page, options: BrowserScreenshotOptions): Promise<{ base64: string; format: 'png' | 'jpeg' }> {
    const element = options.target === undefined ? undefined : await browserElementOf(page, options.target);
    if (element !== undefined)
      await this.write(page, async () => await element.scrollIntoViewIfNeeded({ timeout: 2000 }));
    return await this.frozen(page, async (session, covered) => {
      const fields = this.of(page);
      const before = await this.measured(page, covered);
      const generation = JSON.stringify(await session.send('Page.getFrameTree'));
      const metrics = await session.send('Page.getLayoutMetrics');
      const viewport = metrics.cssVisualViewport;
      let clip: CaptureRect = { x: 0, y: 0, w: viewport.clientWidth, h: viewport.clientHeight };
      if (options.fullPage === true)
        clip = {
          x: -viewport.pageX,
          y: -viewport.pageY,
          w: metrics.cssContentSize.width,
          h: metrics.cssContentSize.height,
        };
      if (element !== undefined) {
        const box = await element.boundingBox({ timeout: 2000 });
        if (box === null) throw new Error('the screenshot target has no measurable box');
        clip = { x: box.x, y: box.y, w: box.width, h: box.height };
      }
      const format = options.format ?? 'png';
      const shot = await session.send('Page.captureScreenshot', {
        format,
        fromSurface: true,
        captureBeyondViewport:
          clip.x < 0 || clip.y < 0 || clip.x + clip.w > viewport.clientWidth || clip.y + clip.h > viewport.clientHeight,
        clip: {
          x: clip.x + viewport.pageX,
          y: clip.y + viewport.pageY,
          width: clip.w,
          height: clip.h,
          scale: 1 / this.scaleOf(page),
        },
      });
      const after = await fields.scan();
      const stable =
        generation === JSON.stringify(await session.send('Page.getFrameTree')) &&
        placesOf(before) === placesOf(after) &&
        JSON.stringify(metrics) === JSON.stringify(await session.send('Page.getLayoutMetrics'));
      if (!stable) throw new WorkerRefused(placesOf(before) === placesOf(after) ? 'picture-changed' : 'field-changed');
      const base64 = await this.pixels.paint(shot.data, format, before.rects, clip);
      if (base64.length > 24 * 1024 * 1024) throw new Error('the masked screenshot exceeds the capture limit');
      return { base64, format };
    });
  }

  async fieldShot(page: Page, work: () => Promise<{ shot?: unknown }>): Promise<Record<string, unknown>> {
    return await this.frozen(page, async (session, covered) => {
      const fields = this.of(page);
      const before = await this.measured(page, covered);
      const generation = JSON.stringify(await session.send('Page.getFrameTree'));
      const result = await work();
      const shot = result.shot as { pngBase64: string; clip: CaptureRect };
      const after = await fields.scan();
      if (
        generation !== JSON.stringify(await session.send('Page.getFrameTree')) ||
        placesOf(before) !== placesOf(after)
      )
        throw new WorkerRefused('picture-changed');
      return { shot: { ...shot, pngBase64: await this.pixels.paint(shot.pngBase64, 'png', before.rects, shot.clip) } };
    });
  }

  /** Prime before Chrome renders its first frame, including on an otherwise static page. */
  async prepareFrames(page: Page): Promise<void> {
    const context = page.context();
    if (this.sensitiveContexts.has(context) || this.protectedContexts.has(context)) return;
    // Here and nowhere later: a frame that was still being checked when the last viewer left must not wake the guard again.
    this.watchedPages.set(context, (this.watchedPages.get(context) ?? new Set()).add(page));
    this.frameWindow(context).wake();
    await this.cleanFrame(page);
    // The first frame must be stamped a full lead after this scan, or the guard cannot tell that it was drawn after it.
    await this.wait(STAMP_LEAD_MS);
  }

  /** The last viewer of this page left. Its context's inserted blocks are not read until a page of it is watched again. */
  framesEnded(page: Page): void {
    const context = page.context();
    const watched = this.watchedPages.get(context);
    if (watched === undefined) return;
    watched.delete(page);
    if ([...watched].every(each => each.isClosed())) {
      watched.clear();
      this.frameWindow(context).sleep();
    }
  }

  /** `shoot`, when given, runs INSIDE the turn after the epoch is read and before the scan: the picture and its guard share one turn, so no input write interleaves. */
  private async cleanFrame<T = undefined>(
    page: Page,
    event?: { renderedAt: unknown; lead?: number },
    shoot?: () => Promise<T>,
  ): Promise<T | undefined> {
    const context = page.context();
    return await this.pixelTurn(context, false, async () => {
      await this.settled(page);
      this.watchContext(context);
      const epoch = this.contextEpochs.get(context);
      const window = this.frameWindow(context);
      const scan = async () => {
        await this.bounded(async () => {
          for (const related of context.pages()) {
            const fields = this.of(related);
            for (const session of await fields.captureSessions())
              await window.watch(
                session,
                () => this.sensitiveContexts.add(context),
                () => this.paintsOwnPixels(page),
              );
            if (await fields.sensitiveNode()) {
              this.sensitiveContexts.add(context);
              // Drop this trigger; the next frame takes one frozen context scan.
              throw new Error('sensitive node discovered; native pixels withheld');
            }
          }
        });
        if (epoch !== this.contextEpochs.get(context) || this.protectedContexts.has(context))
          throw new Error('browser context changed during capture');
      };
      const taken = await shoot?.();
      if (event === undefined) await window.prime(scan);
      else await window.check(event.renderedAt, scan, event.lead);
      // The scan's answers came after every insertion this picture can show. A block among them may have held a field that is gone again.
      await this.bounded(async () => await window.settled());
      if (this.sensitiveContexts.has(context)) throw new Error('sensitive node discovered; native pixels withheld');
      return taken;
    });
  }

  /**
   * A frame drawn at the page's device scale. Chrome's screencast always sends CSS pixels, whatever the page is emulated at
   * (measured: 390x700 at 1, 2 and 3), so a sharp frame is a screenshot taken when the screencast says the page changed.
   * It is held to the same guard as a native frame: a clean field scan must already cover the moment BEFORE the picture was
   * asked for, and a second one must complete AFTER it came back (`renderedAt` is that earlier moment, the scan runs later).
   * A page that holds a sensitive field takes the frozen, masked path below, exactly as a native frame does.
   */
  /** A page with a filled sensitive field, or a protected one, is always drawn from the guard's own screenshot (at its real scale), never from a screencast frame. */
  paintsOwnPixels(page: Page): boolean {
    const context = page.context();
    return this.sensitiveContexts.has(context) || this.protectedContexts.has(context);
  }

  async sharpFrame(page: Page): Promise<string> {
    if (this.paintsOwnPixels(page)) return await this.frame(page, '', undefined, undefined, SHARP_FRAME_QUALITY);
    const session = await this.session(page);
    const asked = { renderedAt: 0 as unknown };
    const shot = await this.cleanFrame(page, asked, async () => {
      asked.renderedAt = this.now() / 1000;
      return await session.send('Page.captureScreenshot', {
        format: 'jpeg',
        quality: SHARP_FRAME_QUALITY,
        fromSurface: true,
      });
    });
    if (shot === undefined) throw new Error('the sharp frame was not taken');
    this.keepForAll(page, shot.data);
    return shot.data;
  }

  /**
   * Chrome 156 stamps a frame with the time it plans to SHOW it, some 10 ms after handing it over (154 stamped the past). The guard wants a
   * clean scan that ends after the stamp, so the scan starts once the stamp has passed: the rule stays as strict, and the wait holds no
   * pixel turn, so it delays no input. A stamp further ahead than any display plan is not waited for, and the guard withholds it.
   */
  private async reached(renderedAt: unknown): Promise<void> {
    const ahead = typeof renderedAt === 'number' ? Math.ceil(renderedAt * 1000 - this.now()) : 0;
    if (ahead > 0 && ahead <= STAMP_AHEAD_MAX_MS) await this.wait(ahead);
  }

  /** Whether this live picture may show what is hidden from ferrets. Of a guarded page that is every one not known to show nothing of it. */
  isForPersons(page: Page, pixels: string): boolean {
    return this.paintsOwnPixels(page) && this.forAll.get(page)?.includes(hashOf(pixels)) !== true;
  }

  private keepForAll(page: Page, pixels: string): void {
    const others = (this.forAll.get(page) ?? []).filter(each => each !== hashOf(pixels));
    this.forAll.set(page, [hashOf(pixels), ...others].slice(0, MAX_FOR_ALL));
  }

  /** A picture for the live view. One that shows more than a ferret may see {@link isForPersons}. */
  async frame(
    page: Page,
    nativePixels: string,
    renderedAt?: unknown,
    receivedAt = this.now(),
    quality = MOVING_FRAME_QUALITY,
  ): Promise<string> {
    if (!this.paintsOwnPixels(page)) await this.reached(renderedAt);
    if (!this.paintsOwnPixels(page)) {
      // A stamp ahead of the moment the frame was handed over is at least that much later than its drawing.
      const ahead = typeof renderedAt === 'number' ? renderedAt * 1000 - receivedAt : 0;
      await this.cleanFrame(page, { renderedAt, lead: Math.max(STAMP_LEAD_MS, ahead) });
      this.keepForAll(page, nativePixels);
      return nativePixels;
    }
    // Native pixels have old geometry. A protected frame owns one frozen context scan and a fresh image.
    return await this.frozen(
      page,
      async (session, covered) => {
        const scan = await this.measured(page, covered);
        const [rects, places] = [scan.person.rects, placesOf(scan)];
        const generation = JSON.stringify(await session.send('Page.getFrameTree'));
        const metrics = await session.send('Page.getLayoutMetrics');
        const viewport = metrics.cssVisualViewport;
        const shot = await session.send('Page.captureScreenshot', { format: 'jpeg', quality, fromSurface: true });
        // The masks were measured BEFORE the screenshot, and a page can still run between the two: a field that turned into
        // a filled password field, moved, or appeared in that gap would be painted with no mask. Measure again and withhold
        // the frame unless the picture of sensitive fields is unchanged; the cast re-arm asks for another.
        const after = (await this.inspectContext(page.context())).get(page);
        if (
          after === undefined ||
          placesOf(after) !== places ||
          generation !== JSON.stringify(await session.send('Page.getFrameTree')) ||
          JSON.stringify(metrics) !== JSON.stringify(await session.send('Page.getLayoutMetrics'))
        )
          throw new WorkerRefused('field-changed');
        const drawn = await this.pixels.paint(shot.data, 'jpeg', rects, {
          x: 0,
          y: 0,
          w: viewport.clientWidth,
          h: viewport.clientHeight,
        });
        if (JSON.stringify(scan.hides) === JSON.stringify(scan.person.hides)) this.keepForAll(page, drawn);
        return drawn;
      },
      scan => scan.person,
    );
  }
}
