import { describe, it } from 'bun:test';
import should from 'should';
import { checkNoticeWords } from '@ferretry/core-asks/contract/v2/testing';
import {
  AUTO_MOVE_FAILED_REF,
  AutoMoveFailures,
  entryOf,
  NO_OTHER_LOGIN,
  type FailedFacts,
} from '../../daemon/lib/auto-move-failures.ts';
import type { MachineAgendaPort, MachineMembersStore, MachineRaise } from '../../daemon/lib/machine-notices.ts';

/** 2026-12-23 9:00 AM PST; the limit resets Thu, Dec 24, 10:00 AM PST. */
const NOW = '2026-12-23T17:00:00.000Z';
const RESET = Date.parse('2026-12-24T18:00:00.000Z');
const LATER = Date.parse('2026-12-25T18:00:00.000Z');
const WORST_NAME = 'a-ferret-with-a-really-quite-long-callsign-that-goes-on-and-on';

class Members implements MachineMembersStore {
  value: Record<string, readonly string[]> = {};
  async read(): Promise<Readonly<Record<string, readonly string[]>>> {
    return this.value;
  }
  async write(members: Readonly<Record<string, readonly string[]>>): Promise<void> {
    this.value = { ...members };
  }
}

type Ferret = { agent: string; name?: string; midTurn?: boolean };

function list(ferrets: Record<string, Ferret>, candidates: Record<string, string> = {}, store = new Members()) {
  const raised: { request: MachineRaise; members: readonly string[] | undefined }[] = [];
  const resolved: string[] = [];
  const machine: MachineAgendaPort = {
    raiseOrUpdate: async (ref, request, members) => {
      should(ref).equal(AUTO_MOVE_FAILED_REF);
      // Every list the Warden raises is held to the rules of a notice's words (the stub does the same for a real raise).
      checkNoticeWords({ title: request.title ?? '', why: request.why, context: request.context });
      raised.push({ request, members });
    },
    resolve: async ref => void resolved.push(ref),
  };
  const failures = new AutoMoveFailures(
    store,
    machine,
    {
      current: async id => ferrets[id],
      candidate: async id => candidates[id],
    },
    () => NOW,
  );
  return { failures, raised, resolved, store, ferrets };
}

const waiting = (extra: Partial<FailedFacts> = {}): FailedFacts => ({
  kind: 'waiting',
  trigger: 'rate_limited',
  resetAtMs: RESET,
  resumesItself: true,
  ...extra,
});

describe('the one notice of ferrets that wait for a login', () => {
  it('should say one ferret waits, and that nothing is to be done when it goes on by itself', async () => {
    const { failures, raised } = list({ s1: { agent: 'claude-a', name: 'willow' } });

    await failures.note('s1', 'detail', false, waiting({ looked: NO_OTHER_LOGIN }));

    const request = raised.at(-1)!.request;
    should(request.title).equal('Willow is waiting for its login');
    should(request.why).equal('Nothing to do. It goes on Thu, Dec 24, 10:00 AM PST.');
    should(request.context).containEql(
      'Willow on `claude-a`: its login hit its usage limit and the Warden did not move it.',
    );
    should(request.context).containEql('No other login is set up.');
  });

  it('should say when it goes on once, in the first line, and keep only the cause in the points', async () => {
    const { failures, raised } = list({
      s1: { agent: 'claude-a', name: 'a-ferret-with-a-very-long-callsign-of-many-words' },
    });

    await failures.note('s1', 'detail', false, waiting({ looked: NO_OTHER_LOGIN }));

    const request = raised.at(-1)!.request;
    should(request.why).equal('Nothing to do. It goes on Thu, Dec 24, 10:00 AM PST.');
    should(request.context).not.containEql('goes on');
    should(request.context).not.containEql('10:00');
    should(request.context).containEql('its login hit its usage limit and the Warden did not move it.');
    const sentences = `${request.why}\n${request.context}`.split(/(?<=\.)\s+/u).map(each => each.trim());
    should(new Set(sentences).size).equal(sentences.length);
  });

  it('should say to start it again after the time when it does not go on by itself', async () => {
    const { failures, raised } = list({ s1: { agent: 'claude-a', name: 'willow' } });

    await failures.note('s1', 'detail', false, waiting({ resumesItself: false }));

    should(raised.at(-1)!.request.why).equal('Start it again after Thu, Dec 24, 10:00 AM PST.');
  });

  it('should list several: one time when they share it, none when they differ', async () => {
    const { failures, raised } = list({
      a: { agent: 'claude-a', name: 'willow' },
      b: { agent: 'claude-a', name: 'finch' },
    });

    await failures.note('a', 'x', false, waiting());
    await failures.note('b', 'x', false, waiting());
    should(raised.at(-1)!.request.title).equal('2 ferrets are waiting for a login');
    should(raised.at(-1)!.request.why).equal('Nothing to do. They go on Thu, Dec 24, 10:00 AM PST.');

    await failures.note('b', 'x', false, waiting({ resetAtMs: LATER }));
    should(raised.at(-1)!.request.why).equal('Nothing to do. They go on when their login resets.');
  });

  it('should offer the move command only for a ferret another login can take now', async () => {
    const { failures, raised } = list({ a: { agent: 'claude-a', name: 'willow' } }, { a: 'claude-b' });

    await failures.note('a', 'Not moved although x: a job is running.', false, { kind: 'failed' });

    const request = raised.at(-1)!.request;
    should(request.title).equal('Willow could not switch logins');
    should(request.context).containEql('Switch it now: `fy ferret move a -a claude-b`');
    should(request.why).equal('It stays where it is. Switch it with the command below, or wait.');
  });

  it('should say "switch it yourself with the command under it" only when a command is shown', async () => {
    // Arrange: two ferrets wait at a limit and no login is free (no command can stand under them)
    const none = list({ a: { agent: 'claude-a', name: 'willow' }, b: { agent: 'claude-a', name: 'finch' } });
    await none.failures.note('a', 'x', false, waiting());
    await none.failures.note('b', 'x', false, waiting());
    should(none.raised.at(-1)!.request.howToResolve).equal('Nothing to answer.');

    // A ferret another login can take now: the command is shown, and the sentence says so
    const one = list({ a: { agent: 'claude-a', name: 'willow' } }, { a: 'claude-b' });
    await one.failures.note('a', 'Not moved although x: a job is running.', false, { kind: 'failed' });
    should(one.raised.at(-1)!.request.howToResolve).equal(
      'Nothing to answer. You can switch a ferret yourself with the command under it.',
    );

    // One of two can switch: the command stands under it, and the sentence is there
    const two = list(
      { a: { agent: 'claude-a', name: 'willow' }, b: { agent: 'claude-a', name: 'finch' } },
      { a: 'claude-b' },
    );
    await two.failures.note('a', 'Not moved although x: a job is running.', false, { kind: 'failed' });
    await two.failures.note('b', 'Not moved although x: a job is running.', false, { kind: 'failed' });
    should(two.raised.at(-1)!.request.context).containEql('Switch it now:');
    should(two.raised.at(-1)!.request.howToResolve).containEql('switch a ferret yourself');

    // One in the middle of its turn, with a free login: it has a login but no command yet, so the sentence is not there
    const busy = list({ a: { agent: 'claude-a', name: 'willow', midTurn: true } }, { a: 'claude-b' });
    await busy.failures.note('a', 'Not moved although x: a job is running.', false, { kind: 'failed' });
    should(busy.raised.at(-1)!.request.context).not.containEql('Switch it now:');
    should(busy.raised.at(-1)!.request.howToResolve).equal('Nothing to answer.');
  });

  it('should give each ferret a paragraph of its own: a blank line between two', async () => {
    const { failures, raised } = list({
      a: { agent: 'claude-a', name: 'willow' },
      b: { agent: 'claude-a', name: 'finch' },
      c: { agent: 'claude-a', name: 'heron' },
    });
    for (const id of ['a', 'b', 'c'])
      await failures.note(id, 'x', false, waiting({ looked: 'Tried claude-b (over its limit).' }));

    const paragraphs = raised.at(-1)!.request.context!.split('\n\n');
    should(paragraphs).have.length(3);
    should(paragraphs.map(each => each.split('\n')[0]?.split(' ')[0])).eql(['Willow', 'Finch', 'Heron']);
    should(paragraphs.every(each => each.includes('Looked at:'))).equal(true);
  });

  it('should keep the move command for a helper that may still run: it can move when the helper has finished', async () => {
    const { failures, raised } = list({ a: { agent: 'claude-a', name: 'willow' } }, { a: 'claude-b' });
    const sentence =
      'this conversation started 1 helper that may still be running (no finished notice is in it yet), so it was not copied to the other Claude account; it can move when it has finished (or stop it), so move it again then.';

    await failures.note('a', 'Not moved although x: ' + sentence, false, { kind: 'failed' });

    const request = raised.at(-1)!.request;
    should(request.context).containEql('it can move when it has finished');
    should(request.context).containEql('Switch it now: `fy ferret move a -a claude-b`');
    should(request.why).equal('It stays where it is. Switch it with the command below, or wait.');
  });

  it('should say a spend budget is what it waits on, when that is the matter', async () => {
    const { failures, raised } = list({ a: { agent: 'claude-a', name: 'willow' } });
    await failures.note('a', 'x', false, waiting({ trigger: 'budget_exceeded' }));
    should(raised.at(-1)!.request.context).containEql(
      'its login passed its spend budget and the Warden did not move it.',
    );
  });

  it('should say a ferret in a turn stays until the turn ends, and offer the command for several at once', async () => {
    const busy = list({ a: { agent: 'claude-a', name: 'willow', midTurn: true } });
    await busy.failures.note('a', 'Not moved: a turn is running.', false, { kind: 'failed' });
    should(busy.raised.at(-1)!.request.why).equal('It stays where it is until its turn ends.');

    const two = list(
      { a: { agent: 'claude-a', name: 'willow' }, b: { agent: 'claude-a', name: 'finch' } },
      { a: 'claude-b' },
    );
    await two.failures.note('a', 'Not moved: y.', false, { kind: 'failed' });
    await two.failures.note('b', 'Not moved: z.', false, { kind: 'failed' });
    should(two.raised.at(-1)!.request.why).equal(
      'They stay where they are. Switch any of them with the command below, or wait.',
    );
  });

  it('should call a list with one waiting ferret a waiting list, and "could not switch" only when all failed', async () => {
    const { failures, raised } = list({
      a: { agent: 'claude-a', name: 'willow' },
      b: { agent: 'claude-a', name: 'finch' },
    });

    await failures.note('a', 'x', false, waiting());
    await failures.note('b', 'Not moved: y.', false, { kind: 'failed' });
    should(raised.at(-1)!.request.title).equal('2 ferrets are waiting for a login');
    should(raised.at(-1)!.request.why).equal(
      'Some wait for their login and some could not switch. Each is described below.',
    );

    await failures.note('a', 'Not moved: z.', false, { kind: 'failed' });
    should(raised.at(-1)!.request.title).equal('2 ferrets could not switch logins');
  });

  it('should keep a long or missing name inside a title that buzzes the phone', async () => {
    const { failures, raised } = list({ a: { agent: 'claude-a', name: WORST_NAME }, b: { agent: 'claude-a' } });

    await failures.note('a', 'x', false, waiting());
    should(raised.at(-1)!.request.title!.length).belowOrEqual(40);
    await failures.note('a', 'Not moved: y.', false, { kind: 'failed' });
    should(raised.at(-1)!.request.title!.length).belowOrEqual(40);
    await failures.forget('a');
    await failures.note('b', 'x', false, waiting());
    should(raised.at(-1)!.request.title).equal('A ferret is waiting for its login');
    should(raised.at(-1)!.request.context).containEql('A ferret (`b`) on `claude-a`');
  });

  it('should keep every ferret whole up to the cap, then say how many more', async () => {
    const ferrets: Record<string, Ferret> = {};
    for (let index = 0; index < 40; index++)
      ferrets[`f${String(index).padStart(2, '0')}`] = { agent: 'claude-a', name: `ferret${String(index)}` };
    const { failures, raised } = list(ferrets);

    for (const id of Object.keys(ferrets))
      await failures.note(id, 'x', false, waiting({ looked: 'Tried claude-b (over its limit).' }));

    const request = raised.at(-1)!.request;
    const lines = request.context!.split('\n');
    const more = lines.at(-1)!;
    should(more).match(/^…and \d+ more\.$/u);
    should(request.context!.length).belowOrEqual(2_048);
    // Every block is whole: each shown ferret has its "Looked at" line right after it.
    const shown = lines.filter(line => line.includes(' on `claude-a`:'));
    should(lines.filter(line => line.startsWith('Looked at:'))).have.length(shown.length);
    should(shown.length + Number(/\d+/u.exec(more)![0])).equal(40);
  });

  it('should drop a ferret whose limit is over and that runs again, and close when none is left', async () => {
    const { failures, resolved, ferrets, raised } = list({ s1: { agent: 'claude-a', name: 'willow' } });
    await failures.note('s1', 'x', false, waiting({ resetAtMs: Date.parse(NOW) - 60_000 }));
    should(raised.at(-1)!.request.why).equal('Its reset time has passed. Start it again if it has not gone on.');

    ferrets.s1!.midTurn = true;
    await failures.reconcile();

    should(resolved).eql([AUTO_MOVE_FAILED_REF]);
  });

  it('should treat a ferret on a new limit as a new member', async () => {
    const { failures, raised } = list({ s1: { agent: 'claude-a', name: 'willow' } });

    await failures.note('s1', 'x', false, waiting({ episode: 'one' }));
    await failures.note('s1', 'x', false, waiting({ episode: 'two' }));

    should(raised.at(-2)!.members).eql(['s1#one']);
    should(raised.at(-1)!.members).eql(['s1#two']);
  });

  it('should still read an entry an older build wrote, and be read by an older build', async () => {
    const store = new Members();
    // An older build's entry: two elements, a login and a sentence.
    store.value = { s1: ['claude-a', 'Not moved although x: its background jobs are still running.'] };
    const { failures, raised } = list({ s1: { agent: 'claude-a', name: 'willow' } }, {}, store);

    await failures.reconcile();
    should(raised.at(-1)!.request.title).equal('Willow could not switch logins');
    should(raised.at(-1)!.request.context).containEql('Its background jobs are still running.');

    // The new entry, read by the OLD reading rules (the file adapter `StateMachineMembers` has not changed since 0cea98bb65, so only the
    // old refresh's own reading is copied: it used `entry[0]` for the login and `entry[1]` for the sentence): element 0 is the login, element 1 the sentence, anything after is ignored.
    const entry = entryOf('claude-a', 'a sentence', waiting({ looked: 'x', episode: 'e' }));
    const oldRead = (held: readonly string[]) => ({ agent: held[0], detail: held[1] });
    should(oldRead(entry)).eql({ agent: 'claude-a', detail: 'a sentence' });
    should(entry.every(element => typeof element === 'string')).equal(true);
  });
});

describe('a move that failed keeps what the held entry of the same login already knows', () => {
  it('should keep the episode, the reset time and the trigger when the note names none, and take a new login as it comes', async () => {
    // Arrange: Willow waits on an episode
    const { failures, store } = list({ f1: { agent: 'claude-a', name: 'Willow' } });
    await failures.note('f1', 'waits', false, waiting({ episode: 'e1' }));

    // Act: a move then fails, naming no episode
    await failures.note('f1', 'Not moved: a job is in the way', false, { kind: 'failed' });

    // Assert
    const held = store.value.f1!;
    should(held[2]).equal('failed');
    should(held[3]).equal(String(RESET));
    should(held[5]).equal('e1');
    should(held[6]).equal('rate_limited');
  });

  it('should keep nothing of an entry that is on another login', async () => {
    const { failures, store, ferrets } = list({ f1: { agent: 'claude-a' } });
    await failures.note('f1', 'waits', false, waiting({ episode: 'e1' }));
    ferrets.f1 = { agent: 'claude-b' };
    await failures.note('f1', 'Not moved', false, { kind: 'failed' });
    should(store.value.f1![5]).equal('');
  });
});

describe('a ferret that cannot be read stays on the list, and the answer says whether it is listed', () => {
  it('should answer true when the ferret is on the list, false when it is stopped or gone', async () => {
    const { failures } = list({ f1: { agent: 'claude-a', name: 'Willow' } });
    should(await failures.note('f1', 'waits', false, waiting())).equal(true);
    should(await failures.note('f2', 'waits', false, waiting())).equal(false);
  });

  it('should answer undefined, and write nothing, when the ferret cannot be read', async () => {
    const { failures, store, ferrets, raised } = list({});
    Object.defineProperty(ferrets, 'f1', {
      get: () => {
        throw new Error('the roster could not be read');
      },
    });
    should(await failures.note('f1', 'waits', false, waiting())).equal(undefined);
    should(store.value).eql({});
    should(raised).have.length(0);
  });

  it('should keep an unread member and not rewrite the stored list without it', async () => {
    // Arrange: two listed ferrets; the second one cannot be read this time
    const { failures, store, ferrets, raised } = list({ f1: { agent: 'claude-a' }, f2: { agent: 'claude-a' } });
    await failures.note('f1', 'waits', false, waiting());
    await failures.note('f2', 'waits', false, waiting());
    const before = { ...store.value };
    Object.defineProperty(ferrets, 'f2', {
      get: () => {
        throw new Error('the roster could not be read');
      },
    });

    // Act
    await failures.reconcile();

    // Assert
    should(store.value).eql(before);
    should(raised.at(-1)!.members).eql(['f1', 'f2']);
  });

  it('should say the login is the matter, not that none is free, when one can take the ferret now', async () => {
    const { failures, raised } = list({ f1: { agent: 'claude-a', name: 'Willow' } }, { f1: 'claude-b' });
    await failures.note('f1', 'waits', false, waiting());
    const context = raised.at(-1)!.request.context!;
    should(context).containEql('its login hit its usage limit.');
    should(context).not.containEql('no other login is free');
    should(context).containEql('fy ferret move f1 -a claude-b');
  });
});

describe('a command in the details stays exact', () => {
  it('should put the name for an id in the words, never inside a code span', async () => {
    const id = 'mxko2u9z-c3d4b16d';
    const { failures, raised } = list({ [id]: { agent: 'claude-a', name: 'Willow' } });
    await failures.note(id, `Not moved: ${id} has a job running; resume it with \`fy resume ${id}\` first.`, false, {
      kind: 'failed',
    });
    const context = raised.at(-1)!.request.context!;
    should(context).containEql(`\`fy resume ${id}\``);
    should(context).containEql('Willow has a job running');
  });

  it('should keep a command whole when the name for the id makes the reason longer, and leave it out whole when it cannot fit', async () => {
    const id = 'mxko2u9z-c3d4b16d';
    const { failures, raised } = list({ [id]: { agent: 'claude-a' } });
    const tail = ` Resume it: \`fy resume ${id}\`.`;
    const lead = `${id} has a job running. `;
    const words = 'word '.repeat(60).slice(0, 239 - lead.length - tail.length - 1);
    await failures.note(id, `${lead}${words}.${tail}`, false, { kind: 'failed' });
    should(raised.at(-1)!.request.context).containEql(`\`fy resume ${id}\``);

    await failures.note(id, `${lead}${'word '.repeat(38)}${tail}`, false, { kind: 'failed' });
    const context = raised.at(-1)!.request.context!;
    should(context.split('`').length % 2).equal(1);
    should(context).not.containEql('fy resume');
  });
});

describe('the words promise only what is true when they are written', () => {
  const build = (resumes: (id: string) => Promise<boolean | undefined>, candidate?: string) => {
    const raised: { request: MachineRaise }[] = [];
    const machine: MachineAgendaPort = {
      raiseOrUpdate: async (_ref, request) => void raised.push({ request }),
      resolve: async () => undefined,
    };
    const failures = new AutoMoveFailures(
      new Members(),
      machine,
      {
        current: async () => ({ agent: 'claude-a', name: 'Willow' }),
        candidate: async () => candidate,
        resumes,
      },
      () => NOW,
    );
    return { failures, raised };
  };

  it('should stop saying "nothing to do" when a hold appears between two looks', async () => {
    // Arrange: the ferret is resumed by itself at first
    let resumed: boolean | undefined = true;
    const { failures, raised } = build(async () => resumed);
    await failures.note('f1', 'waits', false, waiting());
    should(raised.at(-1)!.request.why).startWith('Nothing to do. It goes on ');

    // Act: a hold appears; then the fact cannot be read
    resumed = false;
    await failures.reconcile();
    should(raised.at(-1)!.request.why).startWith('Start it again after ');
    resumed = undefined;
    await failures.reconcile();
    should(raised.at(-1)!.request.why).startWith('Its login resets ');
    should(raised.at(-1)!.request.why).not.containEql('Nothing to do');
  });

  it('should promise nothing when no reset time is known, although its settings allow a restart', async () => {
    const one = build(async () => true);
    const { resetAtMs: _none, ...unknownReset } = waiting();
    await one.failures.note('f1', 'waits', false, unknownReset);
    should(one.raised.at(-1)!.request.why).equal('Its reset time is not known. Start it again if it does not go on.');
    should(one.raised.at(-1)!.request.context).not.containEql('It goes on');
    await one.failures.note('f2', 'waits', false, unknownReset);
    should(one.raised.at(-1)!.request.why).equal(
      'Their reset times are not known. Start them again if they do not go on.',
    );
  });

  it('should say that several reset times have passed, all of them or some, and promise nothing', async () => {
    const past = Date.parse(NOW) - 60_000;
    const { failures, raised } = build(async () => true);
    await failures.note('f1', 'waits', false, waiting({ resetAtMs: past }));
    await failures.note('f2', 'waits', false, waiting({ resetAtMs: past }));
    should(raised.at(-1)!.request.why).equal(
      'Their reset times have passed. Start them again if they have not gone on.',
    );
    await failures.note('f2', 'waits', false, waiting());
    should(raised.at(-1)!.request.why).equal('Some reset times have passed. Each ferret is described below.');
  });

  it('should tell several to be started again when none is resumed by itself, and only describe them when that is mixed', async () => {
    const { failures, raised } = build(async () => false);
    await failures.note('f1', 'waits', false, waiting());
    await failures.note('f2', 'waits', false, waiting());
    should(raised.at(-1)!.request.why).equal('Start them again when their login resets.');
    const mixed = build(async id => id === 'f1');
    await mixed.failures.note('f1', 'waits', false, waiting());
    await mixed.failures.note('f2', 'waits', false, waiting());
    should(mixed.raised.at(-1)!.request.why).equal('Each ferret is described below.');
  });

  it('should say each ferret its own reset time when it is not known whether they go on, and not say it twice', async () => {
    const { failures, raised } = build(async () => undefined);
    await failures.note('f1', 'waits', false, waiting());
    await failures.note('f2', 'waits', false, waiting());
    const request = raised.at(-1)!.request;
    should(request.why).equal('Each ferret is described below.');
    should(request.context!.split('\n').filter(line => line.includes('Its login resets '))).have.length(2);
  });

  it('should say a ferret with no known reset time its own point when another one has a time', async () => {
    const { failures, raised } = build(async () => true);
    const { resetAtMs: _none, ...unknownReset } = waiting();
    await failures.note('f1', 'waits', false, waiting());
    await failures.note('f2', 'waits', false, unknownReset);
    const request = raised.at(-1)!.request;
    should(request.context!.split('\n').filter(line => line.includes('Its reset time is not known.'))).have.length(1);
  });

  it('should leave "Then it can switch" and "No other login is set up" out when they are not true', async () => {
    const turn = build(async () => false);
    await turn.failures.note('f1', 'Not moved: a job is in the way', false, { kind: 'failed' });
    should(turn.raised.at(-1)!.request.why).not.containEql('Then it can switch');
    const known = build(async () => false, 'claude-b');
    await known.failures.note('f1', 'waits', false, waiting({ looked: NO_OTHER_LOGIN }));
    should(known.raised.at(-1)!.request.context).not.containEql('No other login is set up');
  });
});

describe('a move refused for good (the conversation cannot be resumed on another login)', () => {
  const SENTENCE =
    "this conversation ran a subagent whose separate transcript cannot be copied to the other Claude account, so Claude Code would stop at its 'belongs to another account' screen; start a new conversation on this login instead. Nothing was changed.";
  const never = (extra: Partial<FailedFacts> = {}): FailedFacts => ({ kind: 'failed', never: true, ...extra });

  it('should say it stays until the limit resets and cannot move, with the time, the whole reason and no switch command', async () => {
    const { failures, raised } = list({ a: { agent: 'claude-a', name: 'willow' } }, { a: 'claude-b' });

    await failures.note('a', SENTENCE, false, never({ resetAtMs: RESET }));

    const request = raised.at(-1)!.request;
    should(request.title).equal('Willow could not switch logins');
    should(request.why).equal(
      'It stays where it is until its limit resets (Thu, Dec 24, 10:00 AM PST). This chat cannot move to another login. The reason is below.',
    );
    should(request.context).containEql('start a new conversation on this login instead. Nothing was changed.');
    should(request.context).containEql('To go on now, start a new conversation on another login.');
    should(request.context).not.containEql('Switch it');
    should(request.context).not.containEql('fy ferret move');
  });

  it('should leave the time out when it is not known', async () => {
    const { failures, raised } = list({ a: { agent: 'claude-a', name: 'willow' } }, { a: 'claude-b' });

    await failures.note('a', SENTENCE, false, never());

    should(raised.at(-1)!.request.why).equal(
      'It stays where it is until its limit resets. This chat cannot move to another login. The reason is below.',
    );
  });

  it('should show the command only at the ferret that can still be switched, when two are in one item', async () => {
    const { failures, raised } = list(
      { a: { agent: 'claude-a', name: 'willow' }, b: { agent: 'claude-a', name: 'finch' } },
      { a: 'claude-b', b: 'claude-b' },
    );

    await failures.note('a', SENTENCE, false, never());
    await failures.note('b', 'Not moved although x: a job is running.', false, { kind: 'failed' });

    const { context, why } = raised.at(-1)!.request;
    should(context).containEql('fy ferret move b -a claude-b');
    should(context).not.containEql('fy ferret move a ');
    should(context).containEql('start a new conversation on this login instead');
    should(why).containEql('Switch any of them with the command below');
  });

  it('should say so for several that all stay for good', async () => {
    const { failures, raised } = list(
      { a: { agent: 'claude-a', name: 'willow' }, b: { agent: 'claude-a', name: 'finch' } },
      { a: 'claude-b', b: 'claude-b' },
    );

    await failures.note('a', SENTENCE, false, never());
    await failures.note('b', SENTENCE, false, never());

    should(raised.at(-1)!.request.why).equal(
      'They stay where they are until their limits reset. These chats cannot move to another login. The reasons are below.',
    );
    should(raised.at(-1)!.request.context).not.containEql('fy ferret move');
  });

  it('should not say a limit resets for a ferret on an ended login: it waits to be signed in again', async () => {
    const { failures, raised } = list({ a: { agent: 'claude-a', name: 'willow' } });

    await failures.note('a', SENTENCE, false, never({ trigger: 'login_ended' }));

    should(raised.at(-1)!.request.why).equal(
      'It stays where it is until its login is signed in again. This chat cannot move to another login. The reason is below.',
    );
  });

  it('should say so for several on ended logins, and say neither for a mix of an ended login and a limit', async () => {
    const { failures, raised } = list({
      a: { agent: 'claude-a', name: 'willow' },
      b: { agent: 'claude-a', name: 'finch' },
    });

    await failures.note('a', SENTENCE, false, never({ trigger: 'login_ended' }));
    await failures.note('b', SENTENCE, false, never({ trigger: 'login_ended' }));
    should(raised.at(-1)!.request.why).equal(
      'They stay where they are until their login is signed in again. These chats cannot move to another login. The reasons are below.',
    );

    await failures.note('b', SENTENCE, false, never({ trigger: 'rate_limited' }));
    should(raised.at(-1)!.request.why).equal(
      'They stay where they are. These chats cannot move to another login. The reasons are below.',
    );
  });

  it('should keep the fact in the stored entry and read it back, and an older entry without it reads as before', () => {
    should(entryOf('claude-a', 'x', never())[8]).equal('never');
    should(entryOf('claude-a', 'x', { kind: 'failed' })[8]).equal('');
  });
});
