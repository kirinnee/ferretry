/** The owner's question about a day limit nobody can check, as it is raised: its words hold the owner's rules with the worst a day can bring. */
import { describe, expect, test } from 'bun:test';
import type { AgendaRaise } from '@ferretry/core-asks/contract/v2';
import {
  agendaTexts,
  checkItemWords,
  checkNoticeWords,
  StubAsksV2Store,
  withAgendas,
} from '@ferretry/core-asks/contract/v2/testing';
import type { NoPriceToday } from '../../../contract/index.ts';
import { doorTo } from '../../support/old-item.ts';
import { DayLimitAsks } from '../../../daemon/adapters/day-limit-asks.ts';
import { GO_ON, WAIT } from '../../../daemon/lib/work/day-limit.ts';

const DAY = '2026-11-06';
const LONG =
  'The ferret of the garden house with a name that goes on and on, far past what one line of a phone may hold';
/** What a model is really called in the lists: with its maker in front, with a date, very long. */
const MODELS = [
  'invented-maker/Garden-5.4',
  'accounts/invented-maker/models/garden-v4p1',
  'invented-maker/Garden-V4.1-Flash-1214',
  'invented-garden-4-5-20261001',
  `invented-maker/${'garden-'.repeat(30)}end`,
];

const world = (names: Readonly<Record<string, string>> = {}) => {
  const view = withAgendas(new StubAsksV2Store().view('board'));
  const raised: AgendaRaise['agenda'][] = [];
  const asks = new DayLimitAsks(
    {
      find: query => view.find(query),
      show: ref => view.show(ref),
      close: (ref, input, meta) => view.close(ref, input, meta),
    },
    doorTo({
      // The stand-in refuses an item that is not in the owner's words; the checks below say it again, in the open.
      raiseAgenda: async (input, meta) => {
        raised.push(input.agenda as AgendaRaise['agenda']);
        return (await view.raiseAgenda?.(input, meta)) as never;
      },
    }),
    async ferret => {
      if (ferret === 'unread') throw new Error('the names cannot be read');
      return names[ferret];
    },
  );
  const raise = async (found: NoPriceToday) => {
    await asks.raise(DAY, found);
    const agenda = raised.at(-1);
    if (agenda === undefined) throw new Error('nothing was raised');
    checkNoticeWords({ title: agenda.title, why: agenda.premise, context: agenda.context });
    checkItemWords(agendaTexts(agenda as never));
    return agenda;
  };
  return { asks, raise };
};

describe('the item about a day limit that cannot be checked', () => {
  test('is in the owner’s words with the most ferrets, the longest names and models, and costs in doubt', async () => {
    // Every project brings its own ten, so far more may be found than an item can name.
    const many = Array.from({ length: 60 }, (_, at) => ({
      ferret: `f${String(at)}`,
      model: MODELS[at % MODELS.length] as string,
    }));
    const w = world(Object.fromEntries(many.map(({ ferret }) => [ferret, LONG])));
    const { title, context, links } = await w.raise({
      ...{ count: 99_999, ferrets: many, uncertain: 99_999 },
      onlyPricesMissing: true,
    });
    expect(title).toBe('99999 ferrets have no known price: go on today?');
    const lines = context.split('\n');
    expect(lines).toHaveLength(13);
    // A model is said by its own name: with its maker in front it reads as a path.
    expect(lines[0]).toMatch(/^- The ferret of the garden house .*…, on the model Garden-5\.4$/u);
    expect(lines[1]).toEndWith(', on the model garden-v4p1');
    expect(lines[4]).toEndWith('…');
    expect(Math.max(...lines.map(line => line.length))).toBeLessThanOrEqual(140);
    expect(lines[10]).toBe('- and 99989 more');
    expect(lines[11]).toBe(
      '- 99999 ferrets\' costs are known only as "at least", so each counts as the most it can be.',
    );
    // How the question ends for good.
    expect(lines[12]).toBe(
      '- To stop this question, set a price for each of their models under Settings › Model pricing.',
    );
    expect(links.tasks).toEqual([]);
  });

  test('never shows an id: a ferret nobody can name, or whose name is only an id, is "A ferret"', async () => {
    const named = { digest: 'mxko2u9z-c3d4b16d', uuid: '6f2c2f1e-0000-4000-8000-0000000000ff', empty: '' };
    const ferrets = [...Object.keys(named), 'nobody', 'unread'].map(ferret => ({ ferret }));
    const { context } = await world(named).raise({ count: 5, ferrets, uncertain: 1 });
    expect(context.split('\n')).toEqual([
      ...Array.from({ length: 5 }, () => '- A ferret'),
      '- 1 ferret\'s cost is known only as "at least", so it counts as the most it can be.',
    ]);
  });

  test('says how the question ends for good only when prices are all that is missing', async () => {
    const said = async (over: Partial<NoPriceToday>) =>
      (
        await world({ amber: 'Amber', birch: 'Birch' }).raise({
          count: 1,
          ferrets: [{ ferret: 'amber', model: 'invented-1' }],
          uncertain: 0,
          ...over,
        })
      ).context.split('\n');
    const ends = (which: string) => `- To stop this question, set a price for ${which} under Settings › Model pricing.`;
    expect(await said({ onlyPricesMissing: true })).toEqual(['- Amber, on the model invented-1', ends('that model')]);
    const two = (model: string) => [
      { ferret: 'amber', model: 'invented-1' },
      { ferret: 'birch', model },
    ];
    expect((await said({ count: 2, ferrets: two('invented-1'), onlyPricesMissing: true })).at(-1)).toBe(
      ends('that model'),
    );
    expect((await said({ count: 2, ferrets: two('invented-2'), onlyPricesMissing: true })).at(-1)).toBe(
      ends('each of their models'),
    );
    // One whose use could not be read stands among them, or alone: no price would end it.
    expect(await said({})).toEqual(['- Amber, on the model invented-1']);
  });

  test('says of both answers what they do, and that what the owner starts always starts', async () => {
    const { rounds, whereWeAre } = await world({ amber: 'Amber' }).raise({
      count: 1,
      ferrets: [{ ferret: 'amber' }],
      uncertain: 0,
    });
    const [round] = rounds;
    if (round?.action.type !== 'choice') throw new Error('it is not a choice');
    expect(round.action.options.map(({ id, label }) => [id, label])).toEqual([
      [GO_ON, 'Go on for today'],
      [WAIT, 'Wait until tomorrow'],
    ]);
    expect(round.action.options[0]?.detail).toContain('still count toward your limit');
    expect(round.action.options[1]?.detail).toContain('starts nothing more by itself today');
    expect(round.after).toContain('for today only');
    expect(whereWeAre).toContain('A task you start yourself always starts');
  });
});
