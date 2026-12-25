/**
 * THE TWO THINGS DURIAN'S MARKDOWN RENDERER IMPORTS THAT NO MESSAGE USES. The renderer runs on the page; the Markdown READER does not
 * (the worker reads), yet since 0.7.0 the renderer imports it for one function, the plain text of a table's header, which it only hands
 * to a host's `Table` slot. We give none, so `vite-durian.ts` resolves that import, and the full-screen picture viewer (no picture is
 * ever drawn: `url-policy.ts`), to this file. markdown-it and its tables are then in the worker alone.
 */

/** The plain text of a table's header, for a slot this app does not set. */
export const inlineText = (): string => '';

/** The picture viewer, for a picture that is never drawn. */
export default function NoPictureViewer(): null {
  return null;
}
