/**
 * EVERY DURIAN PART UNDER THE APP'S REAL POLICY, in real Chromium (r12 H4).
 *
 * The page is served with the exact `Content-Security-Policy` `packages/app/public/_headers` gives the app (Trusted Types
 * included: `require-trusted-types-for 'script'`, three named policies), and holds the REAL `Transcript` over one fake
 * assistant message: each of Durian's 84 fixtures (66 of its format, 18 hostile; the plan said 81 at v0.1.0) in turn. For each, after every stepped
 * part is stepped and the first animation is opened in 3D, it measures:
 *   - 0 `securitypolicyviolation` events and 0 Trusted Types errors (the two are one event family, counted apart);
 *   - 0 uncaught errors and 0 requests to any origin but the scene's own (a `data:` / `blob:` URL is not a request out);
 *   - nothing the author wrote is a live element of the page: no `<script>`, no `<object>`/`<embed>`, no `<foreignObject>`,
 *     no `<iframe>` that is not one of OUR sandbox frames, no `on*` attribute, no `javascript:` / `data:` link;
 *   - every `<svg>` in the message is Durian's own chrome (an animation stage, an icon), never author markup.
 * And then the claims that are about one part: a ```mermaid part is `<img src="data:image/svg+xml…">` made by OUR sandbox
 * frame; Durian's in-page mermaid and its HTML-string sinks are not in the bundle; the 3D stage is a lazy chunk, fetched
 * when a reader opens a 3D view and not before; a context lost or WebGL unavailable falls back to the flat view.
 *
 * One phone, light. Chromium evidence is not Safari evidence.
 */
/**
 * SECOND HALF: quarters 3 and 4 of the fixtures, and the mermaid part (split out of hypermedia-csp.visual.test.ts, which it came from).
 *
 * The one file took 27 to 51 s on GitHub against the 30 s a test file may take, so its cases are shared over two files of about equal
 * seconds: this one and hypermedia-csp.visual.test.ts. Every case is kept, every assertion is the same, every case still runs in the real Chromium under the
 * real policy. Each file builds its own scene (`./support/hypermedia-csp-scene.ts`), so the two read nothing from each other and can run in any order.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { BUILD_CWD, expectClean, exercise, hypermediaCspScene, quarterCases } from './support/hypermedia-csp-scene.ts';
import { scanForHtmlSinks } from './support/sink-scan.ts';

const scene = hypermediaCspScene();
const { ledger } = scene;
beforeAll(scene.start, 300_000);
afterAll(scene.stop);

describe('Durian’s fixtures inside a transcript, under the real policy', () => {
  // Quarters 3 and 4 of 4 are here, 1 and 2 in hypermedia-csp.visual.test.ts: every fixture is drawn once.
  quarterCases(scene, [2, 3]);
});

describe('a mermaid part is drawn by our sandbox renderer', () => {
  it('appears as an <img src="data:image/svg+xml…"> made in OUR frame, with no author svg or script in the page', async () => {
    const mid = ledger.length;
    const visit = await scene.open('fixture=format/09-diagram.dh.md');
    try {
      await exercise(visit.page);
      const m = await visit.page.evaluate(() => {
        const box = document.querySelector('.dh-doc [data-dh-mermaid="host"]') as HTMLElement;
        return {
          images: [...box.querySelectorAll('img')].map(img => img.getAttribute('src')?.slice(0, 22)),
          inPageMermaid: document.querySelectorAll('.dh-doc [data-mermaid], .dh-doc .diagram.is-drawn svg:not(.lucide)')
            .length,
          // The compiled diagram is the image; the frame that made it is gone, and no frame of the author's is left.
          frames: box.querySelectorAll('iframe').length,
        };
      });
      expect(m.images.length).toBe(1);
      expect(m.images[0]).toBe('data:image/svg+xml,%3C');
      expect(m.inPageMermaid).toBe(0);
      expect(m.frames).toBe(0);
      // It was made in OUR frame: the sandbox shell and the pinned library were fetched, from the scene's own origin.
      const asked = ledger.slice(mid);
      expect(asked).toContain('/fy-render-sandbox.html');
      expect(asked).toContain('/fy-render-mermaid.js');
      await expectClean(visit, 'mermaid');
    } finally {
      await visit.close();
    }
  }, 60_000);

  it('is not Durian’s in-page mermaid: its part, mermaid and DOMPurify-for-diagrams are not in the bundle', () => {
    const inputs = scene.bundleInputs().map(path => path.replace(/\\/gu, '/'));
    // The package's own in-page mermaid part, and the library it loads.
    expect(
      inputs.filter(path =>
        /durian-hypermedia[^/]*\/(?:node_modules\/durian-hypermedia\/)?src\/react\/mermaid\.tsx$/u.test(path),
      ),
    ).toEqual([]);
    expect(inputs.filter(path => /\/node_modules\/(?:\.bun\/[^/]+\/node_modules\/)?mermaid\//u.test(path))).toEqual([]);
    // The host-drawn part, and the containers (`:::tabs`) that draw their body through the one renderer, ARE.
    expect(inputs.some(path => /src\/react\/mermaid-host\.tsx$/u.test(path))).toBe(true);
    expect(inputs.some(path => /src\/react\/containers\.tsx$/u.test(path))).toBe(true);
  });

  it('keeps every Durian source in the bundle free of an HTML-string sink, and reads every one of them', async () => {
    const own = scene
      .bundleInputs()
      .filter(path => /durian-hypermedia[^/]*\/(?:node_modules\/durian-hypermedia\/)?src\//u.test(path));
    expect(own.length).toBeGreaterThan(10);
    // The metafile's paths are relative to the cwd the build ran in (BUILD_CWD), and a file that cannot be read rejects.
    const scan = await scanForHtmlSinks(own, BUILD_CWD);
    expect({ scanned: scan.scanned, inMetafile: own.length }).toEqual({ scanned: own.length, inMetafile: own.length });
    expect(scan.hits).toEqual([]);
  });
});
