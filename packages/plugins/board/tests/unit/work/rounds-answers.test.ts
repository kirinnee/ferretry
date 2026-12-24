import { describe, expect, test } from 'bun:test';
import type { ApplyingAnswer } from '@ferretry/core-asks/contract/v2';
import { BoardUnavailableError } from '../../../daemon/lib/board/index.ts';
import type { RoundsPicks } from '../../../daemon/lib/work/rounds-choice.ts';
import { roundsAnswers } from '../../../daemon/rounds-answers.ts';

const ENTRY = 'rounds:F2:v3:n1:lead:warden';
const DEVICE = { by: 'device:phone', mayStartFerrets: true };

const played = (was: 'open' | 'answered' | 'over' | Error = 'open') => {
  const written: unknown[] = [];
  const pressed: string[] = [];
  const picks: Pick<RoundsPicks, 'state' | 'apply'> = {
    state: async () => {
      if (was instanceof Error) throw was;
      return was;
    },
    apply: async (asked, said, at, caller) => {
      if (was instanceof Error) throw was;
      written.push({ asked, said, at, caller });
      return was;
    },
  };
  const say = async (choice: string | undefined, who: object = DEVICE, committed = true, entry = ENTRY) =>
    await roundsAnswers(
      picks,
      async (asked, answer) => void pressed.push(`${asked.task}:${String(asked.version)} ${answer}`),
    )(
      entry,
      {
        at: '2026-10-30T10:00:00.000Z',
        answerId: 'ans-1',
        answer: choice === undefined ? { effect: 'dismiss' } : { effect: 'choose', choice },
        ...who,
      } as unknown as ApplyingAnswer,
      committed,
    );
  return { say, written, pressed };
};

describe('the owner’s pick about rounds that did not start', () => {
  test('is written once it is recorded, for the task, version and question it was asked about', async () => {
    const p = played();
    expect(await p.say('go-on', DEVICE, false)).toBe('applied');
    expect(p.written).toEqual([]);
    expect(await p.say('go-on')).toBe('applied');
    expect(p.written).toEqual([
      {
        asked: { task: 'F2', version: 3, nth: 1, about: 'lead', code: 'warden' },
        said: 'go-on',
        at: '2026-10-30T10:00:00.000Z',
        caller: { kind: 'owner' },
      },
    ]);
  });

  test('"Go on" counts only from a device known to start ferrets, before and after it is recorded', async () => {
    const p = played();
    for (const committed of [false, true])
      for (const who of [{ by: 'host' }, { by: 'device:phone', mayStartFerrets: false }, { by: 'device:phone' }])
        expect(await p.say('go-on', who, committed)).toMatchObject({ kind: 'final' });
    expect(p.written).toEqual([]);
    // the others start nothing, so any device of the owner may say them
    for (const said of ['leave', 'mine'])
      expect(await p.say(said, { by: 'device:phone', mayStartFerrets: false })).toBe('applied');
    expect(p.written).toHaveLength(2);
  });

  test('"Start" starts its ferret once it is recorded, from a device that may; the same answer again keeps its name', async () => {
    const p = played();
    expect(await p.say('start', DEVICE, false)).toBe('applied');
    for (const who of [{ by: 'host' }, { by: 'device:phone', mayStartFerrets: false }, { by: 'device:phone' }])
      expect(await p.say('start', who)).toMatchObject({ kind: 'final' });
    expect(p.pressed).toEqual([]);
    expect(await p.say('start')).toBe('applied');
    expect(p.pressed).toEqual(['F2:3 ans-1']);
    // written before, and the daemon ended before the line went out
    const again = played('answered');
    expect(await again.say('start')).toBe('applied');
    expect(again.pressed).toEqual(['F2:3 ans-1']);
    const over = played('over');
    expect(await over.say('start')).toMatchObject({ kind: 'gone' });
    for (const said of ['go-on', 'leave', 'mine']) await again.say(said);
    expect([over.pressed, again.pressed]).toEqual([[], ['F2:3 ans-1']]);
  });

  test('from anyone else, or with another word, it moves nothing', async () => {
    const p = played();
    expect(await p.say('go-on', { by: 'ferret:lanie-1', mayStartFerrets: true })).toMatchObject({ kind: 'final' });
    expect(await p.say('approve')).toMatchObject({ kind: 'final' });
    expect(await p.say(undefined)).toBe('applied');
    expect(await p.say('go-on', DEVICE, true, 'spec:F2:v3')).toBeUndefined();
    expect(p.written).toEqual([]);
  });

  test('a task that has moved on says so; a board that cannot be reached is tried again', async () => {
    expect(await played('over').say('go-on')).toMatchObject({ kind: 'gone' });
    expect(await played('answered').say('go-on')).toBe('applied');
    expect(await played(new BoardUnavailableError('the board is off')).say('go-on')).toMatchObject({
      kind: 'transient',
    });
    expect(played(new Error('a fault')).say('go-on')).rejects.toThrow('a fault');
  });
});
