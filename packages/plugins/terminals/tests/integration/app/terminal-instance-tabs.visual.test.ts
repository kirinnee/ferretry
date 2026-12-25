/** A terminal's lines under a finger, and the terminal and job instance tabs, on a phone: one tab per terminal and per opened job, with who opened it, the in-use dot and the ended badge. */
import { describe, expect, it } from 'bun:test';
import type { Page } from 'playwright-core';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/terminal-instance-tabs-scene.tsx', from: import.meta.dir });
interface Tab {
  readonly key: string;
  readonly title: string;
  readonly inUse: boolean;
  readonly ended: boolean;
  readonly visible: boolean;
}

/** The number of the top line the emulator draws. */
const topLine = (page: Page): Promise<number> =>
  page.evaluate(() => Number(/line (\d+)/u.exec(document.querySelector('.xterm-rows')?.textContent ?? '')?.[1] ?? 0));

/** One finger, as the touch screen reports it: down, twelve small moves, up. Down or up it begins ON the letters, which are drawn anew under it. */
const drag = async (page: Page, across: number, down: number): Promise<void> => {
  const box = await page.locator('.xterm-screen').first().boundingBox();
  if (box === null) throw new Error('no terminal is drawn');
  const x = across === 0 ? box.x + 12 : box.x + box.width / 2 - across / 2;
  const y = box.y + box.height / 2 - down / 2;
  const cdp = await page.context().newCDPSession(page);
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', part: number) =>
    cdp.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: type === 'touchEnd' ? [] : [{ x: x + across * part, y: y + down * part }],
    });
  await send('touchStart', 0);
  for (let step = 1; step <= 12; step += 1) await send('touchMove', step / 12);
  await send('touchEnd', 1);
  await cdp.detach();
};

describe('terminals on a phone', () => {
  it('a finger moves a terminal’s lines, and there is one tab per terminal and per job, with opener, in-use dot and ended badge', () =>
    scene.open({ width: 390, scheme: 'light' }, async (page, run) => {
      // The emulator itself has no answer to a finger: only a real one, and a real touch, can show that ours arrives.
      await run.goto('/?theme=studio-light&emulator=1');
      await page.waitForFunction(() => document.querySelector('.xterm-rows')?.textContent?.includes('line 300'));
      await settled(page);
      const end = await topLine(page);
      await drag(page, 0, 200);
      const older = await topLine(page);
      expect(end - older, 'a finger drawn down 200 px brings older lines').toBeGreaterThanOrEqual(8);
      await drag(page, 0, -100);
      const newer = await topLine(page);
      expect(newer, 'drawn up, newer ones').toBeGreaterThan(older);
      await drag(page, -200, 20);
      expect(await topLine(page), 'a sideways swipe moves no line').toBe(newer);
      expect(await page.evaluate(() => window.scrollY), 'the page itself stays').toBe(0);
      await page.locator('.xterm-screen').first().tap();
      await page.keyboard.type('x');
      const typed = () => page.evaluate(() => (window as unknown as { __typed: () => number }).__typed());
      expect(await typed(), 'a tap still opens the keyboard: what is typed is sent').toBe(1);
      // An editor or a pager keeps its own lines: it is sent the keys a wheel would send it.
      await page.evaluate(() => (window as unknown as { __fullScreen: () => void }).__fullScreen());
      await drag(page, 0, 200);
      expect(await typed(), 'a program on the whole screen follows the finger too').toBeGreaterThanOrEqual(9);
      expect(run.errors).toEqual([]);

      await run.goto('/?theme=studio-light');
      await page.waitForFunction(() => '__tabs' in window);
      await settled(page);
      const tabs = await page.evaluate((): Tab[] =>
        [...document.querySelectorAll<HTMLElement>('[data-phone-chip]')].map(chip => ({
          key: chip.dataset.phoneChip ?? '',
          title: chip.title,
          inUse: chip.querySelector('[data-tab-status="working"]') !== null,
          ended: chip.querySelector('[data-tab-status="ended"]') !== null,
          visible: chip.getBoundingClientRect().width > 0,
        })),
      );
      const named = (label: string): Tab => {
        const found = tabs.find(item => item.title.startsWith(`${label} · `) || item.title === label);
        if (found === undefined) throw new Error(`no tab named ${label}: ${JSON.stringify(tabs)}`);
        return found;
      };
      expect(tabs.map(item => item.key).sort(), 'one tab per terminal and one per opened job').toEqual([
        'terminals.processes:aaaaaaaaaaa1',
        'terminals.processes:bbbbbbbbbbb2',
        'terminals.terminals:aaaa1111',
        'terminals.terminals:bbbb2222',
      ]);
      expect(
        tabs.every(item => item.visible),
        'every tab is drawn',
      ).toBe(true);
      expect(named('dev shell').title).toContain('Opened by Kit');
      expect(named('dev shell').inUse, 'a ferret’s shell shows the in-use dot').toBe(true);
      expect(named('bash').title).toContain('Opened by You');
      expect(named('bash').inUse, 'a shell nobody is using has no dot').toBe(false);
      expect(named('dev-server').title).toContain('Opened by A ferret');
      expect(named('dev-server').inUse && !named('dev-server').ended).toBe(true);
      expect(named('old-build').ended && !named('old-build').inUse, 'an exited job says ended and is not in use').toBe(
        true,
      );
      expect(run.errors).toEqual([]);
    }));
});
