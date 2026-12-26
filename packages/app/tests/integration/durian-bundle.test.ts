/**
 * r12 H1 — THE DURIAN DEPENDENCY AND ITS BUILD SEAM (the assertions that must be red on a base with no seam).
 *
 * `durian-markdown` is a git dependency pinned to a tag AND its commit. Its `dist/` is built by a `prepare`
 * script, and Ferretry installs with `--ignore-scripts` (nix/ferretry.nix), so the package arrives as source and the
 * bundle must read that source (the `bun` export condition) and build the stylesheet itself. This file proves, on the
 * real installed package and a real Vite build:
 *   1. the install is exactly v0.12.0 at its pinned commit, and `prepare` did not run (no `dist/`);
 *   2. nothing the package installs for the parts we do not draw is in the build, in any chunk;
 *   3. a chunk holds Durian's `VERSION` 0.12.0;
 *   4. the stylesheet is built, scoped under `.dh-doc`, with only the sheets of what is drawn.
 * The plugin under test is the one the app's REAL `vite.config.ts` registers (found there by name), so the seam that
 * ships is the seam that is proved.
 */
import { beforeAll, describe, expect, it } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import type { Plugin, Rollup } from 'vite';
import { build } from 'vite';
import viteConfig from '../../vite.config.ts';

const WORKSPACE = join(import.meta.dir, '../../../..');
const CONVERSATION = join(WORKSPACE, 'packages/plugins/conversation');
const ENTRY = join(CONVERSATION, 'tests/fixtures/hypermedia-bundle-entry.ts');

/** What the owner approved: durian-markdown v0.12.0 (signed tag object cde51832a6dd99555a3b970444f1bff1f8266dda), MIT. */
const PINNED_COMMIT = '56613efea79a7ab231654dfc2b1debee4b513e94';
/** The SHA-512 of the tarball of that commit, as Bun recorded it: the bytes, not only the name. */
const PINNED_INTEGRITY =
  'sha512-OGL2BQ0UmpQDSHa4zgbrrqKNgr90iZnRFkHAK5+tA2yyg9JMckreqixq91PrmJM9m2Q8bWgLEy6bZQPNyCpQIQ==';

/** What the package installs for its other parts (a PDF reader with a native canvas, a video player, a graph and a maths engine …). None of it is ours to ship. */
const NEVER_SHIPPED = [
  ...['@napi-rs/canvas', 'pdfjs-dist', 'hls.js', 'lottie-web', 'cytoscape', 'katex', 'd3-sankey', 'three'],
  ...['chart.js', 'dompurify', 'mermaid', 'leaflet', 'maplibre-gl', 'kokoro-js', '@googlemaps/js-api-loader'],
];

/** The Durian build plugin, taken from the shell's own config: registered there, or this file fails. */
const durianPlugin = (viteConfig.plugins as readonly { name?: string }[]).find(
  p => p.name === 'fy-durian-markdown',
) as Plugin;

const installed = dirname(createRequire(join(CONVERSATION, 'package.json')).resolve('durian-markdown/package.json'));

describe('the pinned install', () => {
  it('is v0.12.0, MIT, and records its commit in the lockfile', () => {
    const manifest = JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8')) as {
      version: string;
      license: string;
    };
    expect(manifest.version).toBe('0.12.0');
    expect(manifest.license).toBe('MIT');
    const lock = readFileSync(join(WORKSPACE, 'bun.lock'), 'utf8');
    const line = lock.split('\n').find(l => l.includes('"durian-markdown@'));
    expect(line).toBeDefined();
    // Bun records a git dependency's resolved commit (short or full) in the lock entry: a moved tag cannot move it.
    expect(line).toContain(`#${PINNED_COMMIT.slice(0, 7)}`);
    expect(line).toContain(PINNED_INTEGRITY);
  });

  it('names the full commit in the manifest, never a moving tag or range', () => {
    const own = JSON.parse(readFileSync(join(CONVERSATION, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>;
    };
    expect(own.dependencies['durian-markdown']).toBe(`github:ProtoDurian/durian-markdown#${PINNED_COMMIT}`);
  });

  it('did not run `prepare`: no dist/ (installs use --ignore-scripts), and the package is never trusted to', () => {
    expect(existsSync(join(installed, 'dist'))).toBe(false);
    const root = JSON.parse(readFileSync(join(WORKSPACE, 'package.json'), 'utf8')) as {
      trustedDependencies?: string[];
    };
    expect(root.trustedDependencies ?? []).not.toContain('durian-markdown');
  });
});

describe('one Vite build of the renderer entry', () => {
  let chunks: Rollup.OutputChunk[] = [];
  let assets: Rollup.OutputAsset[] = [];

  beforeAll(async () => {
    const result = (await build({
      configFile: false,
      root: CONVERSATION,
      logLevel: 'silent',
      mode: 'production',
      plugins: [durianPlugin],
      build: {
        write: false,
        // Unminified so the library banners and identifiers the assertions read survive.
        minify: false,
        target: 'es2022',
        rollupOptions: { input: ENTRY },
      },
    })) as Rollup.RollupOutput | Rollup.RollupOutput[];
    const outputs = (Array.isArray(result) ? result : [result]).flatMap(r => r.output);
    chunks = outputs.filter((o): o is Rollup.OutputChunk => o.type === 'chunk');
    assets = outputs.filter((o): o is Rollup.OutputAsset => o.type === 'asset');
  }, 240_000);

  const count = (pattern: RegExp): number => chunks.filter(c => pattern.test(c.code)).length;

  it('holds nothing the package installs for the parts that are not drawn, in any chunk', () => {
    const modules = chunks.flatMap(chunk => Object.keys(chunk.modules));
    expect(modules.some(path => path.includes('/durian-markdown/src/document.ts'))).toBe(true);
    const shipped = NEVER_SHIPPED.filter(name => modules.some(path => path.includes(`/node_modules/${name}/`)));
    expect(shipped).toEqual([]);
    // Durian's own text diff (and its `diff` 9) is the diff part's; the older `diff` in the build is the code highlighter's, as always.
    expect(modules.filter(path => path.endsWith('/durian-markdown/src/core/textdiff.ts'))).toEqual([]);
  });

  it('holds the chunk with Durian VERSION 0.12.0', () => {
    // `VERSION` is a constant the bundler inlines, so the chunk is the one holding the version AND Durian's parser.
    expect(count(/"0\.12\.0"[\s\S]*registeredBlocks|registeredBlocks[\s\S]*"0\.12\.0"/u)).toBe(1);
  });

  it('builds the stylesheet from source, scoped under .dh-doc', () => {
    const css = assets.filter(a => a.fileName.endsWith('.css')).map(a => String(a.source));
    expect(css.length).toBe(1);
    expect(css[0]).toContain('.dh-doc');
    // The parts we draw, none of the others, and no font face (it named fonts of the reader's machine).
    expect(css[0]).toContain('.glossary-term');
    expect(css[0]).toContain('.refs-item');
    expect(css[0]).not.toMatch(/\.(?:gantt|kd-fun|pdfv)\b|@font-face/u);
    expect(css[0]).not.toMatch(/^\s*(?:html|body|:root)\s*[,{]/mu);
  });
});
