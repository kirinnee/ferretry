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
 *
 * This file holds parts 5-8 of the 8 and the claims about one part; `hypermedia-csp.visual.test.ts` holds the fixture count and parts 1-4.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import {
  bundleInputs,
  BUILD_CWD,
  drawPart,
  exercise,
  expectClean,
  installScene,
  ledger,
  open,
  PARTS,
  removeScene,
} from './support/hypermedia-csp-kit.ts';
import { scanForHtmlSinks } from './support/sink-scan.ts';

beforeAll(installScene, 300_000);
afterAll(removeScene);

describe('Durian’s fixtures inside a transcript, under the real policy', () => {
  // The 91 fixtures are split into PARTS tests (every PARTS-th fixture each); a fixture has its own context and page. The tests are
  // `it.concurrent`, so they overlap and the file takes the time of one part, and a failure names its fixtures. No fixture is dropped:
  // every fixture is in exactly one part, each is still drawn in its own real Chromium page and judged by the same `expectClean`.
  for (const part of [4, 5, 6, 7])
    it.concurrent(`draws its part ${part + 1} of ${PARTS} of the fixtures with 0 CSP violations, 0 Trusted Types errors, 0 off-origin requests and no live author node`, async () => {
      await drawPart(part);
    }, 300_000);
});

describe('a mermaid part is drawn by our sandbox renderer', () => {
  it('appears as an <img src="data:image/svg+xml…"> made in OUR frame, with no author svg or script in the page', async () => {
    const mid = ledger.length;
    const visit = await open('fixture=format/09-diagram.dh.md');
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
    const inputs = bundleInputs.map(path => path.replace(/\\/gu, '/'));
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
    const own = bundleInputs.filter(path =>
      /durian-hypermedia[^/]*\/(?:node_modules\/durian-hypermedia\/)?src\//u.test(path),
    );
    expect(own.length).toBeGreaterThan(10);
    // The metafile's paths are relative to the cwd the build ran in (BUILD_CWD), and a file that cannot be read rejects.
    const scan = await scanForHtmlSinks(own, BUILD_CWD);
    expect({ scanned: scan.scanned, inMetafile: own.length }).toEqual({ scanned: own.length, inMetafile: own.length });
    expect(scan.hits).toEqual([]);
  });
});

describe('a message is read in the Durian worker, under the real policy', () => {
  /** Records every animation frame and a 10 ms timer on the MAIN thread, from before the page's own script. */
  const PROBE = `(() => {
    const frames = [];
    let last = performance.now();
    const tick = () => { const now = performance.now(); frames.push(now - last); last = now; requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
    const timers = [];
    setInterval(() => timers.push(performance.now()), 10);
    window.__probe = { frames, timers };
  })();`;

  const SLOW_TEXT = '# Slow\n\nFY-SLOW-PARSE and some words.';

  // `it.serial`: it reads the page's own frame and timer gaps, which other pages drawing at the same time would stretch.
  it.serial(
    'ends a parse that never returns: the message is plain text with a note within the budget, and the page never stops',
    async () => {
      const visit = await open('text=', { slow: true, init: PROBE });
      try {
        const outcome = await visit.page.evaluate(
          text =>
            new Promise<{ ms: number; reason: string | null; plain: string | null; note: string | null }>(resolve => {
              // What is measured is what happens from here: the page's own start-up is not the parse's.
              const probe = (window as unknown as { __probe: { frames: number[]; timers: number[] } }).__probe;
              probe.frames.length = 0;
              probe.timers.length = 0;
              const started = performance.now();
              (window as unknown as { fyStream: (text: string) => void }).fyStream(text);
              const look = (): void => {
                const note = document.querySelector<HTMLElement>('[data-fy-plain-note]');
                if (note === null) {
                  setTimeout(look, 5);
                  return;
                }
                resolve({
                  ms: performance.now() - started,
                  reason: note.getAttribute('data-fy-plain-note'),
                  plain: document.querySelector('pre.fy-hm-plain')?.textContent ?? null,
                  note: note.textContent,
                });
              };
              look();
            }),
          SLOW_TEXT,
        );
        // The worker starts, says ready, is asked, and is ended at the 500 ms budget: ~500 ms plus the worker's start.
        expect(outcome.ms).toBeLessThan(1000);
        expect(outcome.ms).toBeGreaterThan(450);
        expect(outcome).toMatchObject({ reason: 'slow', plain: SLOW_TEXT, note: 'shown as plain text' });
        // The main thread never stopped: no frame, and no 10 ms timer, waited a long time for the thread.
        const probe = await visit.page.evaluate(() => {
          const { frames, timers } = (window as unknown as { __probe: { frames: number[]; timers: number[] } }).__probe;
          const gaps = timers.slice(1).map((time, index) => time - (timers[index] ?? time));
          return {
            frames: frames.length,
            worstFrame: Math.max(...frames),
            timers: timers.length,
            worstTimer: Math.max(...gaps),
          };
        });
        expect(probe.frames).toBeGreaterThan(5);
        expect(probe.worstFrame).toBeLessThan(250);
        expect(probe.worstTimer).toBeLessThan(250);
        expect(await visit.report()).toEqual({ csp: [], trustedTypes: [], errors: [], foreign: [] });
      } finally {
        await visit.close();
      }
    },
    60_000,
  );
});
