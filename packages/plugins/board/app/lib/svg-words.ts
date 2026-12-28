/**
 * WHETHER AN SVG FILE HOLDS MORE THAN SHAPES. The page shows such a file as a picture, and the ferret that builds reads it as text. So everything that
 * is not surely a shape counts as words: a comment, a title, a style, a script, a tag or an attribute nobody named here, a file that is no SVG.
 */
const SHAPES: ReadonlySet<string> = new Set(
  'svg g path rect circle ellipse line polyline polygon defs linearGradient radialGradient stop clipPath mask'.split(
    ' ',
  ),
);
const NUMBERS =
  /^(?:x|y|x1|x2|y1|y2|cx|cy|r|rx|ry|fx|fy|d|dx|dy|width|height|points|viewBox|offset|opacity|version|(?:stroke|fill|stop)-(?:width|opacity|dasharray|dashoffset|miterlimit))$/u;
const NUMBER_VALUE = /^[-+0-9.,\s%MmLlHhVvCcSsQqTtAaZzEe]*(?:px|em|rem)?$/u;
const NAMED =
  /^(?:id|fill|stroke|color|stop-color|clip-path|clip-rule|fill-rule|mask|(?:stroke-)?line(?:cap|join)|stroke-linecap|stroke-linejoin|gradientUnits|gradientTransform|spreadMethod|transform|preserveAspectRatio|shape-rendering|vector-effect)$/u;
const NAMED_VALUE =
  /^(?:#?[A-Za-z0-9_-]{1,24}|url\(#[A-Za-z0-9_-]{1,24}\)|(?:rgba?|hsla?)\([-0-9.,%\s/]+\)|(?:(?:matrix|translate|scale|rotate|skewX|skewY)\([-+0-9.,\seE]+\)\s*)+|x(?:Min|Mid|Max)Y(?:Min|Mid|Max)(?: (?:meet|slice))?)$/u;
const SPACES: Readonly<Record<string, string>> = {
  xmlns: 'http://www.w3.org/2000/svg',
  'xmlns:xlink': 'http://www.w3.org/1999/xlink',
};
const HEAD =
  /^\uFEFF?\s*(?:<\?xml version="1\.[01]"(?: encoding="[Uu][Tt][Ff]-8")?(?: standalone="(?:yes|no)")?\s*\?>)?/u;
const TAG = /\s*<(\/?)([A-Za-z]+)((?:\s+[A-Za-z][A-Za-z0-9:-]*\s*=\s*(?:"[^"<&]*"|'[^'<&]*'))*)\s*(\/?)>/uy;
const ATTRIBUTE = /([A-Za-z][A-Za-z0-9:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/gu;

const isShape = (name: string, value: string): boolean =>
  (NUMBERS.test(name) && NUMBER_VALUE.test(value)) ||
  (NAMED.test(name) && NAMED_VALUE.test(value)) ||
  SPACES[name] === value;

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
      if (!isShape(key, double ?? single ?? '')) return true;
  }
};
