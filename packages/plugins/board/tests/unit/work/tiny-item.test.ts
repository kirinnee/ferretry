import { describe, it } from 'bun:test';
import { AgendaCreateSchema, type AgendaCreate } from '@ferretry/core-asks/contract/v2';
import { agendaTexts, checkItemWords, noticeWordFaults } from '@ferretry/core-asks/contract/v2/testing';
import should from 'should';
import { UnreviewedAsks } from '../../../daemon/adapters/unreviewed-asks.ts';
import { itemOf } from '../../../daemon/tiny-wiring.ts';
import { boardTask } from '../../support/board.ts';

/** The item about a small change, as the owner's agenda takes it: the real schema, and the checker of its words. */
const raised = async (item: Parameters<typeof itemOf>[0]) => {
  const seen: AgendaCreate[] = [];
  const asks = new UnreviewedAsks({
    raiseAgenda: async (input: AgendaCreate) => {
      seen.push(AgendaCreateSchema.parse(input) as AgendaCreate);
      return 'A1' as never;
    },
  } as never);
  await asks.raise('tiny:F1:aaaaaaaaaa', { ...itemOf(item), topic: 'A7' });
  const [agenda] = seen.map(each => each.agenda);
  if (agenda === undefined) throw new Error('nothing was raised');
  checkItemWords(agendaTexts(agenda));
  return agenda;
};
const task = boardTask({
  id: 'F12' as never,
  title: 'A very long title of a task that says everything there is to say about the badge',
});
const commit = 'a1b2c3d4e5'.repeat(4);

describe('the item about a small change', () => {
  it('should offer the review, say the plan before the press, and hold no fault in its words', async () => {
    const agenda = await raised({
      task,
      change: {
        kind: 'read',
        commits: [commit],
        files: [{ path: 'src/badge.ts', lines: 8 }],
        uncommitted: [],
        others: [],
      },
      review: true,
    });

    const action = agenda.rounds[0]?.action;
    should(action?.type === 'choice' ? action.options.map(each => each.id) : []).eql(['got-it', 'review']);
    should(JSON.stringify(action)).containEql(
      'writes a short plan for your yes, and somebody else builds and checks it',
    );
    should(noticeWordFaults({ title: agenda.title, why: agenda.premise, context: agenda.context })).eql([]);
  });

  it('should be a plain Got it where no review can start, and say what is only the ferret’s word', async () => {
    const left = await raised({
      task,
      change: { kind: 'read', commits: [], files: [], uncommitted: ['src/notes.ts'], others: [] },
      review: false,
    });
    const blind = await raised({ task, review: false });
    const none = await raised({
      task,
      change: { kind: 'read', commits: [], files: [], uncommitted: [], others: [] },
      review: false,
    });
    should(none.premise).startWith('Its ferret says it changed no file, and no commit of it was found.');
    // Commits that cancel each other out leave no file: nothing to review, and nothing speaks for it but its ferret.
    const undone = await raised({
      task,
      change: { kind: 'read', commits: [commit], files: [], uncommitted: [], others: [] },
      review: true,
    });
    should(undone.rounds[0]?.action).eql({ type: 'got-it' });
    for (const agenda of [left, blind, none, undone]) {
      should(agenda.premise).containEql('Only its ferret’s word stands for this. Nobody else looked at it.');
      should(JSON.stringify(agenda)).not.containEql('easy to put right');
    }

    should(left.rounds[0]?.action).eql({ type: 'got-it' });
    should(left.premise).equal(
      'Its ferret says it changed nothing; 1 file in its folder is not committed. Only its ferret’s word stands for this. Nobody else looked at it.',
    );
    should(blind.rounds[0]?.action).eql({ type: 'got-it' });
    for (const agenda of [left, blind, none])
      should(noticeWordFaults({ title: agenda.title, why: agenda.premise, context: agenda.context })).eql([]);
  });
});
