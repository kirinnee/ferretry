/**
 * A Find cursor: opaque to a client, which passes it back as given. It holds where the page after starts, the index copy
 * it was made from, and a mark of the search that made it, so one from another search is refused instead of silently
 * paging the wrong rows.
 */
import type { FindPosition, FindSearch } from './port.ts';

type FindAfter = FindPosition & { readonly epoch: string };

/** FNV-1a over everything that changes which rows a search holds: enough to catch a mistake, which is all it is for. */
const mark = (search: FindSearch): number => {
  const text = JSON.stringify([search.q, search.kind, search.list, search.installedOnly, search.includeYours]);
  let hash = 0x811c9dc5;
  for (let at = 0; at < text.length; at += 1) hash = Math.imul(hash ^ text.charCodeAt(at), 0x01000193);
  return hash >>> 0;
};

export function encodeFindCursor(search: FindSearch, after: FindAfter): string {
  const json = JSON.stringify([mark(search), after.epoch, after.group, after.tier, after.sort, after.id]);
  const bytes = String.fromCharCode(...new TextEncoder().encode(json));
  return btoa(bytes).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

/** The position `cursor` names, or undefined when this search did not issue it. */
export function decodeFindCursor(search: FindSearch, cursor: string): FindAfter | undefined {
  let parsed: unknown;
  try {
    const bytes = atob(cursor.replaceAll('-', '+').replaceAll('_', '/'));
    parsed = JSON.parse(new TextDecoder().decode(Uint8Array.from(bytes, char => char.charCodeAt(0))));
  } catch {
    return undefined;
  }
  if (!Array.isArray(parsed) || parsed.length !== 6) return undefined;
  const [made, epoch, group, tier, sort, id] = parsed as readonly unknown[];
  if (made !== mark(search) || typeof epoch !== 'string' || epoch.length === 0 || epoch.length > 128) return undefined;
  if (group !== 0 && group !== 1) return undefined;
  if (tier !== 0 && tier !== 1 && tier !== 2) return undefined;
  if ((search.installedOnly && group !== 0) || (search.q === '' && tier !== 0)) return undefined;
  if (typeof sort !== 'string' || sort.length > 200 || typeof id !== 'string' || !/^fit_[A-Za-z0-9_-]{22}$/u.test(id))
    return undefined;
  return { epoch, group, tier, sort, id };
}
