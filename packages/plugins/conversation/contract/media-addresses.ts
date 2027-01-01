/**
 * THE ADDRESSES OF A FERRET'S OWN FILES, as an author writes them in a part (`src=media:tap.mp3`) or in a picture (`![The bed](@shots/bed.png)`):
 * `media:` is its media folder, `@` a path in its folder. Durian hands such an address to the host's reader alone and never puts it into the page.
 * The parser, the renderer and `fy render check` are given this one list; Durian keys its settings on its identity.
 */
export const MEDIA_PREFIXES: readonly string[] = ['media:', '@'];

/** A step out of the folder, an empty step, or a path from the root of the computer. The daemon refuses them too; here nothing is asked at all. */
const LEAVES = /(?:^|\/)\.{0,2}(?:\/|$)|\\/u;

/** The file an address names, or `null` when it names none of the ferret's. A path in its folder may begin with `./`, or be the whole one inside it. */
export function mediaAddress(url: string): { readonly folder: 'media' | 'workspace'; readonly path: string } | null {
  const address = url.trim();
  if (/^media:/iu.test(address)) {
    const path = address.slice('media:'.length);
    return LEAVES.test(path) ? null : { folder: 'media', path };
  }
  const path = address.startsWith('@') ? address.slice(1) : '';
  return path === '' ? null : { folder: 'workspace', path };
}
