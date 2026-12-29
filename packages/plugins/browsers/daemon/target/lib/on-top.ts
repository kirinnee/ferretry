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

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** How far a document is scrolled. */
async function scrolledTo(session: InputCdpSession): Promise<Point | undefined> {
  const { pageX, pageY } = objectOf(objectOf(await ask(session, 'Page.getLayoutMetrics')).cssLayoutViewport);
  return isNumber(pageX) && isNumber(pageY) ? { x: pageX, y: pageY } : undefined;
}

/** The four corners of a node's box as DevTools measures it, clockwise from its first; `undefined` for an answer that is not one. */
function cornersOf(quad: unknown): readonly [Point, Point, Point, Point] | undefined {
  if (!Array.isArray(quad) || quad.length !== 8 || !quad.every(isNumber)) return undefined;
  const at = (index: number): Point => ({ x: quad[index * 2] as number, y: quad[index * 2 + 1] as number });
  return [at(0), at(1), at(2), at(3)];
}

const modelOf = async (session: InputCdpSession, backendNodeId: number): Promise<Record<string, unknown>> =>
  objectOf(objectOf(await ask(session, 'DOM.getBoxModel', { backendNodeId })).model);

/** The middle of a node's box, in what its document shows. */
async function middleOf(session: InputCdpSession, backendNodeId: number): Promise<Point | undefined> {
  const corners = cornersOf((await modelOf(session, backendNodeId)).border);
  if (corners === undefined) return undefined;
  const xs = corners.map(corner => corner.x);
  const ys = corners.map(corner => corner.y);
  const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  return right > left && bottom > top ? { x: left + (right - left) / 2, y: top + (bottom - top) / 2 } : undefined;
}

/**
 * The place in a document that a place in one of its frames is drawn at. The frame may be drawn smaller or turned: its box as it is drawn, beside the
 * size it was laid out at, says how far one pixel of it goes.
 */
async function placeAround(session: InputCdpSession, frame: number, at: Point): Promise<Point | undefined> {
  const { border, content, width, height } = await modelOf(session, frame);
  const outside = cornersOf(border);
  const inside = cornersOf(content);
  if (outside === undefined || inside === undefined) return undefined;
  if (!isNumber(width) || !isNumber(height) || width <= 0 || height <= 0) return undefined;
  const [first, across, , down] = outside;
  const [right, below] = [at.x / width, at.y / height];
  return {
    x: inside[0].x + (across.x - first.x) * right + (down.x - first.x) * below,
    y: inside[0].y + (across.y - first.y) * right + (down.y - first.y) * below,
  };
}

/** Whether the node is what lies on top at this point of what its document shows. */
async function isHit(session: InputCdpSession, backendNodeId: number, at: Point | undefined): Promise<boolean> {
  const scrolled = await scrolledTo(session);
  if (at === undefined || scrolled === undefined) return false;
  // DevTools measures a box from the corner of what is shown, and looks for a node from the corner of the document.
  // The node's UA internals answer as the field itself, so ask for the field and not for its inner editor.
  const top = await ask(session, 'DOM.getNodeForLocation', {
    x: Math.floor(at.x + scrolled.x),
    y: Math.floor(at.y + scrolled.y),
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
    let at = await middleOf(field.session, field.backendNodeId);
    if (!(await isHit(field.session, field.backendNodeId, at))) return false;
    for await (const outer of outward) {
      const owner = objectOf(await ask(outer.session, 'DOM.getFrameOwner', { frameId: inner.target })).backendNodeId;
      if (!isNumber(owner) || at === undefined) return false;
      at = await placeAround(outer.session, owner, at);
      if (!(await isHit(outer.session, owner, at))) return false;
      inner = outer;
    }
    return true;
  } catch {
    return false;
  }
}
