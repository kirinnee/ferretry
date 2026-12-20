import type { DisplaySpan, OverlayDecl, PostProcessingDecl, ContextMenuDecl } from '@ferretry/kernel/manifest';
import { z } from 'zod';

/**
 * THE P3 HOOKS AT THE FRAME BOUNDARY. A frame reports what it offers as data and answers a request with data; this module
 * parses both against closed schemas. Nothing here is believed past its bounds: a label is plain text, a link is an
 * http(s) address, a size is clamped, and a list is capped. The app draws every pixel; the plugin only supplies values.
 */

const LocalId = z
  .string()
  .regex(/^[a-z][a-z0-9]*(?:[-.][a-z0-9]+)*$/u)
  .max(64);
const Order = z.number().finite().min(-1_000_000).max(1_000_000).optional();

const MAX_DECLS_PER_HOOK = 16;
const MAX_LABEL = 60;
const MAX_SPANS = 200;
const MAX_SPAN_TEXT = 4_000;
const MAX_RESULT_TEXT = 20_000;
const OVERLAY_LIMITS = { minWidth: 48, maxWidth: 480, minHeight: 32, maxHeight: 360 } as const;

const MENU_TARGETS = ['task', 'ferret', 'ask', 'page', 'terminal', 'project', 'daemon'] as const;
const POST_TARGETS = ['ferret-message', 'terminal-output', 'agenda-text'] as const;
const CORNERS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'] as const;

/**
 * A list of at most `max` entries, whose LENGTH is checked before any entry is walked: zod applies an array maximum only
 * after it has parsed every element, so a hostile list of millions would cost that work before it was refused.
 */
const capped = <T extends z.ZodType>(item: T, max: number) =>
  z
    .custom<readonly unknown[]>(value => Array.isArray(value) && value.length <= max, 'Too many entries.')
    .pipe(z.array(item));

/** No control character and no angle bracket: nothing that would need escaping to be safe. */
function isPlainText(text: string): boolean {
  for (const char of text) {
    const code = char.codePointAt(0) as number;
    if (code < 0x20 || code === 0x7f || char === '<' || char === '>') return false;
  }
  return true;
}

/** A label a person reads: one line of plain text, no markup characters that would need escaping to be safe. */
const Label = z.string().trim().min(1).max(MAX_LABEL).refine(isPlainText, 'A label is plain text.');

const ContextMenuDeclSchema: z.ZodType<ContextMenuDecl> = z.strictObject({
  id: LocalId,
  on: z.enum(MENU_TARGETS),
  label: Label,
  order: Order,
}) as z.ZodType<ContextMenuDecl>;

const PostProcessingDeclSchema: z.ZodType<PostProcessingDecl> = z.strictObject({
  id: LocalId,
  on: z.enum(POST_TARGETS),
  order: Order,
}) as z.ZodType<PostProcessingDecl>;

const OverlayDeclSchema: z.ZodType<OverlayDecl> = z.strictObject({
  id: LocalId,
  corner: z.enum(CORNERS),
  width: z.number().finite(),
  height: z.number().finite(),
  order: Order,
}) as z.ZodType<OverlayDecl>;

const MAX_LAYOUT_DEPTH = 4;
const MAX_SPLIT_CHILDREN = 6;
export const MAX_LAYOUT_LEAVES = 8;

const LayoutViewSchema = z.strictObject({
  kind: z.literal('view'),
  plugin: LocalId,
  view: LocalId,
  surface: z.enum(['screen', 'panel']),
});
type LayoutNodeWire =
  | z.infer<typeof LayoutViewSchema>
  | { kind: 'split'; axis: 'row' | 'column'; children: { weight?: number | undefined; node: LayoutNodeWire }[] };

/** A layout tree with a fixed depth, built level by level so a hostile tree cannot make the parser recurse without end. */
const layoutNode = (depth: number): z.ZodType<LayoutNodeWire> =>
  depth <= 0
    ? LayoutViewSchema
    : z.union([
        LayoutViewSchema,
        z.strictObject({
          kind: z.literal('split'),
          axis: z.enum(['row', 'column']),
          children: capped(
            z.strictObject({
              weight: z.number().finite().positive().max(1_000).optional(),
              node: layoutNode(depth - 1),
            }),
            MAX_SPLIT_CHILDREN,
          ).refine(children => children.length > 0, 'A split holds at least one view.'),
        }),
      ]);

/** What a half's manifest offers as one layout: data, parsed here; the home machine check happens where it is drawn. */
const LayoutDataDeclSchema = z.strictObject({
  id: LocalId,
  tree: layoutNode(MAX_LAYOUT_DEPTH),
  theme: z.record(z.string().max(64), z.string().max(64)).optional(),
});

/** What a half's manifest offers as hooks, as a described frame reports it. A bad entry fails the whole report. */
export const HookDeclsSchema = z.strictObject({
  contextMenus: capped(ContextMenuDeclSchema, MAX_DECLS_PER_HOOK).optional(),
  postProcessing: capped(PostProcessingDeclSchema, MAX_DECLS_PER_HOOK).optional(),
  overlays: capped(OverlayDeclSchema, MAX_DECLS_PER_HOOK).optional(),
  layout: LayoutDataDeclSchema.optional(),
});
export type HookDecls = z.infer<typeof HookDeclsSchema>;

/**
 * A link destination the app will open: an absolute https address with a host and no user name or password in it (the
 * `https://real-bank.com@evil.example` trick), never http, a script, data or a relative address.
 */
export function safeHref(value: string): string | undefined {
  if (value.length > 2_000) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.hostname === '' || url.username !== '' || url.password !== '')
      return undefined;
    return url.href;
  } catch {
    return undefined;
  }
}

const SpanSchema: z.ZodType<DisplaySpan> = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('text'), text: z.string().max(MAX_SPAN_TEXT) }),
  z.strictObject({
    kind: z.literal('link'),
    text: z.string().min(1).max(MAX_SPAN_TEXT),
    href: z.string().refine(href => safeHref(href) !== undefined),
  }),
]);

/** The spans a post-processor returned, or `undefined` for anything that is not a bounded list of safe spans. */
export function parseSpans(value: unknown): readonly DisplaySpan[] | undefined {
  const parsed = capped(SpanSchema, MAX_SPANS).safeParse(value);
  if (!parsed.success) return undefined;
  const spans = parsed.data as readonly DisplaySpan[];
  let total = 0;
  for (const span of spans) total += span.text.length;
  if (total > MAX_RESULT_TEXT) return undefined;
  return spans.map(span => (span.kind === 'link' ? { ...span, href: safeHref(span.href) as string } : span));
}

/** A size inside the app's bounds, whatever a plugin asked for. */
export function clampOverlay(decl: OverlayDecl): { readonly width: number; readonly height: number } {
  const within = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, Math.round(value)));
  return {
    width: within(decl.width, OVERLAY_LIMITS.minWidth, OVERLAY_LIMITS.maxWidth),
    height: within(decl.height, OVERLAY_LIMITS.minHeight, OVERLAY_LIMITS.maxHeight),
  };
}

export type {
  ContextMenuDecl,
  DisplaySpan,
  OverlayDecl,
  PostProcessingDecl,
} from '@ferretry/kernel/manifest';
