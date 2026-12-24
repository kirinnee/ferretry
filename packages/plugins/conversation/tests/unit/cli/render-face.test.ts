/**
 * `fy render check <face>` and `fy render guide face` through the verbs themselves (piece 7): a face file is read by the face rules and
 * says it did not run the face; a message is read as before; the three face topics print the shipped text.
 */
import { describe, expect, test } from 'bun:test';
import { FACE_EXAMPLES_TEXT, FACE_GUIDE_TEXT, FACE_TYPES_TEXT } from '../../../cli/reading/guide-face-text.ts';
import { readingVerbs } from '../../../cli/reading/verbs.ts';

const harness = (files: Record<string, string>) => {
  const out: string[] = [];
  const err: string[] = [];
  const verbs = readingVerbs({
    client: { call: (async () => undefined) as never, subscribe: () => () => undefined },
    io: { out: (text: string) => void out.push(text), err: (text: string) => void err.push(text), isTty: false },
    readText: async (path: string) => {
      const text = files[path];
      if (text === undefined) throw new Error(`no such file: ${path}`);
      return text;
    },
  } as never);
  return {
    check: (args: string[]) => verbs['render check']({ args, options: {} } as never),
    guide: (args: string[]) => verbs['render guide']({ args, options: {} } as never),
    out,
    err,
  };
};

const GOOD = `<!-- fy face 1 -->
<title>Garden</title>
<script type="fy/face">
face(({ ferrets }) => \`<main>\${ferrets.map(f => \`<button data-open="\${f.id}" class="\${f.state === 'needs-you' ? 'needs-you' : ''}">\${f.name}</button>\`).join('')}</main>\`)
</script>
`;

describe('fy render check, for a face', () => {
  test('a good face: no problems, and it says it did not run the face', async () => {
    const { check, out } = harness({ 'garden.html': GOOD });
    expect(await check(['garden.html'])).toBe(0);
    expect(out.join('')).toContain('no problems found');
    expect(out.join('')).toContain('does not run the face');
  });

  test('a fault: line, what, what instead; exit 1', async () => {
    const { check, out } = harness({ 'garden.html': GOOD.replace('face(({', 'document.title = 1;\nface(({') });
    expect(await check(['garden.html'])).toBe(1);
    expect(out.join('')).toMatch(/^line 4: there is no `document` in a face\. Return the HTML from `face\(\.\.\.\)`/mu);
  });

  test('a warning alone exits 0', async () => {
    const { check, out } = harness({ 'g.html': GOOD.replace('face(({', 'const r = Math.random();\nface(({') });
    expect(await check(['g.html'])).toBe(0);
    expect(out.join('')).toContain('warning:');
  });

  test('a .html file without the first line is told the line to copy', async () => {
    const { check, out } = harness({ 'x.html': '<title>x</title>' });
    expect(await check(['x.html'])).toBe(1);
    expect(out.join('')).toContain('line 1: a face file starts with this line');
  });

  test('a message is read as a message, not as a face', async () => {
    const { check, out } = harness({ 'm.md': '# A message\n\nplain words\n' });
    expect(await check(['m.md'])).toBe(0);
    expect(out.join('')).not.toContain('face');
  });
});

describe('fy render guide, for a face', () => {
  test('face, face-types and face-examples print their shipped text', async () => {
    for (const [topic, text] of [
      ['face', FACE_GUIDE_TEXT],
      ['face-types', FACE_TYPES_TEXT],
      ['face-examples', FACE_EXAMPLES_TEXT],
    ] as const) {
      const { guide, out } = harness({});
      expect(await guide([topic])).toBe(0);
      expect(out.join('')).toBe(text.endsWith('\n') ? text : `${text}\n`);
    }
  });

  test('another topic still answers as before', async () => {
    const { guide, err } = harness({});
    expect(await guide(['nonsense'])).toBe(2);
    expect(err.join('')).toContain('no topic nonsense');
  });
});
