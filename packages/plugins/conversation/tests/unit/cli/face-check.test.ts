import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import {
  FACE_CHECK_RULES,
  type FaceCheckRule,
  checkFace,
  looksLikeFace,
  scanScript,
} from '../../../cli/reading/face-check.ts';

/** `fy render check` for a face: every rule has a case that names it, and the starters it ships pass with nothing to say. */

const HEAD = '<!-- fy face 1 -->\n<title>Garden</title>\n';
/** A file around `code`, with a press and a needs-you so only the fault under test is found. */
const face = (code: string, css = ''): string =>
  `${HEAD}${css === '' ? '' : `<style>${css}</style>\n`}<script type="fy/face">\n${code}\n</script>\n`;
const GOOD =
  "face(({ ferrets }) => ferrets.map(f => `<button data-open=\"${f.id}\" class=\"${f.state === 'needs-you' ? 'needs-you' : ''}\">${f.name}</button>`).join(''))";

const rules = (text: string): FaceCheckRule[] => checkFace(text).map(finding => finding.rule);
const messages = (text: string): string =>
  checkFace(text)
    .map(finding => `line ${finding.line}: ${finding.message}`)
    .join('\n');

/** One file that breaks each rule, by name. A rule with no case here fails the last test of this block. */
const CASES: Readonly<Record<FaceCheckRule, string>> = {
  file: 'no first line\n<title>x</title>',
  'no-face-call': face('const x = 1;'),
  'banned-word': face(`${GOOD}\ndocument.title = 'x'`),
  element: face('face(() => \'<main><input type="text"></main>\')'),
  attribute: face('face(() => \'<main><button onclick="go()" data-open="1">needs-you</button></main>\')'),
  'press-place': face('face(() => \'<main><div data-open="1">needs-you</div></main>\')'),
  url: face(
    'face(() => \'<svg><circle fill="url(https://example.test/a)"/><button data-open="1">needs-you</button></svg>\')',
  ),
  'css-at-rule': face(GOOD, '@import "x.css";'),
  'css-function': face(GOOD, 'main { transform: translate3d(0, 0, 0) }'),
  'css-url': face(GOOD, 'main { background: url(#sky) }'),
  'no-needs-you': face('face(() => \'<main><button data-open="1">x</button></main>\')'),
  'no-press': face("face(() => '<main>needs-you</main>')"),
  wide: face(GOOD, 'main { width: 500px }'),
  cost: face(GOOD, '.a { filter: blur(8px) }'),
};

describe('every rule of the face check has a case that names it', () => {
  for (const rule of FACE_CHECK_RULES) {
    test(rule, () => expect(rules(CASES[rule])).toContain(rule));
  }
  test('and the cases name no rule that is not in the list', () => {
    expect(Object.keys(CASES).sort()).toEqual([...FACE_CHECK_RULES].sort());
  });
});

describe('a good face', () => {
  test('has nothing to say', () => {
    expect(checkFace(face(GOOD))).toEqual([]);
  });
});

describe('the sentences say the line, what, and what instead', () => {
  test('document: line, what, what instead', () => {
    const found = checkFace(face("const a = 1;\nconst b = document.body;\nface(() => '')"));
    const hit = found.find(finding => finding.rule === 'banned-word');
    expect(hit?.line).toBe(5);
    expect(hit?.message).toContain('there is no `document` in a face');
    expect(hit?.message).toContain('data-tap');
  });

  test('first line, title and two scripts name the line to copy', () => {
    expect(messages('<title>x</title>')).toContain('<!-- fy face 1 -->');
    expect(messages(`${HEAD.split('\n')[0]}\n<script type="fy/face">face(() => '')</script>`)).toContain(
      '<title>Garden</title>',
    );
    expect(messages(`${face(GOOD)}<script type="fy/face">x</script>`)).toContain('second script');
  });

  test('a gradient in CSS is told to be an attribute; in an attribute it is fine', () => {
    expect(messages(face(GOOD, 'main { fill: url(#sky) }'))).toContain('fill="url(#sky)"');
    expect(
      rules(face('face(() => \'<svg><rect fill="url(#sky)"/><button data-open="1">needs-you</button></svg>\')')),
    ).toEqual([]);
    expect(
      rules(face('face(() => \'<svg><rect style="fill:url(#sky)"/><button data-open="1">needs-you</button></svg>\')')),
    ).toContain('css-url');
  });

  test('only the exact url(#name) form passes in an attribute', () => {
    const attribute = (value: string): FaceCheckRule[] =>
      rules(face(`face(() => '<svg><rect fill="${value}"/><button data-open="1">needs-you</button></svg>')`));
    expect(attribute('url(#a)')).toEqual([]);
    for (const bad of ['url( #a)', 'url(https://example.test/a.png)', 'url(a#b)', 'url(//x#a)']) {
      expect(attribute(bad)).toContain('url');
    }
  });

  test('a word inside a string or a comment is not the page', () => {
    expect(rules(face(`${GOOD}\n// the document of the day\nconst note = 'no document here';`))).toEqual([]);
  });

  test('an interpolation inside a template string is code again', () => {
    expect(
      rules(face('face(() => `<main><button data-open="1">needs-you ${document.title}</button></main>`)')),
    ).toContain('banned-word');
  });

  test('React, fetch, listeners and timers each name the word to use instead', () => {
    const say = (code: string): string => messages(face(`${GOOD}\n${code}`));
    expect(say("fetch('x')")).toContain('no network');
    expect(say('setInterval(draw, 1000)')).toContain('every(seconds, fn)');
    expect(say("button.addEventListener('click', go)")).toContain('data-tap');
    expect(say('const [n, setN] = useState(0)')).toContain('state(name, start)');
    expect(say('localStorage.x = 1')).toContain('state(name, start)');
  });

  test('Math.random is a warning, not an error', () => {
    const found = checkFace(face(`${GOOD}\nconst r = Math.random();`));
    expect(found.map(finding => finding.level)).toEqual(['warn']);
  });

  test('an element off the list says what to use', () => {
    expect(messages(face('face(() => \'<main><a href="x">needs-you</a></main>\')'))).toContain('data-open');
    expect(messages(face('face(() => \'<main><video src="x"></video></main>\')'))).toContain('no video');
    expect(messages(face("face(() => '<main><marquee>needs-you</marquee></main>')"))).toContain(
      '<marquee> is not on the list',
    );
  });

  test('a width over 360 is a warning', () => {
    const found = checkFace(face(GOOD, '.board { width: 480px } .small { width: 200px } .fluid { max-width: 800px }'));
    expect(found.map(finding => finding.rule)).toEqual(['wide']);
    expect(found[0]?.level).toBe('warn');
  });

  test('errors and warnings are told apart', () => {
    expect(checkFace(face(`${GOOD}\ndocument.x`)).some(finding => finding.level === 'error')).toBe(true);
  });
});

describe('the scan of a script', () => {
  test('keeps code and strings apart, with their lines', () => {
    const pieces = scanScript("const a = 'x <b>';\nface(`<p>${f(`<i>`)}</p>`)", 10);
    expect(pieces.filter(piece => piece.kind === 'text').map(piece => piece.text)).toEqual([
      'x <b>',
      '<i>',
      '<p>\uE000</p>',
    ]);
    expect(pieces.find(piece => piece.kind === 'code' && piece.text.includes('face'))?.line).toBe(10);
  });

  test('is total: an unclosed string or template returns', () => {
    expect(() => scanScript("const a = 'x\nconst b = `<p>${")).not.toThrow();
  });
});

describe('what is a face to `fy render check`', () => {
  test('a first line or an .html path', () => {
    expect(looksLikeFace('x.md', '<!-- fy face 1 -->')).toBe(true);
    expect(looksLikeFace('garden.html', 'x')).toBe(true);
    expect(looksLikeFace('message.md', '# hello')).toBe(false);
  });
});

describe('the starters', () => {
  const dir = new URL('../../../../../app/src/face/kit/starters/', import.meta.url);
  const files = readdirSync(dir).filter(name => name.endsWith('.html'));
  test('are the three the guide names', () => {
    expect(files.sort()).toEqual(['garden.html', 'single.html', 'today.html']);
  });
  for (const name of files) {
    test(`${name} passes the check with nothing to say`, () => {
      expect(messages(readFileSync(new URL(name, dir), 'utf8'))).toBe('');
    });
    test(`${name} holds no address`, () => {
      expect(readFileSync(new URL(name, dir), 'utf8')).not.toMatch(/https?:|\/\/[a-z]|@import/iu);
    });
  }
});

describe('what a drawing costs', () => {
  const costLines = (css: string): string[] =>
    checkFace(face(GOOD, css))
      .filter(finding => finding.rule === 'cost')
      .map(finding => `${finding.level}:${finding.line}`);

  test('a blur, a shadow or a mask is a warning with its line, and the sentence says what to use', () => {
    const found = checkFace(face(GOOD, 'main { color: red }\n.a { box-shadow: 0 0 9px red; filter: blur(4px) }'));
    const costs = found.filter(finding => finding.rule === 'cost');
    expect(costs.map(finding => finding.level)).toEqual(['warn', 'warn']);
    expect(costs[0]?.message).toContain('flat colour');
  });

  test('flat paint says nothing about cost', () => {
    expect(costLines('main { color: red; border: 1px solid red; background: linear-gradient(red, blue) }')).toEqual([]);
  });

  test('repeat() with more tracks than the drawer allows is an error', () => {
    expect(costLines('main { display: grid; grid-template-columns: repeat(500, 1fr) }')).toEqual([
      expect.stringMatching(/^error:/u),
    ]);
    expect(costLines('main { display: grid; grid-template-columns: repeat(12, 1fr) }')).toEqual([]);
    expect(costLines('main { display: grid; grid-template-columns: repeat(auto-fill, minmax(80px, 1fr)) }')).toEqual(
      [],
    );
  });

  test('rules inside rules deeper than the limit are an error', () => {
    expect(
      costLines(
        '@media (min-width: 1px) { @supports (display: grid) { @media (min-width: 2px) { a { color: red } } } }',
      ),
    ).toEqual([expect.stringMatching(/^error:/u)]);
    expect(costLines('@media (min-width: 1px) { a { color: red } }')).toEqual([]);
  });
});

describe('the attributes of single elements', () => {
  test('a canvas size, a cell span and a picture own bytes are on the list; an unlisted one is not', () => {
    const attribute = (markup: string): string[] =>
      checkFace(face(`face(() => '${markup}<button data-open="1" class="needs-you">x</button>')`, ''))
        .filter(finding => finding.rule === 'attribute')
        .map(finding => finding.message);
    expect(attribute('<canvas width="100" height="50"></canvas>')).toEqual([]);
    expect(attribute('<table><tr><td colspan="2">a</td></tr></table>')).toEqual([]);
    expect(attribute('<progress value="3" max="5"></progress>')).toEqual([]);
    expect(attribute('<div colspan="2"></div>')).not.toEqual([]);
  });
});
