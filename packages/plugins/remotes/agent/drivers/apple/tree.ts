/**
 * The screen's text tree, from `idb ui describe-all --json`: an array of accessibility elements. The output comes from an app on
 * the simulator, so it is parsed as data with a schema, capped in size and node count, and never treated as markup or a command.
 */
import { z } from 'zod';
import { done, refuse, type Done } from './input.ts';

export const TREE_MAX_BYTES = 1_048_576;
const TREE_MAX_NODES = 500;
const FIELD_MAX = 300;

export interface TreeNode {
  readonly text: string;
  readonly description: string;
  readonly id: string;
  readonly kind: string;
  /** `x,y,width,height` in points, the same space a tap uses. */
  readonly bounds: string;
  readonly clickable: boolean;
}

const Element = z.looseObject({
  AXLabel: z.string().nullish(),
  AXValue: z.string().nullish(),
  AXUniqueId: z.string().nullish(),
  type: z.string().nullish(),
  role: z.string().nullish(),
  enabled: z.boolean().nullish(),
  frame: z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }).nullish(),
});

const ACTIONABLE = new Set(['Button', 'Link', 'Cell', 'Switch', 'TextField', 'SecureTextField', 'Tab', 'Slider']);
const clean = (value: string | null | undefined): string =>
  (value ?? '').replace(/[\p{Cc}\p{Cf}]/gu, ' ').slice(0, FIELD_MAX);
const round = (value: number): string => String(Math.round(value));

export function readTree(dump: string): Done<readonly TreeNode[]> {
  let json: unknown;
  try {
    json = JSON.parse(dump);
  } catch {
    return refuse("The screen's text tree could not be read: the simulator may be starting or its screen is off.");
  }
  const parsed = z.array(Element).safeParse(json);
  if (!parsed.success) return refuse("The screen's text tree was not in a shape this understands.");
  const nodes: TreeNode[] = [];
  for (const element of parsed.data) {
    const kind = clean(element.type ?? element.role).replace(/^AX/, '');
    const text = clean(element.AXValue);
    const description = clean(element.AXLabel);
    const clickable = ACTIONABLE.has(kind) && element.enabled !== false;
    if (text === '' && description === '' && !clickable) continue;
    const f = element.frame;
    nodes.push({
      text,
      description,
      id: clean(element.AXUniqueId),
      kind,
      bounds: f == null ? '' : `${round(f.x)},${round(f.y)},${round(f.width)},${round(f.height)}`,
      clickable,
    });
    if (nodes.length >= TREE_MAX_NODES) break;
  }
  return done(nodes);
}
