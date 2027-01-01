import { Component, type ReactNode, type RefObject } from 'react';
import { readingBox } from './reading-box.ts';

interface Line {
  readonly scroller: Element;
  /** What is read: the first thing after the part that is not out of sight above. */
  readonly line: Element;
  readonly top: number;
}

/** Whether `part` stands in a size container inside `box`: there the browser loses the line. Everywhere else it is left to do it alone. */
function losesTheLine(part: Element, box: Element | null): boolean {
  for (let at = part.parentElement; at !== null && at !== box; at = at.parentElement)
    if (!['', 'normal'].includes(getComputedStyle(at).containerType ?? '')) return true;
  return false;
}

/**
 * What is read under `part`, and where it stands; nothing while the part itself is in sight. Nothing either where no line is held at all: in Safari,
 * which cannot, and on a page that is being put back to the place it was left at, which was saved with everything drawn and turns the holding off.
 */
function lineUnder(part: Element): Line | null {
  const box = readingBox(part);
  const scroller = box ?? document.scrollingElement;
  if (scroller === null || getComputedStyle(scroller).overflowAnchor !== 'auto' || !losesTheLine(part, box))
    return null;
  const edge = box?.getBoundingClientRect().top ?? 0;
  if (part.getBoundingClientRect().bottom > edge) return null;
  for (let at: Element | null = part; at !== null && at !== box; at = at.parentElement)
    for (let line = at.nextElementSibling; line !== null; line = line.nextElementSibling) {
      const { top, bottom } = line.getBoundingClientRect();
      if (bottom > edge) return { scroller, line, top };
    }
  return null;
}

/**
 * THE LINE THAT IS READ STAYS WHERE IT IS when a part above it is drawn. The browser sees to that by itself, but not inside a box that is a size
 * container, and columns are one: there Chrome lets go of the line. So where it stood is looked at again in the same moment, and only what the browser
 * left undone is put right.
 */
export class HeldLine extends Component<{
  readonly drawn: boolean;
  readonly place: RefObject<Element | null>;
  readonly children: ReactNode;
}> {
  override getSnapshotBeforeUpdate(before: { readonly drawn: boolean }): Line | null {
    const place = this.props.place.current;
    return place === null || before.drawn || !this.props.drawn ? null : lineUnder(place);
  }

  override componentDidUpdate(_before: unknown, _state: unknown, was: Line | null): void {
    if (was === null || !was.line.isConnected) return;
    const moved = was.line.getBoundingClientRect().top - was.top;
    if (Math.abs(moved) > 1) was.scroller.scrollTop += moved;
  }

  override render(): ReactNode {
    return this.props.children;
  }
}
