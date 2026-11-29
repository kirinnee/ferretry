import type { BrowserStatus } from '../../contract/wire/browser.ts';
import type { ResolvedSurface } from './types.ts';

/** A listing's result: the rows the caller may see, and a sentence naming them. */
/** One page row of a status as the surface the checks read. */
export function surfaceOf(found: BrowserStatus['pages'][number]): ResolvedSurface {
  return {
    surface: 'browser',
    id: found.id,
    ...(found.name === undefined ? {} : { name: found.name }),
    ...(found.openedBy === undefined ? {} : { openedBy: found.openedBy }),
    ...(found.incognito === true ? { incognito: true } : {}),
    ...(found.openerId === undefined ? {} : { openerId: found.openerId }),
    ...(found.identity === undefined ? {} : { identity: found.identity }),
    url: found.url,
  };
}

/**
 * The host a page is on, as a standing rule's login domains name it (`github.com`, a port when there is one), or
 * `undefined` when there is none to read (`about:blank` inherits its opener's origin, so it may be any).
 */
export function hostOf(url: string | undefined): string | undefined {
  if (url === undefined) return undefined;
  try {
    return new URL(url).host.toLowerCase() || undefined;
  } catch {
    return undefined;
  }
}
