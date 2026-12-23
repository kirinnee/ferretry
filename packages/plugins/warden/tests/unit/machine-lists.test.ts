import { describe, it } from 'bun:test';
import should from 'should';
import { checkNoticeWords } from '@ferretry/core-asks/contract/v2/testing';
import type { MachineAgendaPort, MachineMembersStore, MachineRaise } from '../../daemon/lib/machine-notices.ts';
import { AUTO_MOVE_FAILED_REF, AutoMoveFailures } from '../../daemon/lib/auto-move-failures.ts';
import { INBOX_STUCK_REF, StuckInboxList } from '../../daemon/lib/inbox-stuck-list.ts';
import { INPUT_STUCK_REF, StuckInputList } from '../../daemon/lib/input-stuck-list.ts';

class Members implements MachineMembersStore {
  value: Record<string, readonly string[]> = {};
  async read(): Promise<Readonly<Record<string, readonly string[]>>> {
    return this.value;
  }
  async write(members: Readonly<Record<string, readonly string[]>>): Promise<void> {
    this.value = { ...members };
  }
}

function machine() {
  const raised: { ref: string; request: MachineRaise; members: readonly string[] | undefined }[] = [];
  const resolved: string[] = [];
  const port: MachineAgendaPort = {
    raiseOrUpdate: async (ref, request, members) => void raised.push({ ref, request, members }),
    resolve: async ref => void resolved.push(ref),
  };
  return { raised, resolved, port };
}

describe('the auto-move failures item', () => {
  const live = new Map<string, string>([
    ['a', 'claude-1'],
    ['b', 'claude-1'],
  ]);
  const facts = {
    current: async (id: string) => (live.has(id) ? { agent: live.get(id)! } : undefined),
    candidate: async () => undefined,
  };

  it('should list every ferret that could not be moved in one item', async () => {
    const { port, raised } = machine();
    const failures = new AutoMoveFailures(new Members(), port, facts, () => '2026-11-06T09:00:00.000Z');
    await failures.note('a', 'Not moved: no login could take it.');
    await failures.note('b', 'Not moved: cap.');
    const last = raised.at(-1)!;
    should(last.ref).equal(AUTO_MOVE_FAILED_REF);
    should(last.members).eql(['a', 'b']);
    should(last.request.title).equal('2 ferrets could not be moved');
    should(last.request.context).containEql('a (a): No login could take it. Wait for a login to reset.');
    should(last.request.context).not.containEql('$ fy move');
    should(last.request.why).containEql("These 2 couldn't be moved.");
  });

  it('should keep every ferret when notes and reconciles run at the same time', async () => {
    // Arrange
    const { port, raised } = machine();
    const store = new Members();
    const slow = {
      read: async () => {
        const held = await store.read();
        await new Promise(resolve => setTimeout(resolve, 5));
        return held;
      },
      write: async (members: Readonly<Record<string, readonly string[]>>) => {
        await new Promise(resolve => setTimeout(resolve, 5));
        await store.write(members);
      },
    };
    const failures = new AutoMoveFailures(slow, port, facts, () => '2026-11-06T09:00:00.000Z');

    // Act
    await Promise.all([failures.note('a', 'x'), failures.reconcile(), failures.note('b', 'y'), failures.reconcile()]);

    // Assert
    should(Object.keys(store.value).sort()).eql(['a', 'b']);
    should(raised.at(-1)?.members).eql(['a', 'b']);
  });

  it('should raise quietly when told to, as the boot folding does', async () => {
    // Arrange
    const { port, raised } = machine();
    const failures = new AutoMoveFailures(new Members(), port, facts, () => '2026-11-06T09:00:00.000Z');

    // Act
    await failures.note('a', 'x', true);
    await failures.note('b', 'y');

    // Assert
    should(raised[0]?.request.ping).be.undefined();
    should(raised[1]?.request.ping).be.true();
  });

  it('should give a runnable command when a login can take the ferret', async () => {
    const { port, raised } = machine();
    const failures = new AutoMoveFailures(
      new Members(),
      port,
      {
        ...facts,
        candidate: async id => (id === 'a' ? 'codex-2' : undefined),
      },
      () => '2026-11-06T09:00:00.000Z',
    );
    await failures.note('a', 'Not moved although its login hit its limit: a background job runs');
    const request = raised.at(-1)!.request;
    should(request.context).equal('a (a): A background job runs. A login can take it now:\n$ fy move a -a codex-2');
    should(request.why).containEql("This one couldn't be moved.");
  });

  it('should say to wait for the turn, with no command, when the ferret is mid-turn', async () => {
    const { port, raised } = machine();
    const failures = new AutoMoveFailures(
      new Members(),
      port,
      {
        current: async () => ({ agent: 'c', name: 'piper', midTurn: true }),
        candidate: async () => 'codex-2',
      },
      () => '2026-11-06T09:00:00.000Z',
    );
    await failures.note('p', '');
    should(raised.at(-1)?.request.context).equal('piper (p): It could not be moved. Wait for it to finish its turn.');
  });

  it('should name a single ferret in the title', async () => {
    const { port, raised } = machine();
    await new AutoMoveFailures(new Members(), port, facts, () => '2026-11-06T09:00:00.000Z').note('a', 'x');
    should(raised[0]?.request.title).equal('a could not be moved');
  });

  it('should never list a stopped or gone ferret', async () => {
    const { port, raised, resolved } = machine();
    await new AutoMoveFailures(new Members(), port, facts, () => '2026-11-06T09:00:00.000Z').note('stopped', 'x');
    should(raised).be.empty();
    should(resolved).be.empty();
  });

  it('should drop a ferret that stopped or moved, and close the item when none is left', async () => {
    const { port, raised, resolved } = machine();
    const agents = new Map(live);
    const failures = new AutoMoveFailures(
      new Members(),
      port,
      {
        current: async id => (agents.has(id) ? { agent: agents.get(id)! } : undefined),
        candidate: async () => undefined,
      },
      () => '2026-11-06T09:00:00.000Z',
    );
    await failures.note('a', 'x');
    await failures.note('b', 'y');
    agents.delete('a');
    await failures.reconcile();
    should(raised.at(-1)?.members).eql(['b']);
    agents.set('b', 'codex-1');
    await failures.reconcile();
    should(resolved).eql([AUTO_MOVE_FAILED_REF]);
  });

  it('should list a dozen and say how many more', async () => {
    const { port, raised } = machine();
    const many = new Map(Array.from({ length: 15 }, (_, index) => [`s${String(index).padStart(2, '0')}`, 'c']));
    const failures = new AutoMoveFailures(
      new Members(),
      port,
      {
        current: async id => (many.has(id) ? { agent: 'c' } : undefined),
        candidate: async () => undefined,
      },
      () => '2026-11-06T09:00:00.000Z',
    );
    for (const id of many.keys()) await failures.note(id, 'x');
    should(raised.at(-1)?.request.context).containEql('…and 3 more.');
  });
});

describe('the stuck-input item (B144)', () => {
  const stuck = (sessionId: string, since: string) => ({
    sessionId,
    title: sessionId,
    line: `${sessionId}: send s-1 stuck since ${since} — Enter was pressed and did not take`,
    since,
  });

  it('should list every stuck ferret in one quiet item (no ping), oldest wait first, and name a single one', async () => {
    const { port, raised } = machine();
    const list = new StuckInputList(new Members(), port, () => '2026-11-06T09:00:00.000Z');

    await list.add(stuck('annabeth', '2026-11-02T15:00:00Z'));
    should(raised[0]).containDeep({
      ref: INPUT_STUCK_REF,
      members: ['annabeth'],
      request: { title: 'Annabeth’s message was not sent', notice: true },
    });
    should(raised[0]?.request.ping).be.undefined();
    await list.add(stuck('braelynn', '2026-11-02T05:40:00Z'));
    should(raised[1]?.request.title).equal('2 ferrets have messages that were not sent');
    should(raised[1]?.request.waitingSince).equal('2026-11-02T05:40:00Z');
    should(raised[1]?.request.context).match(
      /- Annabeth: unsent since Mon, Nov 2, 7:00 AM PST. Enter was pressed and did not take./,
    );
    should(raised[1]?.request.context).not.containEql('s-1');
    for (const each of raised) checkRaised(each.request);
  });

  it('should close the item when the last ferret leaves, and ignore one it never held', async () => {
    const { port, resolved, raised } = machine();
    const list = new StuckInputList(new Members(), port, () => '2026-11-06T09:00:00.000Z');
    await list.remove('nobody');
    should(raised).be.empty();
    await list.add(stuck('annabeth', '2026-11-02T15:00:00Z'));
    await list.remove('annabeth');
    should(resolved).eql([INPUT_STUCK_REF]);
  });
});

describe('the stuck-inbox item (B148)', () => {
  const stuck = (sessionId: string, since: string) => ({
    sessionId,
    title: sessionId,
    line: `${sessionId}: 3 messages waiting, oldest 30m past due — a dialog on its screen holds the queue (send s-9); the safe re-check did not move it`,
    since,
  });

  it('should list every stuck inbox in one quiet item (no ping), oldest wait first, and name a single one', async () => {
    const { port, raised } = machine();
    const list = new StuckInboxList(new Members(), port, () => '2026-11-06T09:00:00.000Z');

    await list.add(stuck('ryu', '2026-11-02T08:12:00Z'));
    should(raised[0]).containDeep({
      ref: INBOX_STUCK_REF,
      members: ['ryu'],
      request: {
        title: 'Ryu’s messages are stuck',
        subject: 'Its messages were due long ago and have not arrived.',
        notice: true,
      },
    });
    should(raised[0]?.request.ping).be.undefined();
    await list.add(stuck('elta', '2026-11-03T15:49:00Z'));
    should(raised[1]?.request.title).equal('2 ferrets have stuck messages');
    should(raised[1]?.request.waitingSince).equal('2026-11-02T08:12:00Z');
    should(raised[1]?.request.context).match(
      /- Elta: 3 messages waiting, oldest 30 min late — a dialog on its screen holds the queue\n[\s\S]*- Ryu: 3 messages waiting/,
    );
  });

  it('should list twelve and count the rest', async () => {
    const { port, raised } = machine();
    const list = new StuckInboxList(new Members(), port, () => '2026-11-06T09:00:00.000Z');

    for (let index = 10; index < 24; index += 1) await list.add(stuck(`f${index}`, `2026-11-02T08:${index}:00Z`));
    should(raised.at(-1)?.request.title).equal('14 ferrets have stuck messages');
    should(raised.at(-1)?.request.context).match(/…and 2 more\.$/);
    should(raised.at(-1)?.members).have.length(14);
  });

  it('should close the item when the last inbox drains, and ignore one it never held', async () => {
    const { port, resolved, raised } = machine();
    const list = new StuckInboxList(new Members(), port, () => '2026-11-06T09:00:00.000Z');
    await list.remove('nobody');
    should(raised).be.empty();
    await list.add(stuck('ryu', '2026-11-02T08:12:00Z'));
    await list.remove('ryu');
    should(resolved).eql([INBOX_STUCK_REF]);
  });
});

/** What the owner reads of a raised machine notice: its title, first line, details (the subject leads them) and how to resolve it. */
function checkRaised(request: MachineRaise): void {
  checkNoticeWords({
    title: request.title ?? request.subject,
    why: request.why,
    context: [request.subject, request.context].filter(part => part !== undefined && part !== '').join('\n\n'),
    howToResolve: request.howToResolve,
  });
}

describe('the stuck lists, worst input', () => {
  it('should read well for a ferret with a very long name, an id for a name, and twelve-plus members', async () => {
    const { port, raised } = machine();
    const input = new StuckInputList(new Members(), port, () => '2026-11-06T09:00:00.000Z');
    const inbox = new StuckInboxList(new Members(), port, () => '2026-11-06T09:00:00.000Z');
    const long = 'a-ferret-with-a-name-that-goes-on-and-on-and-on';
    const id = 'mxko2u9z-c3d4b16d';
    const since = '2026-11-02T15:00:00Z';

    await input.add({
      sessionId: long,
      title: long,
      line: `${long} (${id}): send s-1 stuck since ${since} — Enter was pressed and did not take`,
      since,
    });
    await inbox.add({
      sessionId: id,
      title: id,
      line: `${id}: 2 messages waiting, oldest 90m past due — nothing has looked at its queue (send ${id}); the safe re-check did not move it`,
      since,
    });
    for (let n = 10; n < 24; n += 1)
      await input.add({
        sessionId: `f${n}`,
        title: `f${n}`,
        line: `f${n}: send s-1 stuck since ${since} — Enter was pressed and did not take`,
        since,
      });

    for (const each of raised) checkRaised(each.request);
    should(raised[1]?.request.title).equal('A ferret’s messages are stuck');
    should(raised[1]?.request.context).not.containEql(id);
  });
});
