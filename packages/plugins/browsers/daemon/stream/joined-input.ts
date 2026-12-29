/**
 * WHAT WAITS TO BE SENT TO THE PAGE TAKES IN WHAT FOLLOWS IT, when the two say one thing: a scroll at the same place adds up, a move with no button
 * down becomes the newer place. A finger or a wheel sends one for every frame the screen draws; a page that answers more slowly would otherwise
 * go on scrolling after the finger stopped. Only neighbours are joined, so nothing passes a press or a key, and nothing that presses, drags or
 * types is ever joined.
 */
import type { BrowserInputEvent } from '../../contract/wire/browser.ts';
import type { PictureLayout } from '../../contract/wire/picture-layout.ts';

export interface WaitingInput {
  readonly input: BrowserInputEvent;
  readonly page: string;
  readonly layout: PictureLayout | undefined;
  readonly document: number | undefined;
}

/** The one input the two come to, or nothing when each must be sent. */
export function joinedInput(waiting: WaitingInput, next: WaitingInput): BrowserInputEvent | undefined {
  const [a, b] = [waiting.input, next.input];
  if (a.kind !== 'mouse' || b.kind !== 'mouse' || a.type !== b.type) return undefined;
  if (waiting.document !== next.document) return undefined;
  if (waiting.page !== next.page || (a.modifiers ?? 0) !== (b.modifiers ?? 0)) return undefined;
  if (waiting.layout?.width !== next.layout?.width || waiting.layout?.height !== next.layout?.height) return undefined;
  if ((a.buttons ?? 0) !== 0 || (b.buttons ?? 0) !== 0) return undefined;
  if (a.type === 'mouseMoved') return b;
  if (a.type !== 'mouseWheel' || a.x !== b.x || a.y !== b.y) return undefined;
  return { ...b, deltaX: (a.deltaX ?? 0) + (b.deltaX ?? 0), deltaY: (a.deltaY ?? 0) + (b.deltaY ?? 0) };
}
