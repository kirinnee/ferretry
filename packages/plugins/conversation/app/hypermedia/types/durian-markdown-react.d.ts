/**
 * `durian-markdown/react` as we use it (see `./durian-markdown.d.ts`): the drawings of the parts that come late. In our builds `ALL_PARTS` holds
 * those and no other (`LATE_PARTS` in `../../vite-durian.ts`).
 */
import type { ComponentType } from 'react';
import type { DrawnPart } from './durian-markdown';

export declare const ALL_PARTS: {
  readonly [K in DrawnPart['type']]: ComponentType<{ readonly block: Extract<DrawnPart, { type: K }> }>;
};
