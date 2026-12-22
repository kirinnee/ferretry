/**
 * The screen's text tree, from `uiautomator dump`. The dump is one XML document with a status line after it; what an agent needs is
 * the nodes that SAY or DO something, as plain data. The dump is the PHONE's: any app can put anything in a label, so this reads it
 * with ONE forward scan (no pattern that backtracks, every step moves on from where the last one ended), takes attributes in either
 * quote kind (Android writes a value that holds a double quote in single quotes), decodes only the five entities the dump writes,
 * and never treats anything from the screen as markup or a command.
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
  value.includes('&')
    ? value.replace(
        /&(?:#(\d{1,6})|#x([0-9a-fA-F]{1,6})|(amp|lt|gt|quot|apos));/g,
        (_all, dec?: string, hex?: string, name?: string) => {
          if (name !== undefined) return ENTITIES[name] ?? '';
          const code = dec !== undefined ? Number(dec) : Number.parseInt(hex ?? '', 16);
          return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : '';
        },
      )
    : value;

const WANTED = new Set(['text', 'content-desc', 'resource-id', 'class', 'bounds', 'clickable']);
const isSpace = (code: number): boolean => code === 32 || code === 9 || code === 10 || code === 13;
const isNameChar = (code: number): boolean =>
  (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code === 45;

/** One `<node …>` tag's attributes, starting just after `<node`; returns where the tag ended (the scan resumes there). */
function readTag(dump: string, from: number, end: number, attributes: Map<string, string>): number {
  let i = from;
  while (i < end) {
    while (i < end && isSpace(dump.charCodeAt(i))) i += 1;
    const code = dump.charCodeAt(i);
    if (i >= end || code === 62 /* > */) return i + 1;
    if (code === 47 /* / */) {
      i += 1;
      continue;
    }
    const nameStart = i;
    while (i < end && isNameChar(dump.charCodeAt(i))) i += 1;
    if (i === nameStart) return i + 1; // not an attribute: give up on this tag, moving on by one
    const name = dump.slice(nameStart, i);
    while (i < end && isSpace(dump.charCodeAt(i))) i += 1;
    if (dump.charCodeAt(i) !== 61 /* = */) continue;
    i += 1;
    while (i < end && isSpace(dump.charCodeAt(i))) i += 1;
    const quote = dump.charCodeAt(i);
    if (quote !== 34 && quote !== 39) return i + 1;
    const close = dump.indexOf(quote === 34 ? '"' : "'", i + 1);
    if (close < 0 || close > end) return end;
    if (WANTED.has(name)) attributes.set(name, decode(dump.slice(i + 1, close)));
    i = close + 1;
  }
  return end;
}

export function readTree(dump: string): Done<readonly TreeNode[]> {
  const start = dump.indexOf('<hierarchy');
  const end = dump.lastIndexOf('</hierarchy>');
  if (start < 0 || end < start)
    return refuse("The screen's text tree could not be read: the screen may be moving, locked or off.");
  const nodes: TreeNode[] = [];
  let at = start;
  while (nodes.length < TREE_MAX_NODES) {
    const open = dump.indexOf('<node', at);
    if (open < 0 || open >= end) break;
    const after = open + 5;
    const next = dump.charCodeAt(after);
    if (!isSpace(next) && next !== 47 && next !== 62) {
      at = after; // `<nodes…`: not a node
      continue;
    }
    const attributes = new Map<string, string>();
    at = readTag(dump, after, end, attributes);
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
  }
  return done(nodes);
}
