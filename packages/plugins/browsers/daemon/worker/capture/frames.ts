import { EventEmitter } from 'node:events';
import type { Browser, CDPSession, Page } from 'playwright-core';
import { isPlaywrightAttachedTo, playwrightFrameIdOf } from '../../target/lib/fields.ts';

/** Why nothing of a page is shown when a part of it is out of reach. */
export const FRAME_UNREAD =
  'withheld: a frame of this page could not be checked for sensitive fields; try again, and load the page again if it stays so';

/**
 * A frame that changes its process while it comes is lost to Playwright more often when somebody else attaches to it just then (measured on a
 * starved machine). So it is left to Playwright first, and one Playwright has not taken by then is attached to without it.
 */
export const LEFT_TO_PLAYWRIGHT_MS = 500;
const STEP_MS = 25;

type Send = (method: string, params?: object) => Promise<unknown>;
interface Asked {
  readonly answer: (value: unknown) => void;
  readonly fail: (error: Error) => void;
}

/** The session of one frame that Chrome runs in a process of its own, spoken to through the browser's session. */
class FrameSession extends EventEmitter {
  private readonly asked = new Map<number, Asked>();
  private last = 0;
  private gone = false;

  constructor(
    private readonly over: Send,
    private readonly sessionId: string,
  ) {
    super();
    this.setMaxListeners(0);
  }

  async send(method: string, params: object = {}): Promise<unknown> {
    if (this.gone) throw this.ended(method);
    const id = ++this.last;
    const { promise, resolve: answer, reject: fail } = Promise.withResolvers<unknown>();
    this.asked.set(id, { answer, fail });
    const message = JSON.stringify({ id, method, params });
    this.over('Target.sendMessageToTarget', { sessionId: this.sessionId, message }).catch((error: Error) => {
      if (this.asked.delete(id)) fail(error);
    });
    return await promise;
  }

  heard(message: string): void {
    const { id, result, error, method, params } = JSON.parse(message) as {
      id?: number;
      result?: unknown;
      error?: { message?: string };
      method?: string;
      params?: unknown;
    };
    if (id === undefined) {
      if (method !== undefined) this.emit(method, params);
      return;
    }
    const asked = this.asked.get(id);
    this.asked.delete(id);
    if (error === undefined) asked?.answer(result);
    else asked?.fail(new Error(`Protocol error: ${String(error.message)}`));
  }

  end(): void {
    if (this.gone) return;
    this.gone = true;
    for (const { fail } of this.asked.values()) fail(this.ended('an answer'));
    this.asked.clear();
    this.emit('close');
    this.removeAllListeners();
  }

  private ended(what: string): Error {
    return new Error(`${what}: a frame of this page went away and its session has been closed; try again`);
  }
}

/**
 * The frames of one browser that run in a process of their own. Chrome is only ever ASKED which there are, and a session is opened to one that
 * is there: a standing order to attach to those that come would change how everybody else meets a new frame.
 */
class BrowserFrames {
  private readonly open = new Map<string, FrameSession>();
  private readonly held = new Map<string, Promise<FrameSession | undefined>>();

  constructor(private readonly session: CDPSession) {
    session.on('Target.receivedMessageFromTarget', ({ sessionId, message }) =>
      this.open.get(sessionId)?.heard(message),
    );
    session.on('Target.detachedFromTarget', ({ sessionId }) => this.lost(sessionId));
    session.on('close', () => {
      for (const sessionId of [...this.open.keys()]) this.lost(sessionId);
    });
  }

  /**
   * One session for each frame below this page or frame, those nearest to it first. One that went meanwhile has none. An older Chrome names no
   * parent: there the page's own list (`listed`) says which are its frames, and one missing from it is out of reach.
   */
  async below(
    target: string,
    listed: ReadonlySet<string | undefined>,
    settled: (targetId: string) => Promise<void>,
  ): Promise<CDPSession[]> {
    const { targetInfos } = await this.session.send('Target.getTargets');
    const frames = targetInfos.filter(info => info.type === 'iframe');
    const found = [target];
    for (const above of found)
      for (const { targetId, parentId } of frames)
        if (!found.includes(targetId) && (parentId === undefined ? listed.has(targetId) : parentId === above))
          found.push(targetId);
    const sessions = await Promise.all(found.slice(1).map(async each => await this.sessionOf(each, settled)));
    return sessions.filter(each => each !== undefined) as unknown as CDPSession[];
  }

  private sessionOf(targetId: string, settled: (targetId: string) => Promise<void>): Promise<FrameSession | undefined> {
    const held = this.held.get(targetId) ?? this.attach(targetId, settled);
    this.held.set(targetId, held);
    return held;
  }

  private async attach(
    targetId: string,
    settled: (targetId: string) => Promise<void>,
  ): Promise<FrameSession | undefined> {
    try {
      await settled(targetId);
      const { sessionId } = await this.session.send('Target.attachToTarget', { targetId, flatten: false });
      const session = new FrameSession(this.session.send.bind(this.session) as Send, sessionId);
      this.open.set(sessionId, session);
      session.on('close', () => this.held.delete(targetId));
      return session;
    } catch {
      this.held.delete(targetId);
      return undefined;
    }
  }

  private lost(sessionId: string): void {
    const session = this.open.get(sessionId);
    this.open.delete(sessionId);
    session?.end();
  }
}

const browsers = new WeakMap<Browser, Promise<BrowserFrames>>();
function framesOf(page: Page): Promise<BrowserFrames> {
  const browser = page.context().browser();
  if (browser === null) throw new Error(FRAME_UNREAD);
  let frames = browsers.get(browser);
  if (frames === undefined) {
    frames = browser.newBrowserCDPSession().then(session => new BrowserFrames(session));
    browsers.set(browser, frames);
    // A browser that could not be asked is asked again by the next read.
    frames.catch(() => browsers.delete(browser));
  }
  return frames;
}

/**
 * THE FRAMES OF ONE PAGE, AS CHROME TELLS OF THEM. `page.frames()` is Playwright's own account of them and serves Playwright's reads; what may be
 * shown of a page is decided from this one.
 */
export class PageFrames {
  private readonly heard = new WeakSet<CDPSession>();
  private target: Promise<string> | undefined;

  constructor(
    private readonly page: Page,
    private readonly session: () => Promise<CDPSession>,
    /** A frame in a process of its own went, or shows another document. */
    private readonly changed: () => void,
    private readonly wait: (milliseconds: number) => Promise<void>,
  ) {}

  /** The page's own session first, then one for each frame that runs in a process of its own, however deep. */
  async sessions(): Promise<CDPSession[]> {
    const session = await this.session();
    this.target ??= session.send('Target.getTargetInfo').then(({ targetInfo }) => targetInfo.targetId);
    const target = this.target;
    target.catch(() => {
      if (this.target === target) this.target = undefined;
    });
    const below = await (await framesOf(this.page)).below(
      await target,
      new Set(this.page.frames().map(playwrightFrameIdOf)),
      async frameId => {
        for (let left = LEFT_TO_PLAYWRIGHT_MS; left > 0 && !isPlaywrightAttachedTo(this.page, frameId); left -= STEP_MS)
          await this.wait(STEP_MS);
      },
    );
    for (const frame of below) {
      if (this.heard.has(frame)) continue;
      this.heard.add(frame);
      frame.on('DOM.documentUpdated', this.changed);
      frame.on('close', this.changed);
    }
    return [session, ...below];
  }

  /** The number of every frame these sessions reach. */
  async reached(sessions: readonly CDPSession[]): Promise<ReadonlySet<string>> {
    const trees = await Promise.all(sessions.map(async session => (await session.send('Page.getFrameTree')).frameTree));
    return new Set(trees.flatMap(framesIn));
  }

  /** Whether the list Playwright reads a page by names the very frames the page has: only then does such a read miss none. */
  async isListWhole(): Promise<boolean> {
    const here = await this.reached(await this.sessions());
    const listed = this.page.frames().map(playwrightFrameIdOf);
    return listed.length === here.size && listed.every(frame => frame !== undefined && here.has(frame));
  }
}

interface FrameTree {
  readonly frame: { readonly id: string; readonly loaderId?: string };
  readonly childFrames?: readonly FrameTree[];
}
const framesIn = (tree: FrameTree): string[] => [...documentsIn(tree).keys()];

/** Every frame of a tree with the document it shows. */
export const documentsIn = (tree: FrameTree): Map<string, string | undefined> =>
  new Map([
    [tree.frame.id, tree.frame.loaderId] as const,
    ...(tree.childFrames ?? []).flatMap(child => [...documentsIn(child)]),
  ]);
