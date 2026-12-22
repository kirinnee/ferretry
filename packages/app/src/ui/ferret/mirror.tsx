import type { ReactNode } from 'react';
import { MIRROR } from './head-shapes.ts';

/** The right-hand twin of a part drawn on the left. */
export function Mirror({ children }: { readonly children: ReactNode }) {
  return <g transform={MIRROR}>{children}</g>;
}
