/**
 * A NEW HOME SHOWS AGENDA, BOARD AND TOPICS (owner, 26 Dec 2026: "All three on"), proved in a real Chromium over a real daemon, at 390 and 1280.
 *
 * The daemon is started on a home it MAKES (the rig's `workOn: false`: nothing turns Work on afterwards), one browser pairs with it, and the
 * app is opened on it. The page must offer Agenda, Board and Topics, and must not offer Loops (it stays off). The Plugins switches are not touched.
 * Off unless `FY_NEW_HOME=1` (it pairs a browser per case). Loopback only; the computer's name is invented.
 *
 *   FY_NEW_HOME=1 [FY_NEW_HOME_OUT=<folder>] bun test --config=bunfig.realworld.toml --timeout 3000000 packages/app/tests/realworld/new-home-work.realworld.test.ts
 */
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdirSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { realDaemonRegistry } from '../../../../scripts/test/two-release/real-release.ts';
import { sharedChromium } from '../support/browser/index.ts';
import { buildSite, serveSite } from './bad-network/site.ts';
import { VIEWPORTS, type Vp, boot, pair, sleep } from './dead-computer/rig.ts';

setDefaultTimeout(10 * 60_000);

const on = process.env.FY_NEW_HOME === '1';

describe.skipIf(!on)('a new home shows Agenda, Board and Topics', () => {
  const out = process.env.FY_NEW_HOME_OUT ?? join(tmpdir(), `new-home-${process.pid}`);
  mkdirSync(out, { recursive: true });
  for (const vp of ['390', '1280'] as Vp[])
    test(`at ${vp}: Agenda, Board and Topics are offered on the first open, Loops is not`, async () => {
      const registry = await realDaemonRegistry();
      const built = await buildSite('off');
      const site = serveSite(built.files);
      const siteOrigin = `http://127.0.0.1:${site.port}`;
      const computer = await boot({ name: 'Maple', version: '5.0.0', registry, workOn: false });
      const browser = await sharedChromium();
      const context = await browser.newContext({ ...VIEWPORTS[vp], serviceWorkers: 'allow' });
      try {
        const setup = await context.newPage();
        await pair(siteOrigin, setup, computer, out);
        await setup.close();
        const page = await context.newPage();
        await page.goto(`${siteOrigin}/app/`);
        // A machine nobody has set up opens its setup first; the person skips it, and the app itself is what is read.
        await page
          .getByRole('button', { name: 'Skip for now' })
          .click({ timeout: 60_000 })
          .catch(() => undefined);
        const names = async (): Promise<string[]> =>
          page.$$eval('a, button, [role="tab"], [role="link"]', nodes =>
            nodes.map(node =>
              `${node.getAttribute('aria-label') ?? ''} ${node.textContent ?? ''}`.replace(/\s+/gu, ' ').trim(),
            ),
          );
        const has = (all: readonly string[], word: string) =>
          all.some(entry => new RegExp(`\\b${word}\\b`, 'u').test(entry));
        const deadline = Date.now() + 60_000;
        let seen: string[] = [];
        while (Date.now() < deadline) {
          seen = await names();
          if (has(seen, 'Agenda') && has(seen, 'Board') && has(seen, 'Topics')) break;
          await sleep(500);
        }
        await page.screenshot({ path: join(out, `new-home-${vp}.png`) });
        process.stdout.write(`NEWHOME ${vp} ${JSON.stringify(seen.filter(entry => entry !== '').slice(0, 40))}\n`);
        expect(has(seen, 'Agenda'), `Agenda offered; the page offered: ${seen.slice(0, 30).join(' | ')}`).toBe(true);
        expect(has(seen, 'Board'), 'Board offered').toBe(true);
        expect(has(seen, 'Topics'), 'Topics offered').toBe(true);
        expect(has(seen, 'Loops'), 'Loops stays off').toBe(false);
        // Nothing waits for a yes: no "Review plugins.yaml", no Allow / Refuse, and the daemon's own record of the file is there.
        expect(
          seen.some(entry => /Review plugins\.yaml/u.test(entry)),
          'no review of plugins.yaml is offered',
        ).toBe(false);
        expect(
          seen.filter(entry => entry === 'Allow' || entry === 'Refuse'),
          'no Allow / Refuse',
        ).toEqual([]);
        const accepted = readdirSync(join(computer.daemon.home, 'state', 'kernel', 'accepted-config'));
        expect(
          accepted.some(name => name.includes('plugins')),
          `the accepted record of plugins.yaml is there: ${accepted.join(', ')}`,
        ).toBe(true);
      } finally {
        await context.close().catch(() => undefined);
        computer.shaper.stop();
        await computer.daemon.stop().catch(() => undefined);
        site.stop();
      }
    });
});
