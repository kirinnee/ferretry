import { EventEmitter } from 'node:events';
import type { CDPSession, Page } from 'playwright-core';
import { playwrightFrameIdOf } from '../../target/lib/fields.ts';

/** Why nothing of a page is shown when a part of it is out of reach. */
export const FRAME_UNREAD =
  'withheld: a frame of this page could not be checked for sensitive fields; try again, and load the page again if it stays so';
/** Scripts beside a page: they show no document. */
const SCRIPTS = /work(er|let)/u;

type Send = (method: string, params?: object) => Promise<unknown>;
interface Asked {
  readonly answer: (value: unknown) => void;
  readonly fail: (error: Error) => void;
}

/** The session of one frame that Chrome runs in a process of its own, spoken to through the session it hangs on. */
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

/** One session and the frames that hang on it, kept as Chrome tells of them. */
class Branch {
  private readonly below = new Map<string, { readonly session: FrameSession; readonly branch: Branch }>();
  private listens = false;
  private listed: Promise<unknown> | undefined;
  private isListed = false;

  constructor(
    private readonly session: CDPSession,
    private readonly changed: () => void,
  ) {}

  /** Itself, then every frame below it. */
  async all(): Promise<CDPSession[]> {
    this.listen();
    this.listed ??= this.session.send('Target.setAutoAttach', {
      autoAttach: true,
      waitForDebuggerOnStart: false,
      flatten: false,
    });
    const listed = this.listed;
    try {
      await listed;
    } catch (error) {
      if (this.listed === listed) this.listed = undefined;
      throw error;
    }
    this.isListed = true;
    const below = await Promise.all([...this.below.values()].map(async ({ branch }) => await branch.all()));
    return [this.session, ...below.flat()];
  }

  private listen(): void {
    if (this.listens) return;
    this.listens = true;
    this.session.on('Target.attachedToTarget', ({ sessionId, targetInfo }) => {
      if (SCRIPTS.test(targetInfo.type)) {
        this.session.send('Target.detachFromTarget', { sessionId }).catch(() => undefined);
        return;
      }
      const session = new FrameSession(this.session.send.bind(this.session) as Send, sessionId);
      session.on('DOM.documentUpdated', this.changed);
      this.below.set(sessionId, { session, branch: new Branch(session as unknown as CDPSession, this.changed) });
      if (this.isListed) this.changed();
    });
    this.session.on('Target.receivedMessageFromTarget', ({ sessionId, message }) =>
      this.below.get(sessionId)?.session.heard(message),
    );
    this.session.on('Target.detachedFromTarget', ({ sessionId }) => this.lost(sessionId));
    this.session.on('close', () => {
      for (const sessionId of [...this.below.keys()]) this.lost(sessionId);
    });
  }

  private lost(sessionId: string): void {
    const child = this.below.get(sessionId);
    if (child === undefined) return;
    this.below.delete(sessionId);
    child.session.end();
    this.changed();
  }
}

/**
 * THE FRAMES OF ONE PAGE, AS CHROME TELLS OF THEM. `page.frames()` is Playwright's own account of them and serves Playwright's reads; what may be
 * shown of a page is decided from this one.
 */
export class PageFrames {
  private branch: { readonly session: CDPSession; readonly tree: Branch } | undefined;

  constructor(
    private readonly page: Page,
    private readonly session: () => Promise<CDPSession>,
    /** A frame in a process of its own came, went, or shows another document. */
    private readonly changed: () => void,
  ) {}

  /** The page's own session first, then one for each frame that runs in a process of its own, however deep. */
  async sessions(): Promise<CDPSession[]> {
    const session = await this.session();
    if (this.branch?.session !== session) this.branch = { session, tree: new Branch(session, this.changed) };
    return await this.branch.tree.all();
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
  readonly frame: { readonly id: string };
  readonly childFrames?: readonly FrameTree[];
}
const framesIn = (tree: FrameTree): string[] => [tree.frame.id, ...(tree.childFrames ?? []).flatMap(framesIn)];
