/** The first piece of the chat that is drawn in the window, and how far under the window's top edge it begins. */
export interface PieceInView {
  readonly piece: HTMLElement;
  readonly at: number;
}

export function pieceInView(viewport: HTMLElement): PieceInView | null {
  const { top: edge, bottom: foot } = viewport.getBoundingClientRect();
  for (const piece of viewport.querySelectorAll<HTMLElement>('[data-transcript-piece]')) {
    const box = piece.getBoundingClientRect();
    // Somebody who jumped to where nothing is drawn yet reads no line, and one far below the window is none to hold.
    if (box.height > 0 && box.bottom > edge) return box.top < foot ? { piece, at: box.top - edge } : null;
  }
  return null;
}

/** How far a piece stands from the place it is to have; `undefined` where it is not drawn. */
export function offFrom(viewport: HTMLElement, { piece, at }: PieceInView): number | undefined {
  const box = piece.getBoundingClientRect();
  return !piece.isConnected || box.height === 0 ? undefined : box.top - viewport.getBoundingClientRect().top - at;
}
