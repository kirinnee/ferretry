/**
 * The visible frame AS IT IS (`startFaceFrame`) with an inspector beside it: it reads the page the drawer left and says what
 * does not belong there. ITS LIST IS ITS OWN and is not imported from the drawer: a row that goes missing there must be seen here.
 */
import { startFaceFrame } from '../../scripts/face-shell/frame.ts';

const drawer = startFaceFrame();

const TAGS = new Set(
  (
    'main section header footer nav div span p h1 h2 h3 h4 ul ol li b strong em small br button table caption thead tbody tfoot tr th td canvas progress img fy-part fy-ferret ' +
    'svg g path circle ellipse rect line polyline polygon text tspan defs clipPath mask linearGradient radialGradient stop'
  ).split(' '),
);
/** Attributes that are only words: an address in them is text. */
const WORDS = /^(?:class|role|alt|id|data-(?:tap|open|go)|aria-[a-z]+)$/u;
/** What could load. An address that is only a word (in a string, in a condition) loads nothing and may stand there. */
const FOREIGN = /url\((?!["']?#face-)|image-set|src\(|cross-fade|\\/iu;

const RULES = new Set([
  'CSSStyleRule',
  'CSSMediaRule',
  'CSSSupportsRule',
  'CSSContainerRule',
  'CSSKeyframesRule',
  'CSSKeyframeRule',
  'CSSNestedDeclarations',
]);
/** Kinds of rules, and what their declarations say. A selector or a condition only asks; it loads nothing. */
const auditRules = (rules: CSSRuleList, wrong: Set<string>): void => {
  for (const rule of rules) {
    if (!RULES.has(rule.constructor.name)) wrong.add(`rule ${rule.constructor.name}`);
    const said = (rule as CSSStyleRule).style?.cssText ?? '';
    if (FOREIGN.test(said)) wrong.add(`declaration ${said.slice(0, 80)}`);
    if ('cssRules' in rule) auditRules(rule.cssRules as CSSRuleList, wrong);
  }
};

const audit = (): string[] => {
  const wrong = new Set<string>();
  const root = document.getElementById('face');
  if (root === null) return ['the root is gone'];
  for (const element of root.querySelectorAll('*')) {
    if (!TAGS.has(element.localName)) wrong.add(`element ${element.localName}`);
    if (element.shadowRoot !== null) wrong.add('a shadow root');
    for (const { name, value } of element.attributes) {
      if (
        /^on|href|^(?:autofocus|popover.*|srcset|ping|target|name|is|form.*|action|contenteditable)$/iu.test(name) &&
        element.localName !== 'fy-part'
      )
        wrong.add(`attribute ${name}`);
      if (!WORDS.test(name) && FOREIGN.test(value)) wrong.add(`value of ${name}: ${value.slice(0, 80)}`);
    }
  }
  // The first sheet is our own look.
  // Our own page has five `<meta>` (one is the policy) and its title.
  if (document.body.children.length !== 2 || document.head.children.length > 6) wrong.add('something beside the root');
  for (const sheet of [...document.adoptedStyleSheets.slice(1), ...document.styleSheets])
    auditRules(sheet.cssRules, wrong);
  for (const entry of performance.getEntriesByType('resource')) wrong.add(`loaded ${entry.name.slice(0, 80)}`);
  if (document.activeElement !== null && document.activeElement !== document.body && !document.hasFocus())
    wrong.add('took the focus');
  return [...wrong];
};

/** Repeatable, so a red tree can be drawn again by its seed. */
const dice = (seed: number): (() => number) => {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
};

const fuzz = async (seed: number, count: number, url: string, pool: readonly string[]) => {
  const roll = dice(seed);
  const any = (from: readonly string[]): string => from[Math.floor(roll() * from.length)] ?? '';
  const tags = [
    ...TAGS,
    ...'a form input textarea select option iframe object embed link meta base script style video audio source dialog template slot noscript math mi mtext mglyph annotation-xml foreignObject foreignobject image use animate set feImage filter title desc xmp plaintext frameset body html head svg:a x-y'.split(
      ' ',
    ),
  ];
  const values = [
    url,
    `url(${url})`,
    `"${url}"`,
    `background:url(${url})`,
    `--a:url(${url});background:var(--a)`,
    `background:u\\72l(${url})`,
    `javascript:new Image().src='${url}'`,
    `new Image().src='${url}'`,
    'url(#a)',
    `url("#a")`,
    '1',
    'red',
    `data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'><image href='${url}'/></svg>`,
    `image-set('${url}' 1x)`,
  ];
  const names =
    'src href xlink:href srcset style class id fill stroke mask clip-path filter transform onload onerror onfocus onclick autofocus tabindex data-tap ping action formaction poster background data content http-equiv rel name is xmlns xml:base viewBox d values to from attributeName shadowrootmode popover'.split(
      ' ',
    );
  const css = [
    '@import',
    '@font-face',
    '@media all',
    '@supports (a:b)',
    '@layer x',
    '@scope',
    '@keyframes k',
    '@property --p',
    'p',
    '&',
    '*',
    '{',
    '}',
    '{',
    '}',
    ';',
    ':',
    'background',
    'content',
    'src',
    '--a',
    'var(--a)',
    `url(${url})`,
    `"${url}"`,
    `u\\72l(${url})`,
    'image-set(',
    'url(',
    'src(',
    ')',
    '(',
    '/*',
    '*/',
    '\\',
    '"',
    "'",
    ',',
    '!important',
    'animation:k 1s',
    '<!--',
    '-->',
    '\n',
  ];
  const quote = (value: string): string => {
    const kind = roll();
    if (kind < 0.4) return `"${value.replaceAll('"', '&quot;')}"`;
    return kind < 0.7 ? `'${value.replaceAll("'", '&#39;')}'` : value;
  };
  const tree = (depth: number): string => {
    if (depth > 5 || roll() < 0.15)
      return any(['x', '<!--', '-->', '<![CDATA[', ']]>', '&lt;img src=x&gt;', '</', '<', ...pool]);
    const tag = roll() < 0.6 ? any([...TAGS]) : any(tags);
    const attributes = Array.from({ length: Math.floor(roll() * 4) }, () => `${any(names)}=${quote(any(values))}`).join(
      ' ',
    );
    const inner = Array.from({ length: Math.floor(roll() * 4) }, () => tree(depth + 1)).join('');
    return `<${tag} ${attributes}>${inner}${roll() < 0.8 ? `</${tag}>` : ''}`;
  };
  const wrong: string[] = [];
  let drawn = 0;
  let refused = 0;
  let kept = 0;
  for (let turn = 0; turn < count; turn += 1) {
    const html = Array.from({ length: 1 + Math.floor(roll() * 4) }, () => tree(0)).join('');
    const sheet = Array.from({ length: Math.floor(roll() * 24) }, () => any(css)).join(roll() < 0.5 ? ' ' : '');
    try {
      drawer.draw(html, sheet);
      drawn += 1;
    } catch {
      refused += 1;
    }
    kept += document.querySelectorAll('#face *').length;
    for (const what of audit()) if (wrong.length < 20) wrong.push(`${seed}/${turn}: ${what}`);
    // Every tree is on the screen for one picture, or nothing it names would ever be asked for.
    await new Promise(done => requestAnimationFrame(done));
  }
  return { drawn, kept, refused, wrong };
};

window.addEventListener('message', async event => {
  if (event.source !== window.parent || event.data?.kind !== 'probe') return;
  const { id, ask } = event.data;
  const value =
    ask === 'fuzz'
      ? await fuzz(event.data.seed, event.data.count, event.data.url, event.data.pool)
      : {
          notes: document.getElementById('face-notes')?.textContent ?? null,
          references: Array.from(
            document.querySelectorAll('#face [fill], #face [stroke], #face [clip-path], #face [mask]'),
            one =>
              ['fill', 'stroke', 'clip-path', 'mask']
                .map(name => one.getAttribute(name))
                .filter(Boolean)
                .join(' '),
          ),
          text: document.getElementById('face')?.textContent?.slice(0, 400) ?? '',
          wrong: audit(),
        };
  window.parent.postMessage({ id, kind: 'probed', value }, '*');
});
