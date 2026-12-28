/**
 * A NEW HOME SHOWS AGENDA, BOARD AND TOPICS (owner, 26 Dec 2026: "All three on"), proved in a real Chromium over a real daemon, at 390 and 1280.
 *
 * The daemon is started on a home it MAKES (the rig's `workOn: false`: nothing turns Work on afterwards), one browser pairs with it, and the
 * app is opened on it. Settings, General, Plugins must show Agenda, Board and Topics switched on and Loops off, with no review of plugins.yaml and no Allow / Refuse. Nothing is switched.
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
        // The Plugins page of this machine (Settings, General): each switch with the words of its row and whether it is on.
        await page.goto(`${siteOrigin}/d/${computer.id}/settings/kernel/plugins`);
        await page.getByRole('switch').first().waitFor({ timeout: 60_000 });
        const readSwitches = async (): Promise<{ readonly words: string; readonly on: boolean }[]> =>
          page.$$eval('[role="switch"]', nodes =>
            nodes.map(node => {
              let row: Element | null = node;
              for (let up = 0; up < 4 && row !== null; up += 1) row = row.parentElement;
              return {
                words: `${node.getAttribute('aria-label') ?? ''} ${row?.textContent ?? ''}`
                  .replace(/\s+/gu, ' ')
                  .trim()
                  .slice(0, 120),
                on: node.getAttribute('aria-checked') === 'true',
              };
            }),
          );
        const switchOf = (all: readonly { words: string; on: boolean }[], word: string) =>
          all.find(entry => entry.words.startsWith(word));
        await sleep(1500);
        const seen = await readSwitches();
        await page.screenshot({ path: join(out, `new-home-${vp}.png`) });
        process.stdout.write(`NEWHOME ${vp} ${JSON.stringify(seen)}\n`);
        expect(switchOf(seen, 'Agenda')?.on, `Agenda is on; the switches: ${JSON.stringify(seen)}`).toBe(true);
        expect(switchOf(seen, 'Board')?.on, 'Board is on').toBe(true);
        expect(switchOf(seen, 'Topics')?.on, 'Topics is on').toBe(true);
        expect(switchOf(seen, 'Watches')?.on, 'Watches are on').toBe(true);
        expect(switchOf(seen, 'Loops')?.on, 'Loops stays off').toBe(false);
        const names = async (): Promise<string[]> =>
          page.$$eval('a, button, [role="tab"], [role="link"]', nodes =>
            nodes.map(node =>
              `${node.getAttribute('aria-label') ?? ''} ${node.textContent ?? ''}`.replace(/\s+/gu, ' ').trim(),
            ),
          );
        const offered = await names();
        // Nothing waits for a yes: no "Review plugins.yaml", no Allow / Refuse, and the daemon's own record of the file is there.
        expect(
          offered.some(entry => /Review plugins\.yaml/u.test(entry)),
          'no review of plugins.yaml is offered',
        ).toBe(false);
        expect(
          offered.filter(entry => entry === 'Allow' || entry === 'Refuse'),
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
