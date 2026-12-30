import { describe, it } from 'bun:test';
import should from 'should';
import { type HeldLine, unreadOf } from '../../../contract/index.ts';
import { isLineEntry, isUnheardLine, lineKey, lineWord } from '../../../daemon/lib/work/line-word.ts';
import { boardTask } from '../../support/board.ts';

/** WHAT IS SAID WHEN AN ANSWER TO A PLAN REACHED NOBODY: to the ferret above, and on the task for the owner, with its longest input. */
const task = boardTask({
  id: 'F12' as never,
  title: 'A very long title of a task that says everything there is to say about the badge',
  owner: 'f-nova' as never,
});
const STOPS = [
  { code: 'your-stop', why: 'you stopped its ferret', at: '2026-10-30T10:01:00.000Z' },
  { code: 'warden', why: 'the Warden stopped its ferret (its page says why)' },
  { code: 'closed', why: 'its ferret was closed in its own terminal, maybe by you' },
  { code: 'plugin', why: 'logins stopped its ferret' },
  { code: 'gone', why: 'its ferret is gone and cannot go on' },
];
const held = (verb: 'approve' | 'change'): HeldLine =>
  ({ task: 'F12', version: 1, verb, line: 'You approved it.', sendId: 'board-line-1' }) as never;

const said = async (
  stop: (typeof STOPS)[number],
  verb: 'approve' | 'change',
  ferret?: string,
  kept = true,
  on = task,
) => {
  const left: string[][] = [];
  const word = lineWord(on, held(verb), stop, {
    ferret,
    kept,
    put: async (...words) => void left.push(words),
  });
  await word.leave();
  should(left).have.length(1);
  const [line = '', toRead = '', key = ''] = left[0] ?? [];
  return { word, line, toRead, key, lead: await word.leadLine(ferret ?? 'its ferret') };
};

describe('an answer to a plan that reached nobody', () => {
  it('should never go to the ferret that may not be started, and be one thing said for each stop', async () => {
    for (const stop of STOPS) {
      const { word, key } = await said(stop, 'approve', 'Nova');
      should(word).containDeep({ task: 'F12', ferret: 'f-nova', notItself: true, onlyToRead: true });
      should(await word.settled()).be.false();
      should(key).equal(word.key);
      should(word.key).equal(lineKey(held('approve'), stop));
      should(isLineEntry(word.key)).be.true();
    }
    should(new Set(STOPS.map(stop => lineKey(held('approve'), stop))).size).equal(STOPS.length);
    should(isLineEntry('spec:F12:v1')).be.false();
  });

  it('should tell the ferret above whose work it is, what was decided and why it stands, and that it decides', async () => {
    const { lead } = await said(STOPS[0] as never, 'approve', 'Nova');
    should(lead).equal(
      `The owner approved the plan of &F12 (${task.title}), and Nova does not go on with it: the owner stopped it, so do not start it. You are above Nova, so you decide how the work goes on: take &F12 over, give it to another ferret of yours, or tell the owner on an item of yours what is in the way. It gets the answer by itself once it runs again.`,
    );
    should((await said(STOPS[4] as never, 'change', 'Nova')).lead)
      .containEql('asked for changes to the plan of &F12')
      .and.containEql('it is gone')
      .and.containEql('fy task show F12');
    should((await said(STOPS[3] as never, 'change', 'Nova', false)).lead)
      .containEql('it was stopped')
      .and.containEql('could not be kept');
  });

  it('should name no id, no command and no path to the owner, whoever stopped it and with or without a name', async () => {
    for (const stop of STOPS)
      for (const verb of ['approve', 'change'] as const)
        for (const ferret of [undefined, 'Nova'])
          for (const kept of [true, false]) {
            const { line, toRead } = await said(stop, verb, ferret, kept);
            should(`${line} ${toRead}`).not.match(/[&^][A-Z][1-9]|\bF12\b|\bfy [a-z]|\w\/\w|…/u);
            should(toRead).containEql(`Why: ${stop.why}.`);
            should(isUnheardLine(line)).be.true();
          }
    should((await said(STOPS[0] as never, 'approve', undefined, false)).toRead).containEql('the page of its ferret');
    const long = boardTask({ id: 'F12' as never, title: 'a long name '.repeat(30), owner: 'f-nova' as never });
    should((await said(STOPS[0] as never, 'approve', 'Nova', true, long)).toRead).startWith(
      'You approved the plan of this task, but Nova does not run.',
    );
  });

  it('should be told apart from everything else that stands on a task', () => {
    should(isUnheardLine('Nova finished it, and no ferret told you the result.')).be.false();
    should(isUnheardLine(unreadOf(task)?.note)).be.false();
  });
});
