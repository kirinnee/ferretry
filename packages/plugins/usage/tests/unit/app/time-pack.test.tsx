import { beforeEach, describe, expect, it } from 'bun:test';
import { interact, mount } from '@ferretry/app/testing';
import { TimePanel } from '../../../app/features/time/time-panel.tsx';
import { packHow, timeHow } from '../../../app/features/time/time-preferences.ts';
import {
  costHeadline,
  costLanes,
  countWord,
  durationHeadline,
  durationLanes,
  handoffDiagram,
  middleCut,
  nameList,
} from '../../../app/features/time/pack-model.ts';
import { fakeClient } from './support/client.ts';
import { FERRET, timeAnalysis } from './support/time-analysis.ts';
import { openAllSections, startClosed } from './support/folds.ts';
import { timePack } from './support/time-pack.ts';

startClosed();
// Added up is the first view; these tests are of the other one, so each starts from "in order" and "lanes".
beforeEach(() => {
  timeHow.write('order');
  packHow.write('lanes');
});
const pause = (ms: number) => interact(() => new Promise(resolve => setTimeout(resolve, ms)));
const click = (container: HTMLElement, selector: string) =>
  interact(() => (container.querySelector(selector) as HTMLElement).click());

describe('usage#0 Time: the pack', () => {
  it('says the headline from the numbers: how many ferrets, and how many waited for other ferrets, for how long', () => {
    expect(durationHeadline(timePack()).say.replaceAll('\u00a0', ' ')).toBe(
      '6 ferrets. Three waited 2 h 10 min for other ferrets.',
    );
    // a pack read in part says what was read and claims nothing about the rest
    const pack = timePack();
    const unread = { ...pack.lanes[5], status: 'unread', from: null, to: null, spans: [], totals: [] } as never;
    const partial = durationHeadline(timePack({ cut: ['time', 'cost'], lanes: [...pack.lanes.slice(0, 5), unread] }));
    expect(partial.say).toBe('Read so far: 5 of 6 ferrets.');
    // the name on a lane that was not read is cut to fit one line; its hover and screen reader text are the whole name
    const cut = durationLanes(
      timePack({ lanes: [{ ...(unread as object), name: 'helper-12', depth: 1 }] as never }),
      String,
      () => undefined,
    )[0];
    expect([cut?.title, cut?.label.includes('helper-12')]).toEqual(['helper-12 (not read)', false]);
    expect(partial.sub.replaceAll('\u00a0', ' ')).toContain('Three waited at least 2 h 10 min for other ferrets.');
    // none waited: a true sentence about the ferrets shown, and what the lead did
    const calm = durationHeadline(
      timePack({
        cut: ['lanes'],
        lanesTotal: 63,
        lanes: pack.lanes.map(lane => ({ ...lane, totals: lane.totals.filter(total => total.kind !== 'ferret') })),
      }),
    );
    expect(calm.say).toBe('63 ferrets. No wait for another ferret in the 6 shown.');
    expect(calm.sub.replaceAll('\u00a0', ' ')).toContain('The lead worked 40 min of 2 h.');
    expect(countWord(2)).toBe('Two');
    expect(countWord(12)).toBe('12');
  });

  it('puts the cost of each ferret and all under it on one axis, and lists an unknown cost instead of drawing 0', () => {
    const pack = timePack();
    expect(costHeadline(pack).say).toBe('At least $17.56 for the pack: $8.16 the lead, $9.40 its helpers.');
    expect(costHeadline(pack).sub).toContain('1 ferret has no known cost');
    const { lanes, length } = costLanes(pack);
    expect(lanes[0]?.bars[0]?.label).toBe('milo and helpers $17.56');
    expect(lanes[0]?.bars[0]?.tone).toBe('var(--fg)');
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
    expect(diagram.arrows.map(arrow => arrow.word[0]).join('')).toBe('ssfsssff');
    expect([diagram.hiddenFerrets, diagram.hiddenArrows, nameList(diagram.notDone)]).toEqual([0, 0, 'otto and pax']);
    // a name cut in the middle keeps the end that tells ferrets apart; a list names three and counts the rest
    expect([middleCut('helper-12', 6), middleCut('milo', 7), nameList(['a', 'b', 'c', 'd', 'e'])]).toEqual([
      'h…r-12',
      'milo',
      'a, b, c and 2 more',
    ]);
    // more ferrets than columns: the count of what is left out comes from the pack's whole size
    expect(handoffDiagram(timePack({ lanesTotal: 63 }), offset => String(offset)).hiddenFerrets).toBe(57);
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
    await openAllSections(view.container);
    expect(view.container.querySelector('[data-time-say]')?.textContent?.replaceAll('\u00a0', ' ')).toBe(
      '6 ferrets. Three waited 2 h 10 min for other ferrets.',
    );
    await click(view.container, '[data-segment="cool"]');
    await openAllSections(view.container);
    expect(view.container.querySelector('[data-pack-handoffs]')?.textContent).toContain(
      'otto and pax did not say they were done.',
    );
    await click(view.container, '[data-segment="practical"]');
    expect(view.container.querySelectorAll('[data-pack-table] tbody tr')).toHaveLength(6);
    await click(view.container, '[data-pack-table] .tm-link');
    await pause(20);
    expect(view.container.querySelector('[data-time-focus]')?.textContent).toContain('Time of milo');
    expect(client.calls.filter(call => call.route.endsWith('/time')).length).toBeGreaterThan(1);
    await view.unmount();
  });
});
