import { describe, it } from 'bun:test';
import type { AgendaCreate } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store, withAgendas } from '@ferretry/core-asks/contract/v2/testing';
import should from 'should';
import type { AskRef } from '../../../contract/index.ts';
import { LineAsks } from '../../../daemon/adapters/line-asks.ts';
import { boardTask } from '../../support/board.ts';

/** THE ITEM ABOUT A STOPPED FERRET IN THE OWNER'S WORDS: raised with its longest input, through the stand-in that checks the words. */

const task = boardTask({
  id: 'F12' as never,
  title: 'A very long title of a task that says everything there is to say about the badge',
  owner: 'f-nova' as never,
});
const WHY = [
  { code: 'your-stop', why: 'you stopped its ferret' },
  { code: 'warden', why: 'the Warden stopped its ferret (its page says why)' },
  { code: 'gone', why: 'its ferret is gone' },
];

/** What the item says, everywhere but in its links, where the task belongs. */
const words = async (
  stop: { readonly code: string; readonly why: string },
  verb: 'approve' | 'change',
  ferret: string | undefined,
  kept: boolean,
  topic: AskRef | null = { ferret: 'lead', id: 'A7' as never },
) => {
  const view = withAgendas(new StubAsksV2Store().view('board'));
  const raised: AgendaCreate['agenda'][] = [];
  const asks = new LineAsks({
    raiseAgenda: async (input, meta, whose) => {
      raised.push(input.agenda as AgendaCreate['agenda']);
      // It stands in the chat of the ferret that stopped; nobody opens the chat of one that is gone.
      should(whose).equal(stop.code === 'gone' ? undefined : 'f-nova');
      return (await view.raiseAgenda?.(input, meta)) as never;
    },
    find: query => view.find(query),
    show: ref => view.show(ref),
    close: (ref, input, meta) => view.close(ref, input, meta),
  });
  await asks.ask(
    task,
    { task: task.id, version: 1, verb, line: 'You approved it.', sendId: 'board-line-1' },
    topic,
    stop,
    { ferret, kept },
  );
  const [agenda] = raised;
  if (agenda === undefined) throw new Error('nothing was raised');
  const { links, ...said } = agenda;
  should(links.tasks).eql(['F12']);
  return said;
};

describe('the item about a stopped ferret', () => {
  it('should name no id, no command and no path, whoever stopped it and with or without a name', async () => {
    for (const stop of WHY)
      for (const verb of ['approve', 'change'] as const)
        for (const ferret of [undefined, 'Nova', 'Nova of the very long garden house by the river'])
          for (const kept of [true, false]) {
            const said = await words(stop, verb, ferret, kept);
            should(said.title.length).be.belowOrEqual(50);
            should(JSON.stringify(said)).not.match(/[&^][A-Z][1-9]|\bF12\b|\bfy [a-z]|\w\/\w/u);
            should(said.context).equal(`Why: ${stop.why}.`);
          }
  });

  it('should be asked with the topic left out when the task lies on none', async () => {
    const [stop] = WHY;
    if (stop === undefined) throw new Error('no case');
    should(Object.keys(await words(stop, 'approve', 'Nova', true))).containEql('topic');
    should(Object.keys(await words(stop, 'approve', 'Nova', true, null))).not.containEql('topic');
  });
});
