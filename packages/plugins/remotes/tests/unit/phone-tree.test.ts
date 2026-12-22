import { describe, expect, test } from 'bun:test';
import { clean, treeRows } from '../../agent/phones/clean.ts';
import { cornersOf } from '../../agent/phones/android.ts';
import { MAX_MESSAGE_BYTES, MAX_TREE_NODES, WorkerMessageSchema, encodeMessage } from '../../contract/index.ts';

const row = (label: string, extra: Partial<Parameters<typeof treeRows>[0][number]> = {}) => ({
  role: 'Button',
  label,
  x: 0,
  y: 0,
  width: 10,
  height: 10,
  tappable: true,
  ...extra,
});

describe('phone-made text can never end the link', () => {
  test('control, format and line-separator characters become a space, and the cut never splits a character', () => {
    expect(clean('a\u0000b\u202ec\u2028d\n\te', 50)).toBe('a b c d e');
    const emoji = '😀'.repeat(40);
    const cut = clean(emoji, 63);
    expect(cut.length).toBeLessThanOrEqual(63);
    expect(cut).toBe('😀'.repeat(31));
    expect(clean('   ', 5)).toBe('');
  });

  test('hostile labels become rows the channel’s own reader accepts', () => {
    const hostile = [
      '\u0000\u0001\u0002 null bytes',
      '\u202eevil right-to-left',
      'x'.repeat(5_000),
      '😀'.repeat(500),
      'line\nbreak\r\nand\u2029separator',
      '\ud800 lone surrogate',
    ];
    const nodes = treeRows(hostile.map(label => row(label, { role: label })));
    const frame = encodeMessage({ t: 'tree', req: 1, nodes: [...nodes] });
    expect(frame).toBeDefined();
    const parsed = WorkerMessageSchema.safeParse({ t: 'tree', req: 1, nodes });
    expect(parsed.success).toBe(true);
  });

  test('at most 500 rows, and the whole message inside 64 KiB (a tree is read from the top)', () => {
    const many = Array.from({ length: 2_000 }, (_, at) => row(`row ${String(at)} ${'é'.repeat(190)}`));
    const nodes = treeRows(many);
    expect(nodes.length).toBeLessThanOrEqual(MAX_TREE_NODES);
    const frame = encodeMessage({ t: 'tree', req: 0x7fff_ffff, nodes: [...nodes] });
    expect(frame && frame.length - 5).toBeLessThanOrEqual(MAX_MESSAGE_BYTES);
    expect(nodes.length).toBeGreaterThan(50);
    expect(nodes[0]?.label.startsWith('row 0')).toBe(true);
  });

  test('bounds are one meaning: x, y, width, height, whole numbers, never negative sizes', () => {
    const [node] = treeRows([row('ok', { x: 10.4, y: -3, width: -5, height: 99.6 })]);
    expect(node?.bounds).toEqual([10, -3, 0, 100]);
    expect(node?.ref).toBe('e1');
    expect(node?.actions).toEqual(['tap']);
    expect(treeRows([row('plain', { tappable: false })])[0]?.actions).toBeUndefined();
  });

  test('Android’s two corners become a corner and a size', () => {
    expect(cornersOf('[100,200][400,260]')).toEqual({ x: 100, y: 200, width: 300, height: 60 });
    expect(cornersOf('[400,260][100,200]')).toEqual({ x: 400, y: 260, width: 0, height: 0 });
    expect(cornersOf('100,200,300,60')).toBeUndefined();
    expect(cornersOf('')).toBeUndefined();
  });
});
