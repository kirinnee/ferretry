import { Component } from 'react';

interface HoldLineProps {
  /** Which pieces the chat has and which of them are held back. Another word means that rows came in or a page was shown: the chat holds the
   * line then itself (`transcript.tsx`, PREPEND), by the distance from the end, for the first row's own spacing changes too. */
  readonly rows: string;
  /** Which pieces are drawn, in one word: another word means that room was taken or given back in this commit. */
  readonly drawn: string;
  /** Is the reader further up? One at the end is kept there by the chat itself. */
  readonly readsFurtherUp: () => boolean;
  readonly scrollTo: (top: number) => void;
}
interface Line {
  readonly viewport: HTMLElement;
  readonly piece: HTMLElement;
  readonly top: number;
}

/**
 * THE LINE A PERSON READS STAYS WHERE IT IS when pieces above it are drawn in place of their estimated room. Chrome does that by itself, Safari
 * does not. A class, for only a class is asked right before the page changes (`getSnapshotBeforeUpdate`): the line is measured then, not
 * earlier, when a turn of the wheel may still come between.
 */
export class HoldLine extends Component<HoldLineProps, object, Line | null> {
  #mark: HTMLSpanElement | null = null;

  override getSnapshotBeforeUpdate(before: HoldLineProps): Line | null {
    const roomOnly = before.drawn !== this.props.drawn && before.rows === this.props.rows;
    if (!roomOnly || !this.props.readsFurtherUp()) return null;
    const viewport = this.#mark?.closest<HTMLElement>('.fy-transcript');
    if (viewport === undefined || viewport === null) return null;
    const edge = viewport.getBoundingClientRect().top;
    for (const piece of viewport.querySelectorAll<HTMLElement>('[data-transcript-piece]')) {
      const box = piece.getBoundingClientRect();
      if (box.height > 0 && box.bottom > edge) return { viewport, piece, top: box.top };
    }
    return null;
  }

  override componentDidUpdate(_before: HoldLineProps, _state: object, line: Line | null): void {
    if (line === null || !line.piece.isConnected) return;
    const moved = line.piece.getBoundingClientRect().top - line.top;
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
