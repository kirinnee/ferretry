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
  'css-function': face(GOOD, 'main { content: attr(data-x) }'),
  'css-url': face(GOOD, 'main { background: url(#sky) }'),
  'css-property': face(GOOD, 'main { zoom: 2 }'),
  'css-never': face(GOOD, 'main { background-blend-mode: multiply }'),
  'css-name': face(GOOD, '.a { --x: 1 }'),
  'css-selector': face(GOOD, '.a:has(.b) { color: red }'),
  'css-nesting': face(GOOD, '.a { .b { color: red } }'),
  'css-moment': face(GOOD, '.a:hover { width: 10px }'),
  'css-keyframes': face(GOOD, '@keyframes k { to { width: 10px } }'),
  'css-transition': face(GOOD, '.a { transition-property: width }'),
  'css-inherit': face(GOOD, '.a { margin: inherit }'),
  'css-content': face(GOOD, '.a::before { content: "a text that is far too long for a face" }'),
  'css-value': face(GOOD, '.a { animation-timing-function: cubic-bezier(0.1, 3, 0.2, 1) }'),
  'css-important': face(GOOD, '.a { color: red !important }'),
  'css-grid': face(GOOD, '.a { grid-template-columns: repeat(auto-fill, minmax(10em, 1fr)) }'),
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
  test('are the ones on the one list (starters.txt), no more', () => {
    const listed = readFileSync(new URL('starters.txt', dir), 'utf8').split(/\s+/u).filter(word => word !== '');
    expect(files.sort()).toEqual(listed.map(name => `${name}.html`).sort());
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

  test('an at-rule inside an at-rule is not a rule inside a rule', () => {
    expect(costLines('@media (min-width: 1px) { a { color: red } }')).toEqual([]);
  });
});



describe('the attributes of single elements', () => {
  test('a cell span and a picture own bytes are on the list; an unlisted one is not', () => {
    const attribute = (markup: string): string[] =>
      checkFace(face(`face(() => '${markup}<button data-open="1" class="needs-you">x</button>')`, ''))
        .filter(finding => finding.rule === 'attribute')
        .map(finding => finding.message);
    expect(attribute('<table><tr><td colspan="2">a</td></tr></table>')).toEqual([]);
    expect(attribute('<progress value="3" max="5"></progress>')).toEqual([]);
    expect(attribute('<div colspan="2"></div>')).not.toEqual([]);
  });
});

/** What the smaller language of the seam says to a writer: each case names the line, what, and what to write instead. */
describe('the smaller language', () => {
  const said = (css: string, rule: FaceCheckRule): string[] =>
    checkFace(face(GOOD, css))
      .filter(finding => finding.rule === rule)
      .map(finding => `${finding.level}:${finding.line}: ${finding.message}`);

  test('a name stands once in :root, as a plain value of 64 characters or fewer', () => {
    expect(said(':root { --card: #fff }\n.a { color: var(--card) }', 'css-name')).toEqual([]);
    expect(said('.a { --x: 1 }', 'css-name')[0]).toContain('Set it once in :root');
    expect(said('@media (min-width: 1px) { :root { --x: 1 } }', 'css-name')).toHaveLength(1);
    expect(said(`:root { --long: ${'a'.repeat(65)} }`, 'css-name')[0]).toContain('64 at most');
    expect(
      checkFace(face("face(() => '<div style=\"--y: 1\" data-open=\"1\" class=\"needs-you\">x</div>')")).map(
        finding => finding.rule,
      ),
    ).toContain('css-name');
  });

  test('a property off the list says what to write; a never one is named', () => {
    expect(said('.a { columns: 2 }', 'css-property')[0]).toContain('display: grid');
    expect(said('.a { animation: k 1s infinite; transition: all .3s }', 'css-property')).toEqual([]);
    expect(said('.a { font-size: 12px; border-radius: 4px }', 'css-property')).toEqual([]);
    expect(said('ul { list-style: none }', 'css-property')).toEqual([]);
    expect(said('ul { list-style: disc }', 'css-property')[0]).toContain('Write the dot yourself');
    expect(said('li { display: list-item }', 'css-property')[0]).toMatch(/^warn:/u);
    expect(said('.a { background-blend-mode: multiply }', 'css-never')[0]).toMatch(/^error:/u);
  });

  test(':hover and :focus change only the moment properties, and a filter has no blur', () => {
    expect(said('.a:hover { color: red; opacity: 0.5; transform: scale(1.1) }', 'css-moment')).toEqual([]);
    expect(said('.a:focus-visible { width: 10px }', 'css-moment')[0]).toContain('opacity');
    expect(said('.a:hover { filter: blur(2px) }', 'css-moment')).toHaveLength(1);
    expect(said('.a { width: 10px }', 'css-moment')).toEqual([]);
  });

  test('@keyframes and transitions move only what does not lay the page out again', () => {
    expect(said('@keyframes k { from { opacity: 0 } to { transform: scaleX(1) } }', 'css-keyframes')).toEqual([]);
    expect(said('@keyframes k { to { height: 9px } }', 'css-keyframes')[0]).toContain('scaleX');
    expect(said('.a { transition-property: opacity, transform }', 'css-transition')).toEqual([]);
    expect(said('.a { transition-property: opacity, width }', 'css-transition')).toHaveLength(1);
  });

  test('inherit is for text and colour, content is short and plain, !important is ignored', () => {
    expect(said('.a { font: inherit; color: inherit }', 'css-inherit')).toEqual([]);
    expect(said('.a { margin: inherit }', 'css-inherit')).toHaveLength(1);
    expect(said('.a::before { content: "→" }', 'css-content')).toEqual([]);
    expect(said('.a::before { content: attr(data-x) }', 'css-content')).toHaveLength(1);
    expect(said('.a { color: red !important }', 'css-important')[0]).toMatch(/^warn:/u);
  });

  test('selectors: :has, ::first-letter and a scrollbar are dropped; html and body are the face itself', () => {
    expect(said('.a:not(.b):nth-child(2) { color: red } .a::before { content: "" }', 'css-selector')).toEqual([]);
    expect(said('.a:has(.b) { color: red }', 'css-selector')[0]).toContain('class');
    expect(said('.a + .b { color: red }', 'css-selector')[0]).toContain('does nothing');
    expect(said('.a ~ .b { color: red }', 'css-selector')).toHaveLength(1);
    expect(said('.a:nth-child(2n+1) { color: red }', 'css-selector')).toEqual([]);
    expect(said('p::first-letter { color: red }', 'css-selector')[0]).toContain('<span>');
    expect(said('.a::-webkit-scrollbar { width: 4px }', 'css-selector')).toHaveLength(1);
    expect(said('body { margin: 0 }', 'css-selector')[0]).toMatch(/^warn:/u);
  });

  test('a rule inside a rule, @container and @layer say what to do instead', () => {
    expect(said('.a { .b { color: red } }', 'css-nesting')[0]).toContain('side by side');
    expect(said('@container (min-width: 1px) { .a { color: red } }', 'css-at-rule')[0]).toContain('world.width');
    expect(said('@layer x { .a { color: red } }', 'css-at-rule')[0]).toContain('order');
  });

  test('a grid that fills wants px or rem, at least 80px; a bezier stays within -1 and 2; 3D is gone', () => {
    expect(said('.a { grid-template-columns: repeat(auto-fill, minmax(160px, 1fr)) }', 'css-grid')).toEqual([]);
    expect(said('.a { grid-template-columns: repeat(auto-fill, minmax(10em, 1fr)) }', 'css-grid')[0]).toContain('px or rem');
    expect(said('.a { grid-template-columns: repeat(auto-fill, minmax(10px, 1fr)) }', 'css-grid')[0]).toContain('80px');
    expect(said('.a { animation-timing-function: cubic-bezier(0.1, 0.9, 0.2, 1) }', 'css-value')).toEqual([]);
    expect(said('.a { animation-timing-function: cubic-bezier(0.1, 3, 0.2, 1) }', 'css-value')[0]).toContain('-1 and 2');
    expect(said('.a { transform: translate3d(1px, 1px, 1px) }', 'css-function')[0]).toContain('translate()');
  });

  test('a canvas, a role that speaks, aria-live and a gradient on a g are told', () => {
    const markup = (html: string): string =>
      messages(face(`face(() => '${html}<button data-open="1" class="needs-you">x</button>')`));
    expect(markup('<canvas></canvas>')).toContain('SVG');
    expect(markup('<div role="alert">x</div>')).toContain('does not speak');
    expect(markup('<div aria-live="polite">x</div>')).toContain('aria-live');
    expect(markup('<svg><g fill="url(#a)"><rect/></g></svg>')).toContain('on a shape itself');
    expect(markup('<svg><rect fill="url(#a)"/></svg>')).not.toContain('on a shape itself');
  });
});

describe('the sizes a look may say, from FACE_LIMITS.cost', () => {
  const costs = (css: string): string[] =>
    checkFace(face(GOOD, css))
      .filter(finding => finding.rule === 'cost' && finding.level === 'error')
      .map(finding => finding.message);

  test('an outline, a stroke, a font and a shadow list over the limit are refused, each with the number', () => {
    expect(costs('.a { outline: 3px solid red; stroke-width: 4px; font-size: 40px; box-shadow: 0 0 2px red }')).toEqual([]);
    expect(costs('.a { outline: 12px solid red }')[0]).toContain('8px');
    expect(costs('.a { stroke-width: 200px }')[0]).toContain('100px');
    expect(costs('.a { font-size: 900px }')[0]).toContain('400px');
    expect(costs('.a { font: 900px/1.5 sans-serif }')[0]).toContain('400px');
    expect(costs('.a { box-shadow: 0 0 1px red, 0 0 2px red, 0 0 3px red, 0 0 4px red, 0 0 5px red }')[0]).toContain('4 parts');
    expect(costs('.a { box-shadow: 0 0 2px rgb(0, 0, 0), 1px 1px red }')).toEqual([]);
    expect(costs('.a { stroke-dasharray: 0 }')[0]).toContain('round');
    expect(costs('.a { stroke-dasharray: 4 2 }')).toEqual([]);
  });

  test('the title "Normal look" is the app\'s own word', () => {
    const text = face(GOOD).replace('<title>Garden</title>', '<title>Normal look</title>');
    expect(messages(text)).toContain('own word');
  });
});

describe('what the frame refuses since the morning', () => {
  test('a tag with more than 64 attributes is refused, with the number', () => {
    const many = Array.from({ length: 65 }, (_unused, at) => `data-x${at}="1"`).join(' ');
    const found = checkFace(face(`face(() => '<div ${many}></div><button data-open="1" class="needs-you">x</button>')`));
    expect(found.some(finding => finding.rule === 'attribute' && finding.message.includes('64'))).toBe(true);
  });
});

describe('the moment and the size of a scale', () => {
  const said = (css: string, rule: FaceCheckRule): string[] =>
    checkFace(face(GOOD, css))
      .filter(finding => finding.rule === rule)
      .map(finding => `${finding.level}:${finding.line}: ${finding.message}`);

  test('a moment may scale to 1.5 and move 40 px, no more', () => {
    expect(said('.a:hover { transform: scale(1.4) translateY(-30px) }', 'css-moment')).toEqual([]);
    expect(said('.a:hover { transform: scale(1.6) }', 'css-moment')[0]).toContain('scale up to 1.5');
    expect(said('.a:hover { transform: translateY(-60px) }', 'css-moment')).toHaveLength(1);
    expect(said('.a:hover { transform: rotate(10deg) }', 'css-moment')[0]).toContain('rotate()');
  });
  test('currentColor in a background is refused, in a border, fill or stroke it is fine', () => {
    expect(said('.a { background: currentColor }', 'css-value')[0]).toContain('Write the colour itself');
    expect(said('.a { background-color: color-mix(in srgb, currentColor 20%, white) }', 'css-value')).toHaveLength(1);
    expect(said('.a { border-color: currentColor; fill: currentColor; stroke: currentColor }', 'css-value')).toEqual([]);
  });
  test('auto-fill goes only in grid-template-columns, with columns of at least 80px', () => {
    expect(said('.a { grid-template-columns: repeat(auto-fill, minmax(120px, 1fr)) }', 'css-grid')).toEqual([]);
    expect(said('.a { grid-template-rows: repeat(auto-fill, 100px) }', 'css-grid')[0]).toContain('only in grid-template-columns');
    expect(said('.a { grid-template-columns: repeat(auto-fill, minmax(60px, 1fr)) }', 'css-grid')[0]).toContain('80px is the smallest');
  });
  test('a scale of more than 4 is refused anywhere', () => {
    expect(said('.a { transform: scale(3) }', 'css-value')).toEqual([]);
    expect(said('.a { transform: scale(5) }', 'css-value')[0]).toContain('at most 4');
  });
  test('a moment rule with ::before is dropped', () => {
    expect(said('.a:hover::before { opacity: 1 }', 'css-selector')[0]).toContain('::before');
  });
  test(':nth-child takes only numbers', () => {
    expect(said('.a:nth-child(3) { color: red }', 'css-selector')).toEqual([]);
    expect(said('.a:nth-child(2n+1) { color: red }', 'css-selector')).toEqual([]);
    expect(said('.a:nth-child(2 of .b) { color: red }', 'css-selector')[0]).toContain('only numbers');
  });
});

describe('the size of an <svg>', () => {
  const sized = (tag: string): string[] =>
    checkFace(face(`face(() => '${tag}<button data-open="1" class="needs-you">x</button>')`))
      .filter(finding => finding.rule === 'attribute' && finding.message.includes('<svg'))
      .map(finding => finding.message);
  test('width and height take a number, px or %', () => {
    expect(sized('<svg width="40" height="12.5"></svg>')).toEqual([]);
    expect(sized('<svg width="700px" height="100%"></svg>')).toEqual([]);
    expect(sized('<svg viewBox="0 0 10 10" style="height: 70vh"></svg>')).toEqual([]);
  });
  test('inherit, var(), calc(), em and vh are refused, with what to write instead', () => {
    for (const value of ['inherit', 'var(--h)', 'calc(100% - 4px)', '2em', '50vh']) {
      expect(sized(`<svg height="${value}"></svg>`)[0]).toContain('number');
    }
  });
});
