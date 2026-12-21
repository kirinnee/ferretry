/** What a `Link` header says about the next page: nothing, a path to follow, or a header or `next` link that cannot be followed. */
export type NextPage =
  | { readonly kind: 'none' }
  | { readonly kind: 'next'; readonly path: string }
  | { readonly kind: 'bad' };

/** One link of a `Link` header (RFC 8288 §3): its target as written, and the relation types its FIRST `rel` parameter names. */
interface LinkValue {
  readonly target: string;
  readonly rels: readonly string[];
}

/** RFC 9110 `tchar`: what a token (a parameter's name, or an unquoted value) is made of. */
const TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/u;

/** The only origin a `Link` header read here may name: the request's own (`api.github.com`, over https). */
const ORIGIN = 'https://api.github.com';
const BASE = `${ORIGIN}/`;
const SCHEME = /^[A-Za-z][A-Za-z0-9+.\-]*:/u;

/**
 * RFC 3986 `URI-reference` character set: unreserved, reserved and percent-escaped octets only (so no space, control character,
 * non-ASCII, `"`, `<`, `>`, backslash, `^`, backtick, `{`, `|` or `}`, no `%` without two hex digits, at most one `#`), and NO
 * `[` or `]`: §3.2.2 allows them only around an IP literal in the authority, and the one authority allowed here has none.
 */
const URI_CHARACTERS = /^(?:[A-Za-z0-9\-._~!$&'()*+,;=:@/?#]|%[0-9A-Fa-f]{2})*$/u;
const hasUriCharacters = (text: string): boolean => URI_CHARACTERS.test(text) && text.split('#').length <= 2;

/**
 * A link target is acceptable only when the WHATWG URL parser (resolved against the request URL) accepts it, it names the request's
 * own origin with no credentials, and the parser's serialisation is the target as written: a target the parser would repair
 * (default port, dot segments, host case, a missing path) is refused rather than guessed at.
 */
function isSameOriginTarget(target: string): boolean {
  if (!hasUriCharacters(target)) return false;
  let url: URL;
  try {
    url = new URL(target, BASE);
  } catch {
    return false;
  }
  if (url.origin !== ORIGIN || url.username !== '' || url.password !== '') return false;
  const written = SCHEME.test(target)
    ? target
    : target.startsWith('//')
      ? `https:${target}`
      : target.startsWith('/')
        ? `${ORIGIN}${target}`
        : `${BASE}${target}`;
  return url.href === written;
}

/** RFC 8288 §3.3 `relation-type`: a registered one (`reg-rel-type`: a lowercase letter, then lowercase letters, digits, `.` and `-`) or an absolute URI. */
const REG_REL_TYPE = /^[a-z][a-z0-9.-]*$/u;
const isRelationType = (rel: string): boolean =>
  REG_REL_TYPE.test(rel) || (SCHEME.test(rel) && hasUriCharacters(rel) && URL.canParse(rel));

const isOws = (char: string | undefined): boolean => char === ' ' || char === '\t';

/**
 * Parse a `Link` header the way RFC 8288 §3 writes it: `<target>` then any number of `;` parameters, each a token with an
 * optional `=` and a token or a quoted string, spaces and tabs allowed around the `;` and the `=`, the links separated by `,`.
 * `rel` is read from the FIRST `rel` parameter of a link (later ones are ignored, §3.3), bare or quoted, and may name several
 * relation types separated by spaces. Every link-value must be whole (§3.1, §3.3): a target that is valid, on api.github.com and
 * lossless through the WHATWG URL parser, and a `rel` that names at least one relation, each a valid relation type (RFC 8288
 * §3.3). Anything the grammar does not allow, and any link-value without a `rel`, with an invalid or foreign target or with an
 * invalid relation type (even of another relation), is `undefined`: a header that is not entirely understood is never partly believed.
 */
function parseLinks(header: string): readonly LinkValue[] | undefined {
  const links: LinkValue[] = [];
  let at = 0;
  const skip = (): void => {
    while (isOws(header[at])) at += 1;
  };
  for (;;) {
    skip();
    // `#rule` lists tolerate empty elements: `a, , b`.
    while (header[at] === ',') {
      at += 1;
      skip();
    }
    if (at >= header.length) return links;
    if (header[at] !== '<') return undefined;
    const close = header.indexOf('>', at + 1);
    if (close < 0) return undefined;
    const target = header.slice(at + 1, close);
    if (!isSameOriginTarget(target)) return undefined;
    at = close + 1;
    let rels: readonly string[] | undefined;
    for (;;) {
      skip();
      if (at >= header.length || header[at] === ',') break;
      if (header[at] !== ';') return undefined;
      at += 1;
      skip();
      const nameStart = at;
      while (at < header.length && TOKEN.test(header[at] ?? '')) at += 1;
      const name = header.slice(nameStart, at).toLowerCase();
      if (name === '') return undefined;
      skip();
      let value: string | undefined;
      if (header[at] === '=') {
        at += 1;
        skip();
        if (header[at] === '"') {
          at += 1;
          let text = '';
          for (;;) {
            const char = header[at];
            if (char === undefined) return undefined;
            at += 1;
            if (char === '"') break;
            if (char === '\\') {
              const escaped = header[at];
              if (escaped === undefined) return undefined;
              text += escaped;
              at += 1;
            } else text += char;
          }
          value = text;
        } else {
          const start = at;
          while (at < header.length && TOKEN.test(header[at] ?? '')) at += 1;
          value = header.slice(start, at);
          if (value === '') return undefined;
        }
      }
      if (name === 'rel' && rels === undefined)
        rels = (value ?? '')
          .split(/[ \t]+/u)
          .filter(each => each !== '')
          .map(each => each.toLowerCase());
    }
    // §3.3: `rel` is REQUIRED, and names at least one relation type.
    if (rels === undefined || rels.length === 0 || !rels.every(isRelationType)) return undefined;
    links.push({ target, rels });
  }
}

/**
 * The `next` page of a `Link` header on `api.github.com`, read per RFC 8288. A header that does not parse, more than one
 * `next` link, a target that is not an absolute `https://api.github.com` URL without credentials (any link, whatever its relation), or a
 * `next` link that is relative is `bad` (a list that
 * still links a page this reader cannot follow is not whole); no `next` link is `none`.
 */
export function nextPage(link: string | undefined): NextPage {
  if (link === undefined) return { kind: 'none' };
  const links = parseLinks(link);
  if (links === undefined) return { kind: 'bad' };
  const [only, another] = links.filter(each => each.rels.includes('next'));
  if (only === undefined) return { kind: 'none' };
  if (another !== undefined) return { kind: 'bad' };
  // Every target is already known to be on api.github.com (`parseLinks`); a next link must also be absolute, never relative.
  if (!URL.canParse(only.target)) return { kind: 'bad' };
  const url = new URL(only.target);
  return { kind: 'next', path: `${url.pathname}${url.search}` };
}

/** The path (and plain query) of a `Link` header's `rel="next"` target on `api.github.com`, or `undefined` when there is none or it is unusable. */
export const nextPagePath = (link: string | undefined): string | undefined => {
  const next = nextPage(link);
  return next.kind === 'next' ? next.path : undefined;
};
