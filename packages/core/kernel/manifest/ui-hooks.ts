import { z } from 'zod';

/**
 * P3 declarations and display values are DATA. No callbacks, HTML, CSS or source code crosses this contract.
 * Per-ferret hooks belong to that ferret's daemon. Only the chosen home daemon supplies app-wide overlays/layout.
 * The app owns dispatch, validation at the frame boundary, ordering and restoring the original when a hook is off.
 */
export type ContextMenuTarget = 'task' | 'ferret' | 'ask' | 'page' | 'terminal' | 'project' | 'daemon';

/** A click dispatches this plugin-local id back to the contributing half. */
export interface ContextMenuDecl {
  readonly id: string;
  readonly on: ContextMenuTarget;
  readonly label: string;
  readonly order?: number;
}

export type PostProcessingTarget = 'ferret-message' | 'terminal-output' | 'agenda-text';

/** Display-only, applied in order. The stored record and every ferret's read of it stay unchanged. */
export interface PostProcessingDecl {
  readonly id: string;
  readonly on: PostProcessingTarget;
  readonly order?: number;
}

/** Safe display data: the app validates link destinations and renders text, never markup. */
export type DisplaySpan =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'link'; readonly text: string; readonly href: string };

/** A bounded frame placed by the app. Outside its box pointer events pass through. */
export interface OverlayDecl {
  readonly id: string;
  readonly corner: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
  readonly width: number;
  readonly height: number;
  readonly order?: number;
}

/**
 * The app draws existing views. `view` is a plugin-local declared view id resolved by the app, never a module or path.
 * A layout cannot reach into or restyle another plugin's contents.
 */
export type LayoutNode =
  | {
      readonly kind: 'view';
      readonly plugin: string;
      readonly view: string;
      readonly surface: 'screen' | 'panel';
    }
  | {
      readonly kind: 'split';
      readonly axis: 'row' | 'column';
      readonly children: readonly { readonly weight?: number; readonly node: LayoutNode }[];
    };

/** Shared frame-boundary parser; views resolve in the selected screen or panel map. */
export const LayoutNodeSchema: z.ZodType<LayoutNode> = z.lazy(() =>
  z.discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('view'),
      plugin: z.string().min(1),
      view: z.string().min(1),
      surface: z.enum(['screen', 'panel']),
    }),
    z.strictObject({
      kind: z.literal('split'),
      axis: z.enum(['row', 'column']),
      children: z.array(z.strictObject({ weight: z.number().positive().optional(), node: LayoutNodeSchema })),
    }),
  ]),
);

/** One home-daemon layout; switch it off to restore the ordinary arrangement immediately. */
export interface LayoutDataDecl {
  readonly id: string;
  readonly tree: LayoutNode;
  /** Keys and values must be admitted app theme tokens; unsupported entries are rejected, never treated as CSS. */
  readonly theme?: Readonly<Record<string, string>>;
}
