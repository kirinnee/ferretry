/**
 * Docker sign-in on a phone (390) and a laptop (1280), light and dark: off by default, the real risk and Linux-only lines
 * both visible, a 44 px switch, no sideways scroll, a Mac's switch disabled, a turn-on that waits says so.
 * Set `FY_DOCKER_SIGN_IN_SHOTS_DIR` to keep `<width>-<scheme>-<state>.png`.
 */
import { describe, expect, it } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/docker-sign-in-scene.tsx', from: import.meta.dir });
const shots = process.env.FY_DOCKER_SIGN_IN_SHOTS_DIR ?? '';

for (const width of [390, 1280] as const)
  for (const scheme of ['light', 'dark'] as const)
    describe(`docker sign-in at ${String(width)} px, ${scheme}`, () => {
      const look = (state: string, work: (page: import('playwright-core').Page) => Promise<void>, program = 'short') =>
        scene.open({ width, scheme }, async (page, run) => {
          await run.goto(`/?theme=studio-${scheme}&state=${state}&program=${program}`);
          await page.waitForSelector('[data-accounts-docker-sign-in-switch]');
          await settled(page);
          const shot = async (name: string): Promise<void> => {
            if (shots === '') return;
            await mkdir(shots, { recursive: true });
            await page.screenshot({
              path: join(shots, `${String(width)}-${scheme}-${name}-${program}.jpg`),
              type: 'jpeg',
              quality: 80,
            });
          };
          await shot(state);
          await work(page);
          await settled(page);
          await shot(`${state}-after`);
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth),
          ).toBe(true);
          expect(run.errors).toEqual([]);
        });

      it('is off by default, with both lines visible and a 44 px switch', () =>
        look('off', async page => {
          const box = page.locator('[data-accounts-docker-sign-in-switch]');
          expect(await box.getAttribute('aria-checked')).toBe('false');
          expect(await box.isEnabled()).toBe(true);
          const label = await box.boundingBox();
          expect(label?.height ?? 0).toBeGreaterThanOrEqual(44);
          expect(await page.locator('[data-accounts-docker-sign-in-limit]').isVisible()).toBe(true);
          expect(await page.locator('[data-accounts-docker-sign-in-limit]').textContent()).toBe(
            'Another program running as your user could catch the login while docker signs in.',
          );
          expect(await page.locator('[data-accounts-docker-sign-in-linux]').textContent()).toContain(
            'Linux only for now',
          );
        }));

      it('shows the docker that would be used, by path, and a long Nix path wraps instead of scrolling sideways', () =>
        look(
          'off',
          async page => {
            const line = page.locator('[data-accounts-docker-sign-in-program]');
            expect(await line.textContent()).toBe(
              'Docker used: /nix/store/1wwgvzgq1v3ni46v5qrc1nsrn9yqb7hq-docker-29.9.1/libexec/docker/docker',
            );
            const box = await line.boundingBox();
            expect(box === null ? 0 : box.x + box.width).toBeLessThanOrEqual(width);
          },
          'long',
        ));

      it('says none and why when no docker can be used', () =>
        look(
          'off',
          async page => {
            expect(await page.locator('[data-accounts-docker-sign-in-program]').textContent()).toBe(
              'Docker used: none. No docker was found in a trusted place on this machine.',
            );
          },
          'none',
        ));

      it('says what to install when the plain Nix client was refused', () =>
        look(
          'off',
          async page => {
            const text = (await page.locator('[data-accounts-docker-sign-in-program]').textContent()) ?? '';
            expect(text).toContain('Docker used: none.');
            expect(text).toContain('docker.io');
            const box = await page.locator('[data-accounts-docker-sign-in-program]').boundingBox();
            expect(box === null ? 0 : box.x + box.width).toBeLessThanOrEqual(width);
          },
          'refused',
        ));

      it('reads on when it is on, and turns off at once', () =>
        look('on', async page => {
          const box = page.locator('[data-accounts-docker-sign-in-switch]');
          expect(await box.getAttribute('aria-checked')).toBe('true');
          await box.click();
          await page.waitForFunction(
            () =>
              document.querySelector('[data-accounts-docker-sign-in-switch]')?.getAttribute('aria-checked') === 'false',
          );
        }));

      it('is disabled on a Mac, with the Linux-only sentence beside it', () =>
        look('mac', async page => {
          expect(await page.locator('[data-accounts-docker-sign-in-switch]').isDisabled()).toBe(true);
          expect(await page.locator('[data-accounts-docker-sign-in-linux]').textContent()).toContain('use docker');
        }));

      it('a turn-on that waits for the owner stays off and says so', () =>
        look('held', async page => {
          await page.locator('[data-accounts-docker-sign-in-switch]').click();
          await page.waitForSelector('[data-accounts-docker-sign-in-note]');
          expect(await page.locator('[data-accounts-docker-sign-in-switch]').getAttribute('aria-checked')).toBe(
            'false',
          );
          expect(await page.locator('[data-accounts-docker-sign-in-note]').textContent()).toContain(
            'Waiting for your OK',
          );
        }));
    });
