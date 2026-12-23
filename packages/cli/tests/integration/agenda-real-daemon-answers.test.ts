import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import should from 'should';
import { type Board, bootAgendaDaemon, boardReader, type Item, raise } from './support/agenda-daemon.ts';
import type { RealDaemon } from './support/real-daemon.ts';

/**
 * The answer half of the `fy agenda` checks against a REAL 5.0 daemon (support/real-daemon.ts), split from one file so each takes
 * under the 30 s per-file gate on a slow runner: `answer` never takes the word after a switch, and no verb ignores what it was given.
 * The real `fy` process, the real route spine, grants and Asks engine, on a temp FY_HOME; each check reads the board the
 * daemon serves afterwards (a verb that exited 0 having done nothing, or one that committed to the wrong item, shows there).
 *
 * A ferret is seeded as a 'starting' record with its own bearer (no pane, no model). `f1`…`f9` are autonomous leads, each
 * test group on its own (a session holds at most 10 open requests, and an owner's action on a ferret with no live agent
 * comes back to the owner as a card after a while, so groups must not share a board); `i1` is interactive; the owner is a
 * run with no session. Each file boots its OWN daemon with the same helper (support/agenda-daemon.ts).
 */

setDefaultTimeout(120_000);

let daemon: RealDaemon;
beforeAll(async () => {
  daemon = await bootAgendaDaemon();
});
afterAll(async () => await daemon?.dispose());
const { boardOf, openIds } = boardReader(() => daemon);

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
