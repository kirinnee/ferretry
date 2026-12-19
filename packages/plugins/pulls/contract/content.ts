/**
 * One Markdown file of a PR as it was before and after (P13): `GET /v1/pulls/:project/:repo/:number/content?side=&path=`.
 * The daemon reads GitHub's contents API at the PR's base commit (`base`) or head commit (`head`) with the project's
 * account; the app never holds a token. The text is private code, so it is read on demand and never stored on disk
 * beyond the cache the rest of this plugin already keeps.
 */
import { z } from 'zod';

/** The most one side may be before the app says "too large to render" and shows the raw diff only. */
export const MAX_CONTENT_BYTES = 1024 * 1024;

export const CONTENT_SIDES = ['base', 'head'] as const;
export type ContentSide = (typeof CONTENT_SIDES)[number];

/** A path the rendered view applies to: Markdown by its extension. */
export const isMarkdownPath = (path: string): boolean => /\.(?:md|markdown|mdx)$/iu.test(path);

/**
 * A repository path the content route will read: relative, forward slashes only, no `.`/`..`/empty segment, no control
 * character, and Markdown. Anything else is refused before GitHub is asked.
 */
export function isReadablePath(path: string): boolean {
  if (path === '' || path.length > 4096 || !isMarkdownPath(path)) return false;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: a control character in a path is exactly what is refused
  if (/[\u0000-\u001f\u007f\\]/u.test(path) || path.startsWith('/')) return false;
  return path.split('/').every(part => part !== '' && part !== '.' && part !== '..');
}

/**
 * What one side holds. `absent`: there is no such file at that commit (an added file has no `base`, a deleted one no
 * `head`). `too_large`: more than {@link MAX_CONTENT_BYTES}, so no text is sent. `unreadable`: not a plain text file
 * (a directory, a link, a submodule, or bytes that are not UTF-8).
 */
export const PullContentAnswerSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('text'), text: z.string().max(MAX_CONTENT_BYTES), sha: z.string().max(64) }),
  z.strictObject({ kind: z.literal('too_large'), size: z.number().int().nonnegative() }),
  z.strictObject({ kind: z.literal('absent') }),
  z.strictObject({ kind: z.literal('unreadable') }),
]);
export type PullContentAnswer = z.infer<typeof PullContentAnswerSchema>;
