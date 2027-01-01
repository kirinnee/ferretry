/**
 * Builds the two static documents code runs in, into `public/` (neither is committed):
 *   - `fy-render-html.html`  the shell of an interactive part: a ferret's own page runs in it
 *   - `mcp-app.html`         the shell of an MCP App: a third party's page runs in it
 *
 * Each is one file with its bootstrap inside: a frame with `default-src 'none'` may fetch nothing, not even from this origin.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { FY_RENDER_HTML_KIT_CSS } from '../src/fy-render/html-kit.ts';

const packageRoot = resolve(import.meta.dir, '..');
const shellDirectory = resolve(packageRoot, 'scripts/fy-render-shell');
const publicDirectory = resolve(packageRoot, 'public');

export interface FyRenderShellArtifacts {
  /** The shell of an interactive part: author code runs here, under its own policy. */
  readonly html: string;
  /** The MCP Apps shell: third-party app code runs here, in the same frame kind. */
  readonly mcpApp: string;
}

/** The two names under a directory: `public/` for the app, a private one for a test, so two builds never write the same path. */
const artifactsIn = (directory: string): FyRenderShellArtifacts => ({
  html: resolve(directory, 'fy-render-html.html'),
  mcpApp: resolve(directory, 'mcp-app.html'),
});

const build = async (entry: string): Promise<string> => {
  const result = await Bun.build({
    entrypoints: [resolve(shellDirectory, entry)],
    format: 'iife',
    minify: true,
    // No splitting: a chunk would be a request, and the frame may make none.
    splitting: false,
    target: 'browser',
  });
  if (!result.success) throw new Error(`❌ ${entry} did not build:\n${result.logs.join('\n')}`);
  const [artifact] = result.outputs;
  if (artifact === undefined) throw new Error(`❌ ${entry} produced no output`);
  return await artifact.text();
};

/**
 * `</script` inside the bootstrap would close the element early. Breaking it
 * with a backslash is inert in JavaScript — the sequence only ever occurs inside
 * a string or regex literal, where `<\/script` means the same thing — and the
 * hash is taken AFTER this substitution because the HTML parser does not undo
 * it: the script element's text really does contain the backslash.
 */
const escapeForInlineScript = (source: string): string => source.replace(/<\/(script)/gi, '<\\/$1');

/**
 * The policy of both shells.
 *
 * Each exists to run code somebody else wrote, so its `script-src` cannot be
 * a list of build-time hashes: it is `'unsafe-inline'`, which also covers the
 * bootstrap. Everything else is closed. `default-src 'none'` and an explicit
 * `connect-src 'none'` refuse fetch, XHR, WebSocket, EventSource and beacons;
 * no `frame-src`, `worker-src` or `object-src` is granted, so they fall back to
 * `'none'`; images, media and fonts may come only from `data:` and `blob:` —
 * what a self-contained page can carry inside itself. `form-action 'none'` and
 * `base-uri 'none'` are stated because they do not fall back to `default-src`.
 * There is no `'unsafe-eval'`: a page that needs `eval` is not an illustration.
 *
 * What this policy does NOT govern is navigation, prerender and WebRTC — the
 * measured residual `docs/hypermedia.md` states. The frame's opaque origin
 * is what keeps the app's storage, document and tokens out of reach; this policy
 * is what keeps ordinary requests out of the frame.
 */
const HTML_SHELL_POLICY = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'media-src data: blob:',
  'font-src data:',
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join('; ');

const htmlShellDocument = (bootstrap: string): string => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta http-equiv="Content-Security-Policy" content="${HTML_SHELL_POLICY}" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <meta name="robots" content="noindex" />
    <title>fy-render interactive page</title>
    <!-- The app's look (packages/app/src/fy-render/html-kit.ts): a transparent root, element defaults and the
         .fy-* components, in @layer fy so every author rule beats it. Tokens arrive at runtime. -->
    <style>${FY_RENDER_HTML_KIT_CSS}</style>
  </head>
  <body>
    <script>${bootstrap}</script>
  </body>
</html>
`;

/**
 * The MCP Apps shell. Its CONTENT policy is exactly the `html` shell's — the same frame kind, by decision — but it
 * carries no theme kit: an app brings its own styles, and the host sends only a colour scheme, a size and a locale.
 */
const mcpAppShellDocument = (bootstrap: string): string => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta http-equiv="Content-Security-Policy" content="${HTML_SHELL_POLICY}" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <meta name="robots" content="noindex" />
    <title>MCP app</title>
    <style>
      html,
      body {
        background: transparent;
      }
    </style>
  </head>
  <body>
    <script>${bootstrap}</script>
  </body>
</html>
`;

/** The same for the MCP Apps shell, which carries no kit. */
const assertMcpAppShellContract = (shell: string): void => {
  const policy = /<meta http-equiv="Content-Security-Policy" content="([^"]+)"/u.exec(shell)?.[1];
  if (policy !== HTML_SHELL_POLICY) throw new Error('❌ the mcp-app shell does not carry its exact policy');
  for (const forbidden of ["'unsafe-eval'", "'self'", 'http:', 'https:', 'allow-same-origin'])
    if (shell.includes(forbidden)) throw new Error(`❌ the mcp-app shell gained ${forbidden}`);
  if (/<script[^>]+src=/iu.test(shell)) throw new Error('❌ the mcp-app shell carries an external script source');
  if (/<link[^>]/iu.test(shell) || /\bhref=/iu.test(shell))
    throw new Error('❌ the mcp-app shell carries a linked resource the frame would have to fetch');
};

/** What the shell of an interactive part must keep: a violation stops the build. */
const assertHtmlShellContract = (shell: string): void => {
  const policy = /<meta http-equiv="Content-Security-Policy" content="([^"]+)"/u.exec(shell)?.[1];
  if (policy !== HTML_SHELL_POLICY) throw new Error('❌ the html shell does not carry its exact policy');
  for (const forbidden of ["'unsafe-eval'", "'self'", 'http:', 'https:', 'allow-same-origin'])
    if (shell.includes(forbidden)) throw new Error(`❌ the html shell gained ${forbidden}`);
  if (/<script[^>]+src=/iu.test(shell)) throw new Error('❌ the html shell carries an external script source');
  if (!shell.includes(FY_RENDER_HTML_KIT_CSS)) throw new Error('❌ the html shell lost the theme kit');
  if (/url\(|@import/iu.test(FY_RENDER_HTML_KIT_CSS)) throw new Error('❌ the theme kit names a resource');
  if (/<link[^>]/iu.test(shell) || /\bhref=/iu.test(shell))
    throw new Error('❌ the html shell carries a linked resource the frame would have to fetch');
};

/** Builds both shells into `directory`, and writes nothing unless both keep their rules. */
export const buildFyRenderShell = async (directory: string = publicDirectory): Promise<FyRenderShellArtifacts> => {
  const artifacts = artifactsIn(directory);
  const html = htmlShellDocument(escapeForInlineScript(await build('html-bootstrap.ts')));
  assertHtmlShellContract(html);
  const mcpApp = mcpAppShellDocument(escapeForInlineScript(await build('../mcp-app-shell/bootstrap.ts')));
  assertMcpAppShellContract(mcpApp);
  await mkdir(directory, { recursive: true });
  await writeFile(artifacts.html, html, 'utf8');
  await writeFile(artifacts.mcpApp, mcpApp, 'utf8');
  return artifacts;
};

if (import.meta.main) {
  const artifacts = await buildFyRenderShell();
  console.log(`✅ the shells of an interactive part and of an MCP App: ${artifacts.html}, ${artifacts.mcpApp}`);
}
