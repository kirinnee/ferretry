import type { InputCdpSession } from './fields.ts';
import { ask, objectOf } from './input-worlds.ts';

/** A document of the page that has a session of its own, and the target it is (for a frame, the frame's own number). */
export interface SessionDocument {
  readonly session: InputCdpSession;
  readonly target: string;
}

interface Point {
  readonly x: number;
  readonly y: number;
}

/** What a document shows of itself: how far it is scrolled, and the size it is seen at. */
interface View extends Point {
  readonly width: number;
  readonly height: number;
}

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

async function viewOf(session: InputCdpSession): Promise<View | undefined> {
  const { pageX, pageY, clientWidth, clientHeight } = objectOf(
    objectOf(await ask(session, 'Page.getLayoutMetrics')).cssLayoutViewport,
  );
  if (!isNumber(pageX) || !isNumber(pageY) || !isNumber(clientWidth) || !isNumber(clientHeight)) return undefined;
  return clientWidth > 0 && clientHeight > 0
    ? { x: pageX, y: pageY, width: clientWidth, height: clientHeight }
    : undefined;
}

/** The four corners of a node's box as DevTools measures it, clockwise from its first; `undefined` for an answer that is not one. */
async function cornersOf(
  session: InputCdpSession,
  backendNodeId: number,
  box: 'border' | 'content',
): Promise<readonly [Point, Point, Point, Point] | undefined> {
  const quad = objectOf(objectOf(await ask(session, 'DOM.getBoxModel', { backendNodeId })).model)[box];
  if (!Array.isArray(quad) || quad.length !== 8 || !quad.every(isNumber)) return undefined;
  const at = (index: number): Point => ({ x: quad[index * 2] as number, y: quad[index * 2 + 1] as number });
  return [at(0), at(1), at(2), at(3)];
}

/** The middle of a node's box, in what its document shows. */
async function middleOf(session: InputCdpSession, backendNodeId: number): Promise<Point | undefined> {
  const corners = await cornersOf(session, backendNodeId, 'border');
  if (corners === undefined) return undefined;
  const xs = corners.map(corner => corner.x);
  const ys = corners.map(corner => corner.y);
  const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  return right > left && bottom > top ? { x: left + (right - left) / 2, y: top + (bottom - top) / 2 } : undefined;
}

/** Whether the node is what lies on top at this point of what its document shows. */
async function isHit(session: InputCdpSession, backendNodeId: number, at: Point, view: View): Promise<boolean> {
  // DevTools measures a box from the corner of what is shown, and looks for a node from the corner of the document.
  // The node's UA internals answer as the field itself, so ask for the field and not for its inner editor.
  const top = await ask(session, 'DOM.getNodeForLocation', {
    x: Math.floor(at.x + view.x),
    y: Math.floor(at.y + view.y),
    includeUserAgentShadowDOM: false,
    ignorePointerEventsNone: true,
  });
  return top.backendNodeId === backendNodeId;
}

/**
 * Whether a field is the one on top at the middle of its own box, in its own document and in each one further out (`outward`, the nearest
 * first), where its frame has to be on top at the same place. A field that is covered, or off screen, is not, nor is one that could not be
 * measured: that is a fact for the owner's card (amber), never a reason to refuse — the identity is proved already.
 */
export async function isOnTop(
  field: SessionDocument & { readonly backendNodeId: number },
  outward: AsyncIterable<SessionDocument>,
): Promise<boolean> {
  try {
    let inner: SessionDocument = field;
    let view = await viewOf(field.session);
    let at = await middleOf(field.session, field.backendNodeId);
    if (view === undefined || at === undefined) return false;
    if (!(await isHit(field.session, field.backendNodeId, at, view))) return false;
    for await (const outer of outward) {
      const owner = objectOf(await ask(outer.session, 'DOM.getFrameOwner', { frameId: inner.target })).backendNodeId;
      if (!isNumber(owner)) return false;
      const corners = await cornersOf(outer.session, owner, 'content');
      if (corners === undefined) return false;
      const [first, across, , down] = corners;
      const right: number = at.x / view.width;
      const below: number = at.y / view.height;
      at = {
        x: first.x + (across.x - first.x) * right + (down.x - first.x) * below,
        y: first.y + (across.y - first.y) * right + (down.y - first.y) * below,
      };
      view = await viewOf(outer.session);
      if (view === undefined || !(await isHit(outer.session, owner, at, view))) return false;
      inner = outer;
    }
    return true;
  } catch {
    return false;
  }
}
