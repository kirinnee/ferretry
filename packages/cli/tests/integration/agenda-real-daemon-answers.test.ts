import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import should from 'should';
import { type Board, bootAgendaDaemon, boardReader, type Item, olderItem } from './support/agenda-daemon.ts';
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
  it('V-0032: should refuse the gone `answer` with the command to run, and leave both items untouched', async () => {
    const first = await olderItem(daemon, 'f2', 'Answer target');
    expect(first.code, first.err).toBe(0);
    const second = await olderItem(daemon, 'f2', 'Answer bystander');
    expect(second.code, second.err).toBe(0);
    const [a, b] = (await boardOf('f2')).items.slice(-2) as [Item, Item];
    const answered = await daemon.fy('f2', ['agenda', 'answer', a.id, '--json', 'the-text-word']);
    // `answer` is gone: it says to put the answer in the rewritten item, and writes nothing.
    should(answered.code).equal(2);
    should(answered.err).containEql('fy agenda put');
    should(await openIds('f2')).containEql(a.id);
    should(await openIds('f2')).containEql(b.id);
  });
});

describe('an item raised with the flags that are gone, still open after the update', () => {
  const OPTIONS = [{ label: 'East', description: 'near' }, { label: 'West' }];
  const kinds = [
    [
      'a choice',
      { kind: 'choice', ask: { kind: 'multiple-choice', options: OPTIONS } },
      { kind: 'multiple-choice', choice: 'East' },
    ],
    [
      'a form',
      { kind: 'form', fields: [{ id: 'region', type: 'one', label: 'Which region?', options: OPTIONS }] },
      { kind: 'form', answers: [{ id: 'region', picked: 'East' }] },
    ],
  ] as const;
  for (const [name, asked, response] of kinds)
    it(`${name} is read, the owner answers it, and the ferret reads that answer`, async () => {
      const made = await olderItem(daemon, 'f4', `Older ${name}`, asked);
      expect(made.code, made.err).toBe(0);
      const item = ((made.json as Board).items as readonly (Item & { askVersion?: number })[]).at(-1) as Item & {
        askVersion?: number;
      };
      const shown = await daemon.fy('f4', ['agenda', 'show', item.id]);
      expect(shown.code, shown.err).toBe(0);
      should(shown.out).containEql('East');
      const answered = await daemon.call(
        'POST',
        '/v1/ferrets/f4/agenda',
        {
          action: 'resolve',
          id: item.id,
          ...(item.askVersion === undefined ? {} : { askVersion: item.askVersion }),
          response,
        },
        { 'x-fy-request-id': crypto.randomUUID() },
      );
      expect(answered.status, answered.text).toBe(200);
      const read = await daemon.fy('f4', ['agenda', 'show', item.id, '--json']);
      expect(read.code, read.err).toBe(0);
      should(JSON.stringify((read.json as { ownerAnswer?: unknown }).ownerAnswer ?? read.json)).containEql('East');
    });
});

describe('fy agenda: nothing a verb was given is ignored', () => {
  it('V-0032: should refuse an unknown flag on answer and write nothing', async () => {
    const made = await olderItem(daemon, 'f3', 'Typed flag');
    const id = ((made.json as Board).items.at(-1) as Item).id;
    const ran = await daemon.fy('f3', ['agenda', 'answer', id, 'some words', '--no-such-flag', '--json']);
    should(ran.code).equal(1);
    should(ran.err).containEql('unknown option --no-such-flag');
    should(await openIds('f3')).containEql(id);
  });

  it('V-0035: should refuse a second id on dismiss and dismiss neither', async () => {
    const one = await olderItem(daemon, 'f3', 'Dismiss one');
    const two = await olderItem(daemon, 'f3', 'Dismiss two');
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
