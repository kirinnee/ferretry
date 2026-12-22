import { describe, expect, test } from 'bun:test';
import { readTree } from '../../agent/drivers/android/tree.ts';

const dump = (nodes: string): string =>
  `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0">${nodes}</hierarchy>UI hierchary dumped to: /dev/tty`;
const nodesOf = (text: string) => {
  const read = readTree(text);
  if (!read.ok) throw new Error(read.sentence);
  return read.value;
};

describe('the Android text tree reader', () => {
  test('a value Android wrote in single quotes (it held a double quote) is read, not lost', () => {
    const [node] = nodesOf(
      dump(
        `<node index="0" text='Say "hello" to me' resource-id="" class="android.widget.TextView" content-desc='' clickable="false" bounds="[0,0][10,10]" />`,
      ),
    );
    expect(node?.text).toBe('Say "hello" to me');
  });

  test('both quote kinds, entities, a plain node and a node with nothing to say', () => {
    const rows = nodesOf(
      dump(
        `<node text="Tom &amp; Jerry" class="a.b.Button" clickable="true" bounds="[1,2][3,4]"/>` +
          `<node text='' content-desc="Logo" class="a.ImageView" clickable="false" bounds="[0,0][1,1]"/>` +
          `<node text="" class="a.View" clickable="false" bounds="[0,0][1,1]"/>`,
      ),
    );
    expect(rows.map(row => [row.text, row.description, row.kind, row.clickable, row.bounds])).toEqual([
      ['Tom & Jerry', '', 'Button', true, '[1,2][3,4]'],
      ['', 'Logo', 'ImageView', false, '[0,0][1,1]'],
    ]);
  });

  test('a hostile dump is read in one pass: 1 MB of unclosed nodes, one 1 MB label, and a million quotes', () => {
    const cases = [
      dump('<node text="x" '.repeat(65_000)),
      dump(`<node text="${'a'.repeat(1_000_000)}" clickable="true" bounds="[0,0][1,1]"/>`),
      dump(`<node text='${'"'.repeat(1_000_000)}' clickable="true"/>`),
      dump(`<node ${"a='".repeat(300_000)}`),
      dump(`${'<node'.repeat(200_000)}`),
    ];
    for (const hostile of cases) {
      const started = performance.now();
      const read = readTree(hostile);
      expect(read.ok || read.sentence.length > 0).toBe(true);
      expect(performance.now() - started).toBeLessThan(500);
    }
  });

  test('at most 500 nodes, and a dump with no hierarchy is one sentence', () => {
    const many = dump('<node text="n" clickable="true" bounds="[0,0][1,1]"/>'.repeat(900));
    expect(nodesOf(many).length).toBe(500);
    expect(readTree('nothing').ok).toBe(false);
  });
});
