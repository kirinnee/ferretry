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
 * FIRST HALF: the fixture count, quarters 1 and 2 of the fixtures, and the Durian worker (split out of hypermedia-csp.visual.test.ts, which it came from).
 *
 * The one file took 27 to 51 s on GitHub against the 30 s a test file may take, so its cases are shared over two files of about equal
 * seconds: this one and hypermedia-csp-mermaid.visual.test.ts. Every case is kept, every assertion is the same, every case still runs in the real Chromium under the
 * real policy. Each file builds its own scene (`./support/hypermedia-csp-scene.ts`), so the two read nothing from each other and can run in any order.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { hypermediaCspScene, quarterCases } from './support/hypermedia-csp-scene.ts';

const scene = hypermediaCspScene();
beforeAll(scene.start, 300_000);
afterAll(scene.stop);

describe('Durian’s fixtures inside a transcript, under the real policy', () => {
  it('has the 91 fixtures of the pinned version (73 of the format, 18 hostile) (a bump that adds or drops one is a review)', () => {
    expect(scene.FIXTURES.filter(f => f.name.startsWith('format/')).length).toBe(73);
    expect(scene.FIXTURES.filter(f => f.name.startsWith('hostile/')).length).toBe(18);
  });

  // Quarters 1 and 2 of 4 are here, 3 and 4 in hypermedia-csp-mermaid.visual.test.ts: every fixture is drawn once.
  quarterCases(scene, [0, 1]);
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
      const visit = await scene.open('text=', { slow: true, init: PROBE });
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
