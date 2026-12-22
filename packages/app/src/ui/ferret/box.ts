import type { CSSProperties } from 'react';

/** The picture's own box: the viewBox the whole ferret is drawn in. */
const BOX = { x: 212, y: 72, width: 600, height: 880 } as const;

/** The viewBox attribute of that box. */
export const BOX_VIEW = `${BOX.x} ${BOX.y} ${BOX.width} ${BOX.height}`;

/** A height in px as the drawing's size (the width follows the box); with none, css sizes it. */
export const sizeStyle = (size: number | undefined): CSSProperties | undefined =>
  size === undefined ? undefined : { height: size, width: (size * BOX.width) / BOX.height };
