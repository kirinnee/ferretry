import { describe, expect, it } from 'bun:test';
import { interact, mount } from '@ferretry/app/testing';
import { TimePanel } from '../../../app/features/time/time-panel.tsx';
import {
  costHeadline,
  costLanes,
  countWord,
  durationHeadline,
  handoffDiagram,
} from '../../../app/features/time/pack-model.ts';
import { fakeClient } from './support/client.ts';
import { FERRET, timeAnalysis } from './support/time-analysis.ts';
import { timePack } from './support/time-pack.ts';

const pause = (ms: number) => interact(() => new Promise(resolve => setTimeout(resolve, ms)));
const click = (container: HTMLElement, selector: string) =>
  interact(() => (container.querySelector(selector) as HTMLElement).click());

describe('usage#0 Time: the pack', () => {
  it('says the headline from the numbers: how many ferrets, and how many waited for other ferrets, for how long', () => {
    expect(durationHeadline(timePack()).say.replaceAll('\u00a0', ' ')).toBe(
      '6 ferrets. Three waited 2 h 10 min for other ferrets.',
    );
    expect(durationHeadline(timePack({ cut: ['time'] })).say.replaceAll('\u00a0', ' ')).toContain(
      'waited at least 2 h 10 min',
    );
    expect(countWord(2)).toBe('Two');
    expect(countWord(12)).toBe('12');
  });

  it('puts the cost of each ferret and all under it on one axis, and lists an unknown cost instead of drawing 0', () => {
    const pack = timePack();
    expect(costHeadline(pack).say).toBe('At least $17.56 for the pack: $8.16 the lead, $9.40 its helpers.');
    expect(costHeadline(pack).sub).toContain('1 ferret has no known cost');
    const { lanes, length } = costLanes(pack);
    expect(lanes.map(lane => lane.label)).toEqual(['Lead', 'Helpers', 'Their helpers']);
    expect(length).toBe(17_560_000);
    const helpers = lanes[1]?.bars.map(bar => [bar.short, bar.from, bar.to]);
    expect(helpers).toEqual([
      ['nora', 0, 6_600_000],
      ['juno', 6_600_000, 9_400_000],
    ]);
    // a helper starts where its lead's own bar starts
    expect(lanes[2]?.bars.map(bar => [bar.short, bar.from])).toEqual([
      ['tess', 0],
      ['otto', 6_600_000],
    ]);
  });

  it('draws at most 8 ferrets and 40 arrows, and says how many are left out', () => {
    const pack = timePack({ lanesTotal: 6 });
    const diagram = handoffDiagram(pack, offset => `@${String(offset)}`);
    expect(diagram.arrows.map(arrow => [arrow.word, arrow.from, arrow.to])).toEqual([
      ['started', 0, 1],
      ['started', 1, 2],
      ['finished', 2, 1],
    ]);
    expect([diagram.hiddenFerrets, diagram.hiddenArrows]).toEqual([0, 0]);
  });

  it('offers the Pack choice only for a ferret with helpers, and opens a ferret’s own Time from its name', async () => {
    const answers = (helpers: number) =>
      fakeClient({
        'GET /v1/ferrets/:ferretId/time': () => ({ ...timeAnalysis(), helpers }),
        'GET /v1/ferrets/:ferretId/time/pack': () => timePack(),
      });
    const alone = await mount(<TimePanel client={answers(0)} subject={FERRET} />);
    await pause(20);
    expect(alone.container.textContent).not.toContain('Pack');
    await alone.unmount();

    const client = answers(5);
    const view = await mount(<TimePanel client={client} subject={FERRET} />);
    await pause(20);
    const pack = [...view.container.querySelectorAll('[role="radio"], button')].find(
      each => each.textContent === 'Pack',
    );
    await interact(() => (pack as HTMLElement).click());
    await pause(20);
    expect(view.container.querySelector('[data-time-say]')?.textContent?.replaceAll('\u00a0', ' ')).toBe(
      '6 ferrets. Three waited 2 h 10 min for other ferrets.',
    );
    expect(view.container.querySelectorAll('[data-pack-table] tbody tr')).toHaveLength(6);
    await click(view.container, '[data-pack-table] .tm-link');
    await pause(20);
    expect(view.container.querySelector('[data-time-focus]')?.textContent).toContain('Time of milo');
    expect(client.calls.filter(call => call.route.endsWith('/time')).length).toBeGreaterThan(1);
    await view.unmount();
  });
});
