/** Terminal and job instance tabs on a phone: one tab per terminal and per opened job, with who opened it, the in-use dot and the ended badge. */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/terminal-instance-tabs-scene.tsx', from: import.meta.dir });
interface Tab {
  readonly key: string;
  readonly title: string;
  readonly inUse: boolean;
  readonly ended: boolean;
  readonly visible: boolean;
}

describe('terminal and job instance tabs (phone)', () => {
  it('draws one tab per terminal and per job, with opener, in-use dot and ended badge', () =>
    scene.open({ width: 390, scheme: 'light' }, async (page, run) => {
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
