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
  if (!Array.isArray(parsed)) return undefined;
  const [made, epoch, group, tier, sort, id] = parsed as readonly unknown[];
  if (made !== mark(search) || typeof epoch !== 'string') return undefined;
  if (typeof group !== 'number' || typeof tier !== 'number') return undefined;
  if (typeof sort !== 'string' || typeof id !== 'string') return undefined;
  return { epoch, group, tier, sort, id };
}
