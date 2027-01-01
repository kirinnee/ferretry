import { Component } from 'react';
import { offFrom, type PieceInView, pieceInView } from './piece-in-view.ts';

interface HoldLineProps {
  /** Which pieces are drawn, in one word: another word means that room was taken or given back in this commit. */
  readonly drawn: string;
  /** Is the reader further up? One at the end is kept there by the chat itself. */
  readonly readsFurtherUp: () => boolean;
  readonly scrollTo: (top: number) => void;
}
interface Line extends PieceInView {
  readonly viewport: HTMLElement;
}

/**
 * THE LINE A PERSON READS STAYS WHERE IT IS when pieces above it are drawn in place of their estimated room. Chrome does that by itself, Safari
 * does not. A class, for only a class is asked right before the page changes (`getSnapshotBeforeUpdate`): the line is measured then, not
 * earlier, when a turn of the wheel may still come between.
 */
export class HoldLine extends Component<HoldLineProps, object, Line | null> {
  #mark: HTMLSpanElement | null = null;

  override getSnapshotBeforeUpdate(before: HoldLineProps): Line | null {
    if (before.drawn === this.props.drawn || !this.props.readsFurtherUp()) return null;
    const viewport = this.#mark?.closest<HTMLElement>('.fy-transcript');
    if (viewport === undefined || viewport === null) return null;
    const line = pieceInView(viewport);
    return line === null ? null : { ...line, viewport };
  }

  override componentDidUpdate(_before: HoldLineProps, _state: object, line: Line | null): void {
    if (line === null) return;
    const moved = offFrom(line.viewport, line) ?? 0;
    if (Math.abs(moved) >= 1) this.props.scrollTo(line.viewport.scrollTop + moved);
  }

  override render() {
    return (
      <span
        aria-hidden="true"
        className="fy-transcript-window-anchor"
        ref={mark => {
          this.#mark = mark;
        }}
      />
    );
  }
}
