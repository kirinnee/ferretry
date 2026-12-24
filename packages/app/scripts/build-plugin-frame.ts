/**
 * Writes `public/plugin-frame.html`: the static shell a walled plugin frame runs (docs/code-plugins.md, docs/security.md §
 * Plugins from a daemon). It is the MCP Apps frame kind with one deliberate difference, said here once: `script-src`
 * also admits `blob:`, because the half's code is one built file the shell imports from a blob URL it makes itself from
 * the bytes the parent sent. Everything else is the same: no `'self'`, no `'unsafe-eval'`, no network, no forms, no
 * `base`, and an opaque origin (the parent's `sandbox="allow-scripts"` and the response header).
 *
 * The contract is checked HERE, in the build path every deploy runs, because a violation must stop the build and not turn
 * into a fake green somewhere else.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFaceShell } from './build-face-shell.ts';
import { FY_RENDER_HTML_KIT_CSS } from '../src/fy-render/html-kit.ts';

const here = dirname(fileURLToPath(import.meta.url));

export const PLUGIN_FRAME_POLICY = [
  "default-src 'none'",
  "script-src 'unsafe-inline' blob:",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'media-src data: blob:',
  'font-src data:',
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join('; ');

const escapeForInlineScript = (source: string): string => source.replace(/<\/(script)/giu, '<\\/$1');

const document = (bootstrap: string): string => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta http-equiv="Content-Security-Policy" content="${PLUGIN_FRAME_POLICY}" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <meta name="robots" content="noindex" />
    <title>Plugin</title>
    <style>${FY_RENDER_HTML_KIT_CSS}</style>
    <style>
      html,
      body {
        margin: 0;
        background: transparent;
      }
    </style>
  </head>
  <body>
    <script>${bootstrap}</script>
  </body>
</html>
`;

/** The build-time stop: the policy is exact and the markup around the script fetches nothing. */
export const assertPluginFrameContract = (shell: string): void => {
  const policy = /<meta http-equiv="Content-Security-Policy" content="([^"]+)"/u.exec(shell)?.[1];
  if (policy !== PLUGIN_FRAME_POLICY) throw new Error('❌ the plugin frame does not carry its exact policy');
  for (const forbidden of ["'unsafe-eval'", "'self'", 'allow-same-origin'])
    if (policy.includes(forbidden)) throw new Error(`❌ the plugin frame policy gained ${forbidden}`);
  if (!shell.includes(FY_RENDER_HTML_KIT_CSS)) throw new Error('❌ the plugin frame lost the theme kit');
  if (/url\(|@import/iu.test(FY_RENDER_HTML_KIT_CSS)) throw new Error('❌ the theme kit names a resource');
  const markup = shell.replace(/<script>[\s\S]*<\/script>/u, '').replace(FY_RENDER_HTML_KIT_CSS, '');
  if (
    /<script[^>]+src=/iu.test(markup) ||
    /<link[^>]/iu.test(markup) ||
    /\bhref=/iu.test(markup) ||
    /\bsrc=/iu.test(markup)
  )
    throw new Error('❌ the plugin frame carries a linked resource the frame would have to fetch');
};

export const buildPluginFrame = async (directory: string): Promise<string> => {
  const result = await Bun.build({
    entrypoints: [resolve(here, 'plugin-frame-shell/bootstrap.ts')],
    format: 'iife',
    minify: true,
    splitting: false,
    target: 'browser',
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  if (!result.success) throw new Error(`❌ the plugin frame did not build:\n${result.logs.join('\n')}`);
  const [artifact] = result.outputs;
  if (artifact === undefined) throw new Error('❌ the plugin frame produced no output');
  const shell = document(escapeForInlineScript(await artifact.text()));
  assertPluginFrameContract(shell);
  await mkdir(directory, { recursive: true });
  const target = resolve(directory, 'plugin-frame.html');
  await writeFile(target, shell, 'utf8');
  return target;
};

if (import.meta.main) {
  const written = await buildPluginFrame(resolve(here, '../public'));
  console.log(`✅ ${written}`);
  console.log(`✅ ${await writeFaceShell(resolve(here, '../public'))}`);
}
