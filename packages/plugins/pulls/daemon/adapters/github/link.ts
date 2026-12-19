/** What a `Link` header says about the next page: nothing, a path to follow, or a `rel="next"` that cannot be followed. */
export type NextPage =
  | { readonly kind: 'none' }
  | { readonly kind: 'next'; readonly path: string }
  | { readonly kind: 'bad' };

/**
 * The `rel="next"` target of a `Link` header on `api.github.com`. A next link that does not parse, or that points
 * anywhere but the API host over https, is `bad` (a list still linking a page this reader cannot follow is not whole).
 */
export function nextPage(link: string | undefined): NextPage {
  if (link === undefined) return { kind: 'none' };
  for (const part of link.split(',')) {
    if (!/rel="?next"?/u.test(part)) continue;
    const match = /^\s*<([^>]{1,2048})>\s*;\s*rel="next"\s*$/u.exec(part);
    if (match?.[1] === undefined) return { kind: 'bad' };
    let url: URL;
    try {
      url = new URL(match[1]);
    } catch {
      return { kind: 'bad' };
    }
    // Only ever the API host over https: a `Link` that points anywhere else is not followed.
    if (url.protocol !== 'https:' || url.host !== 'api.github.com' || url.username !== '' || url.password !== '')
      return { kind: 'bad' };
    return { kind: 'next', path: `${url.pathname}${url.search}` };
  }
  return { kind: 'none' };
}

/** The path (and plain query) of a `Link` header's `rel="next"` target on `api.github.com`, or `undefined` when there is none or it is unusable. */
export const nextPagePath = (link: string | undefined): string | undefined => {
  const next = nextPage(link);
  return next.kind === 'next' ? next.path : undefined;
};
