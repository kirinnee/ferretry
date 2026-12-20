import { COLOUR_TOKENS } from '../theme/tokens.ts';
import { MAX_LAYOUT_LEAVES } from './decls.ts';
import type { HookDecls } from './decls.ts';

/** One leaf of a layout the app will draw: an existing view of an existing plugin, on the machine on screen. */
export interface PlannedView {
  readonly kind: 'view';
  readonly plugin: string;
  readonly section: 'screens' | 'panels';
  readonly view: string;
}
export type PlannedNode =
  | PlannedView
  | {
      readonly kind: 'split';
      readonly axis: 'row' | 'column';
      readonly children: readonly { readonly weight: number; readonly node: PlannedNode }[];
    };
export interface LayoutPlan {
  readonly id: string;
  readonly tree: PlannedNode;
  /** Admitted colour tokens only, as custom properties (\`--accent\`), drawn on the layout's own area. */
  readonly colours: Readonly<Record<string, string>>;
}

type Decl = NonNullable<HookDecls['layout']>;
type Node = Decl['tree'];

const COLOURS = new Set<string>(COLOUR_TOKENS);
const HEX = /^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/u;

/**
 * A plugin's layout as something the app can draw, or the one sentence for why not. The layout names views; the app checks
 * every one against what is really installed (\`known\`) and draws only those, so a layout can arrange but never reach into
 * or restyle another plugin's contents. Colours are admitted theme tokens set to hex values, nothing else: any other entry
 * refuses the whole layout, because a half-applied theme is worse than the normal one.
 */
export function planLayout(
  decl: Decl,
  known: (plugin: string, section: 'screens' | 'panels', view: string) => boolean,
): { readonly ok: true; readonly plan: LayoutPlan } | { readonly ok: false; readonly why: string } {
  let leaves = 0;
  let missing: string | undefined;
  const walk = (node: Node): PlannedNode => {
    if (node.kind === 'view') {
      leaves += 1;
      const section = node.surface === 'screen' ? 'screens' : 'panels';
      if (!known(node.plugin, section, node.view)) missing ??= `${node.plugin} has no ${node.surface} "${node.view}"`;
      return { kind: 'view', plugin: node.plugin, section, view: node.view };
    }
    return {
      kind: 'split',
      axis: node.axis,
      children: node.children.map(child => ({ weight: child.weight ?? 1, node: walk(child.node) })),
    };
  };
  const tree = walk(decl.tree);
  if (leaves > MAX_LAYOUT_LEAVES) return { ok: false, why: `This layout draws more than ${MAX_LAYOUT_LEAVES} views.` };
  if (missing !== undefined) return { ok: false, why: `This layout names a view this app lacks: ${missing}.` };
  const colours: Record<string, string> = {};
  for (const [token, value] of Object.entries(decl.theme ?? {})) {
    if (!COLOURS.has(token) || !HEX.test(value))
      return { ok: false, why: `This layout's theme names "${token}", which the app does not admit.` };
    colours[`--${token}`] = value;
  }
  return { ok: true, plan: { id: decl.id, tree, colours } };
}
