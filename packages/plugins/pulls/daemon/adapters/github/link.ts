/** What a `Link` header says about the next page: nothing, a path to follow, or a header that cannot be trusted. */
export type NextPage =
  | { readonly kind: 'none' }
  | { readonly kind: 'next'; readonly path: string }
  | { readonly kind: 'bad' };

/**
 * EXACTLY what GitHub's REST API sends, and nothing else: an `https://api.github.com/` target (path characters, then an
 * optional query; no `@`, no brackets, no `#`, no whitespace; a `%` only as a whole escape, `%` and two hex digits: no bare `%`, no malformed escape) and `; rel="<next|prev|first|last>"` with one space. This is an
 * allowlist, not a URI validator: a legal-but-unusual spelling (another case, extra spaces, a bare or other relation, another
 * parameter) is refused the same as a malformed one.
 */
const ELEMENT =
  /^<(https:\/\/api\.github\.com\/(?:[A-Za-z0-9/._~!$&'()*+,;=:-]|%[0-9A-Fa-f]{2})*(?:\?(?:[A-Za-z0-9/._~!$&'()*+,;=:?-]|%[0-9A-Fa-f]{2})*)?)>; rel="(next|prev|first|last)"$/u;

/** Each relation's target, or `undefined` when any element is anything but GitHub's own spelling (or a relation repeats). */
function parse(header: string): ReadonlyMap<string, string> | undefined {
  const targets = new Map<string, string>();
  // A target holds no space, so `, ` only ever separates elements.
  for (const element of header.split(', ')) {
    const match = ELEMENT.exec(element);
    const target = match?.[1];
    const rel = match?.[2];
    if (target === undefined || rel === undefined || targets.has(rel)) return undefined;
    // Second check, by the URL parser: the same origin, and the target survives it unchanged (no dot segments, no repairs).
    const url = new URL(target);
    if (url.protocol !== 'https:' || url.host !== 'api.github.com' || url.href !== target) return undefined;
    targets.set(rel, target);
  }
  return targets;
}

/**
 * The `next` page of a `Link` header on `api.github.com`. A header that is not, element for element, GitHub's own spelling
 * (or names a relation twice) is `bad`: a list whose links are not understood is not known to be whole. No `next` is `none`.
 */
export function nextPage(link: string | undefined): NextPage {
  if (link === undefined) return { kind: 'none' };
  const targets = parse(link);
  if (targets === undefined) return { kind: 'bad' };
  const next = targets.get('next');
  if (next === undefined) return { kind: 'none' };
  const url = new URL(next);
  return { kind: 'next', path: `${url.pathname}${url.search}` };
}

/** The path (and plain query) of a `Link` header's `rel="next"` target on `api.github.com`, or `undefined` when there is none or it is unusable. */
export const nextPagePath = (link: string | undefined): string | undefined => {
  const next = nextPage(link);
  return next.kind === 'next' ? next.path : undefined;
};
