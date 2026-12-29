/** `durian-diff/react/strict` as we use it (the link slot); see `./durian-diff.d.ts`. Shape is `src/react/context.tsx` of the pinned commit. */
import type { ReactNode } from 'react';

export interface LinkSlotProps {
  /** The URL after the URL policy. */
  href: string;
  title?: string;
  /** The URL has a scheme or starts with // (the default renderer opens these in a new tab). */
  external: boolean;
  children: ReactNode;
}
