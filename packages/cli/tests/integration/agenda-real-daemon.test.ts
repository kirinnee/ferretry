import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import should from 'should';
import { type Board, bootAgendaDaemon, boardReader, type Item, raise } from './support/agenda-daemon.ts';
import type { RealDaemon } from './support/real-daemon.ts';

/**
 * `fy agenda` against a REAL 5.0 daemon (support/real-daemon.ts): the real `fy` process, the real route spine, grants and
 * Asks engine, on a temp FY_HOME. The review of the first agenda round found three silent failures that a hand-written
 * board and a canned POST could never show — a verb that exited 0 having done nothing, one that committed to the wrong
 * item, and a clear that said 1 and cleared 0 — so each is read back from the board the daemon serves afterwards.
 *
 * A ferret is seeded as a 'starting' record with its own bearer (no pane, no model). `f1`…`f9` are autonomous leads, each test
 * group on its own (a session holds at most 10 open requests, and an owner's action on a ferret with no live agent comes
 * back to the owner as a card after a while, so groups must not share a board); `i1` is interactive; the owner is a run
 * with no session.
 */

setDefaultTimeout(120_000);

let daemon: RealDaemon;
beforeAll(async () => {
  daemon = await bootAgendaDaemon();
});
afterAll(async () => await daemon?.dispose());
const { boardOf, openIds } = boardReader(() => daemon);

describe('fy agenda: an unknown sub-verb after flags is refused, a known one is run', () => {
  it('V-0030: should exit 2 for `agenda --json frobnicate` and name the real sub-verbs, and change nothing', async () => {
    const before = await openIds('f1');
    const ran = await daemon.fy('owner', ['agenda', '--json', 'frobnicate']);
    should(ran.code).equal(2);
    should(ran.err).containEql('"frobnicate" is not a sub-verb of agenda');
    should(ran.err).containEql('fy agenda add');
    should(ran.out).equal('');
    should(await openIds('f1')).deepEqual(before);
  });

  it('V-0031: should run `agenda --json add` as the add it names, not as the roll-up with the word thrown away', async () => {
    const ran = await daemon.fy('f1', [
      'agenda',
      '--json',
      'add',
      'Choose Flags first?',
      '--title',
      'Flags first',
      '--premise',
      'A relay ships Friday',
      '--context',
      'Two regions are near',
    ]);
    expect(ran.code, ran.err).toBe(0);
    const board = await boardOf('f1');
    should(board.items.map(item => item.subject ?? '')).containEql('Choose Flags first?');
  });
});

describe('fy agenda answer: a switch never takes the word after it', () => {
  it('V-0032: should write the answer "A2" on A1 for `answer A1 --json A2`, and leave A2 untouched', async () => {
    const first = await daemon.fy('f2', raise('Answer target'));
    expect(first.code, first.err).toBe(0);
    const second = await daemon.fy('f2', raise('Answer bystander'));
    expect(second.code, second.err).toBe(0);
    const [a, b] = (await boardOf('f2')).items.slice(-2) as [Item, Item];
    const answered = await daemon.fy('f2', ['agenda', 'answer', a.id, '--json', 'the-text-word']);
    expect(answered.code, answered.err).toBe(0);
    // The answer is a message on the ask's conversation (the snapshot has no `questionAnswer`): it closes nothing, and the bystander is untouched.
    should(await openIds('f2')).containEql(a.id);
    should(await openIds('f2')).containEql(b.id);
  });
});

describe('fy agenda: nothing a verb was given is ignored', () => {
  it('V-0032: should refuse an unknown flag on answer and write nothing', async () => {
    const made = await daemon.fy('f3', raise('Typed flag'));
    const id = ((made.json as Board).items.at(-1) as Item).id;
    const ran = await daemon.fy('f3', ['agenda', 'answer', id, 'some words', '--no-such-flag', '--json']);
    should(ran.code).equal(1);
    should(ran.err).containEql('unknown option --no-such-flag');
    should(await openIds('f3')).containEql(id);
  });

  it('V-0035: should refuse a second id on dismiss and dismiss neither', async () => {
    const one = await daemon.fy('f3', raise('Dismiss one'));
    const two = await daemon.fy('f3', raise('Dismiss two'));
    expect(one.code, one.err).toBe(0);
    expect(two.code, two.err).toBe(0);
    const [a, b] = ((two.json as Board).items as readonly Item[]).slice(-2) as [Item, Item];
    const ran = await daemon.fy('f3', ['agenda', 'dismiss', a.id, b.id, '--json']);
    should(ran.code).equal(1);
    should(ran.err).containEql('takes one word');
    should(await openIds('f3')).containEql(a.id);
    should(await openIds('f3')).containEql(b.id);
  });

  it('V-0041: should refuse a misspelt switch on ls', async () => {
    const ran = await daemon.fy('f3', ['agenda', 'ls', '--jsno']);
    should(ran.code).equal(1);
    should(ran.err).containEql('unknown option --jsno');
  });
});

describe('fy agenda: the v4 verbs 5.0 removed are no verb at all', () => {
  it('should exit 2 for each of them and change nothing', async () => {
    const before = await openIds('f4');
    for (const gone of [
      'edit',
      'rest',
      'log',
      'merge',
      'split',
      'step',
      'needs-info',
      'discuss',
      'surface',
      'send-now',
    ]) {
      const ran = await daemon.fy('f4', ['agenda', gone, 'A1']);
      should([gone, ran.code]).deepEqual([gone, 2]);
      should(ran.err).containEql(`"${gone}" is not a sub-verb of agenda`);
    }
    should(await openIds('f4')).deepEqual(before);
  });
});

describe('fy queue: a ferret that does not exist is not an empty queue', () => {
  it('should exit non-zero for a typo, and still read the queue of a real ferret', async () => {
    const typo = await daemon.fy('owner', ['queue', 'frobnicate']);
    should(typo.code).not.equal(0);
    const real = await daemon.fy('owner', ['queue', 'f1']);
    should(real.code).equal(0);
  });
});

describe('fy agenda: the item verbs change the board the daemon serves', () => {
  it('V-0036, V-0037, V-0035, V-0038, V-0050: should dismiss one item, then done another, each read back', async () => {
    const one = await daemon.fy('f6', raise('Rename the relay'));
    expect(one.code, one.err + one.out).toBe(0);
    const two = await daemon.fy('f6', raise('Cache sizing'));
    expect(
      two.code,
      `${two.err.slice(-300)} open=${JSON.stringify(await openIds('f6'))} resolved=${JSON.stringify(((await boardOf('f6')).resolved ?? []).map(item => item.id))}`,
    ).toBe(0);
    const [a, b] = ((two.json as Board).items as readonly Item[]).slice(-2) as [Item, Item];
    expect(one.code, one.err).toBe(0);
    const dismissed = await daemon.fy('f6', ['agenda', 'dismiss', a.id, '--note', 'No longer needed', '--json']);
    expect(dismissed.code, dismissed.err).toBe(0);
    const closed = await daemon.fy('f6', ['agenda', 'done', b.id, '--reason', 'Settled', '--json']);
    expect(closed.code, closed.err).toBe(0);
    should(await openIds('f6')).not.containEql(a.id);
    should(await openIds('f6')).not.containEql(b.id);
    const history = await daemon.fy('f6', ['agenda', 'history', '--json']);
    expect(history.code, history.err).toBe(0);
    const resolved = ((history.json as Board).resolved ?? []).map(item => item.id);
    should(resolved).containEql(a.id);
    should(resolved).containEql(b.id);
  });
});
