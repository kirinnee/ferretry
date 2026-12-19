/**
 * The screen's text tree, from `uiautomator dump`. The dump is one XML document with a status line after it; what an agent needs is
 * the nodes that SAY or DO something, as plain data. This reads attributes with a bounded pattern: no XML parser, no entity expansion
 * beyond the five the dump writes, and nothing from the screen is ever treated as markup or a command.
 */
import { done, refuse, type Done } from './input.ts';

export const TREE_MAX_BYTES = 1_048_576;
const TREE_MAX_NODES = 500;

export interface TreeNode {
  readonly text: string;
  readonly description: string;
  readonly id: string;
  readonly kind: string;
  readonly bounds: string;
  readonly clickable: boolean;
}

const ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (value: string): string =>
  value.replace(
    /&(?:#(\d{1,6})|#x([0-9a-fA-F]{1,6})|(amp|lt|gt|quot|apos));/g,
    (_all, dec?: string, hex?: string, name?: string) => {
      if (name !== undefined) return ENTITIES[name] ?? '';
      const code = dec !== undefined ? Number(dec) : Number.parseInt(hex ?? '', 16);
      return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : '';
    },
  );

export function readTree(dump: string): Done<readonly TreeNode[]> {
  const start = dump.indexOf('<hierarchy');
  const end = dump.lastIndexOf('</hierarchy>');
  if (start < 0 || end < start)
    return refuse("The screen's text tree could not be read: the screen may be moving, locked or off.");
  const nodes: TreeNode[] = [];
  for (const match of dump.slice(start, end).matchAll(/<node\b([^>]*)>/g)) {
    const attributes = new Map<string, string>();
    for (const pair of (match[1] ?? '').matchAll(/([\w-]+)="([^"]*)"/g))
      attributes.set(pair[1] ?? '', decode(pair[2] ?? ''));
    const text = attributes.get('text') ?? '';
    const description = attributes.get('content-desc') ?? '';
    const clickable = attributes.get('clickable') === 'true';
    if (text === '' && description === '' && !clickable) continue;
    nodes.push({
      text,
      description,
      id: attributes.get('resource-id') ?? '',
      kind: (attributes.get('class') ?? '').split('.').pop() ?? '',
      bounds: attributes.get('bounds') ?? '',
      clickable,
    });
    if (nodes.length >= TREE_MAX_NODES) break;
  }
  return done(nodes);
}
