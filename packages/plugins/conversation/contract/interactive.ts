/**
 * THE ONE PART WHOSE AUTHOR'S CODE RUNS: a fence ` ```interactive title="…" `, written like every other part of Durian Markdown, for what a reader
 * shall change with their own hand (a slider that redraws bars). Durian knows such a part only as something a page refers to, so the fence is ours: it is
 * renamed before Durian reads the text ({@link ownFences}) and carried through it as data.
 *
 * The body has Durian's own four sections, each opened by a line of its own:
 *
 *   @html       the markup
 *   @css        the styles
 *   @script     what runs
 *   @fallback   optional: the words that stand there where it does not run
 *
 * Both halves read it here: the app draws it (`app/hypermedia/interactive-part.tsx`), `fy render check` says why one would be shown as code.
 */
import { DURIAN_FENCE, durianFences } from './durian-fences.ts';
import { INTERACTIVE_BLOCK_NAME, INTERACTIVE_WORD } from './interactive-name.ts';

/** The most one part may weigh, in bytes of UTF-8: far more than a page of its own needs. */
const MAX_INTERACTIVE_BYTES = 200 * 1024;

/** Renames, in `lines`, every fence of a part that is ours; true when there was one. Line numbers do not move. */
export function ownFences(lines: string[]): boolean {
  let any = false;
  for (const { open } of durianFences(lines)) {
    const parts = DURIAN_FENCE.exec(lines[open] ?? '');
    if (parts?.[3] !== INTERACTIVE_WORD) continue;
    const rest = parts[4] ?? '';
    lines[open] =
      `${parts[0].slice(0, parts[0].length - INTERACTIVE_WORD.length - rest.length)}${INTERACTIVE_BLOCK_NAME}${rest}`;
    any = true;
  }
  return any;
}

const SECTIONS = ['html', 'css', 'script', 'fallback'] as const;
type Section = (typeof SECTIONS)[number];
const SECTION_LINE = /^@(html|css|script|fallback)[ \t]*$/u;

export type InteractiveRead =
  | {
      readonly ok: true;
      /** The page the frame is given. */
      readonly page: string;
      readonly fallback: string;
    }
  | { readonly ok: false; readonly reason: string };

/** One part's body, read. Total: it never throws, and runs nothing. */
export function readInteractive(body: string): InteractiveRead {
  if (new TextEncoder().encode(body).length > MAX_INTERACTIVE_BYTES)
    return { ok: false, reason: 'an interactive part holds at most 200 KiB' };
  const held: Record<Section, string[]> = { html: [], css: [], script: [], fallback: [] };
  let section: Section | undefined;
  for (const line of body.split('\n')) {
    const opened = SECTION_LINE.exec(line)?.[1] as Section | undefined;
    if (opened !== undefined) section = opened;
    else if (section !== undefined) held[section].push(line);
    else if (line.trim() !== '')
      return { ok: false, reason: 'an interactive part begins with a line @html, @css, @script or @fallback' };
  }
  const { html, css, script, fallback } = Object.fromEntries(
    SECTIONS.map(name => [name, held[name].join('\n').trim()]),
  ) as Record<Section, string>;
  if (html === '' && script === '')
    return { ok: false, reason: 'an interactive part needs its markup under @html, or a script under @script' };
  return {
    ok: true,
    page: [css === '' ? '' : `<style>${css}</style>`, html, script === '' ? '' : `<script>${script}</script>`].join(''),
    fallback,
  };
}
