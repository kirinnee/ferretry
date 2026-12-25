import { describe, it } from 'bun:test';
import should from 'should';
import type { AuditActor, AuditDraft } from '@ferretry/core-gate/contract';
import { agentScopeName, FLEET_SLICE, ferretSliceName } from '../../../../daemon/lib/cgroups/scope.ts';
import { type EndAsks, type EndOutsideDeps, EndOutsideService } from '../../../../daemon/lib/end-outside/service.ts';
import { CleanUpPasses, type Parent } from '../../../../daemon/lib/end-outside/pass.ts';
import type { WhoseContext } from '../../../../daemon/lib/end-outside/whose.ts';
import { type FakeProc, mutableSource, SELF_UID } from './fixture.ts';

const NAMES: Readonly<Record<string, string>> = { a1: 'Ada', w2: 'Wren', b2: 'Bea', 'gone-ferret': 'Old Worker' };
/** A tmux that stands OUTSIDE every ferret's slice: the parent of a ferret's own pane. */
const TMUX: FakeProc = {
  pid: 80,
  ppid: 1,
  comm: 'tmux: server',
  cgroup: '/user.slice/keeper.scope',
  exe: '/usr/bin/tmux',
};
const pane = (pid: number, ferret: string): FakeProc => ({
  pid,
  ppid: 80,
  comm: 'claude',
  cgroup: `${slice(ferret)}/${agentScopeName(ferret, 'n1')}`,
  exe: '/usr/bin/claude',
  start: `${pid}1`,
});

const slice = (id: string) =>
  `/user.slice/user-4001.slice/user@4001.service/app.slice/${FLEET_SLICE}/${ferretSliceName(id)}`;
const SESSION = '/user.slice/user-4001.slice/session-2.scope';
const MANAGER = '/user.slice/user-4001.slice/user@4001.service/init.scope';
const ACTOR: AuditActor = { kind: 'device', deviceId: 'phone' };
const T0 = Date.parse('2026-12-25T03:00:00.000Z');

const base: readonly FakeProc[] = [
  { pid: 1, ppid: 0, comm: 'init', cgroup: '/init.scope', uid: 0, exe: '/sbin/init' },
  { pid: 90, ppid: 1, comm: 'mgr', cgroup: MANAGER, exe: '/lib/manager' },
  {
    pid: 3000,
    ppid: 90,
    comm: 'daemon',
    cgroup: '/user.slice/user@4001.service/app.slice/ferretry.service',
    exe: '/opt/x/bin/fyd',
  },
  // the person's login: a leader and one program run in it
  { pid: 700, ppid: 1, comm: 'sshd', cgroup: SESSION, exe: '/usr/sbin/sshd' },
  { pid: 701, ppid: 700, comm: 'vim', cgroup: SESSION, exe: '/usr/bin/vim', start: '7010' },
];
/** The asking ferret's own process: groups exist on this computer exactly when it stands in its own slice. */
const asker: FakeProc = { pid: 600, ppid: 90, comm: 'fy', cgroup: slice('a1'), exe: '/usr/bin/fy' };
const askerW2: FakeProc = { pid: 601, ppid: 90, comm: 'fy', cgroup: slice('w2'), exe: '/usr/bin/fy' };

const sleeper = (pid: number, group: string): FakeProc => ({
  pid,
  ppid: 90,
  comm: 'sleep',
  cgroup: group,
  exe: '/usr/bin/sleep',
  start: `${pid}1`,
});
const ref = (pid: number, start = `${pid}1`) => ({ pid, startedAt: start });

interface FakeAsk {
  revision: number;
  open: boolean;
  readonly raisedAtMs: number;
  /** Asks applies the default at the expiry and still calls the request open: the revision moves by one, nothing else. */
  expired?: boolean;
  readonly input?: Parameters<EndAsks['raise']>[0];
  closedWith?: { readonly reason: string; readonly note: string };
}

interface Options {
  readonly groups?: boolean;
}

function rig(extra: readonly FakeProc[], options: Options = {}) {
  const world = mutableSource([...base, ...(options.groups === false ? [] : [asker, askerW2]), ...extra]);
  const asks = new Map<string, FakeAsk>();
  const signals: number[] = [];
  const lines: { readonly how: 'now' | 'later'; readonly draft: AuditDraft }[] = [];
  const changes: string[] = [];
  const warnings: string[] = [];
  const states: Record<string, 'ended' | 'running' | undefined> = {
    'gone-ferret': 'ended',
    b2: 'running',
    a1: 'running',
  };
  const launches: Record<string, string | undefined> = { b2: 'launch-b2', a1: 'launch-a1' };
  const failing = {
    audit: false,
    auditLater: false,
    read: false,
    close: false,
    closeIfRevision: false,
    list: false,
    raise: false,
    since: false,
  };
  const clock = { t: T0 };
  /** Moves the clock that never goes back, apart from the wall clock. */
  const skew = { mono: 0 };
  const askerRead: { unreadable: boolean } = { unreadable: false };
  const hooks: { afterNow?: () => void } = {};
  let next = 5;
  // a1 was started by a person; w2 by a1 (running); gone-ferret ended.
  const parents: Record<string, Parent> = {
    a1: { kind: 'person' },
    w2: { kind: 'ferret', ferret: 'a1' },
    w3: { kind: 'person' },
  };
  const expire = (ask: FakeAsk | undefined): void => {
    if (ask?.input !== undefined && !ask.expired && clock.t >= Date.parse(ask.input.expiresAt)) {
      ask.expired = true;
      ask.revision += 1;
    }
  };
  const passes = new CleanUpPasses(
    {
      parentOf: async ferret => parents[ferret] ?? { kind: 'unknown' },
      runs: async () => true,
      othersRunning: async () => 0,
    },
    { wallMs: () => clock.t, monoMs: () => clock.t },
    () => undefined,
  );
  const fakeAsks: EndAsks = {
    raise: async input => {
      if (failing.raise) return { ok: false, message: 'asks is down' };
      const id = `A${next++}`;
      asks.set(id, { revision: 1, open: true, input, raisedAtMs: clock.t });
      return { ok: true, id };
    },
    read: async id => {
      if (failing.read) throw new Error('asks cannot be read');
      const found = asks.get(id);
      expire(found);
      return found?.open === true ? { revision: found.revision, raisedAt: '2026-12-25T03:00:00.000Z' } : undefined;
    },
    closeIfRevision: async (id, revision, reason, note) => {
      if (failing.closeIfRevision) throw new Error('asks cannot say');
      const found = asks.get(id);
      if (found === undefined || !found.open || found.revision !== revision) return false;
      found.open = false;
      found.closedWith = { reason, note };
      return true;
    },
    close: async (id, reason, note) => {
      if (failing.close) throw new Error('asks cannot close');
      const found = asks.get(id);
      if (found !== undefined && found.open) {
        found.open = false;
        found.closedWith = { reason, note };
      }
    },
    openRequests: async () => {
      if (failing.list) throw new Error('asks cannot list');
      return [...asks.entries()].filter(([, ask]) => ask.open).map(([id, ask]) => ({ id, raisedAtMs: ask.raisedAtMs }));
    },
  };
  const whoseContext: WhoseContext = {
    stateOf: async id => states[id],
  };
  const deps: EndOutsideDeps = {
    asks: fakeAsks,
    passes,
    source: world.source,
    neverContext: () => ({
      selfUid: SELF_UID,
      self: [
        { pid: 3000, start: '3000000' },
        { pid: 90, start: '900000' },
      ],
    }),
    whoseContext: () => whoseContext,
    launchOf: async ferret => launches[ferret],
    askerRuns: async ferret => (askerRead.unreadable ? undefined : states[ferret] !== 'ended'),
    nameOf: async ferret => NAMES[ferret] ?? 'A ferret with no name',
    monoMs: () => clock.t + skew.mono,
    terminate: pid => {
      signals.push(pid);
      world.remove(pid);
    },
    stopFerret: async () => false,
    sleep: async () => undefined,
    nowMs: () => clock.t,
    sinceOf: async () => {
      if (failing.since) throw new Error('no boot time');
      return () => '2026-12-25T02:00:00.000Z' as never;
    },
    changed: ferret => void changes.push(ferret),
    audit: {
      now: async draft => {
        if (failing.audit) throw new Error('the log is full');
        lines.push({ how: 'now', draft });
        hooks.afterNow?.();
      },
      later: async draft => {
        if (failing.auditLater) throw new Error('the log is full');
        lines.push({ how: 'later', draft });
      },
    },
    warn: message => void warnings.push(message),
  };
  return {
    service: new EndOutsideService(deps),
    passes,
    asks,
    signals,
    lines,
    changes,
    warnings,
    world,
    states,
    launches,
    failing,
    clock,
    skew,
    asker: askerRead,
    hooks,
    deps,
    fakeAsks,
  };
}

const leftOvers = [sleeper(910, slice('gone-ferret')), sleeper(911, slice('gone-ferret'))];
const ask = (
  made: ReturnType<typeof rig>,
  processes = [ref(910), ref(911)],
  ferret = 'a1',
  reason = 'my dev server is stuck',
) => made.service.ask(ferret, { reason, processes }, ACTOR);

describe('end-outside service: a ferret asks on purpose', () => {
  it('raises ONE request with a default of no, 15 minutes, and a card that lists what the daemon read', async () => {
    const made = rig(leftOvers);
    const answer = await ask(made);
    should(answer.result).equal('asked');
    const raised = [...made.asks.values()][0] as FakeAsk;
    should(raised.input?.problemKey).equal(`end-outside:a1:${T0}`);
    should(raised.input?.expiresAt).equal('2026-12-25T03:15:00.000Z');
    const { cards } = await made.service.list();
    should(cards).have.length(1);
    const card = cards[0];
    should(card?.needs).equal('fleet');
    should(card?.processes.map(row => [row.id, row.means, row.whose, row.program])).eql([
      ['p1', 'left-over', 'left-over', 'sleep'],
      ['p2', 'left-over', 'left-over', 'sleep'],
    ]);
    // the card carries no number, start, command line or path
    should(JSON.stringify(card)).not.match(/startedAt|"pid"|cmdline|\/usr\/bin/u);
  });

  it("the Agenda item carries NO word of the ferret's: its name stands in plain words and its reason stays on the card", async () => {
    const made = rig(leftOvers);
    await ask(made, [ref(910)], 'a1', 'see :zelda and @file or &F12 at https://example.test/x, then %terminal:3');
    const raised = [...made.asks.values()][0] as FakeAsk;
    should(raised.input?.title).equal('Ada asks to end 1 process outside its group');
    should(raised.input?.premise).equal(
      'Ada asks to end 1 process. Its reason stands on the card. Nothing is ended unless you answer yes on the card.',
    );
    should(raised.input?.context).equal('Its reason stands on the card.');
    should(raised.input?.unlocks).equal('Ends 1 process for Ada');
    should(JSON.stringify(raised.input)).not.match(/zelda|example\.test|F12|terminal:3/u);
    const card = (await made.service.list()).cards[0];
    should(card?.reason).equal('see :zelda and @file or &F12 at https://example.test/x, then %terminal:3');
    should(card?.askerName).equal('Ada');
  });

  it('a second request while one is open is already-asked; after the first is closed, it may ask again', async () => {
    const made = rig(leftOvers);
    await ask(made, [ref(910)]);
    should(await ask(made, [ref(911)])).containEql({ result: 'refused', why: 'already-asked' });
    for (const item of made.asks.values()) item.open = false;
    should((await ask(made, [ref(911)])).result).equal('asked');
  });

  it('two requests at the same instant are ONE card and one already-asked, whatever order the awaits come in', async () => {
    const made = rig(leftOvers);
    const [one, two] = await Promise.all([ask(made, [ref(910)]), ask(made, [ref(911)])]);
    should([one.result, two.result].sort()).eql(['asked', 'refused']);
    should(made.asks.size).equal(1);
    should((await made.service.list()).cards).have.length(1);
  });

  it('the place of a request that fails is free again (every way out frees it)', async () => {
    const made = rig(leftOvers);
    made.failing.raise = true;
    await ask(made).then(
      () => should.fail('', '', 'raised', '!='),
      error => should(error.status).equal(503),
    );
    made.failing.raise = false;
    should((await ask(made)).result).equal('asked');
  });

  it('one process on the never-list refuses the WHOLE request and nothing is asked', async () => {
    const made = rig(leftOvers);
    const answer = await ask(made, [ref(910), ref(3000, '3000000'), ref(911)]);
    should(answer).containEql({ result: 'refused', why: 'never-list', positions: [2] });
    should(made.asks.size).equal(0);
  });

  it('a gone number, another start, and a process in its own group are each refused with their positions', async () => {
    const made = rig([...leftOvers, sleeper(920, slice('a1'))]);
    should(await ask(made, [ref(910), ref(999)])).containEql({ why: 'gone', positions: [2] });
    should(await ask(made, [ref(910, '1')])).containEql({ why: 'gone', positions: [1] });
    should(await ask(made, [ref(920)])).containEql({ why: 'not-outside', positions: [1] });
    should(made.asks.size).equal(0);
  });

  it('without per-ferret groups nothing is told from the rest: no-groups', async () => {
    const made = rig(leftOvers, { groups: false });
    should(await ask(made)).containEql({ why: 'no-groups' });
  });

  it("the person's own program makes it a card that needs the terminal right", async () => {
    const made = rig(leftOvers);
    await ask(made, [ref(910), ref(701, '7010')]);
    const card = (await made.service.list()).cards[0];
    should(card?.needs).equal('terminal');
    // the person's own and the unclear first, whatever order the ferret listed them in
    should(card?.processes.map(row => [row.id, row.whose])).eql([
      ['p1', 'person'],
      ['p2', 'left-over'],
    ]);
  });

  it('the boot time not readable: the request fails and no card with a wrong time is made', async () => {
    const made = rig(leftOvers);
    made.failing.since = true;
    await ask(made).then(
      () => should.fail('', '', 'asked', '!='),
      error => should(error.status).equal(503),
    );
    should(made.asks.size).equal(0);
  });

  it('a failed read of the open request is an error, not "free to ask again"', async () => {
    const made = rig(leftOvers);
    await ask(made, [ref(910)]);
    made.failing.read = true;
    await ask(made, [ref(911)]).then(
      () => should.fail('', '', 'asked', '!='),
      error => should(error.status).equal(503),
    );
    should(made.asks.size).equal(1);
  });
});

describe('end-outside service: the Security log', () => {
  it('writes the asked line BEFORE the request is raised; names, ids and counts only', async () => {
    const made = rig(leftOvers);
    await ask(made, [ref(910), ref(911)], 'a1', 'a secret-looking reason /home/x/y');
    const [line] = made.lines;
    should(line?.how).equal('now');
    should(line?.draft.subject).equal('a1');
    should(line?.draft.actor).eql(ACTOR);
    should(line?.draft.detail).eql({ by: 'ferret', rows: 2, programs: 'sleep', needs: 'fleet' });
    should(JSON.stringify(made.lines)).not.match(/secret-looking|\/home/u);
  });

  it('a log line that cannot be written: nothing is raised', async () => {
    const made = rig(leftOvers);
    made.failing.audit = true;
    await ask(made).then(
      () => should.fail('', '', 'asked', '!='),
      error => should(error.status).equal(503),
    );
    should(made.asks.size).equal(0);
  });

  it('a refusal is a line too, with the reason code and nothing more', async () => {
    const made = rig(leftOvers);
    await ask(made, [ref(3000, '3000000')]);
    should(made.lines[0]?.draft).containEql({ outcome: 'refused', detail: { why: 'never-list' } });
  });
});

describe('end-outside service: the answer', () => {
  async function asked(extra: readonly FakeProc[] = leftOvers, processes = [ref(910), ref(911)]) {
    const made = rig(extra);
    const answer = await ask(made, processes);
    if (answer.result !== 'asked') throw new Error('not asked');
    const card = (await made.service.list()).cards[0];
    if (card === undefined) throw new Error('no card');
    made.lines.length = 0;
    return { ...made, ask: answer.ask as string, card };
  }
  const yes = (askId: string, revision: number, covers: string[]) => ({
    ask: askId as never,
    revision,
    covers,
    yes: true,
  });
  const no = (askId: string, revision: number, covers: string[]) => ({
    ask: askId as never,
    revision,
    covers,
    yes: false,
  });

  it('a yes on the right route ends exactly the listed rows, and consumes the ask once', async () => {
    const made = await asked();
    const answer = await made.service.answer('fleet', made.ask, yes(made.ask, made.card.revision, ['p1', 'p2']), ACTOR);
    should(answer).eql({ result: 'ended', ended: ['p1', 'p2'], gone: [], changed: [], left: [] });
    should(made.signals).eql([910, 911]);
    should(made.asks.get(made.ask)?.closedWith?.reason).equal('approved');
  });

  it('writes the yes BEFORE anything is consumed or ended, and the counts after', async () => {
    const made = await asked();
    await made.service.answer('fleet', made.ask, yes(made.ask, made.card.revision, ['p1', 'p2']), ACTOR);
    should(made.lines.map(line => [line.how, line.draft.detail])).eql([
      ['now', { answer: 'yes', route: 'fleet', ask: made.ask, rows: 2, programs: 'sleep' }],
      ['later', { ask: made.ask, ended: 2, gone: 0, changed: 0, left: 0 }],
    ]);
  });

  it('a yes whose line cannot be written ends NOTHING and the card stays for another press', async () => {
    const made = await asked();
    made.failing.audit = true;
    await made.service.answer('fleet', made.ask, yes(made.ask, made.card.revision, ['p1', 'p2']), ACTOR).then(
      () => should.fail('', '', 'answered', '!='),
      error => should(error.status).equal(503),
    );
    should(made.signals).eql([]);
    should(made.asks.get(made.ask)?.open).be.true();
    made.failing.audit = false;
    should(
      (await made.service.answer('fleet', made.ask, yes(made.ask, made.card.revision, ['p1', 'p2']), ACTOR)).result,
    ).equal('ended');
  });

  it('a count line that cannot be written is only warned: what ended stays ended', async () => {
    const made = await asked();
    made.failing.auditLater = true;
    const answer = await made.service.answer('fleet', made.ask, yes(made.ask, made.card.revision, ['p1', 'p2']), ACTOR);
    should(answer.result).equal('ended');
    should(made.warnings).have.length(1);
  });

  it('a second press finds no card and signals nothing more', async () => {
    const made = await asked();
    await made.service.answer('fleet', made.ask, yes(made.ask, made.card.revision, ['p1', 'p2']), ACTOR);
    should(await made.service.answer('fleet', made.ask, yes(made.ask, made.card.revision, ['p1', 'p2']), ACTOR)).eql({
      result: 'no-card',
    });
    should(made.signals).have.length(2);
  });

  it('a YES for a card that needs the terminal right is wrong-route on the fleet route, and the card stays open', async () => {
    const made = await asked([...leftOvers, ...base.slice(3)], [ref(910), ref(701, '7010')]);
    const wrong = await made.service.answer('fleet', made.ask, yes(made.ask, made.card.revision, ['p1', 'p2']), ACTOR);
    should(wrong.result).equal('wrong-route');
    should(wrong).containEql({ needs: 'terminal' });
    should(made.signals).eql([]);
    should((await made.service.list()).cards).have.length(1);
    should(
      (await made.service.answer('terminal', made.ask, yes(made.ask, made.card.revision, ['p1', 'p2']), ACTOR)).result,
    ).equal('ended');
  });

  it('a NO is never refused: it works on the fleet route for a card that needs the terminal right', async () => {
    const made = await asked([...leftOvers, ...base.slice(3)], [ref(910), ref(701, '7010')]);
    should(await made.service.answer('fleet', made.ask, no(made.ask, made.card.revision, ['p1', 'p2']), ACTOR)).eql({
      result: 'declined',
    });
    should(made.signals).eql([]);
    should(made.asks.get(made.ask)?.closedWith?.reason).equal('dismissed');
  });

  it('a yes that names an id the card does not hold refuses the WHOLE answer, nothing is ended and the card stays', async () => {
    const made = await asked();
    let status = 0;
    await made.service
      .answer('fleet', made.ask, yes(made.ask, made.card.revision, ['p1', 'p3']), ACTOR)
      .catch(error => (status = (error as { status?: number }).status ?? 0));
    should(status).equal(400);
    should(made.signals).eql([]);
    should((await made.service.list()).cards).have.length(1);
  });

  it('a yes that leaves a row out, or names one twice, is refused too', async () => {
    const made = await asked();
    let refusals = 0;
    await made.service
      .answer('fleet', made.ask, yes(made.ask, made.card.revision, ['p1']), ACTOR)
      .catch(() => (refusals += 1));
    await made.service
      .answer('fleet', made.ask, yes(made.ask, made.card.revision, ['p1', 'p1']), ACTOR)
      .catch(() => (refusals += 1));
    should(refusals).equal(2);
    should(made.signals).eql([]);
  });

  it('a yes to another revision than the one read answers changed with the card that stands now; nothing is ended', async () => {
    const made = await asked();
    (made.asks.get(made.ask) as FakeAsk).revision += 1;
    const answer = await made.service.answer('fleet', made.ask, yes(made.ask, made.card.revision, ['p1', 'p2']), ACTOR);
    should(answer.result).equal('changed');
    should(made.signals).eql([]);
  });

  it('an ask that is not on the card, or was closed elsewhere, is no-card', async () => {
    const made = await asked();
    should(await made.service.answer('fleet', 'A99', yes('A99', 1, ['p1']), ACTOR)).eql({ result: 'no-card' });
    (made.asks.get(made.ask) as FakeAsk).open = false;
    should(await made.service.answer('fleet', made.ask, yes(made.ask, made.card.revision, ['p1', 'p2']), ACTOR)).eql({
      result: 'no-card',
    });
  });

  it('a row that changed between the card and the yes is changed and left alone; the rest still end', async () => {
    const made = await asked();
    made.world.replace({ ...sleeper(911, slice('gone-ferret')), start: '55555' });
    const answer = await made.service.answer('fleet', made.ask, yes(made.ask, made.card.revision, ['p1', 'p2']), ACTOR);
    should(answer).eql({ result: 'ended', ended: ['p1'], gone: [], changed: ['p2'], left: [] });
    should(made.signals).eql([910]);
  });

  it('the answer names another ask than the route: refused', async () => {
    const made = await asked();
    let refused = false;
    await made.service
      .answer('fleet', made.ask, yes('A77', made.card.revision, ['p1', 'p2']), ACTOR)
      .catch(() => (refused = true));
    should(refused).be.true();
  });

  it('the asking ferret ended meanwhile: the yes is no-card, nothing is ended, and the request is closed', async () => {
    const made = await asked();
    made.states.a1 = 'ended';
    should(await made.service.answer('fleet', made.ask, yes(made.ask, made.card.revision, ['p1', 'p2']), ACTOR)).eql({
      result: 'no-card',
    });
    should(made.signals).eql([]);
    should(made.asks.get(made.ask)?.closedWith?.reason).equal('source-gone');
    should((await made.service.list()).cards).eql([]);
  });

  it('a close that Asks cannot say is an error he can repeat: nothing ended, the card stays (never no-card)', async () => {
    const made = await asked();
    made.failing.closeIfRevision = true;
    await made.service.answer('fleet', made.ask, yes(made.ask, made.card.revision, ['p1', 'p2']), ACTOR).then(
      () => should.fail('', '', 'answered', '!='),
      error => should(error.status).equal(503),
    );
    should(made.signals).eql([]);
    should((await made.service.list()).cards).have.length(1);
    made.failing.closeIfRevision = false;
    should(
      (await made.service.answer('fleet', made.ask, yes(made.ask, made.card.revision, ['p1', 'p2']), ACTOR)).result,
    ).equal('ended');
  });

  it('a yes whose revision somebody else consumed leaves its line AND the result line: ended 0, nothing signalled', async () => {
    const made = await asked();
    const original = made.fakeAsks.closeIfRevision;
    // the person's other device consumed it between the read and our close
    made.deps.asks.closeIfRevision = async (id, revision, reason, note) => {
      (made.asks.get(id) as FakeAsk).open = false;
      return await original(id, revision, reason, note);
    };
    const answer = await made.service.answer('fleet', made.ask, yes(made.ask, made.card.revision, ['p1', 'p2']), ACTOR);
    should(answer).eql({ result: 'no-card' });
    should(made.signals).eql([]);
    should(made.lines.map(line => [line.how, line.draft.event, line.draft.outcome])).eql([
      ['now', 'terminals.end-outside.answered', 'succeeded'],
      ['later', 'terminals.end-outside.ended', 'refused'],
    ]);
    should(made.lines[1]?.draft.detail).eql({ ask: made.ask, ended: 0, gone: 0, changed: 0, left: 0 });
  });

  it('a request that cannot be read is an error, and the card stays', async () => {
    const made = await asked();
    made.failing.read = true;
    await made.service.answer('fleet', made.ask, yes(made.ask, made.card.revision, ['p1', 'p2']), ACTOR).then(
      () => should.fail('', '', 'answered', '!='),
      error => should(error.status).equal(503),
    );
    made.failing.read = false;
    should((await made.service.list()).cards).have.length(1);
  });
});

describe('end-outside service: a restart and an ended asker', () => {
  it('the boot sweep closes an old open end request with a sentence and ends nothing', async () => {
    const made = rig(leftOvers);
    made.asks.set('A1', { revision: 1, open: true, raisedAtMs: T0 - 60_000 });
    await made.service.sweep();
    should(made.asks.get('A1')?.open).be.false();
    should(made.asks.get('A1')?.closedWith?.reason).equal('source-gone');
    should(made.signals).eql([]);
  });

  it('the sweep leaves alone a card this daemon holds and a request raised since it started', async () => {
    const made = rig(leftOvers);
    await ask(made, [ref(910)]);
    made.asks.set('A2', { revision: 1, open: true, raisedAtMs: T0 + 1 });
    await made.service.sweep();
    should([...made.asks.values()].map(item => item.open)).eql([true, true]);
  });

  it('a sweep that fails is tried again until it works', async () => {
    const made = rig(leftOvers);
    made.asks.set('A1', { revision: 1, open: true, raisedAtMs: T0 - 1 });
    made.failing.list = true;
    let sleeps = 0;
    const deps = {
      ...made.deps,
      sleep: async () => {
        sleeps += 1;
        if (sleeps === 2) made.failing.list = false;
      },
    };
    await new EndOutsideService(deps).sweep();
    should(sleeps).equal(2);
    should(made.asks.get('A1')?.open).be.false();
  });

  it('a sweep that can never finish says so, once', async () => {
    const made = rig(leftOvers);
    made.failing.list = true;
    await made.service.sweep();
    should(made.warnings).have.length(1);
  });

  it('the asking ferret ended: its open card is closed and nothing is ended', async () => {
    const made = rig(leftOvers);
    await ask(made, [ref(910)]);
    await made.service.closeFor('a1');
    should([...made.asks.values()][0]?.open).be.false();
    should((await made.service.list()).cards).eql([]);
    should(made.signals).eql([]);
  });

  it('a Request that cannot be closed for an ended ferret keeps its card, and the warning is said', async () => {
    const made = rig(leftOvers);
    await ask(made, [ref(910)]);
    made.failing.close = true;
    await made.service.closeFor('a1');
    should(made.warnings).have.length(1);
    should((await made.service.list()).cards).have.length(1);
  });
});

describe('end-outside service: under a clean-up pass', () => {
  const UNTIL = new Date(T0 + 3_600_000).toISOString();

  it('a pass that covers EVERY row ends them at once, with no card, the used line written first, and counts after', async () => {
    const made = rig(leftOvers);
    await made.passes.give('a1', { until: UNTIL as never });
    const answer = await ask(made);
    should(answer).eql({
      result: 'ended',
      ended: [
        { pid: 910, program: 'sleep' },
        { pid: 911, program: 'sleep' },
      ],
      left: [],
    });
    should(made.signals).eql([910, 911]);
    should(made.asks.size).equal(0);
    should(made.lines.map(line => [line.how, line.draft.event, line.draft.detail])).eql([
      ['now', 'terminals.clean-up.used', { by: 'ferret', rows: 2, programs: 'sleep' }],
      ['later', 'terminals.end-outside.ended', { ask: 'pass', ended: 2, gone: 0, changed: 0, left: 0 }],
    ]);
    should(made.passes.active('a1')).containEql({ ended: 2 });
  });

  it('a pass that covers only SOME rows covers none: the whole request goes on a card and nothing is ended', async () => {
    const made = rig([...leftOvers, ...base.slice(3)]);
    await made.passes.give('a1', { until: UNTIL as never });
    const answer = await ask(made, [ref(910), ref(701, '7010')]);
    should(answer.result).equal('asked');
    should(made.signals).eql([]);
  });

  it('a used line that cannot be written ends nothing', async () => {
    const made = rig(leftOvers);
    await made.passes.give('a1', { until: UNTIL as never });
    made.failing.audit = true;
    await ask(made).then(
      () => should.fail('', '', 'ended', '!='),
      error => should(error.status).equal(503),
    );
    should(made.signals).eql([]);
  });

  it('a pass taken back between two rows stops the rest: they are left not-covered', async () => {
    const made = rig(leftOvers);
    await made.passes.give('a1', { until: UNTIL as never });
    let first = true;
    const original = made.deps.terminate;
    const deps = {
      ...made.deps,
      terminate: (pid: number) => {
        original(pid);
        if (first) {
          first = false;
          made.passes.remove('a1');
        }
      },
    };
    const answer = await ask({ ...made, service: new EndOutsideService(deps) });
    should(answer).eql({
      result: 'ended',
      ended: [{ pid: 910, program: 'sleep' }],
      left: [{ pid: 911, program: 'sleep', why: 'not-covered' }],
    });
  });

  it('without a pass, or after its moment, the request goes on a card', async () => {
    const made = rig(leftOvers);
    should((await ask(made)).result).equal('asked');
    const later = rig(leftOvers);
    await later.passes.give('a1', { until: UNTIL as never });
    later.clock.t = T0 + 3_600_000;
    should((await ask(later)).result).equal('asked');
  });
});

describe('end-outside service: a card is live only inside its 15 minutes, on both clocks', () => {
  const LATE = 15 * 60_000 + 1000;
  const yes = (askId: string, revision: number, covers: string[]) => ({
    ask: askId as never,
    revision,
    covers,
    yes: true,
  });
  async function asked() {
    const made = rig(leftOvers);
    const answer = await ask(made);
    if (answer.result !== 'asked') throw new Error('not asked');
    const card = (await made.service.list()).cards[0];
    if (card === undefined) throw new Error('no card');
    return { ...made, ask: answer.ask as string, card };
  }

  it('a yes one second after the 15 minutes ends nothing: Asks still calls it open, the clocks say it is over', async () => {
    const made = await asked();
    made.clock.t = T0 + LATE;
    // the stand-in Asks moves the revision like the real one when its default applies
    const revision = (await made.fakeAsks.read(made.ask))?.revision ?? made.card.revision;
    should(revision).equal(made.card.revision + 1);
    should(await made.service.answer('fleet', made.ask, yes(made.ask, made.card.revision, ['p1', 'p2']), ACTOR)).eql({
      result: 'no-card',
    });
    should(await made.service.answer('fleet', made.ask, yes(made.ask, revision, ['p1', 'p2']), ACTOR)).eql({
      result: 'no-card',
    });
    should(made.signals).eql([]);
  });

  it('a yes at the last second still works; one at the 15th minute does not', async () => {
    const made = await asked();
    made.clock.t = T0 + 15 * 60_000 - 1;
    should(
      (await made.service.answer('fleet', made.ask, yes(made.ask, made.card.revision, ['p1', 'p2']), ACTOR)).result,
    ).equal('ended');
    const other = await asked();
    other.clock.t = T0 + 15 * 60_000;
    should(
      (await other.service.answer('fleet', other.ask, yes(other.ask, other.card.revision, ['p1', 'p2']), ACTOR)).result,
    ).equal('no-card');
  });

  it('the list after the end shows no card, and closes the Request so Asks is not left with it', async () => {
    const made = await asked();
    made.clock.t = T0 + LATE;
    should((await made.service.list()).cards).eql([]);
    should(made.asks.get(made.ask)?.open).be.false();
    should(made.asks.get(made.ask)?.closedWith?.reason).equal('expired');
  });

  it('a new ask after the end is possible', async () => {
    const made = await asked();
    made.clock.t = T0 + LATE;
    should((await ask(made, [ref(910)])).result).equal('asked');
  });

  it('a clock that never goes back ends the card too, whatever the wall clock says', async () => {
    const made = await asked();
    made.skew.mono = LATE;
    should(await made.service.answer('fleet', made.ask, yes(made.ask, made.card.revision, ['p1', 'p2']), ACTOR)).eql({
      result: 'no-card',
    });
    should(made.signals).eql([]);
  });

  it('the LAST look stands right before the revision is consumed: a log line that took long may have run the card out', async () => {
    const made = await asked();
    made.hooks.afterNow = () => {
      made.clock.t = T0 + LATE;
    };
    should(await made.service.answer('fleet', made.ask, yes(made.ask, made.card.revision, ['p1', 'p2']), ACTOR)).eql({
      result: 'no-card',
    });
    should(made.signals).eql([]);
    should(made.lines.map(line => [line.how, line.draft.event, line.draft.outcome])).eql([
      ['now', 'terminals.end-outside.asked', 'succeeded'],
      ['now', 'terminals.end-outside.answered', 'succeeded'],
      ['later', 'terminals.end-outside.ended', 'refused'],
    ]);
  });
});

describe('end-outside service: what a ferret slice holds is placed from the table, or refused', () => {
  it("a process in a RUNNING ferret's slice that nobody can place is refused at the ask with a sentence, and nothing is raised", async () => {
    const made = rig([TMUX, sleeper(930, slice('b2'))]);
    const answer = await ask(made, [ref(930)]);
    should(answer).containEql({ result: 'refused', why: 'unplaced', positions: [1] });
    should(made.asks.size).equal(0);
  });

  it("a running ferret's own pane is a whole-ferret row with its launch, and the card names the ferret", async () => {
    const made = rig([TMUX, pane(931, 'b2')]);
    should((await ask(made, [ref(931)])).result).equal('asked');
    const row = (await made.service.list()).cards[0]?.processes[0];
    should(row).containEql({ means: 'ends-ferret', whose: 'ferret', ferret: 'b2', ferretName: 'Bea' });
    should(row?.lead).be.undefined();
  });

  it('a whole-ferret row with no launch to name is refused at the ask, never put on a card', async () => {
    const made = rig([TMUX, pane(931, 'b2')]);
    made.launches.b2 = undefined;
    should(await ask(made, [ref(931)])).containEql({ result: 'refused', why: 'unplaced' });
    should(made.asks.size).equal(0);
  });

  it("an unclear row in a ferret's slice (a ferret nobody knows, or stopped a moment ago) keeps that ferret's id", async () => {
    const made = rig([sleeper(932, slice('never-heard-of'))]);
    await ask(made, [ref(932)]);
    const card = (await made.service.list()).cards[0];
    should(card?.processes[0]).containEql({ whose: 'unclear', means: 'unclear', ferret: 'never-heard-of' });
    should(card?.needs).equal('terminal');
  });

  it("a row that is the asker's own LEAD says so, so a press cannot end it unseen", async () => {
    const made = rig([TMUX, pane(931, 'a1')]);
    await ask(made, [ref(931)], 'w2');
    const row = (await made.service.list()).cards[0]?.processes[0];
    should(row).containEql({ ferret: 'a1', lead: true, means: 'ends-ferret' });
  });
});

describe('end-outside service: an ended asker, and a status that is never old', () => {
  const yes = (askId: string, revision: number, covers: string[]) => ({
    ask: askId as never,
    revision,
    covers,
    yes: true,
  });

  it('an asker the registry says stopped (even a moment ago) gets no yes: no-card, the card closed, nothing ended', async () => {
    const made = rig(leftOvers);
    const asked = await ask(made);
    const card = (await made.service.list()).cards[0];
    if (asked.result !== 'asked' || card === undefined) throw new Error('not asked');
    made.states.a1 = 'ended';
    should(
      await made.service.answer(
        'fleet',
        asked.ask as string,
        yes(asked.ask as string, card.revision, ['p1', 'p2']),
        ACTOR,
      ),
    ).eql({
      result: 'no-card',
    });
    should(made.signals).eql([]);
    should(made.asks.get(asked.ask as string)?.closedWith?.reason).equal('source-gone');
    should((await made.service.status('a1')).status).equal('asker-ended');
  });

  it('an asker that cannot be read is an error to repeat, never a yes', async () => {
    const made = rig(leftOvers);
    const asked = await ask(made);
    const card = (await made.service.list()).cards[0];
    if (asked.result !== 'asked' || card === undefined) throw new Error('not asked');
    made.asker.unreadable = true;
    await made.service
      .answer('fleet', asked.ask as string, yes(asked.ask as string, card.revision, ['p1', 'p2']), ACTOR)
      .then(
        () => should.fail('', '', 'answered', '!='),
        error => should(error.status).equal(503),
      );
    should(made.signals).eql([]);
  });

  it('what the ferret read of an EARLIER request is gone when it asks again', async () => {
    const made = rig(leftOvers);
    await ask(made, [ref(910)]);
    const first = await made.service.list();
    should(first.cards).have.length(1);
    // answered no by the person, then a new ask: the status is waiting, not "the person said no"
    const card = first.cards[0];
    if (card === undefined) throw new Error('no card');
    await made.service.answer(
      'fleet',
      card.ask as string,
      { ask: card.ask as never, revision: card.revision, covers: ['p1'], yes: false },
      ACTOR,
    );
    should((await made.service.status('a1')).status).equal('declined');
    await ask(made, [ref(911)]);
    should((await made.service.status('a1')).status).equal('waiting');
  });

  it('a Request closed some other way ("Got it" in the Agenda) is not "waiting": --status says it was closed with no yes, before anybody lists', async () => {
    const made = rig(leftOvers);
    const asked = await ask(made);
    if (asked.result !== 'asked') throw new Error('not asked');
    (made.asks.get(asked.ask as string) as FakeAsk).open = false;
    should(await made.service.status('a1')).containEql({
      status: 'unanswered',
      sentence: 'the request was closed without an answer; nothing was ended',
    });
  });
});

describe('end-outside service: honest second lines and a ferret that hears the outcome', () => {
  const yes = (askId: string, revision: number, covers: string[]) => ({
    ask: askId as never,
    revision,
    covers,
    yes: true,
  });
  const no = (askId: string, revision: number, covers: string[]) => ({
    ask: askId as never,
    revision,
    covers,
    yes: false,
  });

  it('every ask has a Request of its own: a new ask never joins the answered one of an earlier ask', async () => {
    const made = rig(leftOvers);
    await ask(made, [ref(910)]);
    for (const item of made.asks.values()) item.open = false;
    made.clock.t += 1000;
    await ask(made, [ref(911)]);
    const keys = [...made.asks.values()].map(item => item.input?.problemKey);
    should(new Set(keys).size).equal(2);
  });

  it('an ask whose Request could not be raised leaves a second line saying so (the first said asked)', async () => {
    const made = rig(leftOvers);
    made.failing.raise = true;
    await ask(made).catch(() => undefined);
    should(made.lines.map(line => [line.how, line.draft.outcome, line.draft.detail])).eql([
      ['now', 'succeeded', { by: 'ferret', rows: 2, programs: 'sleep', needs: 'fleet' }],
      ['later', 'failed', { by: 'ferret', why: 'not-raised' }],
    ]);
  });

  it('a yes whose close Asks cannot say leaves a second line saying nothing was ended', async () => {
    const made = rig(leftOvers);
    const asked = await ask(made);
    const card = (await made.service.list()).cards[0];
    if (asked.result !== 'asked' || card === undefined) throw new Error('not asked');
    made.lines.length = 0;
    made.failing.closeIfRevision = true;
    await made.service
      .answer('fleet', asked.ask as string, yes(asked.ask as string, card.revision, ['p1', 'p2']), ACTOR)
      .catch(() => undefined);
    should(made.lines.map(line => [line.how, line.draft.event, line.draft.outcome])).eql([
      ['now', 'terminals.end-outside.answered', 'succeeded'],
      ['later', 'terminals.end-outside.ended', 'failed'],
    ]);
  });

  it('a NO is never refused for its list: it ends nothing, so it needs no exact cover', async () => {
    const made = rig(leftOvers);
    const asked = await ask(made);
    const card = (await made.service.list()).cards[0];
    if (asked.result !== 'asked' || card === undefined) throw new Error('not asked');
    should(
      await made.service.answer('terminal', asked.ask as string, no(asked.ask as string, card.revision, ['p9']), ACTOR),
    ).eql({
      result: 'declined',
    });
    should(made.signals).eql([]);
  });

  it('the ferret reads what became of its last request: nothing known, waiting, then ended, no, nobody, or it ended itself', async () => {
    const made = rig(leftOvers);
    should((await made.service.status('a1')).status).equal('nothing-known');
    const asked = await ask(made);
    if (asked.result !== 'asked') throw new Error('not asked');
    should(await made.service.status('a1')).containEql({ status: 'waiting', ask: asked.ask });
    const card = (await made.service.list()).cards[0];
    if (card === undefined) throw new Error('no card');
    await made.service.answer(
      'fleet',
      asked.ask as string,
      yes(asked.ask as string, card.revision, ['p1', 'p2']),
      ACTOR,
    );
    should(await made.service.status('a1')).eql({
      status: 'ended',
      sentence: 'ended 2, 0 not ended',
      ended: 2,
      notEnded: 0,
    });

    const declined = rig(leftOvers);
    const second = await ask(declined);
    const view = (await declined.service.list()).cards[0];
    if (second.result !== 'asked' || view === undefined) throw new Error('not asked');
    await declined.service.answer(
      'fleet',
      second.ask as string,
      no(second.ask as string, view.revision, ['p1', 'p2']),
      ACTOR,
    );
    should(await declined.service.status('a1')).containEql({
      status: 'declined',
      sentence: 'the person said no; nothing was ended',
    });

    const silent = rig(leftOvers);
    await ask(silent);
    silent.clock.t = T0 + 16 * 60_000;
    should(await silent.service.status('a1')).containEql({
      status: 'unanswered',
      sentence: 'nobody answered in time; nothing was ended',
    });

    const over = rig(leftOvers);
    await ask(over);
    await over.service.closeFor('a1');
    should((await over.service.status('a1')).status).equal('asker-ended');
  });

  it('a row that is not ended (changed, left, refused) is counted as not ended in what the ferret reads', async () => {
    const made = rig(leftOvers);
    const asked = await ask(made);
    const card = (await made.service.list()).cards[0];
    if (asked.result !== 'asked' || card === undefined) throw new Error('not asked');
    made.world.replace({ ...sleeper(911, slice('gone-ferret')), start: '55555' });
    await made.service.answer(
      'fleet',
      asked.ask as string,
      yes(asked.ask as string, card.revision, ['p1', 'p2']),
      ACTOR,
    );
    should(await made.service.status('a1')).containEql({
      status: 'ended',
      ended: 1,
      notEnded: 1,
      sentence: 'ended 1, 1 not ended',
    });
  });

  it('under a pass, what ended and what is left is what the ferret reads too', async () => {
    const made = rig(leftOvers);
    await made.passes.give('a1', { until: new Date(T0 + 3_600_000).toISOString() as never });
    await ask(made);
    should(await made.service.status('a1')).containEql({ status: 'ended', ended: 2, notEnded: 0 });
  });
});
