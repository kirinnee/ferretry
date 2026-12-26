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
 * This file holds the fixture count and parts 1-4 of the 8; `hypermedia-csp-more.visual.test.ts` holds parts 5-8 and the claims about one part.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { drawPart, FIXTURES, installScene, PARTS, removeScene } from './support/hypermedia-csp-kit.ts';

beforeAll(installScene, 300_000);
afterAll(removeScene);

describe('Durian’s fixtures inside a transcript, under the real policy', () => {
  it('has the 91 fixtures of the pinned version (73 of the format, 18 hostile) (a bump that adds or drops one is a review)', () => {
    expect(FIXTURES.filter(f => f.name.startsWith('format/')).length).toBe(73);
    expect(FIXTURES.filter(f => f.name.startsWith('hostile/')).length).toBe(18);
  });

  // The 91 fixtures are split into PARTS tests (every PARTS-th fixture each); a fixture has its own context and page. The tests are
  // `it.concurrent`, so they overlap and the file takes the time of one part, and a failure names its fixtures. No fixture is dropped:
  // every fixture is in exactly one part, each is still drawn in its own real Chromium page and judged by the same `expectClean`.
  for (const part of [0, 1, 2, 3])
    it.concurrent(`draws its part ${part + 1} of ${PARTS} of the fixtures with 0 CSP violations, 0 Trusted Types errors, 0 off-origin requests and no live author node`, async () => {
      await drawPart(part);
    }, 300_000);
});
