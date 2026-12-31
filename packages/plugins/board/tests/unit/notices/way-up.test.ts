/** TOLD IS NOT TAKEN: the time, the steps up, the limit of an hour, and what happens with and without a Warden. */
import { describe, expect, it } from 'bun:test';
import type { NoticeTold } from '../../../contract/index.ts';
import { outOfTime, stepAfter, type TellingNow } from '../../../daemon/lib/notices/way-up.ts';
import { look, MINUTE, noticesWorld, seen, START } from '../../support/notices-world.ts';

const at = (minutes: number): string => new Date(START + minutes * MINUTE).toISOString();
const ADDRESS = 'https://github.com/acme/app/pull/12';
const ferret = (id: string) => ({ kind: 'ferret', ferret: id }) as const;
const told = (over: Partial<NoticeTold> = {}): NoticeTold => ({
  step: 'first',
  to: 'lead',
  at: at(0),
  sendId: 's',
  ...over,
});
const telling = (nowMinute: number, over: Partial<TellingNow> = {}): TellingNow => ({
  told: told(),
  fate: { kind: 'in', at: at(0) },
  ferret: { is: 'resting', since: at(0) },
  limitMs: 10 * MINUTE,
  startedMs: START,
  nowMs: START + nowMinute * MINUTE,
  ...over,
});

describe('when the time is over', () => {
  it.each([
    ['at rest, 9 minutes', telling(9), undefined],
    ['at rest, 10 minutes', telling(10), true],
    ['from the end of its turn', telling(19, { ferret: { is: 'resting', since: at(10) } }), undefined],
    ['10 minutes after its turn', telling(20, { ferret: { is: 'resting', since: at(10) } }), true],
    ['from the delivery', telling(19, { fate: { kind: 'in', at: at(10) } }), undefined],
    ['at work', telling(119, { ferret: { is: 'working', since: at(1) } }), undefined],
    ['at work for two hours', telling(120, { ferret: { is: 'working', since: at(1) } }), false],
    ['resting anew again and again', telling(120, { ferret: { is: 'resting', since: at(119) } }), false],
    ['never delivered', telling(10, { fate: { kind: 'waiting' } }), false],
    ['lost', telling(1, { fate: { kind: 'lost' } }), false],
    ['nobody has it, just now', telling(4, { fate: { kind: 'absent' } }), undefined],
    ['nobody has it any more', telling(6, { fate: { kind: 'absent' } }), false],
    ['could not be reached', telling(0, { told: told({ unheard: true }) }), false],
    ['has just stopped', telling(1, { ferret: { is: 'stopped', since: at(0) } }), undefined],
    ['has stopped', telling(2, { ferret: { is: 'stopped', since: at(0) } }), true],
    ['a daemon that has just started', telling(60, { startedMs: START + 55 * MINUTE }), undefined],
    ['a clock that was put back', telling(-60), true],
    ['the owner has it', telling(600, { told: told({ step: 'owner' }) }), undefined],
  ])('%s', (_name, now, canWake) => {
    expect(outOfTime(now)).toEqual(canWake === undefined ? undefined : { canWake });
  });

  it.each([
    ['first', true, true, 'again'],
    ['first', false, true, 'lead'],
    ['first', false, false, 'owner'],
    ['again', true, true, 'lead'],
    ['again', true, false, 'owner'],
    ['lead', true, true, 'lead'],
    ['lead', true, false, 'owner'],
    ['lead', false, true, 'lead'],
  ] as const)('after %s (can wake %p, has a lead %p) comes %s', (step, canWake, hasLead, next) => {
    expect(stepAfter(step, canWake, hasLead)).toBe(next);
  });
});

describe('a notice nobody takes, with no Warden there', () => {
  const start = async (above: Readonly<Record<string, string>> = { lead: 'boss' }) => {
    const rig = noticesWorld({ F1: 'lead' }, above);
    await rig.notices.reconcile([look({ task: 'F1' }, [seen('red')])]);
    return rig;
  };

  it('should wake its ferret once more, then its lead, and then stand on the item of the owner', async () => {
    const { world, pass } = await start();
    await pass(12);
    expect(world.said.map(each => each.to)).toEqual(['lead', 'lead']);
    expect(world.said[1]?.text).toContain('(told before, not taken yet)');
    await pass(10);
    expect(world.said.map(each => each.to)).toEqual(['lead', 'lead', 'boss']);
    expect(world.said[2]?.text).toContain('your ferret :lead was told and did not take it');
    expect(world.items).toEqual([]);
    await pass(11);
    expect(world.items).toMatchObject([
      {
        about: 'nobody',
        lines: [
          {
            n: 1,
            title: 'PR 12 of app waits: :boss does not answer',
            name: 'PR 12 of app',
            line: expect.stringMatching(
              /^\[Pull request 12 of acme\/app\]\(.*\) for “Water the garden” has red checks\. :boss was told on .* P[SD]T and has not answered\.$/u,
            ),
          },
        ],
      },
    ]);
    const writes = world.itemWrites;
    await pass(300);
    expect(world.said).toHaveLength(3);
    expect(world.itemWrites).toBe(writes);
  });

  it('should climb the whole ladder, one lead after the other, and stand on the item of the owner only past the last one', async () => {
    const { world, pass } = await start({ lead: 'boss', boss: 'chief' });
    await pass(12);
    expect(world.said.map(each => each.to)).toEqual(['lead', 'lead']);
    await pass(10);
    expect(world.said.map(each => each.to)).toEqual(['lead', 'lead', 'boss']);
    expect(world.items).toEqual([]);
    await pass(12);
    expect(world.said.map(each => each.to)).toEqual(['lead', 'lead', 'boss', 'chief']);
    expect(world.said[3]?.text).toContain('your ferret :boss was told and did not take it');
    expect(world.items).toEqual([]);
    await pass(12);
    expect(world.said).toHaveLength(4);
    expect(world.items).toHaveLength(1);
    expect(world.items[0]?.lines[0]?.title).toContain(':chief does not answer');
  });

  it('should take the notice off the ladder at the lead that takes it: nobody above is told', async () => {
    const { world, notices, pass } = await start({ lead: 'boss', boss: 'chief' });
    await pass(22);
    expect(world.said.map(each => each.to)).toEqual(['lead', 'lead', 'boss']);
    await notices.take({ notices: [1] }, ferret('boss'));
    await pass(60);
    expect(world.said.map(each => `${each.to}: ${each.text.slice(0, 90)}`)).toHaveLength(3);
    expect(world.items).toEqual([]);
  });

  it('should stop at any step once it is taken or is over, and leave the item', async () => {
    const { world, notices, pass } = await start();
    await pass(12);
    await notices.take({ notices: [1] }, ferret('lead'));
    await pass(50);
    expect(world.said).toHaveLength(2);
    await notices.reconcile([look({ task: 'F1' }, [])]);
    await notices.reconcile([look({ task: 'F1' }, [seen('red')])]);
    await pass(40);
    expect(world.items).toHaveLength(1);
    await notices.reconcile([look({ task: 'F1' }, [])]);
    await pass(1);
    expect(world.items).toEqual([]);
  });

  it('should still know that a message went in when its record is gone', async () => {
    const { world, pass } = await start();
    await pass(3);
    world.fates.clear();
    await pass(6);
    expect(world.said).toHaveLength(1);
    await pass(3);
    expect(world.said.map(each => each.to)).toEqual(['lead', 'lead']);
  });

  it('should go straight up from a ferret that never gets the message', async () => {
    const { world, pass } = await start();
    world.deaf.add('lead');
    await pass(12);
    expect(world.said.map(each => each.to)).toEqual(['lead', 'boss']);
  });

  it('should go straight up from a ferret somebody stopped', async () => {
    const { world, pass } = await start();
    world.stopped.add('lead');
    await pass(4);
    expect(world.said.map(each => each.to)).toEqual(['boss']);
  });

  it('should be the owner’s at once where nobody is left at all', async () => {
    const { world, pass } = await start({});
    world.over.add('lead');
    await pass(4);
    expect(world.said).toEqual([]);
    expect(world.items).toHaveLength(1);
  });

  it('should try the item again when it was refused', async () => {
    const { world, pass } = await start({});
    world.over.add('lead');
    world.isItemRefused = true;
    await pass(4);
    expect(world.items).toEqual([]);
    world.isItemRefused = false;
    await pass(1);
    expect(world.items).toHaveLength(1);
  });

  it('should end news nobody reads without the owner', async () => {
    const { world, notices, pass } = noticesWorld({}, { reader: 'boss' });
    await notices.reconcile([look({ follower: 'reader' }, [seen('merged', 'c', { once: true })])]);
    await pass(60);
    expect(world.said.map(each => each.to)).toEqual(['reader', 'reader', 'boss']);
    expect(world.file.open[0]?.taken?.by).toBe('nobody');
    expect(world.items).toEqual([]);
  });

  it('should count nothing while the ferrets can not be read', async () => {
    const { world, pass } = await start();
    await pass(2);
    world.isUnread = true;
    await pass(30);
    expect(world.said).toHaveLength(1);
    world.isUnread = false;
    await pass(1);
    expect(world.said).toHaveLength(2);
  });
});

describe('a ferret with a lot of it', () => {
  it('should be woken six times an hour at most, and lose nothing', async () => {
    const { world, notices, pass } = noticesWorld({ F1: 'lead' });
    world.doing.set('lead', { is: 'working', since: at(0) });
    for (let pull = 1; pull <= 10; pull += 1) {
      await notices.reconcile([look({ task: 'F1' }, [seen('red')], pull)]);
      await pass(2);
    }
    expect(world.said).toHaveLength(6);
    expect(world.file.open.filter(each => each.told.length === 0)).toHaveLength(4);
    await pass(45);
    expect(world.said).toHaveLength(7);
    expect(world.said[6]?.text).toContain('fy notice take 7 8 9 10');
    expect(world.file.open.every(each => each.told.length === 1)).toBe(true);
  });

  it('should get what is new in the same message as what is told again', async () => {
    const { world, notices, pass } = noticesWorld({ F1: 'lead' }, { lead: 'boss' });
    await notices.reconcile([look({ task: 'F1' }, [seen('red')])]);
    // One beat before its time is over.
    await pass(32 / 3);
    await notices.reconcile([look({ task: 'F1' }, [seen('conflict')], 13)]);
    await pass(1);
    expect(world.said).toHaveLength(2);
    expect(world.said[1]?.text).toContain('- 1: ');
    expect(world.said[1]?.text).toContain('- 2: ');
  });
});

describe('with a Warden there', () => {
  const start = async () => {
    const rig = noticesWorld({ F1: 'lead' }, { lead: 'boss' });
    await rig.notices.reconcile([look({ task: 'F1' }, [seen('red')])]);
    /** Minutes in which the Warden asks and says nothing. */
    const watched = async (minutes: number): Promise<void> => {
      for (let each = 0; each < minutes; each += 1) {
        await rig.notices.way.due();
        await rig.pass(1);
      }
    };
    return { ...rig, watched };
  };

  it('should take no step by itself, and take the one the Warden says', async () => {
    const { world, notices, watched } = await start();
    await watched(20);
    expect(world.said).toHaveLength(1);
    expect(await notices.way.due()).toEqual([{ n: 1, ferret: 'lead', next: 'again' }] as never);
    await notices.way.go([{ n: 1, next: 'lead' }]);
    await notices.settled();
    expect(world.said.map(each => each.to)).toEqual(['lead', 'boss']);
    await notices.way.go([{ n: 1, next: 'lead' }]);
    await notices.settled();
    expect(world.said).toHaveLength(2);
    await watched(12);
    await notices.way.go([{ n: 1, next: 'again' }]);
    await notices.settled();
    expect(await notices.way.left()).toMatchObject([{ n: 1 }]);
    expect(world.items).toEqual([]);
  });

  it('should go on alone three minutes after the Warden last asked', async () => {
    const { world, watched, pass } = await start();
    await watched(20);
    await pass(3);
    expect(world.said).toHaveLength(2);
  });

  it('should be the owner’s where the Warden asks for a lead there is not', async () => {
    const { notices, pass, world } = noticesWorld({ F1: 'lead' });
    await notices.reconcile([look({ task: 'F1' }, [seen('red')])]);
    await pass(2);
    world.ms += 11 * MINUTE;
    await notices.way.due();
    await notices.way.go([
      { n: 1, next: 'lead' },
      { n: 9, next: 'lead' },
    ]);
    await notices.settled();
    expect(await notices.way.left()).toHaveLength(1);
  });
});

describe('a merge only the owner may do', () => {
  it('should wake nobody and stand on one item of the lead for all of them, until it is over', async () => {
    const { world, notices, pass } = noticesWorld({ F1: 'lead', F2: 'other' }, { lead: 'boss' });
    const waits = seen('owner-merge', 'head-1', { waitsFor: 'owner' });
    await notices.reconcile([
      look({ task: 'F1' }, [waits]),
      look({ task: 'F1' }, [waits], 13),
      look({ task: 'F2' }, [waits], 14),
      look({ task: 'F9' }, [waits], 15),
    ]);
    await pass(200);
    expect(world.said).toEqual([]);
    expect(world.items.map(each => [each.about, each.lead, each.lines.map(line => line.n)])).toEqual([
      ['merge', 'lead', [1, 2]],
      ['merge', 'other', [3]],
      ['merge', undefined, [4]],
    ]);
    const [first, , gone] = world.items;
    expect(first?.lines[0]?.line).toBe(
      `[Pull request 12 of acme/app](${ADDRESS}) for “Water the garden” waits for its merge.`,
    );
    // The task is gone: its line has no title.
    expect(gone?.lines[0]?.line).toBe(
      '[Pull request 15 of acme/app](https://github.com/acme/app/pull/15) waits for its merge.',
    );
    const writes = world.itemWrites;
    world.isUnread = true;
    await pass(3);
    expect(world.itemWrites).toBe(writes);
    world.isUnread = false;
    world.over.add('lead');
    await notices.reconcile([look({ task: 'F2' }, [], 14), look({ task: 'F9' }, [], 15)]);
    await pass(1);
    expect(world.items.map(each => each.lead)).toEqual(['boss']);
  });

  it('should read the items of its lead once a minute, and at once for another pull request', async () => {
    const { world, notices, pass } = noticesWorld({ F1: 'lead' });
    const waits = seen('owner-merge', 'head-1', { waitsFor: 'owner' });
    await notices.reconcile([look({ task: 'F1' }, [waits])]);
    await pass(10);
    expect(world.namedAsked).toBe(10);
    await notices.reconcile([look({ task: 'F1' }, [waits], 13)]);
    await pass(1 / 3);
    expect(world.namedAsked).toBe(11);
  });

  it('should not stand before the owner twice: its lead has asked for the merge itself', async () => {
    const { world, notices, pass } = noticesWorld({ F1: 'lead' });
    const waits = seen('owner-merge', 'head-1', { waitsFor: 'owner' });
    await notices.reconcile([look({ task: 'F1' }, [waits]), look({ task: 'F1' }, [waits], 13)]);
    world.named.add(ADDRESS);
    await pass(1);
    expect(world.items.map(each => each.lines.map(line => line.n))).toEqual([[2]]);
    world.named.add('https://github.com/acme/app/pull/13');
    await pass(1);
    expect(world.items).toEqual([]);
    // While nobody can tell, it stays as it is; once the lead's own item is closed, the line is there.
    world.named.clear();
    world.isAgendaAway = true;
    await pass(1);
    expect(world.items).toEqual([]);
    world.isAgendaAway = false;
    await pass(1);
    expect(world.items.map(each => each.lines.map(line => line.n))).toEqual([[1, 2]]);
  });
});
