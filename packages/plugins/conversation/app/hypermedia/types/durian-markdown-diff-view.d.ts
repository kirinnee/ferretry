/**
 * THE TYPES OF `durian-markdown/diff/view` AS WE USE THEM; see `./durian-markdown-diff.d.ts` for why this stands in for the package's source. Shapes are
 * `src/diff/view.tsx` (DiffViewOptions) and `src/react/document.tsx` (DocumentProps) of the pinned commit, reduced to the options this app
 * passes: an option we do not name cannot be given by accident.
 */
import type { ComponentType, ReactElement } from 'react';
import type { DiffModel } from './durian-markdown-diff';
import type { LinkSlotProps } from './durian-markdown-react-strict';

export interface MediaRequest {
  url: string;
  kind: string;
  part: string;
  role?: string;
  maxBytes: number;
}
export type MediaResult = { refused: string } | { useDefault: true } | { objectUrl: string } | { bytes: Uint8Array };

export interface DiffViewOptions {
  mode?: 'split' | 'unified';
  view?: 'rendered' | 'raw';
  whitespace?: boolean;
  collapse?: boolean;
  context?: number;
  /** A part drawn as a still picture of this step, without controls ("1"). */
  partStatic?: string | false;
  modeToggle?: boolean;
  idPrefix?: string;
  className?: string;
  /** A component per part type: the EMPTY set draws every part as its plain words. Absent, the package draws EVERY part, live. */
  components?: Record<string, never>;
  loadMedia?: (request: MediaRequest) => Promise<MediaResult>;
  urlPolicy?: (url: string, kind: 'link' | 'image') => string | null;
  slots?: { Link?: ComponentType<LinkSlotProps> };
  history?: boolean;
}

export function renderDiff(model: DiffModel, opts?: DiffViewOptions): ReactElement;
