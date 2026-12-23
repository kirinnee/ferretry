import type { CDPSession } from 'playwright-core';

/** A cover ends by itself after this, so a page is never left changed by a worker that died. Longer than any picture may take. */
const COVER_MS = 5_000;
const WORLD = 'ferretry-capture-cover';
const CLIP = 'inset(50%)';
const UNCOVERED =
  'no picture: a password or code field on this page could not be covered, so it is withheld; try again, or read the page as text';

/**
 * Runs in a world of its own, whose built-ins the page cannot replace. The cover is an animation of the element itself, so it goes wherever
 * the element goes and needs no attribute of it. A node that draws nothing by itself (text, a part of a built-in
 * control, `display: contents`) is covered through the element around it.
 */
const PLACE = `function (ms, ...nodes) {
  const isRoot = node => node instanceof ShadowRoot;
  const elementOf = node => {
    for (let at = node; at !== null && at.nodeType !== 9; ) {
      const root = at.getRootNode();
      if (isRoot(at)) at = at.host;
      else if (isRoot(root) && root.mode === 'user-agent') at = root.host;
      else if (at.nodeType !== 1 || getComputedStyle(at).display === 'contents') at = at.parentNode;
      else return at;
    }
    throw new Error('a field to cover is not on the page');
  };
  const covers = [...new Set(nodes.map(elementOf))].map(element => {
    const cover = { element, animations: [], lost: false };
    const hide = frames => {
      const animation = element.animate(frames, { duration: ms });
      animation.finished.catch(() => { cover.lost = true; });
      cover.animations.push(animation);
    };
    hide({ opacity: [0, 0] });
    // A page that insists on its own opacity is clipped instead.
    if (getComputedStyle(element).opacity !== '0') hide({ clipPath: ['${CLIP}', '${CLIP}'] });
    return cover;
  });
  // The covers end by themselves, but not on a page that paused them: this one is on no element, so the page cannot find it.
  const end = new Animation(new KeyframeEffect(null, null, ms));
  end.onfinish = () => { for (const { animations } of covers) for (const each of animations) each.cancel(); };
  end.play();
  return covers;
}`;
const HOLDS = `function () {
  return this.every(({ element, animations, lost }) => {
    if (lost || animations.some(each => each.playState !== 'running' || each.effect?.target !== element)) return false;
    const style = getComputedStyle(element);
    return style.opacity === '0' || style.clipPath === '${CLIP}' || !element.checkVisibility();
  });
}`;
const LIFT = 'function () { for (const { animations } of this) for (const each of animations) each.cancel(); }';

/** Hides elements of one document while a picture of it is taken. */
export class PictureCover {
  private constructor(
    private readonly session: CDPSession,
    private readonly covers: string | undefined,
  ) {}

  static async place(session: CDPSession, nodes: readonly number[]): Promise<PictureCover> {
    if (nodes.length === 0) return new PictureCover(session, undefined);
    const covers = await PictureCover.put(session, nodes).catch(() => undefined);
    if (covers === undefined) throw new Error(UNCOVERED);
    const cover = new PictureCover(session, covers);
    if (await cover.holds()) return cover;
    await cover.lift();
    throw new Error(UNCOVERED);
  }

  private static async put(session: CDPSession, nodes: readonly number[]): Promise<string | undefined> {
    const { frameTree } = await session.send('Page.getFrameTree');
    const { executionContextId } = await session.send('Page.createIsolatedWorld', {
      frameId: frameTree.frame.id,
      worldName: WORLD,
    });
    const resolved = await Promise.all(
      nodes.map(async backendNodeId => {
        const { object } = await session.send('DOM.resolveNode', { backendNodeId, executionContextId });
        return { objectId: object.objectId };
      }),
    );
    const placed = await session.send('Runtime.callFunctionOn', {
      executionContextId,
      functionDeclaration: PLACE,
      arguments: [{ value: COVER_MS }, ...resolved],
    });
    return placed.exceptionDetails === undefined ? placed.result.objectId : undefined;
  }

  /** Resolves once a frame with the cover was drawn. A page that draws none never answers, and the capture ends at its deadline. */
  async drawn(): Promise<void> {
    if (this.covers !== undefined)
      await this.session.send('Page.captureScreenshot', { format: 'jpeg', quality: 1, fromSurface: true });
  }

  /** Every cover is still in effect and never ended in between. */
  async holds(): Promise<boolean> {
    if (this.covers === undefined) return true;
    const { result, exceptionDetails } = await this.session.send('Runtime.callFunctionOn', {
      objectId: this.covers,
      functionDeclaration: HOLDS,
      returnByValue: true,
    });
    return exceptionDetails === undefined && result.value === true;
  }

  /** Best effort: a page that is gone has nothing left to lift, and any other cover ends by itself. */
  async lift(): Promise<void> {
    if (this.covers === undefined) return;
    await this.session
      .send('Runtime.callFunctionOn', { objectId: this.covers, functionDeclaration: LIFT })
      .then(async () => await this.session.send('Runtime.releaseObject', { objectId: this.covers as string }))
      .catch(() => undefined);
  }
}
