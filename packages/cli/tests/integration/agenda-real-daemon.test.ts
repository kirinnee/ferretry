import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import should from 'should';
import { bootAgendaDaemon, boardReader } from './support/agenda-daemon.ts';
import { FY_COMMAND, type RealDaemon } from './support/real-daemon.ts';

/**
 * The verb-parsing half of the `fy agenda` checks against a REAL 5.0 daemon (support/real-daemon.ts), split from one file so each takes
 * under the 30 s per-file gate on a slow runner: an unknown sub-verb after flags, the removed v4 verbs, a ferret that does not exist.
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
const { openIds } = boardReader(() => daemon);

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

  it('V-0031: the flags of before write nothing, and the command the answer prints, run as it stands in a shell, makes the item with the words that were typed', async () => {
    const before = await openIds('f1');
    const ran = await daemon.fy('f1', [
      'agenda',
      '--json',
      'add',
      'Choose a region for the relay?',
      '--title',
      'Region of the relay',
      '--premise',
      'The relay carries the calls of the shop and moves on Friday',
      '--context',
      // Words a shell would run or stop at: pasted, the command holds them as text.
      'Two regions are near, the `touch ran-a` one is $(touch ran-b) cheaper and the "other" one isn\'t slow\nE\nfor the phones of the shop',
      '--blocking',
    ]);
    should(ran.code).equal(2);
    should(ran.err).containEql('nothing was written');
    should(ran.err).containEql('Not in it, an item has no such field: --blocking.');
    should(await openIds('f1')).deepEqual(before);
    const command = ran.err.slice(ran.err.indexOf('\nfy agenda add'), ran.err.indexOf('\nE\n') + 3);
    const fy = FY_COMMAND.map(word => `'${word}'`).join(' ');
    const made = await daemon.run('f1', ['sh', '-c', `fy() { ${fy} "$@"; }\n${command}`], daemon.home);
    expect(made.code, made.err).toBe(0);
    for (const run of ['ran-a', 'ran-b']) should(existsSync(join(daemon.home, run))).be.false();
    const id = /item (A\d+) created/u.exec(made.out)?.[1] ?? '';
    // The next old line of that title names the topic that stands now, so the owner never gets a second one of the same name.
    const again = await daemon.fy('f1', [
      ...['agenda', 'add', 'Is Friday still right?', '--title', 'Region of the relay', '--new', '--reason', 'the day'],
    ]);
    should(again.code).equal(2);
    should(again.err).match(/^topic: "T\d+"$/mu);
    should(again.err).not.containEql('newTopic');
    const shown = await daemon.fy('f1', ['agenda', 'show', id, '--yaml']);
    should(shown.out).containEql('title: Region of the relay');
    should(shown.out).containEql('Choose a region for the relay?');
    for (const words of [
      'the `touch ran-a` one is $(touch ran-b) cheaper',
      '"other"',
      "isn't slow",
      'for the phones of the shop.',
    ])
      should(shown.out.replaceAll('\\"', '"')).containEql(words);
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
