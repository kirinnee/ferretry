import { describe, expect, it } from 'bun:test';
import type { OnMergeRequest } from '../../../contract/index.ts';
import { BoardError } from '../../../daemon/lib/board/errors.ts';
import { linkTo, pullFlow, pullUrl, withPulls } from '../../support/pull-flow.ts';

const LEAD = { kind: 'ferret', ferret: 'lead' } as const;
const moves = (flow: ReturnType<typeof pullFlow>) =>
  flow.task().history.flatMap(each => (each.type === 'staged' ? [[each.from, each.to, each.actor] as const] : []));

describe('fy task on-merge: what its lead says before', () => {
  it('should move the task on the merge as the lead’s own move, say so in the story, and tell it as news', async () => {
    const flow = pullFlow([withPulls([7])]);
    const { next } = await flow.say({ to: 'built' });
    expect(next).toBe('&F1: when its last open pull request is merged, it goes from work to built.');
    await flow.look();
    expect(flow.task().work.stage).toBe('work');
    flow.merge(7);
    await flow.look();
    expect(flow.task().work.stage).toBe('built');
    expect(moves(flow)).toMatchObject([['work', 'built', { kind: 'ferret', ferret: 'lead' }]]);
    expect(flow.task().links.onMerge).toBeUndefined();
    expect(flow.notes().slice(0, 2)).toEqual([
      'when its last open pull request is merged, it goes from work to built',
      'PR #7 merged: its lead said before where it goes',
    ]);
    expect(flow.notices.told).toEqual([
      ['&F1', 'merged', 'PR #7 of &F1 is merged, and &F1 went from work to built, as you said.'],
    ]);
    await flow.look();
    expect(moves(flow)).toHaveLength(1);
  });

  it('should go from built to done, the way a task that was finished before its merge goes', async () => {
    const base = withPulls([7]);
    const flow = pullFlow([
      { ...base, work: { ...base.work, stage: 'built', milestones: { builtAt: base.createdAt } } },
    ]);
    await flow.say({ to: 'done', from: 'built' });
    expect(flow.task().work.doneSignalledAt).toBeDefined();
    flow.merge(7);
    await flow.look();
    expect(flow.task().work.stage).toBe('done');
    expect(flow.notices.told).toEqual([
      ['&F1', 'merged', 'PR #7 of &F1 is merged, and &F1 went from built to done, as you said.'],
    ]);
  });

  it('should not move a task that stands elsewhere by then, and say why', async () => {
    const flow = pullFlow([withPulls([7])]);
    await flow.say({ to: 'built' });
    await flow.world.work.move('F1' as never, { stage: 'spec', reason: 'it needs a plan' }, LEAD);
    flow.merge(7);
    await flow.look();
    expect(flow.task().work.stage).toBe('spec');
    expect(flow.task().links.onMerge).toBeUndefined();
    expect(flow.notices.told).toEqual([
      [
        '&F1',
        'merged',
        'PR #7 of &F1 merged; it stands at spec (next: fy task stage F1 built). It was not moved as you said: it stands at spec by now, not at work (it was to go from work to built).',
      ],
    ]);
  });

  it('should say what the Board refused, and not try it for ever', async () => {
    const flow = pullFlow([withPulls([7])]);
    await flow.say({ to: 'built' });
    let tries = 0;
    flow.world.work.move = async () => {
      tries += 1;
      throw new BoardError('forbidden', 'the board is put away');
    };
    flow.merge(7);
    for (let at = 0; at < 3; at += 1) await flow.look();
    expect(tries).toBe(1);
    expect(flow.task().links.onMerge).toBeUndefined();
    expect(flow.notices.told).toEqual([
      [
        '&F1',
        'merged',
        'PR #7 of &F1 merged; it stands at work (next: fy task stage F1 built). It was not moved as you said: the board is put away (it was to go from work to built).',
      ],
    ]);
  });

  it('should wait for the last one, or for the one that was named', async () => {
    const last = pullFlow([withPulls([7, 8])]);
    await last.say({ to: 'built' });
    last.merge(7);
    await last.look();
    expect(last.task().work.stage).toBe('work');
    last.merge(8, 'b');
    await last.look();
    expect(last.task().work.stage).toBe('built');
    const named = pullFlow([withPulls([7, 8])]);
    const { next } = await named.say({ to: 'built', pr: pullUrl(8) });
    expect(next).toContain('when PR #8 is merged');
    named.merge(7);
    await named.look();
    expect(named.task().work.stage).toBe('work');
    named.merge(8, 'b');
    await named.look();
    expect(named.task().work.stage).toBe('built');
    const first = pullFlow([withPulls([7, 8])]);
    await first.say({ to: 'built', pr: pullUrl(7) });
    first.merge(7);
    await first.look();
    expect(first.task().work.stage).toBe('built');
    expect(first.notices.states).toEqual(['&F1 merged']);
  });

  it('should move nothing when it is closed, keep the word for the next one, and end no task by a done that was meant for a merge', async () => {
    const flow = pullFlow([withPulls([7])]);
    await flow.say({ to: 'built' });
    flow.pull(7).state = 'CLOSED';
    await flow.look();
    expect(flow.task().work.stage).toBe('work');
    const task = flow.task();
    flow.world.store.cards.set(task.id, { ...task, links: { ...task.links, prs: [...task.links.prs, linkTo(8)] } });
    flow.merge(8);
    await flow.look(11);
    expect(flow.task().work.stage).toBe('built');
    const done = pullFlow([withPulls([7])]);
    await done.say({ to: 'done' });
    done.pull(7).state = 'CLOSED';
    await done.look();
    expect(done.task().work.stage).toBe('work');
    expect(done.notices.states).toEqual(['&F1 closed']);
  });

  it('should be one word at a time, the later one, and be taken back', async () => {
    const flow = pullFlow([withPulls([7])]);
    await flow.say({ to: 'done' });
    await flow.say({ to: 'built' });
    expect(flow.task().work.doneSignalledAt).toBeUndefined();
    expect(flow.task().links.onMerge?.to).toBe('built');
    await flow.say({ to: 'done' });
    expect(flow.task().links.onMerge?.to).toBe('done');
    await flow.say({ off: true });
    expect(flow.task().links.onMerge).toBeUndefined();
    expect(flow.task().work.doneSignalledAt).toBeUndefined();
    expect(flow.say({ off: true })).rejects.toThrow('nothing to take back');
    flow.merge(7);
    await flow.look();
    expect(flow.task().work.stage).toBe('work');
    // A done that is said after the word is the later one: it ends the task, and the word moves nothing beside it.
    const later = pullFlow([withPulls([7])]);
    await later.say({ to: 'built' });
    const task = later.task();
    later.world.store.cards.set(task.id, { ...task, work: { ...task.work, doneSignalledAt: later.now() } });
    later.merge(7);
    await later.look();
    expect(later.task().work.stage).toBe('done');
    expect(later.notices.told[0]?.[2]).toContain('went from work to done');
  });

  it('should be the lead’s alone, and pass to the lead the task has then', async () => {
    const held = withPulls([7], { assignee: 'child' });
    const flow = pullFlow([held]);
    expect(flow.say({ to: 'built' }, 'child')).rejects.toThrow('only who leads &F1 moves it');
    expect(flow.say({ to: 'built' }, 'stranger')).rejects.toThrow();
    await flow.say({ to: 'built' });
    expect(flow.say({ off: true }, 'child')).rejects.toThrow('only who leads &F1 moves it');
    flow.world.store.cards.set('F1' as never, { ...flow.task(), owner: 'other' });
    flow.merge(7);
    await flow.look();
    expect(moves(flow)).toMatchObject([['work', 'built', { kind: 'ferret', ferret: 'other' }]]);
  });

  it.each<[string, OnMergeRequest, string]>([
    ['no move', { to: 'work' }, 'which is no move'],
    ['one that is not linked', { to: 'built', pr: pullUrl(99) }, '#99 is not linked to &F1'],
    ['a done from elsewhere', { to: 'done', from: 'built' }, 'stands at work, not at built'],
  ])('should refuse %s', async (_name, request, words) => {
    const flow = pullFlow([withPulls([7])]);
    expect(flow.say(request)).rejects.toThrow(words);
  });

  it('should refuse what can not come: merged already, over, no pull request for a done, two for one done, no look at GitHub', async () => {
    const merged = pullFlow([withPulls([7])]);
    merged.merge(7);
    await merged.look();
    expect(merged.say({ to: 'built' })).rejects.toThrow('it is merged already, so move it now: fy task stage F1 built');
    const base = withPulls([7]);
    expect(pullFlow([{ ...base, work: { ...base.work, stage: 'done' } }]).say({ to: 'built' })).rejects.toThrow(
      'is done',
    );
    expect(pullFlow([withPulls([])]).say({ to: 'done' })).rejects.toThrow('has no open pull request yet');
    expect(pullFlow([withPulls([7, 8])]).say({ to: 'done', pr: pullUrl(7) })).rejects.toThrow('leave --pr out');
    expect(pullFlow([withPulls([7])], { watching: () => false }).say({ to: 'built' })).rejects.toThrow(
      'does not look at GitHub',
    );
  });

  it('should count for one that is linked later, and answer the same request once', async () => {
    const flow = pullFlow([withPulls([])]);
    const once = async () => await flow.service.say('F1' as never, { to: 'built' }, LEAD, 'one');
    expect((await once()).next).toContain('none is linked yet, and one that is linked later counts');
    expect((await once()).next).toContain('none is linked yet');
    expect(flow.notes()).toHaveLength(1);
    const task = flow.task();
    flow.world.store.cards.set(task.id, { ...task, links: { ...task.links, prs: [linkTo(7)] } });
    flow.merge(7);
    await flow.look();
    expect(flow.task().work.stage).toBe('built');
  });

  it('should try again at the next look when it could not be carried out, and hold up no other task', async () => {
    const flow = pullFlow([withPulls([7]), withPulls([8], { id: 'F2' as never })]);
    await flow.say({ to: 'built' });
    flow.merge(7);
    flow.merge(8, 'b');
    flow.fails.carry = 'the disk is full';
    await flow.look();
    expect(flow.task().work.stage).toBe('work');
    expect(flow.warnings).toEqual(['what was said for the merge of F1 was not carried out yet: the disk is full']);
    expect(flow.notices.states).toContain('&F2 merged');
    flow.fails.carry = undefined;
    flow.restart();
    await flow.look();
    expect(flow.task().work.stage).toBe('built');
    expect(flow.notices.states).toEqual(['&F1 merged', '&F2 merged']);
    expect(flow.notices.told[0]?.[2]).toContain('went from work to built, as you said');
  });
});
