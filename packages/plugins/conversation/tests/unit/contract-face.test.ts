import { describe, expect, test } from 'bun:test';
import {
  FACE_CSS_FUNCTIONS,
  FACE_HTML_ELEMENTS,
  FACE_LIMITS,
  FACE_SVG_ELEMENTS,
  FACE_URL_ATTRIBUTES,
  FACE_URL_REFERENCE,
  FACE_FIRST_LINE,
  FY_RENDER_LIMITS,
  type FaceWorld,
  faceWorldProblem,
  publicName,
  readFaceFile,
} from '../../contract/index.ts';

/** The seam of a face (`contract/face/`): what level 1 may carry, what a face file is, and what the drawer's list holds. */

const world = (): FaceWorld => ({
  ferrets: [
    { id: 1, name: 'Wren', state: 'working', minutes: 3, harness: 'claude', asks: 0 },
    { id: 2, name: 'Ferret 2', state: 'needs-you', minutes: 0, harness: 'codex', helperOf: 1, asks: 2 },
  ],
  needsYou: 1,
  open: 1,
  width: 390,
  height: 844.5,
  phone: true,
  dark: false,
  still: false,
});

const never = (): boolean => false;
const FACE = `${FACE_FIRST_LINE}\n<title>Garden</title>\n<style>button { font: inherit }</style>\n<script type="fy/face">\nface(() => '')\n</script>\n`;

describe('a world', () => {
  test('of level 1 is accepted', () => {
    expect(faceWorldProblem(world())).toBeUndefined();
    expect(faceWorldProblem({ ...world(), ferrets: [], open: undefined })).toBeUndefined();
  });

  test('with a title key is refused, in the world and in a ferret', () => {
    expect(faceWorldProblem({ ...world(), title: 'Fix login' })).toContain('"title"');
    const [first, second] = world().ferrets;
    expect(faceWorldProblem({ ...world(), ferrets: [{ ...first, title: 'x' }, second] })).toContain('"title"');
  });

  test('with a missing key, a wrong value or a dangling lead is refused', () => {
    const { phone: _phone, ...withoutPhone } = world();
    expect(faceWorldProblem(withoutPhone)).toContain('"phone"');
    expect(faceWorldProblem({ ...world(), needsYou: -1 })).toContain('needsYou');
    expect(faceWorldProblem({ ...world(), open: 9 })).toContain('open');
    const [first] = world().ferrets;
    expect(faceWorldProblem({ ...world(), ferrets: [{ ...first, helperOf: 7 }] })).toContain('helperOf');
    expect(faceWorldProblem({ ...world(), ferrets: [{ ...first, state: 'thinking' }] })).toContain('state');
    expect(faceWorldProblem({ ...world(), ferrets: [{ ...first, name: 'a\nb' }] })).toContain('control');
    expect(faceWorldProblem({ ...world(), ferrets: [{ ...first, harness: 'Claude Code' }] })).toContain('harness');
    expect(faceWorldProblem(null)).toBeDefined();
    expect(faceWorldProblem([])).toBeDefined();
  });

  test('with the same id twice, or over 200 ferrets, is refused', () => {
    const [first] = world().ferrets;
    expect(faceWorldProblem({ ...world(), ferrets: [first, first] })).toContain('twice');
    const many = Array.from({ length: FACE_LIMITS.ferrets + 1 }, (_, index) => ({ ...first, id: index + 1 }));
    expect(faceWorldProblem({ ...world(), ferrets: many })).toContain('at most');
  });
});

describe('a public name', () => {
  test('typed by somebody is "Ferret <id>"', () => {
    expect(publicName(3, 'acme-lawsuit', never)).toBe('Ferret 3');
    expect(publicName(4, '  ', () => true)).toBe('Ferret 4');
  });

  test('from our own list is shown in display casing', () => {
    expect(publicName(1, 'wren', name => name === 'wren')).toBe('Wren');
    expect(publicName(1, 'mary-jane', () => true)).toBe('Mary-Jane');
  });

  test("of Ferretry's own sessions passes, whatever the list says", () => {
    expect(publicName(5, 'warden-00002a', never)).toBe('warden-00002A');
    expect(publicName(5, 'pack-00002A', never)).toBe('pack-00002A');
    expect(publicName(5, 'warden-00002', never)).toBe('Ferret 5');
  });
});

describe('a face file', () => {
  test('gives title, css and code', () => {
    const read = readFaceFile(FACE);
    expect(read.ok).toBe(true);
    if (read.ok) {
      expect(read.title).toBe('Garden');
      expect(read.css).toBe('button { font: inherit }');
      expect(read.code.trim()).toBe("face(() => '')");
      expect(read.codeLine).toBe(4);
      expect(read.cssLine).toBe(3);
    }
  });

  test('without its first line is refused, with the line to copy', () => {
    const read = readFaceFile(FACE.replace(`${FACE_FIRST_LINE}\n`, ''));
    expect(read.ok).toBe(false);
    if (!read.ok) {
      expect(read.line).toBe(1);
      expect(read.sentence).toContain(FACE_FIRST_LINE);
    }
  });

  test('with two scripts is refused at the second', () => {
    const read = readFaceFile(`${FACE}<script type="fy/face">face(() => '')</script>\n`);
    expect(read.ok).toBe(false);
    if (!read.ok) {
      expect(read.line).toBe(7);
      expect(read.sentence).toContain('second script');
    }
  });

  test('has a title of one line, in one direction, that is not a word of the app', () => {
    const titled = (title: string) => readFaceFile(FACE.replace('Garden', title));
    expect(titled(' My\n\u202egarden\u0007 ')).toMatchObject({ ok: true, title: 'My garden' });
    expect(titled('Normal\u202e  look').ok).toBe(false);
  });

  test('with another kind of script, markup outside the script, no title or no script is refused', () => {
    expect(readFaceFile(`${FACE_FIRST_LINE}\n<title>A</title>\n<script src="x.js"></script>`).ok).toBe(false);
    expect(readFaceFile(`${FACE}<div>hi</div>`).ok).toBe(false);
    expect(readFaceFile(FACE.replace('<title>Garden</title>\n', '')).ok).toBe(false);
    expect(readFaceFile(`${FACE_FIRST_LINE}\n<title>A</title>\n`).ok).toBe(false);
    expect(readFaceFile(FACE.replace('fy face 1', 'fy face 2')).ok).toBe(false);
  });

  test('of 201 KB is refused, of the html block cap is not', () => {
    const body = `${FACE_FIRST_LINE}\n<title>A</title>\n<script type="fy/face">\n`;
    const tail = '\n</script>\n';
    const fill = (bytes: number): string => `//${'x'.repeat(bytes - body.length - tail.length - 2)}`;
    expect(FACE_LIMITS.fileBytes).toBe(FY_RENDER_LIMITS.htmlBytes);
    expect(readFaceFile(`${body}${fill(FACE_LIMITS.fileBytes)}${tail}`).ok).toBe(true);
    const over = readFaceFile(`${body}${fill(201 * 1024)}${tail}`);
    expect(over.ok).toBe(false);
  });
});

describe("the drawer's list", () => {
  test('names no form, script, link, frame or SMIL element', () => {
    const allowed: readonly string[] = [...FACE_HTML_ELEMENTS, ...FACE_SVG_ELEMENTS];
    for (const element of [
      'a',
      'form',
      'input',
      'textarea',
      'select',
      'iframe',
      'script',
      'style',
      'link',
      'foreignObject',
      'use',
      'image',
      'animate',
      'set',
    ]) {
      expect(allowed).not.toContain(element);
    }
    expect(allowed).toContain('linearGradient');
    expect(allowed).toContain('fy-part');
  });

  test('takes url(#name) as an attribute value, in one form only', () => {
    for (const good of ['url(#sky)', 'url(#a)', 'url(#sky-2_b)']) expect(FACE_URL_REFERENCE.test(good)).toBe(true);
    for (const bad of [
      'url(https://example.test/a.png)',
      'url( #a)',
      'url("#a")',
      "url('#a')",
      'url(#a )',
      'url(#1a)',
      'url(#)',
      'url(//x#a)',
      'url(a#b)',
      'url(#a)x',
      'x url(#a)',
      'u\\72l(#a)',
      'URL(#a)',
      'url(#a)\n',
    ]) {
      expect(FACE_URL_REFERENCE.test(bad)).toBe(false);
    }
    expect([...FACE_URL_ATTRIBUTES]).toEqual(['fill', 'stroke', 'clip-path', 'mask']);
  });

  test('has no url() in its CSS functions: in CSS and style= every url( is dropped, url(#a) too', () => {
    for (const fn of FACE_CSS_FUNCTIONS) {
      expect(fn).not.toBe('url');
      expect(fn).not.toBe('image-set');
      expect(fn).not.toBe('src');
      expect(fn).not.toBe('attr');
    }
    expect(FACE_CSS_FUNCTIONS).toContain('var');
  });
});
