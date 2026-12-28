import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import { type Board, bootAgendaDaemon, boardReader, type Item, olderItem } from './support/agenda-daemon.ts';
import type { RealDaemon } from './support/real-daemon.ts';

/** The second half of agenda-real-daemon.test.ts (its header says why): clear, a target before the verb, show and put. */

setDefaultTimeout(120_000);

let daemon: RealDaemon;
beforeAll(async () => {
  daemon = await bootAgendaDaemon();
});
afterAll(async () => await daemon?.dispose());
const { boardOf, openIds } = boardReader(() => daemon);

describe('fy agenda clear --agents: it clears what the dry run listed, or says it did not', () => {
  it('V-0033: should dismiss the open ask of an autonomous lead, count it, and leave the board empty', async () => {
    const f2 = await olderItem(daemon, 'f7', 'Backlog');
    expect(f2.code, f2.err).toBe(0);
    const listed = await daemon.fy('owner', ['agenda', 'clear', '--agents', '--dry-run']);
    expect(listed.code, listed.err).toBe(0);
    const said = /would clear (\d+) open asks? on (\d+) agent ferrets?/u.exec(listed.out);
    should(said).not.equal(null);
    const [, asks, ferrets] = said as RegExpExecArray;
    const cleared = await daemon.fy('owner', ['agenda', 'clear', '--agents', '--yes', '--json']);
    should(cleared.code).equal(0);
    should(cleared.json).deepEqual({ cleared: Number(asks), ferrets: Number(ferrets) });
    should(Number(asks)).be.above(0);
    should(await openIds('f7')).deepEqual([]);
  });

  it('V-0033: should leave the item of a ferret a person started, also one that works on its own, and count it nowhere', async () => {
    const agent = await olderItem(daemon, 'f7', 'Second backlog');
    expect(agent.code, agent.err).toBe(0);
    const before = await daemon.fy('owner', ['agenda', 'clear', '--agents', '--dry-run']);
    const his = await olderItem(daemon, 'f6', 'Started by a person');
    expect(his.code, his.err).toBe(0);
    const listed = await daemon.fy('owner', ['agenda', 'clear', '--agents', '--dry-run']);
    should(listed.out).equal(before.out);
    const cleared = await daemon.fy('owner', ['agenda', 'clear', '--agents', '--yes', '--json']);
    should(cleared.code).equal(0);
    should(await openIds('f7')).deepEqual([]);
    should(await openIds('f6')).have.length(1);
  });

  it('V-0033: should never read an interactive ferret’s board', async () => {
    const own = await olderItem(daemon, 'i1', 'Interactive ask');
    expect(own.code, own.err).toBe(0);
    const ran = await daemon.fy('owner', ['agenda', 'clear', '--agents', '--yes', '--json']);
    should(ran.code).equal(0);
    should(await openIds('i1')).have.length(1);
  });
});

describe('fy agenda: a target said before the sub-verb is the target, never the verb', () => {
  // f9 is these tests' own board, raised on once and never cleared: f1's is not stable (an earlier `agenda clear --agents`
  // closes its items and the daemon brings them back to the owner as cards a few seconds later, sooner or later by machine
  // load), so a read of f1 before the `ls` and the `ls` itself could differ with nothing written by it (run 48249982976).
  beforeAll(async () => {
    const raised = await olderItem(daemon, 'f9', 'Target board');
    expect(raised.code, raised.err).toBe(0);
  });
  const forms: readonly (readonly [string, readonly string[]])[] = [
    ['--session f9', ['--session', 'f9']],
    ['--session=f9', ['--session=f9']],
    ['-s f9', ['-s', 'f9']],
    ['--ferret f9', ['--ferret', 'f9']],
  ];
  for (const [label, target] of forms)
    it(`V-0041: should list f9's agenda for \`agenda ${label} ls --json\`, as it does for \`agenda ls ${label}\``, async () => {
      const expected = await openIds('f9');
      should(expected).have.length(1);
      const ran = await daemon.fy('owner', ['agenda', ...target, 'ls', '--json']);
      expect(ran.code, ran.err).toBe(0);
      should((ran.json as Board).items.map(item => item.id)).deepEqual(expected);
    });

  it('V-0035: should dismiss the ask on the board named "done", not resolve the one on the board named "dismiss"', async () => {
    const target = await olderItem(daemon, 'done', 'Target board');
    expect(target.code, target.err).toBe(0);
    const bystander = await olderItem(daemon, 'dismiss', 'Bystander board');
    expect(bystander.code, bystander.err).toBe(0);
    const [targetItem] = (await boardOf('done')).items as readonly [Item];
    const [bystanderItem] = (await boardOf('dismiss')).items as readonly [Item];
    // Ids are machine-wide in 5.0: the two boards' items are different asks.
    should(targetItem.id).not.equal(bystanderItem.id);
    const ran = await daemon.fy('owner', [
      'agenda',
      '--session',
      'done',
      'dismiss',
      targetItem.id,
      '--note',
      'review closed',
      '--json',
    ]);
    expect(ran.code, ran.err).toBe(0);
    should(await openIds('done')).deepEqual([]);
    should(await openIds('dismiss')).deepEqual([bystanderItem.id]);
    const history = (await daemon.fy('owner', ['agenda', 'history', '--session', 'done', '--json'])).json as Board;
    should((history.resolved ?? []).map(item => item.id)).containEql(targetItem.id);
  });

  it('V-0030: should still refuse an unknown sub-verb after a target, and write to no board', async () => {
    // f8 is this test's own board. f1's is not stable: an earlier `agenda clear --agents` closes its items, the daemon
    // cannot type that into a ferret with no live agent, and a few seconds later (sooner or later by machine load) it
    // brings them back to the owner as cards — so two reads of f1 around the refusal can differ with nothing written by it.
    const raised = await olderItem(daemon, 'f8', 'Refusal board');
    expect(raised.code, raised.err).toBe(0);
    const before = await openIds('f8');
    should(before).have.length(1);
    const ran = await daemon.fy('owner', ['agenda', '--session', 'f8', 'frobnicate']);
    should(ran.code).equal(2);
    should(ran.err).containEql('"frobnicate" is not a sub-verb of agenda');
    should(await openIds('f8')).deepEqual(before);
  });
});

describe('fy agenda show --yaml and patch: the item is one file the raiser edits and writes back', () => {
  it('V-0060: should round-trip the file untouched, apply an edit, refuse the old file as stale, and merge with done --reason', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'fy-agenda-patch-'));
    try {
      expect((await olderItem(daemon, 'p1', 'Patch me')).code).toBe(0);
      expect((await olderItem(daemon, 'p1', 'Merge target')).code).toBe(0);
      const [item, target] = (await boardOf('p1')).items as readonly [Item, Item];
      const shown = await daemon.fy('p1', ['agenda', 'show', item.id, '--yaml']);
      expect(shown.code, shown.err).toBe(0);
      const file = join(dir, 'item.yaml');
      await writeFile(file, shown.out);
      // No edits: nothing is written and the file reads back byte for byte.
      const same = await daemon.fy('p1', ['agenda', 'put', item.id, '--file', file]);
      expect(same.code, same.err).toBe(0);
      should(same.out).containEql('no change');
      should((await daemon.fy('p1', ['agenda', 'show', item.id, '--yaml'])).out).equal(shown.out);
      // An edit: the title and a tab, written once.
      const edited = join(dir, 'edited.yaml');
      await writeFile(
        edited,
        shown.out
          .replace('title: Patch me', 'title: Patched title')
          .replace('tabs: []', 'tabs:\n  - name: Notes\n    body: edited in a file'),
      );
      const patched = await daemon.fy('p1', [
        'agenda',
        'put',
        item.id,
        '--file',
        edited,
        '--still-true',
        'premise,context',
      ]);
      expect(patched.code, patched.err).toBe(0);
      should(patched.out).containEql('written');
      const after = (await daemon.fy('p1', ['agenda', 'show', item.id, '--yaml'])).out;
      should(after).containEql('title: Patched title');
      should(after).containEql('edited in a file');
      // The file read before the edit is stale now: refused, and nothing changes.
      const old = join(dir, 'old.yaml');
      await writeFile(old, shown.out.replace('title: Patch me', 'title: From the old read'));
      const stale = await daemon.fy('p1', ['agenda', 'put', item.id, '--file', old, '--still-true', 'premise,context']);
      should(stale.code).equal(1);
      should(stale.err).containEql('changed since you read it');
      should((await daemon.fy('p1', ['agenda', 'show', item.id, '--yaml'])).out).equal(after);
      // Merge: close one with the reason, patch the other.
      const merged = await daemon.fy('p1', ['agenda', 'done', item.id, '--reason', `merged into ^${target.id}`]);
      expect(merged.code, merged.err).toBe(0);
      const history = (await daemon.fy('owner', ['agenda', 'history', '--session', 'p1'])).out;
      should(history).containEql(`merged into ^${target.id}`);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
