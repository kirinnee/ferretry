/** `Link` headers for the reader tests: what GitHub sends, and what the allowlist in `link.ts` must refuse. */
const API = 'https://api.github.com';

/** A page-two target under `path`, spelled the way GitHub does. */
export const page2 = (path: string): string => `${API}${path}${path.includes('?') ? '&' : '?'}page=2`;

/** Header shapes GitHub's REST API really sends (the next link is `https://api.github.com/x?page=2`). */
export const REAL_HEADERS: readonly string[] = [
  `<${API}/x?page=2>; rel="next"`,
  `<${API}/x?page=2>; rel="next", <${API}/x?page=9>; rel="last"`,
  `<${API}/x?page=1>; rel="prev", <${API}/x?page=3>; rel="next", <${API}/x?page=9>; rel="last", <${API}/x?page=1>; rel="first"`,
  `<${API}/x?page=2&per_page=100>; rel="next"`,
  `<${API}/repositories/123/pulls?state=all&head=octo%3Ab&page=2>; rel="next"`,
  `<${API}/x?head=octo:b&page=2>; rel="next"`,
];

/** Reviewer collin (r8): a malformed element the general URL/RFC check let through. */
export const COLLIN: readonly string[] = [
  `<blob:${API}/x?page=2>; rel="next"`,
  `<x:y/z?page=2>; rel="next"`,
  `<${API}/x?page=2>; rel="next", <${API}/x?page=1>; rel="https://a@b@c/rel"`,
];

/** Reviewer geneva (r7): invalid URI structure, and a rel that is no relation type. */
export const GENEVA: readonly string[] = [
  `<${API}/x[bad]?page=2>; rel="prev"`,
  `<https://[invalid]/x?page=2>; rel="prev"`,
  `<${API}/x?page=2>; rel="?"`,
];

/** Every other deviation from GitHub's spelling, legal or not: all refuse the whole header. */
export const OTHER_BAD: readonly string[] = [
  '',
  'garbage',
  `<${API}/x?page=2>`,
  `${API}/x?page=2; rel="next"`,
  `<${API}/x?page=2>;  rel="next"`,
  `<${API}/x?page=2> ; rel="next"`,
  `<${API}/x?page=2>;rel="next"`,
  `<${API}/x?page=2>; rel = "next"`,
  `<${API}/x?page=2>; rel="next" `,
  ` <${API}/x?page=2>; rel="next"`,
  `<${API}/x?page=2>; rel="next",  <${API}/x?page=9>; rel="last"`,
  `<${API}/x?page=2>; rel="next",<${API}/x?page=9>; rel="last"`,
  `<${API}/x?page=2>; rel="next", `,
  `<${API}/x?page=2>; rel=next`,
  `<${API}/x?page=2>; REL="next"`,
  `<${API}/x?page=2>; rel="NEXT"`,
  `<${API}/x?page=2>; rel="prev next"`,
  `<${API}/x?page=2>; rel="next"; title="x"`,
  `<${API}/x?page=2>; title="x"; rel="next"`,
  `<${API}/x?page=2>; rel="next"; rel="prev"`,
  `<${API}/x?page=2>; rel="stylesheet"`,
  `<${API}/x?page=2>; rel="https://example.com/rel"`,
  `<${API}/x?page=2>; rel="next", <${API}/x?page=3>; rel="stylesheet"`,
  `<${API}/x?page=2>; rel="next", <${API}/x?page=3>; rel="next"`,
  `<${API}/x?page=1>; rel="prev", <${API}/x?page=2>; rel="next", <${API}/x?page=3>; rel="prev"`,
  `<https://API.GITHUB.COM/x?page=2>; rel="next"`,
  `<https://Api.github.com/x?page=2>; rel="next"`,
  `<http://api.github.com/x?page=2>; rel="next"`,
  `<https://evil.example/x?page=2>; rel="next"`,
  `<https://api.github.com.evil.example/x?page=2>; rel="next"`,
  `<https://api.github.com@evil.example/x?page=2>; rel="next"`,
  `<https://user:pw@api.github.com/x?page=2>; rel="next"`,
  `<https://api.github.com:8443/x?page=2>; rel="next"`,
  `<https://api.github.com:443/x?page=2>; rel="next"`,
  `<//api.github.com/x?page=2>; rel="next"`,
  `</x?page=2>; rel="next"`,
  `<x?page=2>; rel="next"`,
  `<>; rel="next"`,
  `<${API}>; rel="next"`,
  `<${API}/x?page=2#frag>; rel="next"`,
  `<${API}/x?page=2 3>; rel="next"`,
  `<${API}/x y>; rel="next"`,
  `<${API}/x?page=2>>; rel="next"`,
  `<${API}/x?a=<b>; rel="next"`,
  `<${API}/x?a=[2]>; rel="next"`,
  `<${API}/x@y?page=2>; rel="next"`,
  `<${API}/x?q=a@b>; rel="next"`,
  `<${API}/a/../b?page=2>; rel="next"`,
  `<${API}/a/./b?page=2>; rel="next"`,
  `<${API}/a/%2e%2e/b?page=2>; rel="next"`,
  // A `%` that is not a whole escape (RFC 3986 §2.1): a bare one, or one without two hex digits, in the path or the query.
  `<${API}/a%zz?page=2>; rel="next"`,
  `<${API}/a%2?page=2>; rel="next"`,
  `<${API}/a%?page=2>; rel="next"`,
  `<${API}/a%2G/b?page=2>; rel="next"`,
  `<${API}/a%%41?page=2>; rel="next"`,
  `<${API}/x?page=2&q=%>; rel="next"`,
  `<${API}/x?page=2&q=%zz>; rel="next"`,
  `<${API}/x?page=2&q=%2>; rel="next"`,
  `<${API}/x?page=2&q=%2>; rel="prev", <${API}/x?page=3>; rel="next"`,
  `<${API}/x?page=2>; rel="next", <${API}/a%zz>; rel="prev"`,
  `<${API}/a\\b?page=2>; rel="next"`,
  `<${API}/a"b?page=2>; rel="next"`,
  `<${API}/é?page=2>; rel="next"`,
  `<${API}/x?page=2>; rel="next`,
  `<${API}/x?page=2; rel="next"`,
];

/** Every refused header. */
export const REFUSED: readonly string[] = [...COLLIN, ...GENEVA, ...OTHER_BAD];
