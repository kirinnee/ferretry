/**
 * ONE syntax-highlighting registry for the whole application.
 *
 * kteam learned this the expensive way: two call sites each pulled the
 * everything-bundle (`highlight.js/lib/common` in the code block, `lowlight`
 * again through rehype in the markdown renderer) — 303.6 KiB across 233 source
 * modules, most of it parsers this application can never ask for, because
 * `langFromPath` maps a fixed extension table and auto-detection is off by
 * design (it is slow, and it is wrong on logs and command output).
 *
 * So: `highlight.js/lib/core` plus exactly the language definitions that table
 * can return, registered once and shared. The ten a chat rarely shows are not in
 * the first load: `highlight-late.ts` is fetched when the first block of one is
 * drawn. Until it is here the block is plain text, then it takes its colours.
 *
 * WHAT MUST STAY TRUE:
 *   - a recognised fence or tool-result file is highlighted;
 *   - an unrecognised language renders as ESCAPED PLAIN TEXT, never raw HTML;
 *   - nothing is auto-detected.
 *
 * Adding a language is deliberate: add the extension to `EXTENSION_LANGUAGES`
 * (below) AND the definition here (or in `highlight-late.ts` and `LATE_NAMES`), or
 * the extension simply renders as plain text.
 */

import { useSyncExternalStore } from 'react';
import hljs from 'highlight.js/lib/core';
import bash from 'highlight.js/lib/languages/bash';
import c from 'highlight.js/lib/languages/c';
import cpp from 'highlight.js/lib/languages/cpp';
import css from 'highlight.js/lib/languages/css';
import diff from 'highlight.js/lib/languages/diff';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import go from 'highlight.js/lib/languages/go';
import ini from 'highlight.js/lib/languages/ini';
import java from 'highlight.js/lib/languages/java';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import markdown from 'highlight.js/lib/languages/markdown';
import nix from 'highlight.js/lib/languages/nix';
import plaintext from 'highlight.js/lib/languages/plaintext';
import python from 'highlight.js/lib/languages/python';
import rust from 'highlight.js/lib/languages/rust';
import sql from 'highlight.js/lib/languages/sql';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import yaml from 'highlight.js/lib/languages/yaml';

/** Every id `langFromPath` can return but the late ones, plus plaintext for explicit fences. Each
 *  definition registers its OWN aliases (ts/tsx, js/jsx, yml, py,
 *  html/svg, c++, docker, …), which is what makes markdown fences work without
 *  a second table to keep in sync. */
const LANGUAGES: Readonly<Record<string, Parameters<typeof hljs.registerLanguage>[1]>> = {
  bash,
  c,
  cpp,
  css,
  diff,
  dockerfile,
  go,
  ini,
  java,
  javascript,
  json,
  markdown,
  nix,
  plaintext,
  python,
  rust,
  sql,
  typescript,
  xml,
  yaml,
};

for (const [name, definition] of Object.entries(LANGUAGES)) hljs.registerLanguage(name, definition);

// Belt and braces for ids that reach us from a fence rather than from the
// extension table and are not aliases of their own definition.
hljs.registerAliases(['yml'], { languageName: 'yaml' });
hljs.registerAliases(['toml'], { languageName: 'ini' });
hljs.registerAliases(['patch'], { languageName: 'diff' });
hljs.registerAliases(['text', 'txt'], { languageName: 'plaintext' });
// ```shell and ```console are the two commonest fences in these transcripts and
// neither is a built-in alias of bash (highlight.js ships a separate `shell`
// grammar for prompt sessions, which is not worth a second parser here).
hljs.registerAliases(['shell', 'console', 'sh-session'], { languageName: 'bash' });

// Auto-detection is OFF: `highlightAuto` is never called from this module, and
// nothing else may import hljs directly.
hljs.configure({ ignoreUnescapedHTML: true });

/** Don't tokenize huge blobs — a 200KB log costs more than it reads. */
const MAX_HIGHLIGHT_CHARS = 60_000;

export const escapeHtml = (value: string): string =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/** The late languages by every name a fence may use: each id and the aliases its own definition registers (held by a test). */
const LATE_NAMES: ReadonlySet<string> = new Set(
  'csharp cs c# kotlin kt kts ktm ktx lua pluto perl pl pm php r ruby rb gemspec podspec thor irb scala scss swift'.split(
    ' ',
  ),
);
const isLate = (lang: string | undefined): boolean => lang !== undefined && LATE_NAMES.has(lang.toLowerCase());

/** How long after a fetch that failed the next block drawn may ask again: a block that is still being written draws many times a second. */
const ASK_AGAIN_MS = 30_000;
let askFrom = 0;
let lateHere = false;
const waiting = new Set<() => void>();

/**
 * Fetches and registers the late languages, once. A fetch that failed leaves the blocks plain and says nothing on screen. A block drawn
 * later asks again, but Chrome keeps a failed import until the page is reloaded (measured: `lazy-piece.tsx` of Conversation), so there the colours
 * come with the next opening of the app. An installed app has the file on the device and does not fetch it.
 */
const loadLateLanguages = (): void => {
  if (performance.now() < askFrom) return;
  askFrom = Number.POSITIVE_INFINITY;
  import('./highlight-late.ts').then(
    ({ LATE_LANGUAGES }) => {
      for (const [name, definition] of Object.entries(LATE_LANGUAGES)) hljs.registerLanguage(name, definition);
      lateHere = true;
      for (const redraw of [...waiting]) redraw();
    },
    error => {
      askFrom = performance.now() + ASK_AGAIN_MS;
      console.warn('ferretry: the colours of a language did not load', error);
    },
  );
};

export const isKnownLanguage = (lang?: string): boolean => Boolean(lang && (hljs.getLanguage(lang) || isLate(lang)));

/** The tokenizer itself, injectable so the "a parser threw" path is a test and
 *  not a hope: `ignoreIllegals` means production almost never takes it, which
 *  is exactly why it would rot unnoticed. */
export type Tokenizer = (code: string, lang: string) => string;

const highlightJs: Tokenizer = (code, lang) => hljs.highlight(code, { language: lang, ignoreIllegals: true }).value;

/**
 * Highlighted HTML for `code`, or null when this input must be rendered as
 * escaped plain text — no language, an unknown one, too big, or a parser that
 * threw. Callers treat null as "escape it", never as "insert raw".
 *
 * A late language that is not here yet is null too, and is fetched. A component
 * asks through {@link useHighlight}, which draws it again when it has come.
 */
export const highlightToHtml = (code: string, lang?: string, tokenize: Tokenizer = highlightJs): string | null => {
  if (!lang || code.length > MAX_HIGHLIGHT_CHARS) return null;
  if (!hljs.getLanguage(lang)) {
    if (isLate(lang)) loadLateLanguages();
    return null;
  }
  try {
    return tokenize(code, lang);
  } catch {
    return null;
  }
};

export type Highlight = (code: string, lang?: string) => string | null;
const withLate: Highlight = (code, lang) => highlightToHtml(code, lang);

const onLate = (redraw: () => void): (() => void) => {
  waiting.add(redraw);
  return () => waiting.delete(redraw);
};

/**
 * {@link highlightToHtml} for a component that draws `lang`. When a late language has come, the component draws again and gets
 * ANOTHER function, so a `useMemo` that names it computes again. A block of any other language is never drawn again for it.
 */
export const useHighlight = (lang: string | undefined): Highlight =>
  useSyncExternalStore(onLate, () => (lateHere && isLate(lang) ? withLate : highlightToHtml));

/** The language id a markdown fence declared (```ts → `ts`), if any. */
export const fenceLanguage = (className?: string): string | undefined => {
  const match = /(?:^|\s)language-([\w+#-]+)/.exec(className ?? '');
  return match?.[1]?.toLowerCase();
};

/**
 * Filename extension to a highlight.js language id: THE one table every surface reads (the transcript's tool rows, the
 * file viewer and the pull request diff). Undefined means "render as plain text": auto-detection stays off by design, it
 * is slow and it is wrong on logs and command output. Adding an entry is deliberate: the language must also be
 * registered above, or the extension simply renders as plain text.
 */
const EXTENSION_LANGUAGES: Readonly<Record<string, string>> = {
  ts: 'typescript',
  tsx: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  json: 'json',
  md: 'markdown',
  mdx: 'markdown',
  css: 'css',
  scss: 'scss',
  html: 'xml',
  xml: 'xml',
  svg: 'xml',
  sh: 'bash',
  bash: 'bash',
  zsh: 'bash',
  fish: 'bash',
  py: 'python',
  rb: 'ruby',
  go: 'go',
  rs: 'rust',
  java: 'java',
  kt: 'kotlin',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  cc: 'cpp',
  hpp: 'cpp',
  cs: 'csharp',
  php: 'php',
  yml: 'yaml',
  yaml: 'yaml',
  toml: 'ini',
  ini: 'ini',
  sql: 'sql',
  lua: 'lua',
  nix: 'nix',
  dockerfile: 'dockerfile',
  swift: 'swift',
  scala: 'scala',
  pl: 'perl',
  r: 'r',
  diff: 'diff',
  patch: 'diff',
};

/** The highlighter language for a path, from its extension (or the name `Dockerfile`) only; `undefined` is plain text. */
export const langFromPath = (path?: string): string | undefined => {
  if (!path) return undefined;
  const base = path.split(/[/\\]/).pop() ?? path;
  if (/^dockerfile$/i.test(base)) return 'dockerfile';
  const extension = base.includes('.') ? (base.split('.').pop() ?? '').toLowerCase() : '';
  const lang = EXTENSION_LANGUAGES[extension];
  return isKnownLanguage(lang) ? lang : undefined;
};
