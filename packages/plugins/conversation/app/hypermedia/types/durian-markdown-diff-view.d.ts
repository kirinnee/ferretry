/**
 * THE TYPES OF `durian-markdown/diff/view` AS WE USE THEM; see `./durian-markdown-diff.d.ts` for why this stands in for the package's source. Shapes are
 * `src/diff/view.tsx` (DiffViewOptions) and `src/react/document.tsx` (DocumentProps) of the pinned commit, reduced to the options this app
 * passes: an option we do not name cannot be given by accident.
 */
import type { ComponentType, ReactElement } from 'react';
import type { DiffModel } from './durian-markdown-diff';
import type { CodeSlotProps, LinkSlotProps } from './durian-markdown-react-strict';

export interface MediaRequest {
  url: string;
  kind: string;
  part: string;
  role?: string;
  maxBytes: number;
}
export type MediaResult = { refused: string } | { useDefault: true } | { objectUrl: string } | { bytes: Uint8Array };

export interface DiffViewOptions {
  /** Absent: the package's own choice, by the width it has. */
  mode?: 'split' | 'unified';
  /** Light or dark, for what a part draws by itself. */
  theme?: 'light' | 'dark';
  idPrefix?: string;
  loadMedia?: (request: MediaRequest) => Promise<MediaResult>;
  urlPolicy?: (url: string, kind: 'link' | 'image') => string | null;
  slots?: { Link?: ComponentType<LinkSlotProps>; Code?: ComponentType<CodeSlotProps> };
  /** False: a part opened large adds no step to the browser's Back. */
  history?: boolean;
}

export function renderDiff(model: DiffModel, opts?: DiffViewOptions): ReactElement;
