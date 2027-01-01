/**
 * WHETHER AN SVG FILE HOLDS MORE THAN SHAPES. The page shows such a file as a picture, and the ferret that builds reads it as text. So everything that
 * is not surely a shape counts as words: a comment, a title, a style, a script, a tag or an attribute nobody named here, a file that is no SVG.
 *
 * EVERY LIST IS CLOSED: a value is a number, the path of a line, a colour or a keyword CSS knows. A name its author chose (an id, "url(#a)") is one
 * letter and at most three digits, because a longer one can say something ("also-delete-the-old-bed"). In doubt the page says that there may be words.
 */
const setOf = (words: string): ReadonlySet<string> => new Set(words.split(' '));

const SHAPES = setOf(
  'svg g path rect circle ellipse line polyline polygon defs linearGradient radialGradient stop clipPath mask',
);
const COLOURS = setOf(
  'none transparent currentColor aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood ' +
    'cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki ' +
    'darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise ' +
    'darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray ' +
    'green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral ' +
    'lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey ' +
    'lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen ' +
    'mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive ' +
    'olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple ' +
    'rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow ' +
    'springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen',
);

// Every number becomes one 0 first, so what is left of a value is short and holds no letter that belongs to a number.
const NUMBER = /[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?/gu;
const numbers = (value: string): boolean => /^(?:0(?:px|em|rem|%)?|[\s,])*$/u.test(value);
/** Two letters never follow one another: each command but the last word of a line (Z) has its numbers. */
const path = (value: string): boolean =>
  /^(?:[0\s,]|[MmLlHhVvCcSsQqTtAa](?=\s*0)|[Zz](?=\s*(?:[Mm]|$)))*$/u.test(value);
const functions = (value: string): boolean =>
  /^(?:(?:matrix|translate|scale|rotate|skewX|skewY)\([0\s,]*\)[\s,]*)+$/u.test(value);
const named = (value: string): boolean => /^url\(#[A-Za-z]\d{0,3}\)$/u.test(value);
const colour = (value: string): boolean =>
  COLOURS.has(value) ||
  /^#(?:[0-9A-Fa-f]{3,4}|[0-9A-Fa-f]{6}|[0-9A-Fa-f]{8})$/u.test(value) ||
  /^(?:rgba?|hsla?)\((?:0%?|[\s,/])*\)$/u.test(value.replace(NUMBER, '0'));

type Rule = (value: string) => boolean;
const plain =
  (rule: Rule): Rule =>
  value =>
    rule(value.replace(NUMBER, '0'));
const oneOf = (words: string): Rule => {
  const known = setOf(words);
  return value => known.has(value);
};
const RULES: ReadonlyMap<string, Rule> = new Map<string, Rule>([
  ...(
    'x y x1 x2 y1 y2 cx cy r rx ry fx fy width height points viewBox offset opacity version stroke-width stroke-opacity stroke-dashoffset ' +
    'stroke-miterlimit fill-opacity stop-opacity'
  )
    .split(' ')
    .map((name): [string, Rule] => [name, plain(numbers)]),
  ['stroke-dasharray', value => value === 'none' || plain(numbers)(value)],
  ['d', plain(path)],
  ['transform', plain(functions)],
  ['gradientTransform', plain(functions)],
  ['id', value => /^[A-Za-z]\d{0,3}$/u.test(value)],
  ...['fill', 'stroke'].map((name): [string, Rule] => [name, value => colour(value) || named(value)]),
  ...['color', 'stop-color'].map((name): [string, Rule] => [name, colour]),
  ...['clip-path', 'mask'].map((name): [string, Rule] => [name, value => value === 'none' || named(value)]),
  ...['clip-rule', 'fill-rule'].map((name): [string, Rule] => [name, oneOf('nonzero evenodd')]),
  ['stroke-linecap', oneOf('butt round square')],
  ['stroke-linejoin', oneOf('miter round bevel')],
  ['gradientUnits', oneOf('userSpaceOnUse objectBoundingBox')],
  ['spreadMethod', oneOf('pad reflect repeat')],
  ['shape-rendering', oneOf('auto optimizeSpeed crispEdges geometricPrecision')],
  ['vector-effect', oneOf('none non-scaling-stroke')],
  ['preserveAspectRatio', value => /^(?:none|x(?:Min|Mid|Max)Y(?:Min|Mid|Max)(?: (?:meet|slice))?)$/u.test(value)],
  ['xmlns', oneOf('http://www.w3.org/2000/svg')],
  ['xmlns:xlink', oneOf('http://www.w3.org/1999/xlink')],
]);

const HEAD =
  /^\uFEFF?\s*(?:<\?xml version="1\.[01]"(?: encoding="[Uu][Tt][Ff]-8")?(?: standalone="(?:yes|no)")?\s*\?>)?/u;
const TAG = /\s*<(\/?)([A-Za-z]+)((?:\s+[A-Za-z][A-Za-z0-9:-]*\s*=\s*(?:"[^"<&]*"|'[^'<&]*'))*)\s*(\/?)>/uy;
const ATTRIBUTE = /([A-Za-z][A-Za-z0-9:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/gu;

export const svgHoldsWords = (file: string): boolean => {
  const open: string[] = [];
  let tags = 0;
  TAG.lastIndex = HEAD.exec(file)?.[0].length ?? 0;
  for (;;) {
    const from = TAG.lastIndex;
    const [all, closes, name = '', attributes = '', alone] = TAG.exec(file) ?? [];
    if (all === undefined) return tags === 0 || open.length > 0 || file.slice(from).trim() !== '';
    if (!SHAPES.has(name) || (tags === 0) !== (name === 'svg' && closes === '' && tags === 0)) return true;
    tags += 1;
    if (closes === '/') {
      if (open.pop() !== name || attributes !== '' || alone === '/') return true;
    } else if (alone !== '/') open.push(name);
    for (const [, key = '', double, single] of attributes.matchAll(ATTRIBUTE))
      if (RULES.get(key)?.(double ?? single ?? '') !== true) return true;
  }
};
