import { describe, it } from 'bun:test';
import { DEFAULT_WARDEN_REVIVE } from '../../daemon/lib/protocol.ts';
import should from 'should';
import {
  breakerVerdict,
  cascadeMembers,
  causeKey,
  causeText,
  classifyEnd,
  deathKey,
  EMPTY_REVIVE_STATE,
  noteDiedAgain,
  planRevives,
  type ReviveEvent,
  type ReviveState,
  type ReviveSubject,
  reviveMessage,
  restartsAfter,
  restartsInCapWindow,
  REVIVE_RESTART_CAP,
  revivesAfter,
  revivesInCapWindow,
  REVIVE_HOURLY_CAP,
  signalName,
} from '../../daemon/lib/index.ts';
import { taskView } from './board-fixtures.ts';

const NOW = Date.parse('2026-10-30T12:00:00.000Z');
const ago = (seconds: number): string => new Date(NOW - seconds * 1000).toISOString();
const config = DEFAULT_WARDEN_REVIVE;

const exited = (data: Record<string, unknown>, time = ago(60)): ReviveEvent => ({
  type: 'session.exited',
  time,
  data: { status: 'failed', ...data },
});
const event = (type: string, time = ago(60)): ReviveEvent => ({ type, time, data: {} });

const subject = (id: string, overrides: Partial<ReviveSubject> = {}): ReviveSubject => ({
  id,
  mode: 'auto',
  cause: { kind: 'terminal_gone' },
  diedAt: ago(60),
  ...overrides,
});

const plan = (
  subjects: readonly ReviveSubject[],
  options: { fleet?: { id: string; status: string; parent?: string }[]; state?: ReviveState } = {},
) =>
  planRevives(
    subjects,
    options.fleet ?? subjects.map(entry => ({ id: entry.id, status: 'failed' })),
    options.state ?? EMPTY_REVIVE_STATE,
    NOW,
    config,
  );

describe('which deaths are revivable', () => {
  it('should read a vanished terminal as a revivable death', () => {
    // Act
    const verdict = classifyEnd('failed', [exited({ pane: 'gone', exitCode: null })]);

    // Assert
    should(verdict).deepEqual({ kind: 'revive', cause: { kind: 'terminal_gone' }, diedAt: ago(60) });
  });

  it('should read a recorded signal as that signal', () => {
    // Act / Assert
    should(classifyEnd('failed', [exited({ pane: 'exited', exitCode: null, signal: 9 })])).containDeep({
      kind: 'revive',
      cause: { kind: 'signal', signal: 9 },
    });
  });

  it('should read a shell-style 128+N exit code as a signal', () => {
    // Act / Assert
    should(classifyEnd('failed', [exited({ exitCode: 137 })])).containDeep({ cause: { kind: 'signal', signal: 9 } });
  });

  it('should read any other non-zero exit as the agent crashing', () => {
    // Act / Assert
    should(classifyEnd('failed', [exited({ exitCode: 2 })])).containDeep({
      cause: { kind: 'agent_crashed', exitCode: 2 },
    });
  });

  it('should leave exit 0 alone', () => {
    // Act / Assert
    should(classifyEnd('failed', [exited({ exitCode: 0 })])).deepEqual({ kind: 'leave', why: 'clean_exit' });
    should(classifyEnd('failed', [{ type: 'session.exited', time: ago(1), data: { status: 'completed' } }])).deepEqual({
      kind: 'leave',
      why: 'clean_exit',
    });
  });

  it('should leave an exit that recorded neither a pane, a signal nor a code', () => {
    // Act / Assert
    should(classifyEnd('failed', [exited({ pane: 'exited' })])).deepEqual({ kind: 'leave', why: 'unrecorded_exit' });
    should(classifyEnd('failed', [{ type: 'session.exited', time: ago(1), data: 'odd' }])).deepEqual({
      kind: 'leave',
      why: 'clean_exit',
    });
  });

  it('should never revive what someone stopped, finished or never started', () => {
    // Act / Assert
    should(classifyEnd('failed', [exited({ pane: 'gone' }), event('session.stopped')])).deepEqual({
      kind: 'leave',
      why: 'stopped',
    });
    should(classifyEnd('failed', [exited({ pane: 'gone' }), event('session.completed')])).deepEqual({
      kind: 'leave',
      why: 'completed',
    });
    should(classifyEnd('failed', [event('session.failed')])).deepEqual({ kind: 'leave', why: 'start_failed' });
  });

  it('should decide from the LAST terminal event only', () => {
    // Act / Assert
    should(classifyEnd('failed', [event('session.stopped', ago(300)), exited({ pane: 'gone' })]).kind).equal('revive');
  });

  it('should leave a session whose wrapper exited 75 (conversation held), so a refused revive is not a revive loop', () => {
    // Act / Assert — exit 75 is `fy history claim` refusing: another writer holds the conversation, nothing crashed
    should(classifyEnd('failed', [exited({ exitCode: 75 })])).deepEqual({ kind: 'leave', why: 'lease_held' });
    should(classifyEnd('failed', [exited({ exitCode: 74 })]).kind).equal('revive');
  });

  it('should leave a session that is not failed now, or has no terminal event', () => {
    // Act / Assert
    should(classifyEnd('running', [exited({ pane: 'gone' })])).deepEqual({ kind: 'leave', why: 'not_failed' });
    should(classifyEnd('failed', [event('turn.started')])).deepEqual({ kind: 'leave', why: 'no_terminal_event' });
  });
});

describe('the plain words for a death', () => {
  it('should word each cause', () => {
    // Act / Assert
    should(causeText({ kind: 'tmux_crashed' })).equal('several terminals ended together');
    should(causeText({ kind: 'terminal_gone' })).equal('its terminal disappeared');
    should(causeText({ kind: 'reboot' })).equal('the machine restarted');
    should(causeText({ kind: 'signal', signal: 9 })).equal('it was killed by a signal (SIGKILL)');
    should(causeText({ kind: 'signal', signal: 15 })).equal('it was killed by a signal (SIGTERM)');
    should(causeText({ kind: 'signal', signal: 99 })).equal('it was killed by a signal (signal 99)');
    should(causeText({ kind: 'agent_crashed', exitCode: 3 })).equal('the agent crashed (exit 3)');
    should(signalName(11)).equal('SIGSEGV');
  });

  it('should key each cause for the journal', () => {
    // Act / Assert
    should(causeKey({ kind: 'tmux_crashed' })).equal('tmux_crashed');
    should(causeKey({ kind: 'terminal_gone' })).equal('terminal_gone');
    should(causeKey({ kind: 'reboot' })).equal('reboot');
    should(causeKey({ kind: 'signal', signal: 9 })).equal('signal:SIGKILL');
    should(causeKey({ kind: 'agent_crashed', exitCode: 3 })).equal('exit:3');
  });

  it('should tell an auto session why and to carry on', () => {
    // Act
    const message = reviveMessage({ kind: 'signal', signal: 9 }, '2026-10-30T11:59:00.000Z', 'auto');

    // Assert
    should(message).startWith(
      'Ferretry started your terminal again: it ended because it was killed by a signal (SIGKILL) at Oct 30, 4:59 AM PDT.',
    );
    should(message).equal(
      'Ferretry started your terminal again: it ended because it was killed by a signal (SIGKILL) at Oct 30, 4:59 AM PDT. Your conversation was resumed as it was. Re-read your last turn, then continue from where you stopped.',
    );
  });

  it('should name the focus card an auto session carries on with, and give an interactive one none', () => {
    // Arrange
    const task = { task: taskView({ title: 'Ship the thing' }) };

    // Act
    const auto = reviveMessage({ kind: 'tmux_crashed' }, '2026-10-30T11:59:00.000Z', 'auto', task);
    const interactive = reviveMessage({ kind: 'tmux_crashed' }, '2026-10-30T11:59:00.000Z', 'interactive', task);

    // Assert
    should(auto).containEql('continue from where you stopped, on the task below.\n\nYour task: &F1 — Ship the thing');
    should(auto).containEql('The ask, verbatim (owner):\nbuild the board');
    should(interactive).not.containEql('Your task');
  });

  it('should tell an interactive session the notice and nothing to do', () => {
    // Act
    const message = reviveMessage({ kind: 'tmux_crashed' }, '2026-10-30T11:59:00.000Z', 'interactive');

    // Assert
    should(message).equal(
      'Ferretry started your terminal again: it ended because several terminals ended together at Oct 30, 4:59 AM PDT.',
    );
  });
});

describe('a fleet-wide death', () => {
  it('should be three deaths within ten seconds', () => {
    // Arrange
    const together = [
      subject('a', { diedAt: ago(60) }),
      subject('b', { diedAt: ago(58) }),
      subject('c', { diedAt: ago(55) }),
    ];

    // Act / Assert
    should([...cascadeMembers(together)].toSorted()).deepEqual(['a', 'b', 'c']);
    should([...cascadeMembers(together.slice(0, 2))]).deepEqual([]);
    should([
      ...cascadeMembers([subject('a'), subject('b', { diedAt: ago(40) }), subject('c', { diedAt: ago(20) })]),
    ]).deepEqual([]);
  });

  it('should name the tmux server as the cause of a terminal that vanished with others', () => {
    // Arrange
    const together = [
      subject('a', { diedAt: ago(60) }),
      subject('b', { diedAt: ago(59) }),
      subject('c', { diedAt: ago(58) }),
    ];

    // Act
    const planned = plan(together);

    // Assert
    should(planned.cascade).be.true();
    should(planned.waves.flat().map(entry => entry.cause.kind)).deepEqual([
      'tmux_crashed',
      'tmux_crashed',
      'tmux_crashed',
    ]);
  });

  it('should not wait on tmux for a cascade whose members are all refused', () => {
    // Arrange — the cluster is under a stopped lead, so only an unrelated late death is revived.
    const together = [
      subject('a', { diedAt: ago(60), parent: 'lead' }),
      subject('b', { diedAt: ago(59), parent: 'lead' }),
      subject('c', { diedAt: ago(58), parent: 'lead' }),
      subject('d', { diedAt: ago(30) }),
    ];

    // Act
    const planned = plan(together, {
      fleet: [
        { id: 'lead', status: 'stopped' },
        ...together.map(entry => ({
          id: entry.id,
          status: 'failed',
          ...(entry.parent === undefined ? {} : { parent: entry.parent }),
        })),
      ],
    });

    // Assert
    should(planned.waves.flat().map(entry => entry.id)).deepEqual(['d']);
    should(planned.cascade).be.false();
  });

  it('should say a lone vanished terminal was only its own', () => {
    // Act
    const planned = plan([subject('a')]);

    // Assert
    should(planned.cascade).be.false();
    should(planned.waves[0]?.[0]?.cause).deepEqual({ kind: 'terminal_gone' });
  });
});

describe('who is revived, and who is refused', () => {
  it('should refuse a death older than the window', () => {
    // Act
    const planned = plan([subject('a', { diedAt: ago(16 * 60) })]);

    // Assert
    should(planned.waves).deepEqual([]);
    should(planned.refused.map(entry => entry.why)).deepEqual(['too_old']);
  });

  it('should refuse everything while the breaker is open', () => {
    // Arrange
    const state: ReviveState = {
      ...EMPTY_REVIVE_STATE,
      breaker: { openedAt: ago(60), until: new Date(NOW + 60_000).toISOString(), why: 'x' },
    };

    // Act
    const planned = plan([subject('a')], { state });

    // Assert
    should(planned.refused.map(entry => entry.why)).deepEqual(['breaker_open']);
  });

  it('should revive again once the breaker has lapsed', () => {
    // Arrange
    const state: ReviveState = {
      ...EMPTY_REVIVE_STATE,
      breaker: { openedAt: ago(3600), until: ago(60), why: 'x' },
    };

    // Act / Assert
    should(plan([subject('a')], { state }).waves).have.length(1);
  });

  it('should refuse a session whose lead, or any ancestor, was stopped', () => {
    // Arrange
    const fleet = [
      { id: 'kid', status: 'failed', parent: 'mid' },
      { id: 'mid', status: 'running', parent: 'lead' },
      { id: 'lead', status: 'stopped' },
    ];

    // Act
    const planned = plan([subject('kid', { parent: 'mid' })], { fleet });

    // Assert
    should(planned.refused.map(entry => entry.why)).deepEqual(['parent_stopped']);
  });

  it('should refuse a session whose lead left the fleet list: an archived lead is a stopped one', () => {
    // Arrange: the fleet list leaves out an archived ferret, so its helper's lead is absent from it
    const fleet = [{ id: 'kid', status: 'failed', parent: 'lead' }];

    // Act
    const planned = plan([subject('kid', { parent: 'lead' })], { fleet });

    // Assert
    should(planned.refused.map(entry => entry.why)).deepEqual(['parent_stopped']);
  });

  it('should not loop on a parent cycle, and still revive the session', () => {
    // Arrange
    const fleet = [
      { id: 'a', status: 'failed', parent: 'b' },
      { id: 'b', status: 'failed', parent: 'a' },
    ];

    // Act
    const planned = plan([subject('a', { parent: 'b' }), subject('b', { parent: 'a' })], { fleet });

    // Assert
    should(planned.refused).deepEqual([]);
    should(
      planned.waves
        .flat()
        .map(entry => entry.id)
        .toSorted(),
    ).deepEqual(['a', 'b']);
  });

  it('should make a ferret that died again wait its backoff, and neither refuse nor record it', () => {
    // Arrange: revived 5 minutes ago and dead again 5 s ago: its second wait is 20 s.
    const state: ReviveState = {
      ...EMPTY_REVIVE_STATE,
      sessions: {
        a: { revivedAt: ago(300), attempts: 1, crashRevives: 0, streak: { times: [ago(300)] } },
      },
    };

    // Act
    const early = plan([subject('a', { diedAt: ago(5) })], { state });
    const due = plan([subject('a', { diedAt: ago(25) })], { state });

    // Assert
    should(early.waves).have.length(0);
    should(early.refused).have.length(0);
    should(early.waiting).deepEqual([
      { subject: subject('a', { diedAt: ago(5) }), dueAt: new Date(NOW + 15_000).toISOString() },
    ]);
    should(due.waves.flat().map(entry => [entry.id, entry.crash, entry.move])).deepEqual([['a', 2, false]]);
  });

  it('should not hold a crash of the agent that came after a quiet stretch', () => {
    // Arrange: a crash was revived 5 hours ago; the old rule revived a crash once ever.
    const crashed = subject('a', { cause: { kind: 'agent_crashed', exitCode: 2 } });
    const state: ReviveState = {
      ...EMPTY_REVIVE_STATE,
      sessions: { a: { revivedAt: ago(5 * 3600), attempts: 1, crashRevives: 1 } },
    };

    // Act / Assert
    should(
      plan([crashed], { state })
        .waves.flat()
        .map(entry => entry.crash),
    ).deepEqual([1]);
  });

  it('should plan the third death in a row on one login as a move', () => {
    // Arrange: revived twice in the last 6 minutes, on `work`.
    const state: ReviveState = {
      ...EMPTY_REVIVE_STATE,
      sessions: {
        a: {
          revivedAt: ago(120),
          attempts: 2,
          crashRevives: 2,
          streak: { login: 'work', times: [ago(360), ago(120)] },
          recent: [ago(360), ago(120)],
        },
      },
    };

    // Act
    const moving = plan([subject('a', { login: 'work', diedAt: ago(60) })], { state });
    const moved = plan([subject('a', { login: 'home', diedAt: ago(60) })], { state });

    // Assert
    should(moving.waves.flat().map(entry => [entry.crash, entry.move])).deepEqual([[3, true]]);
    should(moved.waves.flat().map(entry => [entry.crash, entry.move])).deepEqual([[1, false]]);
  });

  it('should hold back a due helper while its lead waits out its backoff, and its helpers with it', () => {
    // Arrange: the lead died again 5 s ago (20 s wait); its helper and the helper's own helper died 60 s ago and are due.
    const state: ReviveState = {
      ...EMPTY_REVIVE_STATE,
      sessions: { lead: { revivedAt: ago(300), attempts: 1, crashRevives: 0, streak: { times: [ago(300)] } } },
    };
    const fleet = [
      { id: 'lead', status: 'failed' },
      { id: 'kid', status: 'failed', parent: 'lead' },
      { id: 'grandkid', status: 'failed', parent: 'kid' },
      { id: 'other', status: 'failed' },
    ];

    // Act
    const planned = plan(
      [
        subject('lead', { diedAt: ago(5) }),
        subject('kid', { parent: 'lead', diedAt: ago(60) }),
        subject('grandkid', { parent: 'kid', diedAt: ago(60) }),
        subject('other', { diedAt: ago(60) }),
      ],
      { fleet, state },
    );

    // Assert: only the one that is not under the waiting lead goes; the others wait for the lead's due time
    should(planned.waves.flat().map(entry => entry.id)).deepEqual(['other']);
    should(planned.waiting.map(entry => [entry.subject.id, entry.dueAt])).containDeep([
      ['lead', new Date(NOW + 15_000).toISOString()],
      ['kid', new Date(NOW + 15_000).toISOString()],
      ['grandkid', new Date(NOW + 15_000).toISOString()],
    ]);
  });

  it('should not move a ferret on the second death on a new login: the old login’s revives are not its streak', () => {
    // Arrange: one revive on A 6 minutes ago, and one on B 2 minutes ago (the hourly history spans both).
    const state: ReviveState = {
      ...EMPTY_REVIVE_STATE,
      sessions: {
        a: {
          revivedAt: ago(120),
          attempts: 2,
          crashRevives: 0,
          streak: { login: 'B', times: [ago(120)] },
          recent: [ago(360), ago(120)],
        },
      },
    };

    // Act
    const planned = plan([subject('a', { login: 'B', diedAt: ago(60) })], { state });

    // Assert
    should(planned.waves.flat().map(entry => [entry.crash, entry.move])).deepEqual([[2, false]]);
  });

  it('should plan a restart as a fleet-wide death: it waits for the terminal server, even for one ferret', () => {
    // Act
    const rebooted = plan([subject('a', { cause: { kind: 'reboot' } })]);
    const crashed = plan([subject('a', { cause: { kind: 'signal', signal: 9 } })]);

    // Assert
    should(rebooted.cascade).equal(true);
    should(rebooted.waves.flat().map(entry => entry.cause.kind)).deepEqual(['reboot']);
    should(crashed.cascade).equal(false);
  });

  it('should report the first rule that applies', () => {
    // Arrange
    const state: ReviveState = {
      ...EMPTY_REVIVE_STATE,
      sessions: { a: { revivedAt: ago(60), attempts: 1, crashRevives: 1 } },
    };

    // Act
    const planned = plan([subject('a', { diedAt: ago(20 * 60) })], { state });

    // Assert
    should(planned.refused.map(entry => entry.why)).deepEqual(['too_old']);
  });
});

describe('the order of the waves', () => {
  it('should revive at most three at a time, earliest death first', () => {
    // Arrange
    const many = ['a', 'b', 'c', 'd', 'e'].map((id, index) => subject(id, { diedAt: ago(300 - index * 20) }));

    // Act
    const planned = plan(many);

    // Assert
    should(planned.waves.map(wave => wave.map(entry => entry.id))).deepEqual([
      ['a', 'b', 'c'],
      ['d', 'e'],
    ]);
    should(planned.waves.map(wave => wave.map(entry => entry.wave))).deepEqual([
      [1, 1, 1],
      [2, 2],
    ]);
  });

  it('should put interactive sessions before auto ones, and leads before the rest', () => {
    // Arrange
    const subjects = [
      subject('auto-early', { diedAt: ago(300) }),
      subject('lead', { diedAt: ago(200) }),
      subject('kid', { diedAt: ago(250), parent: 'lead' }),
      subject('person', { mode: 'interactive', diedAt: ago(100) }),
      subject('auto-late', { diedAt: ago(90) }),
    ];

    // Act
    const planned = plan(subjects, {
      fleet: [
        ...subjects.map(entry => ({
          id: entry.id,
          status: 'failed',
          ...(entry.parent === undefined ? {} : { parent: entry.parent }),
        })),
      ],
    });

    // Assert
    should(planned.waves.map(wave => wave.map(entry => entry.id))).deepEqual([
      ['person', 'lead', 'auto-early'],
      ['kid', 'auto-late'],
    ]);
  });

  it('should send a child after its lead even when the lead would otherwise fill the wave alone', () => {
    // Arrange
    const subjects = [subject('kid', { parent: 'lead', diedAt: ago(300) }), subject('lead', { diedAt: ago(100) })];

    // Act
    const planned = plan(subjects, {
      fleet: [
        { id: 'kid', status: 'failed', parent: 'lead' },
        { id: 'lead', status: 'failed' },
      ],
    });

    // Assert
    should(planned.waves.map(wave => wave.map(entry => entry.id))).deepEqual([['lead'], ['kid']]);
  });

  it('should revive a child whose lead is alive in the first wave', () => {
    // Act
    const planned = plan([subject('kid', { parent: 'lead' })], {
      fleet: [
        { id: 'kid', status: 'failed', parent: 'lead' },
        { id: 'lead', status: 'running' },
      ],
    });

    // Assert
    should(planned.waves).have.length(1);
  });
});

const MINUTE = 60;
const restart = (id: string, diedAt: string): ReviveSubject => subject(id, { cause: { kind: 'reboot' }, diedAt });
const ids = (count: number, prefix = 'f'): string[] => Array.from({ length: count }, (_, at) => `${prefix}${at}`);
const revivedAll = (names: readonly string[], at: string): ReviveState['sessions'] =>
  Object.fromEntries(names.map(name => [name, { revivedAt: at, attempts: 1, crashRevives: 0 }]));

describe('the circuit breaker and a computer restart', () => {
  it('should not open after a restart that ended a wave of two revived 13 minutes before (24 ferrets come back)', () => {
    // Arrange: two ferrets were revived together and ran fine; then the computer restarted and took all 24
    const all = ids(24);
    const state: ReviveState = {
      ...EMPTY_REVIVE_STATE,
      sessions: revivedAll(['f0', 'f1'], ago(13 * MINUTE)),
      batches: [{ at: ago(13 * MINUTE), ids: ['f0', 'f1'] }],
    };
    const deaths = all.map(id => restart(id, ago(5)));

    // Act
    const noted = noteDiedAgain(state, deaths, NOW);
    const verdict = breakerVerdict(noted, deaths, NOW, config);

    // Assert: nothing is remembered against the wave, and the brake stays shut
    should(noted).equal(state);
    should(verdict).be.undefined();
  });

  it('should not open for a second restart three hours later, whatever waves the first one left behind', () => {
    // Arrange: the first restart brought 24 back in waves of 4, three hours ago
    const all = ids(24);
    const state: ReviveState = {
      ...EMPTY_REVIVE_STATE,
      sessions: revivedAll(all, ago(180 * MINUTE)),
      batches: [0, 1, 2, 3, 4, 5].map(wave => ({
        at: ago(180 * MINUTE - wave * 30),
        ids: all.slice(wave * 4, wave * 4 + 4),
      })),
    };
    const deaths = all.map(id => restart(id, ago(5)));

    // Act / Assert
    should(breakerVerdict(noteDiedAgain(state, deaths, NOW), deaths, NOW, config)).be.undefined();
  });

  it('should not open for two restarts five minutes apart', () => {
    // Arrange: the first restart revived four waves of 6 a few minutes ago; the second one ends them all
    const all = ids(24);
    const state: ReviveState = {
      ...EMPTY_REVIVE_STATE,
      sessions: revivedAll(all, ago(6 * MINUTE)),
      batches: [0, 1, 2, 3].map(wave => ({ at: ago(6 * MINUTE - wave * 20), ids: all.slice(wave * 6, wave * 6 + 6) })),
    };
    const deaths = all.map(id => restart(id, ago(60)));

    // Act / Assert
    should(breakerVerdict(noteDiedAgain(state, deaths, NOW), deaths, NOW, config)).be.undefined();
  });

  it('should still open when a restart ends two ferrets within two minutes of their revival', () => {
    // Arrange: they were just brought back, and the computer restarts straight away
    const state: ReviveState = { ...EMPTY_REVIVE_STATE, sessions: revivedAll(['a', 'b'], ago(100)) };

    // Act
    const verdict = breakerVerdict(state, [restart('a', ago(10)), restart('b', ago(10))], NOW, config);

    // Assert
    should(verdict?.why).containEql('2 sessions died again within 2 minutes');
  });

  it('should open when the computer restarts 40 seconds after six ferrets were brought back (the walk: it is on purpose)', () => {
    // Arrange: the restart revived all six, and the computer went down again 40 seconds after they were back
    const all = ids(6);
    const state: ReviveState = {
      ...EMPTY_REVIVE_STATE,
      sessions: revivedAll(all, ago(60)),
      batches: [{ at: ago(60), ids: all }],
    };

    // Act
    const verdict = breakerVerdict(
      state,
      all.map(id => restart(id, ago(20))),
      NOW,
      config,
    );

    // Assert
    should(verdict?.why).equal('6 sessions died again within 2 minutes of being revived');
  });

  it('should not count a death the boot recovery took over, even when its cause reads as a vanished terminal', () => {
    // Arrange
    const state: ReviveState = { ...EMPTY_REVIVE_STATE, batches: [{ at: ago(600), ids: ['a', 'b', 'c'] }] };
    const recovered = (id: string, diedAt: string) => subject(id, { diedAt, recovery: {} as never });

    // Act
    const verdict = breakerVerdict(state, [recovered('a', ago(100)), recovered('b', ago(90))], NOW, config);

    // Assert
    should(verdict).be.undefined();
  });

  it('should still open when three of a wave of four crash five minutes after it, and not at eleven minutes', () => {
    // Arrange: a wave of four was revived 15 minutes ago
    const state: ReviveState = {
      ...EMPTY_REVIVE_STATE,
      batches: [{ at: ago(15 * MINUTE), ids: ['a', 'b', 'c', 'd'] }],
    };
    const crash = (id: string, afterWave: number) => subject(id, { diedAt: ago(15 * MINUTE - afterWave * MINUTE) });

    // Act
    const early = breakerVerdict(
      state,
      ['a', 'b', 'c'].map(id => crash(id, 5)),
      NOW,
      config,
    );
    const late = breakerVerdict(
      state,
      ['a', 'b', 'c'].map(id => crash(id, 11)),
      NOW,
      config,
    );

    // Assert
    should(early?.why).equal('3 of the 4 sessions revived together died again');
    should(late).be.undefined();
  });

  it('should not open from a wave stored by the build before, whose deaths include restarts', () => {
    // Arrange: a wave three hours old that remembers all its members dying again (the restart killed them)
    const state: ReviveState = {
      ...EMPTY_REVIVE_STATE,
      batches: [{ at: ago(180 * MINUTE), ids: ['a', 'b', 'c'], again: ['a', 'b', 'c'] }],
    };

    // Act / Assert
    should(breakerVerdict(state, [], NOW, config)).be.undefined();
    should(breakerVerdict(state, [subject('z', { diedAt: ago(5) })], NOW, config)).be.undefined();
  });

  it('should still count what a fresh wave remembered, and forget it once the wave is old', () => {
    // Arrange
    const fresh: ReviveState = {
      ...EMPTY_REVIVE_STATE,
      batches: [{ at: ago(15 * MINUTE), ids: ['a', 'b', 'c'], again: ['a', 'b'] }],
    };
    const old: ReviveState = { ...EMPTY_REVIVE_STATE, batches: [{ ...fresh.batches[0]!, at: ago(30 * MINUTE) }] };

    // Act / Assert
    should(breakerVerdict(fresh, [], NOW, config)?.why).equal('2 of the 3 sessions revived together died again');
    should(breakerVerdict(old, [], NOW, config)).be.undefined();
  });

  it('should leave a ferret stopped by a person (or by the update) stopped, whatever else dies', () => {
    // Act
    const verdict = classifyEnd('failed', [
      exited({ pane: 'gone', exitCode: null }, ago(120)),
      event('session.stopped', ago(60)),
    ]);

    // Assert
    should(verdict).deepEqual({ kind: 'leave', why: 'stopped' });
  });
});

describe('the hourly cap and a computer restart', () => {
  const at = (secondsAgo: number): string => ago(secondsAgo);
  /** What a ferret's record says after a revive at `revivedAt`, with the revives `recent` still in the hour. */
  const recordOf = (revivedAt: string, recent: readonly string[]): ReviveState['sessions'][string] => ({
    revivedAt,
    attempts: recent.length,
    crashRevives: 0,
    recent,
  });

  it('should not count a revive after a restart in the crash list', () => {
    // Arrange
    const record = recordOf(at(600), [at(600)]);

    // Act
    const recent = revivesAfter(record, subject('a', { cause: { kind: 'reboot' }, diedAt: at(60) }), NOW, at(0));

    // Assert
    should(recent).deepEqual([at(600)]);
  });

  it('should not count a revive after a restart however soon after the last revive the ferret died', () => {
    // Arrange
    const record = recordOf(at(100), [at(100)]);

    // Act
    const recent = revivesAfter(record, subject('a', { cause: { kind: 'reboot' }, diedAt: at(30) }), NOW, at(0));

    // Assert: its own list counts it, not the crash list
    should(recent).deepEqual([at(100)]);
  });

  it('should count every crash, and the first revive of a ferret that was never revived', () => {
    // Act / Assert
    should(revivesAfter(recordOf(at(600), [at(600)]), subject('a', { diedAt: at(60) }), NOW, at(0))).deepEqual([
      at(600),
      at(0),
    ]);
    should(revivesAfter(undefined, subject('a', { cause: { kind: 'reboot' }, diedAt: at(60) }), NOW, at(0))).deepEqual(
      [],
    );
    should(revivesAfter(undefined, subject('a', { diedAt: at(60) }), NOW, at(0))).deepEqual([at(0)]);
  });

  it('should bring everybody back for five restarts in an hour, while a real crash loop still ends at the cap', () => {
    // Arrange: five restarts, ten minutes apart, each ending the ferret well after its last revive
    let restarts: ReviveState['sessions'][string] | undefined;
    let crashes: ReviveState['sessions'][string] | undefined;
    for (let step = 0; step < 5; step++) {
      const now = NOW - (4 - step) * 600_000;
      const nowIso = new Date(now).toISOString();
      const diedAt = new Date(now - 60_000).toISOString();
      const next = revivesAfter(restarts, subject('a', { cause: { kind: 'reboot' }, diedAt }), now, nowIso);
      restarts = recordOf(nowIso, next);
      const crashed = revivesAfter(crashes, subject('b', { diedAt }), now, nowIso);
      crashes = recordOf(nowIso, crashed);
    }

    // Act
    const restartsInHour = revivesInCapWindow(restarts, NOW).length;
    const crashesInHour = revivesInCapWindow(crashes, NOW).length;

    // Assert: the restarts never reach the cap; the crashes reach it
    should(restartsInHour).equal(0);
    should(crashesInHour).be.aboveOrEqual(REVIVE_HOURLY_CAP);
  });
});

describe('the order of a dead lead and its dead sub', () => {
  it('should start the lead before its sub, though the sub died first', () => {
    // Arrange: the sub died two minutes ago, its lead one minute ago
    const subs = [subject('sub', { parent: 'lead', diedAt: ago(120) }), subject('lead', { diedAt: ago(60) })];

    // Act
    const planned = plan(subs, {
      fleet: [
        { id: 'lead', status: 'failed' },
        { id: 'sub', status: 'failed', parent: 'lead' },
      ],
    });

    // Assert: the lead is in a wave before its sub, which is the order a one-at-a-time start walks
    should(planned.waves.flat().map(entry => entry.id)).deepEqual(['lead', 'sub']);
  });
});

describe('the list of starts after a computer restart', () => {
  const at = (secondsAgo: number): string => ago(secondsAgo);

  it('should add a start that follows a restart, whenever the ferret died, and keep only the last hour', () => {
    // Arrange
    const record = { revivedAt: at(600), attempts: 2, crashRevives: 0, restarts: [at(4000), at(600)] };

    // Act
    const restarts = restartsAfter(record, subject('a', { cause: { kind: 'reboot' }, diedAt: at(60) }), NOW, at(0));

    // Assert: the one 4000 s (66 minutes) ago rolled out
    should(restarts).deepEqual([at(600), at(0)]);
    should(restartsInCapWindow(record, NOW)).deepEqual([at(600)]);
  });

  it('should not add a crash revive, and should start no list for a ferret that never restarted', () => {
    // Act / Assert
    should(restartsAfter(undefined, subject('a', { diedAt: at(60) }), NOW, at(0))).deepEqual([]);
    should(
      restartsAfter(
        { revivedAt: at(600), attempts: 1, crashRevives: 0, restarts: [at(600)] },
        subject('a', { diedAt: at(60) }),
        NOW,
        at(0),
      ),
    ).deepEqual([at(600)]);
    should(REVIVE_RESTART_CAP).equal(6);
  });
});

describe('the backoff and a computer restart', () => {
  const login = 'login-a';
  /** A ferret on `login` that was revived twice before, quickly: its third death in a row would be a move. */
  const crashed: ReviveState = {
    ...EMPTY_REVIVE_STATE,
    sessions: {
      a: {
        revivedAt: ago(200),
        attempts: 2,
        crashRevives: 2,
        streak: { login, times: [ago(300), ago(200)] },
      },
    },
  };
  const movesOf = (subjects: readonly ReviveSubject[], state: ReviveState) =>
    plan(subjects, { state })
      .waves.flat()
      .map(entry => ({ id: entry.id, crash: entry.crash, move: entry.move }));

  it('should start a ferret again, as the first of its streak, when the restart ended it', () => {
    // Act: the third death on this login in a row would move it, but this one is a computer restart
    const planned = movesOf([subject('a', { login, cause: { kind: 'reboot' }, diedAt: ago(30) })], crashed);

    // Assert
    should(planned).deepEqual([{ id: 'a', crash: 1, move: false }]);
  });

  it('should start it at once, with no backoff wait, when the restart ended it', () => {
    // Act: it died a second ago; a third crash would wait 40 seconds
    const planned = plan([subject('a', { login, cause: { kind: 'reboot' }, diedAt: ago(1) })], { state: crashed });

    // Assert
    should(planned.waiting).deepEqual([]);
    should(planned.waves.flat().map(entry => entry.id)).deepEqual(['a']);
  });

  it('should still move a ferret on its third crash in a row, restarts or not', () => {
    // Act: crash, crash (the state), restart (not added), crash: the third crash moves it, as it does without the restart
    const crash = [subject('a', { login, cause: { kind: 'agent_crashed', exitCode: 1 }, diedAt: ago(90) })];

    // Assert
    should(movesOf(crash, crashed)).deepEqual([{ id: 'a', crash: 3, move: true }]);
  });
});

describe('the circuit breaker', () => {
  const revivedState = (revivedAt: string): ReviveState => ({
    ...EMPTY_REVIVE_STATE,
    sessions: { a: { revivedAt, attempts: 1, crashRevives: 0 } },
  });

  it('should leave one ferret dying again within two minutes to its backoff', () => {
    // Act / Assert
    should(breakerVerdict(revivedState(ago(100)), [subject('a', { diedAt: ago(10) })], NOW, config)).equal(undefined);
  });

  it('should count a wave whose members die across several sweeps, once the first is handled', () => {
    // Arrange: a wave of three was revived; a died again and was seen (and handled) by an earlier sweep, which noted it.
    const wave: ReviveState = {
      ...EMPTY_REVIVE_STATE,
      sessions: {
        a: { revivedAt: ago(900), attempts: 1, crashRevives: 0 },
        b: { revivedAt: ago(900), attempts: 1, crashRevives: 0 },
        c: { revivedAt: ago(900), attempts: 1, crashRevives: 0 },
      },
      batches: [{ at: ago(900), ids: ['a', 'b', 'c'] }],
    };
    const afterA = noteDiedAgain(wave, [subject('a', { diedAt: ago(600) })], NOW);

    // Act: a is running again; now b dies, alone, 8 minutes after the wave
    const alone = breakerVerdict(afterA, [subject('b', { diedAt: ago(400) })], NOW, config);
    const forgotten = breakerVerdict(wave, [subject('b', { diedAt: ago(400) })], NOW, config);

    // Assert
    should(afterA.batches[0]?.again).deepEqual(['a']);
    should(alone?.why).equal('2 of the 3 sessions revived together died again');
    should(forgotten).equal(undefined);
  });

  it('should note a death only once, ignore one older than the wave and one that is not a member', () => {
    // Arrange
    const wave: ReviveState = {
      ...EMPTY_REVIVE_STATE,
      batches: [{ at: ago(900), ids: ['a', 'b'] }],
    };

    // Act
    const once = noteDiedAgain(
      noteDiedAgain(wave, [subject('a', { diedAt: ago(600) })], NOW),
      [subject('a', { diedAt: ago(600) })],
      NOW,
    );
    const unchanged = noteDiedAgain(
      wave,
      [subject('a', { diedAt: ago(1200) }), subject('z', { diedAt: ago(600) })],
      NOW,
    );

    // Assert
    should(once.batches[0]?.again).deepEqual(['a']);
    should(unchanged).equal(wave);
  });

  it('should not read a wave of one ferret dying again as a storm', () => {
    // Arrange: it was revived alone, and died again later.
    const state: ReviveState = {
      ...revivedState(ago(3600)),
      batches: [{ at: ago(3600), ids: ['a'] }],
    };

    // Act / Assert
    should(breakerVerdict(state, [subject('a', { diedAt: ago(10) })], NOW, config)).equal(undefined);
  });

  it('should open when two revived sessions die again within two minutes', () => {
    // Arrange
    const state: ReviveState = {
      ...EMPTY_REVIVE_STATE,
      sessions: {
        a: { revivedAt: ago(100), attempts: 1, crashRevives: 0 },
        b: { revivedAt: ago(100), attempts: 1, crashRevives: 0 },
      },
    };

    // Act
    const verdict = breakerVerdict(
      state,
      [subject('a', { diedAt: ago(10) }), subject('b', { diedAt: ago(10) })],
      NOW,
      config,
    );

    // Assert
    should(verdict?.why).containEql('2 sessions died again within 2 minutes');
    should(verdict?.until).equal(new Date(NOW + 30 * 60_000).toISOString());
  });

  it('should stay shut when the second death comes later, or was before the revive', () => {
    // Act / Assert
    should(breakerVerdict(revivedState(ago(600)), [subject('a', { diedAt: ago(10) })], NOW, config)).be.undefined();
    should(breakerVerdict(revivedState(ago(100)), [subject('a', { diedAt: ago(200) })], NOW, config)).be.undefined();
    should(breakerVerdict(EMPTY_REVIVE_STATE, [subject('a')], NOW, config)).be.undefined();
  });

  it('should open when more than half of one wave dies again', () => {
    // Arrange
    const state: ReviveState = {
      ...EMPTY_REVIVE_STATE,
      batches: [{ at: ago(600), ids: ['a', 'b', 'c'] }],
    };

    // Act
    const two = breakerVerdict(
      state,
      [subject('a', { diedAt: ago(100) }), subject('b', { diedAt: ago(90) })],
      NOW,
      config,
    );
    const one = breakerVerdict(state, [subject('a', { diedAt: ago(100) })], NOW, config);

    // Assert
    should(two?.why).equal('2 of the 3 sessions revived together died again');
    should(one).be.undefined();
  });

  it('should key a death by the session and when it died', () => {
    // Act / Assert
    should(deathKey({ id: 'a', diedAt: 'T' })).equal('a@T');
  });
});
