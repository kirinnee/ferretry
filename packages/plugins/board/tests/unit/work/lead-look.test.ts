import { describe, it } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import should from 'should';
import type { Task, TaskId } from '../../../contract/index.ts';
import { ConversationMessages } from '../../../daemon/adapters/messages.ts';
import { BoardError } from '../../../daemon/lib/board/index.ts';
import { firstAbove, leadsAbove, type Reach, tasksAbove } from '../../../daemon/lib/work/above.ts';
import {
  askedOf,
  forTheOwner,
  lookedLine,
  lookWords,
  nobodyAbove,
  passedOn,
  wasLookedAt,
} from '../../../daemon/lib/work/lead-look.ts';
import { LeadLookService } from '../../../daemon/lib/work/lead-look-service.ts';
import type { RealChange } from '../../../daemon/lib/work/real-change.ts';
import type { NoRoundsWhy } from '../../../daemon/lib/work/review-gate.ts';
import type { BoardCaller } from '../../../daemon/lib/board/index.ts';
import { APPROVED_SPEC, workTask, workWorld } from '../../support/work.ts';
import { triage } from './fixtures.ts';

const SHA = 'a'.repeat(40);
type Read = Extract<RealChange, { kind: 'read' }>;
const change = (more: Partial<Read> = {}): Read => ({
  kind: 'read',
  commits: [SHA],
  files: [{ path: 'src/badge.ts', lines: 4 }],
  uncommitted: [],
  others: [],
  ...more,
});
const id = (name: string): TaskId => name as TaskId;
const under = (name: string) => ({ id: id(name) }) as Task['parent'];
const TOP = workTask({}, { id: id('F1'), title: 'The shop page', owner: 'lead', assignee: null, parent: null });
const PART = workTask(
  { spec: APPROVED_SPEC, triage: triage() },
  { id: id('F2'), title: 'Badge colour', owner: 'lead', assignee: 'child', parent: under('F1') },
);
const ENTRY = 'no-review:F2:v1:one-runtime:aaaaaaaaaa';
const CHILD = { kind: 'ferret', ferret: 'child' } as const;
const LEAD = { kind: 'ferret', ferret: 'lead' } as const;
const BUILT = { stage: 'built', reason: 'looked at the colour on the page' } as const;

const rig = (tasks: readonly Task[] = [TOP, PART]) => {
  const world = workWorld(tasks);
  const seen = {
    ...world,
    change: change() as RealChange,
    why: 'one-runtime' as NoRoundsWhy | undefined,
    reach: new Map<string, Reach>(),
    other: undefined as Error | undefined,
    sent: [] as { ferret: string; text: string; key: string }[],
    notes: [] as string[],
    again: [] as string[],
    againFails: undefined as Error | undefined,
    onAgain: async (): Promise<void> => undefined,
    refuses: undefined as string | undefined,
    his: false,
    warned: [] as string[],
  };
  const make = () =>
    new LeadLookService({
      get: async each => await world.store.get(each),
      reach: async ferret => seen.reach.get(ferret) ?? 'live',
      work: {
        ...world.ports,
        valid: (task: Task) => task,
        actorOf: async (caller: BoardCaller) => ({
          kind: 'ferret',
          name: 'Nova',
          ferret: caller.kind === 'ferret' ? caller.ferret : '?',
        }),
      } as never,
      host: world.board,
      unasked: async () => (seen.why === undefined ? undefined : { why: seen.why, change: seen.change }),
      otherwiseRefused: async () => seen.other,
      again: async each => {
        seen.again.push(each);
        await seen.onAgain();
        if (seen.againFails !== undefined) throw seen.againFails;
      },
      his: async () => seen.his,
      note: async (each, text, requestId) => {
        seen.notes.push(text);
        await world.board.act(each, { action: 'note', text }, { kind: 'daemon' }, requestId);
      },
      tell: async (ferret, text, key) => {
        if (seen.refuses !== undefined) return seen.refuses;
        seen.sent.push({ ferret, text, key });
        return undefined;
      },
      warn: message => void seen.warned.push(message),
    });
  const task = async (name = 'F2') => {
    const found = await world.store.get(id(name));
    if (found === undefined) throw new Error(`no ${name}`);
    return found;
  };
  return { seen, service: make(), make, task };
};
const failing = async (work: Promise<unknown>): Promise<Error> => {
  try {
    await work;
  } catch (error) {
    return error as Error;
  }
  throw new Error('nothing was refused');
};

describe('who above a task may answer for it', () => {
  const get = (tasks: readonly Task[]) => async (each: TaskId) => tasks.find(task => task.id === each);
  it('should name the owner ferrets of the tasks above, nearest first, each once', async () => {
    const middle = { ...PART, id: id('F3'), owner: 'mid', assignee: 'mid' };
    const low = { ...PART, id: id('F4'), parent: under('F3') };
    const above = await tasksAbove(low, get([TOP, middle, low]));
    should(above.map(each => each.id)).eql(['F3', 'F1']);
    should(leadsAbove(low, above)).eql(['mid', 'lead']);
  });
  it('should never name a ferret that only holds a task above, nor one that ever held the task itself', async () => {
    const claimed = { ...TOP, assignee: 'child' };
    should(leadsAbove({ ...PART, assignee: 'other' }, [claimed])).eql(['lead']);
    const held = { type: 'assigned', from: null, to: 'lead', at: PART.createdAt, actor: { kind: 'daemon' } };
    should(leadsAbove({ ...PART, history: [held as never] }, [TOP])).eql([]);
    should(leadsAbove({ ...PART, assignee: null }, [TOP])).eql([]);
  });
  const event = (more: object) => ({ at: PART.createdAt, actor: { kind: 'daemon' }, ...more }) as never;
  const handed = (from: string | null, to: string) => event({ type: 'assigned', from, to });
  const begun = event({ type: 'staged', from: 'spec', to: 'work', reason: 'go', lane: 'doing' });
  const linked = (field: string, value: string) => event({ type: 'linked', field, value });
  it('should never name one that held it first and handed it on, or built on it before anybody had it', async () => {
    // Made for the lead itself: it stands only in `from`.
    should(leadsAbove({ ...PART, history: [begun, handed('lead', 'child')] }, [TOP])).eql([]);
    // Work was linked while nobody had it, so it was its owner's; also when somebody adopted it later.
    for (const work of [linked('commit', SHA), linked('pr', 'https://github.com/o/r/pull/7')])
      should(leadsAbove({ ...PART, history: [begun, work, handed(null, 'child')] }, [TOP])).eql([]);
    const link = linked('commit', SHA);
    const adopted = event({
      type: 'assigned',
      from: 'child',
      to: 'mid',
      adopted: { from: 'lead', reason: 'it ended' },
    });
    should(leadsAbove({ ...PART, owner: 'mid', history: [begun, link, handed(null, 'child'), adopted] }, [TOP])).eql(
      [],
    );
  });
  it('should name the lead whose part stood in Ready, or was handed over before it began, whatever is linked later', async () => {
    for (const history of [
      [begun, handed(null, 'child')],
      [handed(null, 'child'), begun],
      [begun, linked('doc', 'docs/plan.md'), handed(null, 'child'), linked('commit', SHA)],
    ])
      should(leadsAbove({ ...PART, history }, [TOP])).eql(['lead']);
  });
  it('should end where a task above is gone or comes round again', async () => {
    should(await tasksAbove(PART, get([]))).eql([]);
    const loop = { ...TOP, parent: under('F1') };
    should(await tasksAbove(PART, get([loop]))).have.length(1);
  });
  it('should go past a lead that ended, and wait at one nobody can say about', async () => {
    const reach = (map: Record<string, Reach>) => async (ferret: string) => map[ferret] ?? 'live';
    should(await firstAbove(['mid', 'lead'], reach({ mid: 'ended' }))).eql({ kind: 'lead', ferret: 'lead' });
    should(await firstAbove(['mid', 'lead'], reach({ mid: 'unknown' }))).eql({ kind: 'wait' });
    should(await firstAbove(['mid', 'lead'], reach({ mid: 'ended', lead: 'ended' }))).eql({
      kind: 'nobody',
      ended: ['mid', 'lead'],
    });
  });
});

describe('what may be left to a lead', () => {
  const withPlan = (markdown: string | undefined, more: Partial<Task['work']> = {}) => ({
    work: { ...PART.work, spec: { ...APPROVED_SPEC, markdown }, ...more } as Task['work'],
  });
  it('should be a task of low risk whose plan speaks of none of the four', () => {
    should(forTheOwner(PART, 'one-runtime', change())).be.undefined();
  });
  it('should never be one with no difference to see, or no plan to hold it against', () => {
    for (const why of ['no-git', 'no-plan', 'empty-part'] as const) should(forTheOwner(PART, why, change())).equal('');
    // A helper that worked somewhere else and linked nothing: there is nothing to look at.
    should(forTheOwner(PART, 'one-runtime', change({ commits: [], files: [] }))).equal(
      'Git shows no change of this task in its folder.',
    );
    should(forTheOwner(PART, 'one-runtime', change({ commits: [], uncommitted: ['a.ts'] }))).be.undefined();
    // Git is there, and its log or the folder cannot be read: the lead would see nothing either.
    const unread = { kind: 'unread', lacks: 'log', why: 'git keeps no log of it' } as const;
    should(forTheOwner(PART, 'one-runtime', unread)).match(/^What it changed cannot be read/u);
    should(forTheOwner(withPlan(undefined), 'one-runtime', change())).equal('Its plan has no yes.');
    should(forTheOwner(withPlan('', { spec: undefined }), 'one-runtime', change())).equal('Its plan has no yes.');
    const { approved: _approved, ...waiting } = APPROVED_SPEC;
    should(forTheOwner(withPlan('', { spec: waiting }), 'one-runtime', change())).equal('Its plan has no yes.');
  });
  it('should never be one its triage calls risky, or that nobody triaged', () => {
    const risky = (risk: unknown) => withPlan('## Goal\n\nit is said\n', { triage: triage({ risk: risk as never }) });
    should(forTheOwner(risky({ level: 'low', tags: ['security'] }), 'one-runtime', change())).match(/risky/u);
    should(forTheOwner(risky({ level: 'high', tags: [] }), 'one-runtime', change())).match(/risky/u);
    should(forTheOwner(withPlan('x', { triage: undefined }), 'one-runtime', change())).match(/^Nobody triaged it/u);
  });
  it('should read the WHOLE plan, its small print and the files it names too', () => {
    for (const line of [
      'The password is kept.',
      'It costs $5 a month.',
      'Refund them.',
      'Delete the old rows.',
      'Then it goes live.',
      'Change src/login.ts.',
    ])
      should(forTheOwner(withPlan(`## Goal\n\nA badge.\n\n## Notes\n\n${line}\n`), 'one-runtime', change())).match(
        /^Its plan speaks of/u,
      );
  });
});

describe('the words', () => {
  it('should be passed on only by the words for it', () => {
    should(passedOn('For the owner: it changes the login')).equal('it changes the login');
    should(passedOn('for the owner:')).equal('');
    should(passedOn('fine for the owner: yes')).be.undefined();
    should(passedOn(undefined)).be.undefined();
  });
  it('should say how much changed, and how to pass it on', () => {
    const words = lookWords(PART, change(), 'one-runtime');
    should(words).containEql('It changed 4 lines in 1 file, newest commit aaaaaaaaaa.');
    should(words).containEql('--reason "for the owner: <what it touches>"');
    should(lookWords(PART, change({ commits: [] }), 'one-runtime')).not.containEql('newest commit');
    should(words).not.match(/in no commit|not linked/u);
    const more = lookWords(PART, change({ uncommitted: ['a.ts'], others: [SHA, SHA] }), 'one-runtime');
    should(more).containEql('1 more changed file in its folder is in no commit.');
    should(more).containEql('2 other commits made there meanwhile are not linked to it.');
    const linked = { ...PART, links: { ...PART.links, commits: ['aaaaaaaaaa', 'cccccccccc'] } };
    should(lookWords(linked, change(), 'one-runtime')).containEql(
      '1 commit linked to it is not in its folder: ask its ferret where.',
    );
    should(lookWords(PART, { kind: 'later', why: 'slow' }, 'one-runtime')).not.containEql('It changed');
  });
  it('should name who has ended', () => {
    should(nobodyAbove([])).equal('It has no lead above it that may answer.');
    should(nobodyAbove(['Nova'])).equal('Nobody above it can answer: Nova has ended.');
    should(nobodyAbove(['Nova', 'Willow', 'Ash'])).equal(
      'Nobody above it can answer: Nova, Willow and Ash have ended.',
    );
  });
  it('should count for the owner what only leads looked at', () => {
    should(lookedLine(0)).equal('');
    should(lookedLine(1)).equal('1 task under it was looked at by its lead only, not reviewed.');
    should(lookedLine(2)).equal('2 tasks under it were looked at by their lead only, not reviewed.');
  });
});

describe('a helper’s task no review can run for', () => {
  it('should be its lead’s to look at: one message with what git says, and a line on the task', async () => {
    const { seen, service, task } = rig();
    const asked = await service.ask(await task(), 'one-runtime', change(), ENTRY, false);
    should(asked).have.property('kind', 'lead');
    should((asked as { words: string }).words).containEql('is asked to look at it and says built. Raise no item');
    should(seen.sent.map(each => each.ferret)).eql(['lead']);
    should(seen.sent[0]?.text).containEql('It changed 4 lines in 1 file, newest commit aaaaaaaaaa.');
    should(seen.sent[0]?.text).containEql('fy task stage F2 built');
    should(askedOf(await task())).match({ at: 'aaaaaaaaaa' });
  });
  it('should be the owner’s, told by the task he knows, when its plan speaks of the sign-in', async () => {
    const spec = { ...APPROVED_SPEC, markdown: '## Goal\n\nThe login page.\n' };
    const { seen, service, task } = rig([TOP, { ...PART, work: { ...PART.work, spec } }]);
    const asked = await service.ask(await task(), 'one-runtime', change(), ENTRY, false);
    should(asked).match({ kind: 'owner', part: { because: /^Its plan speaks of sign-in/u, top: { id: 'F1' } } });
    should(seen.sent).eql([]);
  });
  it('should be the owner’s when nobody above is there, or he was asked before, or there is no change to look at', async () => {
    const { seen, service, task } = rig();
    seen.reach.set('lead', 'ended');
    should(await service.ask(await task(), 'one-runtime', change(), ENTRY, false)).match({
      kind: 'owner',
      part: { because: /^Nobody above it can answer: .* has ended\.$/u },
    });
    seen.reach.clear();
    should(await service.ask(await task(), 'one-runtime', change(), ENTRY, true)).match({
      part: { because: 'You were asked about it before.' },
    });
    should(await service.ask(await task(), 'no-git', change(), ENTRY, false)).match({
      kind: 'owner',
      part: { because: '' },
    });
    should(seen.sent).eql([]);
  });
  it('should be the owner’s plainly when it is a task of his own', async () => {
    const { service, task } = rig();
    should(await service.ask(await task('F1'), 'one-runtime', change(), ENTRY, false)).eql({ kind: 'owner' });
  });
  it('should wait, with nobody asked, while the lead cannot be read', async () => {
    const { seen, service, task } = rig();
    seen.reach.set('lead', 'unknown');
    should(await service.ask(await task(), 'one-runtime', change(), ENTRY, false)).have.property('kind', 'wait');
    should(seen.sent).eql([]);
    should(seen.notes).eql([]);
  });
  it('should wait, and not say that a lead was asked, when the message was not taken', async () => {
    const { seen, service, task } = rig();
    seen.refuses = 'the mailbox is starting';
    should(await service.ask(await task(), 'one-runtime', change(), ENTRY, false)).match({
      kind: 'wait',
      why: /could not be told: the mailbox is starting$/u,
    });
    should(askedOf(await task())).be.undefined();
    seen.refuses = undefined;
    should(await service.ask(await task(), 'one-runtime', change(), ENTRY, false)).have.property('kind', 'lead');
  });
  it('should be told by a send that says whether it was taken, to the very ferret that is asked', async () => {
    const nova = ferretId('f1');
    const ferrets = new FakeFerrets();
    ferrets.add({ id: nova });
    const talk = fakeConversation();
    const answer = { ok: true };
    const over = (conversation: () => typeof talk | undefined) =>
      // The lead has a lead of its own, where an ordinary message of the Board would go.
      new ConversationMessages(conversation, ferrets, { leadOf: async () => 'f9' } as never, { warn: () => undefined });
    const messages = over(
      () =>
        ({
          ...talk,
          send: async (...sent: Parameters<typeof talk.send>) =>
            answer.ok
              ? await talk.send(...sent)
              : { ok: false, error: { code: 'unavailable', message: 'it is starting' } },
        }) as typeof talk,
    );
    answer.ok = false;
    should(await messages.ask('f1', 'look at it', 'k1')).equal('it is starting');
    answer.ok = true;
    should(await messages.ask('f1', 'look at it', 'k1')).be.undefined();
    should((await talk.sends(nova)).sends.map(sent => sent.message)).eql(['look at it']);
    should(await over(() => undefined).ask('f1', 'look at it', 'k1')).equal('Conversation is off');
    should(await messages.ask('no ferret!', 'look at it', 'k1')).match(/is no ferret$/u);
  });
});

describe('the lead says built', () => {
  it('should build it as looked at, never as reviewed, in the lead’s name', async () => {
    const { service, task, seen } = rig();
    const answer = await service.built(id('F2'), BUILT, LEAD);
    should(answer).be.ok();
    const built = await task();
    should(built.work.stage).equal('built');
    const move = built.history.findLast(event => event.type === 'staged');
    should(move).match({ to: 'built', actor: { kind: 'ferret', ferret: 'lead' } });
    should((move as { reason: string }).reason).match(
      /^looked at by its lead, not reviewed \(only one runtime is set up.*\), at aaaaaaaaaa\. .* says: looked at the colour/u,
    );
    should(wasLookedAt(built)).be.true();
    should((await seen.reviews.standing(id('F2'))).kind).not.equal('passed');
    should(await service.lookedUnder(await task('F1'))).equal(1);
  });
  it('should not be said by its own ferret, by a stranger, by the owner, or for another stage', async () => {
    const { service, task } = rig();
    for (const caller of [CHILD, { kind: 'ferret', ferret: 'other' } as const, { kind: 'owner' } as const])
      should(await service.built(id('F2'), BUILT, caller)).be.undefined();
    should(await service.built(id('F2'), { stage: 'parked', reason: 'later' } as never, LEAD)).be.undefined();
    should(await service.built(id('F1'), BUILT, LEAD)).be.undefined();
    should(await service.built(id('F9'), BUILT, LEAD)).be.undefined();
    should((await task()).work.stage).equal('work');
  });
  it('should not be said by a helper that took its lead’s task', async () => {
    const { service } = rig([{ ...TOP, assignee: 'child' }, PART]);
    should(await service.built(id('F2'), BUILT, CHILD)).be.undefined();
  });
  it('should count only while the program itself finds that no review can run', async () => {
    const { seen, service, task } = rig();
    for (const why of [undefined, 'no-git', 'no-plan', 'empty-part'] as const) {
      seen.why = why;
      // Whatever its words claim.
      should(await service.built(id('F2'), { stage: 'built', reason: 'no review can run here' }, LEAD)).be.undefined();
    }
    should((await task()).work.stage).equal('work');
  });
  it('should pass on to the owner what it found in the difference, in its own words', async () => {
    const { service, task } = rig();
    const passes = { stage: 'built', reason: 'for the owner: it changes the login' } as const;
    should(await service.built(id('F2'), passes, LEAD)).be.undefined();
    should((await task()).work.stage).equal('work');
    should(await service.ask(await task(), 'one-runtime', change(), ENTRY, false)).match({
      kind: 'owner',
      part: { because: /looked at it and passes it on to you: it changes the login$/u },
    });
    await service.built(id('F2'), { stage: 'built', reason: 'for the owner:' }, LEAD);
    should(await service.ask(await task(), 'one-runtime', change(), ENTRY, false)).match({
      part: { because: /passes it on to you\.$/u },
    });
  });
  it('should count for the commit it was asked about: newer work is shown first, and the word is said again', async () => {
    const { seen, service, task } = rig();
    await service.ask(await task(), 'one-runtime', change(), ENTRY, false);
    seen.change = change({ commits: [SHA, 'b'.repeat(40)] });
    const refused = await failing(service.built(id('F2'), BUILT, LEAD));
    should(refused.message)
      .containEql('changed after you were asked')
      .and.containEql('look at it as it is now, at bbbbbbbbbb');
    should((await task()).work.stage).equal('work');
    should(await service.built(id('F2'), BUILT, LEAD)).be.ok();
    const move = (await task()).history.findLast(event => event.type === 'staged') as { reason: string };
    should(move.reason).containEql(', at bbbbbbbbbb');
  });
  it('should say so too when what was in no commit was committed, or the commits are gone', async () => {
    const { seen, service, task } = rig();
    await service.ask(await task(), 'one-runtime', change({ commits: [], uncommitted: ['a.ts'] }), ENTRY, false);
    should((await failing(service.built(id('F2'), BUILT, LEAD))).message).containEql('at aaaaaaaaaa');
    seen.change = change({ commits: [], uncommitted: ['a.ts'] });
    should((await failing(service.built(id('F2'), BUILT, LEAD))).message).containEql('its folder as it is now');
    should(await service.built(id('F2'), BUILT, LEAD)).be.ok();
  });
  it('should be refused when the task changed while the lead said it, or something else is in its way', async () => {
    const { seen, service, task } = rig();
    seen.other = new BoardError('blocked-by', 'it waits for another task');
    should((await failing(service.built(id('F2'), BUILT, LEAD))).message).equal('it waits for another task');
    seen.other = undefined;
    const held = await task();
    const late = new LeadLookService({
      ...(service as unknown as { ports: ConstructorParameters<typeof LeadLookService>[0] }).ports,
      unasked: async () => {
        seen.store.cards.set(id('F2'), { ...held, assignee: 'other' });
        return { why: 'one-runtime', change: change() };
      },
    });
    should((await failing(late.built(id('F2'), BUILT, LEAD))).message).containEql(
      'changed meanwhile: look at it again',
    );
    should((await task()).work.stage).equal('work');
  });
  it('should say so without words of the lead’s', async () => {
    const { seen, service, task } = rig();
    seen.change = change({ commits: [], uncommitted: ['a.ts'] });
    await service.built(id('F2'), { stage: 'built' } as never, LEAD);
    const move = (await task()).history.findLast(event => event.type === 'staged') as { reason: string };
    should(move.reason).startWith('looked at by its lead, not reviewed (').and.endWith(')');
  });
});

describe('a lead that was asked and ended', () => {
  const asked = async () => {
    const at = rig();
    await at.service.ask(await at.task(), 'one-runtime', change(), ENTRY, false);
    return at;
  };
  it('should not hold the question: it goes on upwards, also after a restart, once', async () => {
    const { seen, service, make } = await asked();
    await service.tidy();
    should(seen.again).eql([]);
    seen.reach.set('lead', 'unknown');
    await service.tidy();
    should(seen.again).eql([]);
    seen.reach.set('lead', 'ended');
    const started = make();
    await started.tidy();
    await started.tidy();
    should(seen.again).eql(['F2']);
    should(seen.warned).eql([]);
  });
  it('should be tried again until somebody is asked, whatever is in the way, and end when the owner has it', async () => {
    const { seen, service } = await asked();
    await service.tidy();
    seen.reach.set('lead', 'ended');
    seen.againFails = new Error('asks is down');
    await service.tidy();
    await service.tidy();
    should(seen.again).have.length(2);
    should(seen.warned[0]).containEql('did not go on: asks is down');
    // It waits on another task now: no warning, and it is not forgotten.
    seen.againFails = new BoardError('blocked-by', 'it waits for another task');
    await service.tidy();
    await service.tidy();
    should(seen.again).have.length(4);
    should(seen.warned).have.length(2);
    seen.his = true;
    await service.tidy();
    seen.his = false;
    await service.tidy();
    should(seen.again).have.length(4);
  });
  it('should be looked after under its next lead once that one is asked', async () => {
    const mid = { ...PART, id: id('F3'), owner: 'mid', assignee: 'mid' };
    const low = { ...PART, id: id('F4'), owner: 'mid', parent: under('F3') };
    const { seen, service, task } = rig([TOP, mid, low]);
    await service.tidy();
    await service.ask(await task('F4'), 'one-runtime', change(), ENTRY, false);
    seen.reach.set('mid', 'ended');
    seen.againFails = new BoardError('blocked-by', 'its next lead is asked');
    seen.onAgain = async () => void (await service.ask(await task('F4'), 'one-runtime', change(), ENTRY, false));
    await service.tidy();
    should(seen.sent.map(each => each.ferret)).eql(['mid', 'lead']);
    await service.tidy();
    should(seen.again).eql(['F4']);
    should(seen.warned).eql([]);
  });
  it('should be forgotten once the task is built', async () => {
    const { seen, service } = await asked();
    await service.tidy();
    await service.ask((await seen.store.get(id('F2'))) as Task, 'one-runtime', change(), `${ENTRY}:2`, false);
    await service.built(id('F2'), BUILT, LEAD);
    seen.reach.set('lead', 'ended');
    await service.tidy();
    should(seen.again).eql([]);
  });
  it('should let go of a task that moved on by another way', async () => {
    const { seen, service, task } = await asked();
    await service.tidy();
    const now = await task();
    seen.store.cards.set(id('F2'), { ...now, work: { ...now.work, stage: 'built' } } as Task);
    seen.reach.set('lead', 'ended');
    await service.tidy();
    should(seen.again).eql([]);
  });
  it('should warn and go on when the Board cannot be read', async () => {
    const { seen, service } = rig();
    seen.store.workAt = async () => {
      throw new Error('the board is busy');
    };
    await service.tidy();
    should(seen.warned[0]).containEql('the board is busy');
  });
});
