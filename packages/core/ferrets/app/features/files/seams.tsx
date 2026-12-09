/**
 * What the file viewer takes from `@ferretry/app` (the shared highlighter and Markdown renderer) plus the two small
 * stand-ins the app does not export. Every one is a SAFER subset: a language the registry does not know, or a file over
 * the highlighter's size cap, shows as the daemon's text escaped by React — never more.
 *
 * `highlightToHtml` and `Markdown` are the app's own, re-exported so the viewer has one import seam. The highlighter skips
 * a file over 60,000 characters and runs on the main thread; the planned reader plugin replaces this view.
 *
 * GAP(app: langFromPath): the extension table lives in the Conversation plugin (`tool-extract.ts`), which core may not
 * import. `langFromPath` below mirrors it, filtered to ids the app registry knows; the reader plugin replaces it.
 * GAP(app: ExternalLink): today's `features/browser/external-link.tsx` (the "Open links in" setting) is not exported yet;
 * a preview's Open is a plain new-tab anchor.
 */
import { highlightToHtml, isKnownLanguage, Markdown } from '@ferretry/app';
import type { AnchorHTMLAttributes } from 'react';

export { highlightToHtml, Markdown };

/** Filename extension to a highlight.js language id. Mirrors `EXTENSION_LANGUAGES` in the Conversation plugin's `tool-extract.ts`. */
const EXTENSION_LANGUAGES: Readonly<Record<string, string>> = {
  ts: 'typescript',
  tsx: 'typescript',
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

/** The highlighter language for a path, or `undefined` for plain text. Never auto-detects. */
export const langFromPath = (path?: string): string | undefined => {
  if (!path) return undefined;
  const base = path.split(/[/\\]/).pop() ?? path;
  const lang = /^dockerfile$/i.test(base)
    ? 'dockerfile'
    : EXTENSION_LANGUAGES[base.includes('.') ? (base.split('.').pop() ?? '').toLowerCase() : ''];
  return isKnownLanguage(lang) ? lang : undefined;
};

/** An outward link: a real anchor that opens a new tab and hands the opened page nothing of this one. */
export const ExternalLink = (props: AnchorHTMLAttributes<HTMLAnchorElement>) => (
  <a {...props} target="_blank" rel="noopener noreferrer" />
);
