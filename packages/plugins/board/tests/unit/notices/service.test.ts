/** A PULL REQUEST WAITS FOR NOBODY: what is true wakes the one it waits for, once, in one message, and stands until it is taken or no longer true. */
import { describe, expect, it } from 'bun:test';
import { look, MINUTE, noticesWorld, seen } from '../../support/notices-world.ts';

const ferret = (id: string) => ({ kind: 'ferret', ferret: id }) as const;
const OWNER = { kind: 'owner' } as const;

describe('what is true becomes a notice', () => {
  it('should open one notice however often the same is seen, and write once', async () => {
    const { world, notices } = noticesWorld({ F1: 'lead' });
    for (let times = 0; times < 5; times += 1) await notices.reconcile([look({ task: 'F1' }, [seen('red')])]);
    expect(world.file.open.map(each => [each.n, each.state])).toEqual([[1, 'red']]);
    expect(world.writes).toBe(1);
  });

  it('should end it when it is no longer true, and open a new one when the same comes back', async () => {
    const { world, notices } = noticesWorld({ F1: 'lead' });
    await notices.reconcile([look({ task: 'F1' }, [seen('red')])]);
    await notices.reconcile([look({ task: 'F1' }, [])]);
    expect(world.file.open).toEqual([]);
    await notices.reconcile([look({ task: 'F1' }, [seen('red')])]);
    expect(world.file.open.map(each => each.n)).toEqual([2]);
    expect(world.file.over.map(each => each.n)).toEqual([1]);
  });

  it('should leave a pull request alone that was not looked at', async () => {
    const { world, notices } = noticesWorld({ F1: 'lead' });
    await notices.reconcile([look({ task: 'F1' }, [seen('red')]), look({ task: 'F1' }, [seen('conflict')], 13)]);
    await notices.reconcile([look({ task: 'F1' }, [], 13)]);
    expect(world.file.open.map(each => each.pull)).toEqual(['acme/app#12']);
  });

  it('should keep a task and a follower of the same pull request apart, and say what it holds', async () => {
    const { notices } = noticesWorld({ F1: 'lead' });
    await notices.reconcile([
      look({ task: 'F1' }, [seen('red'), seen('conflict')]),
      look({ follower: 'other' }, [seen('red')]),
    ]);
    expect((await notices.held()).map(each => [each.of.hearer, each.states.map(state => state.state)])).toEqual([
      [{ task: 'F1' }, ['red', 'conflict']],
      [{ follower: 'other' }, ['red']],
    ] as never);
  });

  it('should take the new words and leave the number', async () => {
    const { world, notices } = noticesWorld({ F1: 'lead' });
    await notices.reconcile([look({ task: 'F1' }, [seen('merged')])]);
    await notices.reconcile([
      look({ task: 'F1' }, [seen('merged', 'head-1', { line: 'merged;\n  &F1 is at built.' })]),
    ]);
    expect(world.file.open.map(each => [each.n, each.line])).toEqual([[1, 'merged; &F1 is at built.']]);
  });
});

describe('who hears it', () => {
  it('should get one message for all that is new, after a moment, and not again', async () => {
    const { world, notices, pass } = noticesWorld({ F1: 'lead', F2: 'lead', F3: 'another' });
    await notices.reconcile([look({ task: 'F1' }, [seen('red')])]);
    await notices.beat();
    expect(world.said).toEqual([]);
    world.ms += MINUTE / 2;
    await notices.reconcile([look({ task: 'F2' }, [seen('merged')], 13), look({ task: 'F3' }, [seen('closed')], 14)]);
    await pass(2);
    expect(world.said.map(each => each.to)).toEqual(['lead', 'another']);
    expect(world.said[0]?.text).toContain('- 1: it is red. https://github.com/acme/app/pull/12');
    expect(world.said[0]?.text).toContain('fy notice take 1 2');
    expect(world.said[0]?.task).toBe('F1');
    await pass(5);
    expect(world.said).toHaveLength(2);
  });

  it('should be the lead of the lead once that one has ended for good, also when it was told already', async () => {
    const { world, notices, pass } = noticesWorld({ F1: 'lead' }, { lead: 'boss' });
    await notices.reconcile([look({ task: 'F1' }, [seen('red')])]);
    await pass(2);
    world.over.add('lead');
    await pass(2);
    expect(world.said.map(each => each.to)).toEqual(['lead', 'boss']);
  });

  it('should be the new lead of a task that changed hands, and the interactive lead of a helper', async () => {
    const { world, notices, pass } = noticesWorld({ F1: 'lead' });
    world.helpers.set('helper', 'its-lead');
    await notices.reconcile([look({ task: 'F1' }, [seen('red')])]);
    await pass(2);
    world.owners.F1 = 'helper';
    await pass(1);
    expect(world.said.map(each => each.to)).toEqual(['lead', 'its-lead']);
  });

  it('should be told once, to one ferret, and be found again there: a helper’s notice is recorded as told to its interactive lead', async () => {
    const { world, notices, pass } = noticesWorld({ F1: 'helper' }, { 'its-lead': 'boss' });
    world.helpers.set('helper', 'its-lead');
    await notices.reconcile([look({ task: 'F1' }, [seen('red')])]);
    await pass(8);
    // The message is found at the ferret it was sent to, so nothing is sent again for a lost record.
    expect(world.said.map(each => each.to)).toEqual(['its-lead']);
    expect(world.file.open[0]?.told).toMatchObject([{ step: 'first', to: 'its-lead' }]);
    expect(world.file.open[0]?.told[0]?.heardAt).toBeDefined();
    // The ferret answers for it, and so does nobody else that only stands above it.
    expect((await notices.list(ferret('its-lead'))).notices).toHaveLength(1);
  });

  it('should not climb to the lead of its hearer when that one was told and took nothing: once more, then the owner', async () => {
    const { world, notices, pass } = noticesWorld({ F1: 'lead' }, { lead: 'boss' });
    await notices.reconcile([look({ task: 'F1' }, [seen('red')])]);
    await pass(45);
    expect(world.said.map(each => each.to)).toEqual(['lead', 'lead']);
    expect(world.file.open[0]?.told.map(each => each.step)).toEqual(['first', 'again', 'owner']);
  });

  it('should be who holds a task that a person owns, and that one may take it', async () => {
    const { world, notices, pass } = noticesWorld({ F1: 'a-person' });
    world.over.add('a-person');
    world.holders.F1 = 'holder';
    await notices.reconcile([look({ task: 'F1' }, [seen('red')])]);
    await pass(2);
    expect(world.said.map(each => each.to)).toEqual(['holder']);
    expect((await notices.take({ notices: [1] }, ferret('holder'))).taken).toHaveLength(1);
  });

  it('should be nobody when the rule names nobody, and the owner’s at once', async () => {
    const { world, notices, pass } = noticesWorld({ F1: 'lead' });
    world.over.add('lead');
    await notices.reconcile([look({ task: 'F1' }, [seen('red')])]);
    await pass(2);
    expect(world.said).toEqual([]);
    expect(world.file.open[0]?.told.map(each => each.step)).toEqual(['owner']);
  });

  it('should be nobody while the ferrets can not be read, and the lead right after', async () => {
    const { world, notices, pass } = noticesWorld({ F1: 'lead' });
    await notices.reconcile([look({ task: 'F1' }, [seen('red')])]);
    world.isUnread = true;
    await pass(3);
    expect(world.said).toEqual([]);
    world.isUnread = false;
    await pass(1);
    expect(world.said.map(each => each.to)).toEqual(['lead']);
  });

  it('should be nobody for what was true before this machine began to look, until that changes', async () => {
    const { world, notices, pass } = noticesWorld({ F1: 'lead' });
    await notices.reconcile([look({ task: 'F1' }, [seen('merged', 'c', { quiet: true })])]);
    await pass(90);
    expect([world.said, world.items]).toEqual([[], []]);
    expect((await notices.list(ferret('lead'))).notices).toHaveLength(1);
    await notices.reconcile([look({ task: 'F1' }, [seen('merged', 'c')])]);
    await pass(1);
    expect(world.said).toHaveLength(1);
  });

  it('should wait while no message can be sent at all', async () => {
    const { world, notices, pass } = noticesWorld({ F1: 'lead' });
    world.isOff = true;
    await notices.reconcile([look({ task: 'F1' }, [seen('red')])]);
    await pass(3);
    expect(world.file.open[0]?.told).toEqual([]);
  });

  it('should read of many in one message that names ten', async () => {
    const { world, notices, pass } = noticesWorld({ F1: 'lead' });
    await notices.reconcile(Array.from({ length: 13 }, (_, index) => look({ task: 'F1' }, [seen('red')], index + 1)));
    await pass(2);
    expect(world.said).toHaveLength(1);
    expect(world.said[0]?.text).toContain('…and 3 more: `fy notice ls`.');
  });
});

describe('a stop between the writing and the sending', () => {
  it('should send the same message again, and only once', async () => {
    const { world, notices, make } = noticesWorld({ F1: 'lead' });
    await notices.reconcile([look({ task: 'F1' }, [seen('red')])]);
    world.ms += MINUTE;
    world.isKilled = true;
    await notices.beat();
    await notices.settled();
    expect(world.said).toEqual([]);
    expect(world.file.open[0]?.told).toHaveLength(1);
    world.isKilled = false;
    const again = make();
    for (let times = 0; times < 3; times += 1) {
      await again.beat();
      await again.settled();
    }
    expect(world.said.map(each => each.sendId)).toEqual(['board-notice-1']);
  });

  it('should hold up nobody else while a ferret has to be started for its message', async () => {
    const { world, notices, pass } = noticesWorld({ F1: 'slow', F2: 'lead' });
    const started = Promise.withResolvers<void>();
    world.slow.set('slow', started.promise);
    await notices.reconcile([look({ task: 'F1' }, [seen('red')]), look({ task: 'F2' }, [seen('red')], 13)]);
    await pass(2);
    expect(world.said.map(each => each.to)).toEqual(['lead']);
    world.slow.clear();
    started.resolve();
    await pass(1);
    expect(world.said.map(each => each.to)).toEqual(['lead', 'slow']);
  });

  it('should note that a stopped ferret did not hear it', async () => {
    const { world, notices, pass } = noticesWorld({ F1: 'lead' });
    world.stopped.add('lead');
    await notices.reconcile([look({ task: 'F1' }, [seen('red')])]);
    await pass(2);
    expect(world.file.open[0]?.told).toMatchObject([{ to: 'lead', unheard: true }]);
  });
});

describe('a take', () => {
  it('should last an hour; what is still true then is open and told again', async () => {
    const { world, notices, pass } = noticesWorld({ F1: 'lead' });
    await notices.reconcile([look({ task: 'F1' }, [seen('red')])]);
    await pass(2);
    const answer = await notices.take({ notices: [1] }, ferret('lead'));
    expect(answer.taken.map(each => each.taken?.by)).toEqual(['lead']);
    await notices.reconcile([look({ task: 'F1' }, [seen('red')])]);
    await pass(58);
    expect(world.said).toHaveLength(1);
    await pass(4);
    expect(world.said).toHaveLength(2);
    expect(world.file.open.map(each => each.n)).toEqual([1]);
    expect(world.file.open[0]?.told.map(each => each.step)).toEqual(['first']);
  });

  it('should last longer each time while it is still so, and be told to the owner from the fourth on', async () => {
    const { world, notices, pass } = noticesWorld({ F1: 'lead' });
    const isRed = [look({ task: 'F1' }, [seen('red', 'head-1', { since: '2026-12-29T23:00:00.000Z' })])];
    await notices.reconcile(isRed);
    await pass(2);
    const lasted: number[] = [];
    for (let times = 1; times <= 6; times += 1) {
      const [held] = (await notices.take({ notices: [1] }, ferret('lead'))).taken;
      lasted.push((Date.parse(held?.taken?.until ?? '') - Date.parse(held?.taken?.at ?? '')) / (60 * MINUTE));
      await pass(1);
      expect(world.items.map(each => each.lines.map(line => line.line))).toEqual(
        times < 4
          ? []
          : [
              [
                '[Pull request 12 of acme/app](https://github.com/acme/app/pull/12) for “Water the garden” has red checks. It has been so since Tue, Dec 29, 3:00 PM PST, and its ferret has taken it at least four times.',
              ],
            ],
      );
      const line = world.items[0]?.lines[0]?.at;
      world.ms = Date.parse(held?.taken?.until ?? '');
      await pass(2);
      // The line stands from the fourth take on: an item the owner has closed does not come back with the fifth.
      if (times > 3) expect(world.items[0]?.lines[0]?.at).toBe(line as string);
    }
    expect(lasted).toEqual([1, 2, 4, 8, 24, 24]);
    // A new push begins at an hour again, and is no matter of the owner's.
    await notices.reconcile([look({ task: 'F1' }, [seen('red', 'head-2')])]);
    await pass(2);
    const [fresh] = (await notices.take({ notices: [2] }, ferret('lead'))).taken;
    expect(Date.parse(fresh?.taken?.until ?? '') - Date.parse(fresh?.taken?.at ?? '')).toBe(60 * MINUTE);
    await pass(1);
    expect(world.items).toEqual([]);
  });

  it('should come back in one message for all that were taken within some minutes, but no wait before its end', async () => {
    const { world, notices, pass } = noticesWorld({ F1: 'lead', F2: 'other' });
    const isRed = [seen('red')];
    await notices.reconcile([11, 12, 13].map(pull => look({ task: 'F1' }, isRed, pull)));
    await notices.reconcile([look({ task: 'F2' }, isRed, 14), look({ task: 'F1' }, isRed, 15)]);
    await pass(2);
    for (const n of [1, 2, 3]) {
      await notices.take({ notices: [n] }, ferret('lead'));
      world.ms += MINUTE;
    }
    await notices.take({ notices: [4] }, ferret('other'));
    await notices.take({ notices: [5], waitMinutes: 60, why: 'the release' }, ferret('lead'));
    const before = world.said.length;
    await pass(59);
    expect(world.said.slice(before).map(each => [each.to, each.text.match(/^- \d+/gmu)])).toEqual([
      ['lead', ['- 1', '- 2', '- 3']],
    ]);
    expect(world.file.open.map(each => each.taken !== undefined)).toEqual([false, false, false, true, true]);
  });

  it('should be one take when it is said twice, and none when it is a wait on purpose', async () => {
    const { world, notices, pass } = noticesWorld({ F1: 'lead' });
    await notices.reconcile([look({ task: 'F1' }, [seen('red')])]);
    await pass(2);
    for (let times = 0; times < 5; times += 1) await notices.take({ notices: [1] }, ferret('lead'));
    expect(world.file.open[0]?.takes).toHaveLength(1);
    await notices.take({ notices: [1], waitMinutes: 30, why: 'the release' }, ferret('lead'));
    expect(world.file.open[0]?.takes).toHaveLength(1);
    await notices.take({ notices: [1] }, ferret('lead'));
    expect(world.file.open[0]?.takes).toHaveLength(2);
  });

  it('should end when the owner of the wait said, and keep the reason', async () => {
    const { world, notices, pass } = noticesWorld({ F1: 'lead' });
    await notices.reconcile([look({ task: 'F1' }, [seen('green')])]);
    await pass(2);
    await notices.take({ notices: [1], waitMinutes: 180, why: 'the release goes first' }, ferret('lead'));
    await pass(178);
    expect(world.said).toHaveLength(1);
    expect(world.file.open[0]?.taken?.why).toBe('the release goes first');
    // The look has to know a wait on purpose from a plain "I have it".
    expect((await notices.held())[0]?.states[0]).toMatchObject({ taken: true, onPurpose: true });
    await pass(4);
    expect(world.said).toHaveLength(2);
    // And that somebody had it once: a parked task keeps such a one.
    expect((await notices.held())[0]?.states[0]).toEqual({ state: 'green', of: 'head-1', taken: false, hadIt: true });
  });

  it('should be the end of news, which is held as taken until the look has seen it', async () => {
    const { world, notices, pass } = noticesWorld({});
    const news = look({ follower: 'reader' }, [seen('merged', 'c', { once: true })]);
    await notices.reconcile([news]);
    await pass(2);
    expect(world.said.map(each => each.to)).toEqual(['reader']);
    expect(world.said[0]?.text).toContain('News about pull requests:');
    expect((await notices.held())[0]?.states).toEqual([{ state: 'merged', of: 'c', once: true, taken: false }]);
    await notices.take({ notices: [1] }, ferret('reader'));
    await pass(120);
    await notices.reconcile([news]);
    expect(world.said).toHaveLength(1);
    const [state] = (await notices.held())[0]?.states ?? [];
    expect(state).toMatchObject({ taken: true, takenAt: expect.any(String) });
    expect(state).not.toHaveProperty('onPurpose');
    await notices.reconcile([look({ follower: 'reader' }, [])]);
    expect(await notices.held()).toEqual([]);
  });

  it('should be for the ferret it waits for, those above it and a person, and for nobody else', async () => {
    const { notices } = noticesWorld({ F1: 'lead' }, { lead: 'boss' });
    await notices.reconcile([look({ task: 'F1' }, [seen('red')])]);
    expect(await notices.take({ notices: [1, 7] }, ferret('stranger'))).toEqual({
      taken: [],
      over: [],
      unknown: [1, 7],
    });
    expect((await notices.list(ferret('stranger'))).notices).toEqual([]);
    expect((await notices.take({ notices: [1] }, ferret('boss'))).taken).toHaveLength(1);
    expect((await notices.take({ notices: [1] }, OWNER)).taken[0]?.taken?.by).toBe('owner');
  });

  it('should say of one that is over that it is over', async () => {
    const { notices } = noticesWorld({ F1: 'lead' });
    await notices.reconcile([look({ task: 'F1' }, [seen('red')])]);
    await notices.reconcile([look({ task: 'F1' }, [])]);
    expect((await notices.take({ notices: [1] }, ferret('lead'))).over.map(each => each.n)).toEqual([1]);
  });
});
