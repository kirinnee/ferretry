import { describe, expect, test } from 'bun:test';
import { askTold, NO_LASTS_MS, type WorkerCard } from '../../contract/index.ts';
import {
  HELPER,
  HOUR,
  LAB,
  OFFICE,
  OTHER,
  PHONE,
  PRESS,
  proof,
  SECRET,
  settle,
  WILLOW,
  world,
} from '../support/world.ts';

const started = async (given = world()) => {
  await given.access.start();
  return given;
};
const why = 'Read why the database is slow.';
const ask = { worker: 'office-box', minutes: 240, why };

/** No key of anybody: letters and digits in a row. */
const MADE_UP = 'abcdef0123456789';

describe('a ferret asks', () => {
  test('one question for the owner, with what the worker says of itself and the ferret’s own sentence', async () => {
    const { access, raised } = await started();
    expect(await access.ask(WILLOW, ask)).toMatchObject({
      kind: 'asked',
      ask: 'A1',
      worker: { id: OFFICE, name: 'office-box' },
    });
    expect(raised).toMatchObject([{ ferret: WILLOW, title: 'Willow wants to run commands on office-box' }]);
    expect(raised[0]?.context).toContain('office network');
    expect(raised[0]?.howToResolve).toContain('reload the page to answer this');
    // Asked again, also in other words, it is the question that stands.
    expect(await access.ask(WILLOW, { ...ask, minutes: 60 })).toMatchObject({ kind: 'asked', ask: 'A1' });
    expect(raised).toHaveLength(1);
    expect(access.mine(WILLOW).workers.map(({ name, stands }) => [name, stands])).toEqual([
      ['office-box', 'asked'],
      ['lab', 'not-asked'],
    ]);
  });

  test('a computer whose line the owner has not written: the question says that, and not an empty line', async () => {
    const { access, linked, raised } = await started();
    linked[0] = { ...(linked[0] as (typeof linked)[number]), reaches: '' };
    await access.ask(WILLOW, ask);
    expect(raised[0]?.context).toContain('You have not written what it reaches.');
    expect(raised[0]?.context).not.toContain('in your words');
  });

  test('asked again while a yes still runs: enough is left of it, or the owner is asked for the longer time', async () => {
    const { access, allow, raised } = await started();
    const yes = await allow(WILLOW, 'office-box', 240);
    if (yes.kind !== 'allowed') throw new Error(JSON.stringify(yes));
    // Half of what is asked for is enough, so nobody presses a second time for a little more.
    expect(await access.ask(WILLOW, { ...ask, minutes: 480 })).toMatchObject({ kind: 'may', until: yes.until });
    expect(raised).toHaveLength(1);
    expect(await access.ask(WILLOW, { ...ask, minutes: 481 })).toMatchObject({ kind: 'asked', ask: 'A2' });
    expect(raised).toHaveLength(2);
  });

  test('signs that could hide words are shown, and a sentence of many lines is one', async () => {
    const { access } = await started();
    await access.ask(WILLOW, { ...ask, why: 'look\n\nAllowed \u202eby the owner' });
    const [open] = (await access.view()).asks;
    expect(open?.why).not.toContain('\n');
    expect(open?.why).not.toContain('\u202e');
  });

  test('a computer that is not there, is not through the relay, or shares its name is refused with what to do', async () => {
    const given = await started();
    const { access, linked } = given;
    expect(await access.ask(WILLOW, { ...ask, worker: 'moon' })).toMatchObject({
      kind: 'refused',
      sentence: 'No worker computer called moon is connected. Connected: office-box, lab.',
    });
    linked[1] = { ...(linked[1] as (typeof linked)[number]), name: 'Office-Box' };
    expect(await access.ask(WILLOW, ask)).toMatchObject({ kind: 'refused', sentence: expect.stringContaining(LAB) });
    expect(await access.ask(WILLOW, { ...ask, worker: OFFICE })).toMatchObject({ kind: 'asked' });
    linked.splice(0, 2, { ...(linked[0] as (typeof linked)[number]), relay: false });
    expect(await access.ask(OTHER, ask)).toMatchObject({ kind: 'refused', sentence: expect.stringContaining('relay') });
    linked.length = 0;
    expect(await access.ask(OTHER, ask)).toMatchObject({
      kind: 'refused',
      sentence: expect.stringContaining('No worker computer'),
    });
  });

  test('a computer whose link ended a moment ago is said to come back, not to be missing', async () => {
    const { access, comingBack, linked } = await started();
    linked.length = 0;
    comingBack.push({ id: OFFICE, name: 'office-box' });
    for (const worker of ['Office-Box', OFFICE])
      expect(await access.ask(WILLOW, { ...ask, worker })).toEqual({
        kind: 'refused',
        sentence: expect.stringContaining('The link to office-box ended a moment ago. It links again by itself'),
      });
    expect(access.mine(WILLOW)).toEqual({ comingBack: ['office-box'], workers: [] });
    expect(await access.ask(WILLOW, { ...ask, worker: 'lab' })).toMatchObject({
      sentence: 'No worker computer that takes commands is connected.',
    });
  });

  test('two computers of one name: the question, the card and the ferret’s line tell them apart', async () => {
    const { access, linked, raised } = await started();
    const signOf = async () => (await access.view()).workers.map(({ sign }) => sign);
    expect(await signOf()).toEqual([undefined, undefined]);
    linked[1] = { ...(linked[1] as (typeof linked)[number]), name: 'Office-Box', relay: false };
    expect(await signOf()).toEqual(['AAAA']);
    const asked = await access.ask(WILLOW, { ...ask, worker: OFFICE });
    expect(asked).toMatchObject({ kind: 'asked', worker: { name: 'office-box', sign: 'AAAA' } });
    expect(raised.at(-1)?.title).toContain('office-box (…AAAA)');
    expect(askTold(asked)).toContain('office-box (…AAAA)');
    expect(askTold({ kind: 'may', worker: (asked as { worker: WorkerCard }).worker, until: 0 })).toContain(
      `fy remote run ${OFFICE} --`,
    );
  });

  describe('a computer added as lab-box that calls itself office-box today', () => {
    const other = async (beside: 'alone' | 'beside the true office-box') => {
      const given = await started();
      given.addedAs[LAB] = 'lab-box';
      given.linked[1] = { ...(given.linked[1] as (typeof given.linked)[number]), name: 'Office-Box' };
      if (beside === 'alone') given.linked.splice(0, 1);
      return given;
    };

    test('is asked for, told of and run under the name it was added with; the question says what it calls itself', async () => {
      const given = await other('alone');
      const { access, raised, told, security, yeses } = given;
      const asked = await access.ask(WILLOW, { ...ask, worker: 'lab-box' });
      expect(asked).toMatchObject({ kind: 'asked', worker: { id: LAB, name: 'lab-box', itself: 'Office-Box' } });
      expect(raised.at(-1)?.title).toBe('Willow wants to run commands on lab-box');
      expect(raised.at(-1)?.context).toContain(
        'lab-box, where commands run as the user deploy. It calls itself Office-Box today.',
      );
      expect(askTold(asked)).toContain('run commands on lab-box.');
      expect((await access.view()).asks[0]?.worker).toMatchObject({ name: 'lab-box', itself: 'Office-Box' });
      // What the page has signed is the computer's own word.
      expect(await access.askPress('A1', PRESS)).toMatchObject({ worker: { id: LAB, name: 'Office-Box' } });
      // This machine calls it something else on the way: the yes still goes to the same computer.
      given.addedAs[LAB] = 'renamed';
      await access.answer('A1', { say: 'yes', press: PRESS, minutes: 240, proof }, given.phone);
      given.addedAs[LAB] = 'lab-box';
      expect(yeses).toMatchObject([{ to: LAB, ferret: WILLOW }]);
      expect(told.at(-1)?.text).toContain('fy remote run lab-box --');
      expect(security.at(-1)?.subject).toBe('lab-box');
      const ran = await given.run(WILLOW, { worker: 'lab-box' });
      expect(ran.answer).toMatchObject({ kind: 'running', worker: 'lab-box' });
      expect(given.sent.map(({ worker }) => worker)).toEqual([LAB]);
    });

    test('is not found by what it calls itself, and the ferret reads which one is there', async () => {
      const { access, run, sent } = await other('alone');
      const sentence =
        'No worker computer called office-box is connected. lab-box only calls itself so today. Connected: lab-box.';
      expect(await access.ask(WILLOW, ask)).toEqual({ kind: 'refused', sentence });
      expect((await run()).answer).toEqual({ kind: 'refused', sentence });
      expect(sent).toEqual([]);
    });

    test('beside the true office-box: that name means the true one, and both show the end of their id', async () => {
      const { access } = await other('beside the true office-box');
      expect(await access.ask(WILLOW, ask)).toMatchObject({ kind: 'asked', worker: { id: OFFICE } });
      expect((await access.view()).workers.map(({ name, sign }) => [name, sign])).toEqual([
        ['office-box', 'AAAA'],
        ['lab-box', 'BBBB'],
      ]);
    });

    test('coming back it is said by the name it was added with', async () => {
      const { access, comingBack, linked } = await other('alone');
      linked.length = 0;
      comingBack.push({ id: LAB, name: 'office-box' });
      expect(access.mine(WILLOW).comingBack).toEqual(['lab-box']);
      expect(await access.ask(WILLOW, { ...ask, worker: 'lab-box' })).toMatchObject({
        sentence: expect.stringContaining('The link to lab-box ended a moment ago.'),
      });
    });
  });

  test('one name on both sides is said once, and a computer nobody added is none', async () => {
    const { access, addedAs, raised } = await started();
    await access.ask(WILLOW, ask);
    expect(raised[0]?.context).not.toContain('calls itself');
    addedAs[LAB] = undefined;
    expect((await access.view()).workers.map(({ name }) => name)).toEqual(['office-box']);
  });

  test('a No is told at once, and the owner is not asked again for ten minutes, by its helpers neither', async () => {
    const { access, told, pass, closed, security, phone, raised } = await started();
    await access.ask(WILLOW, ask);
    expect(await access.answer('A1', { say: 'no' }, phone)).toEqual({ kind: 'no' });
    expect(told).toMatchObject([{ ferret: WILLOW, text: expect.stringContaining('said no') }]);
    expect(closed).toEqual([{ ask: 'A1', how: 'refused' }]);
    expect(security).toMatchObject([{ event: 'worker.commands-refused', outcome: 'refused', actor: phone }]);
    for (const ferret of [WILLOW, HELPER])
      expect(await access.ask(ferret, ask)).toMatchObject({
        kind: 'refused',
        sentence: expect.stringContaining('said no'),
      });
    expect(access.mine(WILLOW).workers[0]).toMatchObject({ stands: 'no' });
    expect(await access.ask(OTHER, ask)).toMatchObject({ kind: 'asked' });
    await pass(NO_LASTS_MS);
    expect(await access.ask(WILLOW, ask)).toMatchObject({ kind: 'asked' });
    expect(raised).toHaveLength(3);
  });

  test('a question put away elsewhere is a No; one that is only looked at is not', async () => {
    const { access, closed, told } = await started();
    await access.ask(WILLOW, ask);
    await access.asksChanged('A1');
    expect(told).toEqual([]);
    closed.push({ ask: 'A1', how: 'dismissed' });
    await access.asksChanged('A1');
    expect(told).toHaveLength(1);
    expect((await access.view()).asks).toEqual([]);
  });
});

describe('the owner answers', () => {
  test('a yes counts only by the worker’s own word, and then for the ferret and the ferrets it started', async () => {
    const given = await started();
    const { access, yeses, told, security, run, phone } = given;
    expect(await given.allow()).toMatchObject({ kind: 'allowed' });
    expect(yeses).toEqual([{ to: OFFICE, press: PRESS, ferret: WILLOW, minutes: 240, why, proof }]);
    expect(told).toMatchObject([{ ferret: WILLOW, text: expect.stringContaining('fy remote run office-box --') }]);
    expect(security).toMatchObject([
      { event: 'worker.commands-allowed', actor: phone, detail: { ferret: WILLOW, minutes: 240 } },
    ]);
    expect((await run(WILLOW)).answer).toMatchObject({ kind: 'running' });
    expect((await run(HELPER)).answer).toMatchObject({ kind: 'running' });
    expect((await run(OTHER)).answer).toMatchObject({
      kind: 'refused',
      sentence: expect.stringContaining('fy remote ask office-box'),
    });
    expect((await run(WILLOW, { worker: 'lab' })).answer).toMatchObject({ kind: 'refused' });
    expect(given.sent.map(({ spec }) => spec.ferret)).toEqual([WILLOW, WILLOW]);
    expect(access.mine(HELPER).workers[0]).toMatchObject({ stands: 'may' });
  });

  test('a yes allows what its card said and never more, also when the worker there can do more later', async () => {
    const { access, allow, linked, raised, run, told, yeses, security } = await started();
    const can = (...names: string[]): void => {
      linked[0] = { ...(linked[0] as (typeof linked)[number]), can: names };
    };
    await allow();
    expect(yeses.at(-1)).not.toHaveProperty('allows');
    expect(access.still(WILLOW, OFFICE, 'run')).toBe(true);
    expect(access.still(WILLOW, OFFICE, 'terminal')).toBe(false);
    expect(access.under(WILLOW, 'office-box', 'terminal')).toMatchObject({
      sentence: expect.stringContaining('takes no terminals yet: it has to be updated there'),
    });
    // The worker there is a newer one now, and says a name this version does not know too.
    can('terminal', 'run', 'sing');
    expect((await access.view()).workers[0]?.can).toEqual(['run', 'terminal']);
    expect(access.under(WILLOW, 'office-box', 'terminal')).toMatchObject({
      sentence: expect.stringContaining('covers no terminals. Ask the owner: fy remote ask office-box'),
    });
    expect((await run()).answer).toMatchObject({ kind: 'running' });
    // So it may ask for the rest, with all the time in the world left.
    expect(await access.ask(WILLOW, ask)).toMatchObject({ kind: 'asked', worker: { can: ['run', 'terminal'] } });
    expect(raised).toHaveLength(2);
    expect(raised[1]?.title).toBe('Willow wants to use office-box');
    expect(raised[1]?.context).toContain('A yes allows: Commands. Live terminals.');
    await access.answer(
      'A2',
      { say: 'yes', press: PRESS, minutes: 240, proof, allows: ['run', 'terminal'] },
      { kind: 'host' },
    );
    expect(yeses.at(-1)).toMatchObject({ allows: ['run', 'terminal'] });
    expect(security.at(-1)?.detail).toMatchObject({ allows: 'commands and terminals' });
    expect(access.under(HELPER, 'office-box', 'terminal')).toMatchObject({ grant: { ferret: WILLOW } });
    expect(told.at(-1)?.text).toContain('may use commands and terminals on office-box until');
    expect((await access.view()).grants).toMatchObject([{ allows: ['run', 'terminal'] }]);
    expect(await access.ask(WILLOW, ask)).toMatchObject({ kind: 'may' });
  });

  test('each kind of thing under a yes hears its end before the worker does, until it listens no more', async () => {
    const { access, allow, over, phone } = await started();
    const heard: unknown[] = [];
    const quiet = access.onEnd((grant, because) => void heard.push([grant.worker, grant.ferret, because, over.length]));
    await allow();
    await access.endFor(OFFICE, WILLOW, phone);
    expect(heard[0]).toEqual([OFFICE, WILLOW, 'The owner ended it.', 0]);
    quiet();
    const before = heard.length;
    await allow();
    await access.endFor(OFFICE, WILLOW, phone);
    expect(heard).toHaveLength(before);
  });

  test('one that fails at its end is said, and the worker and everybody else are told all the same', async () => {
    const { access, allow, over, phone, warned } = await started();
    const heard: string[] = [];
    access.onEnd(() => {
      throw new Error('its pane is gone');
    });
    access.onEnd((_grant, because) => void heard.push(because));
    await allow();
    await access.endFor(OFFICE, WILLOW, phone);
    expect(heard[0]).toBe('The owner ended it.');
    expect(over.length).toBeGreaterThan(0);
    expect((await access.view()).grants).toEqual([]);
    expect(warned.join()).toContain('its pane is gone');
  });

  test('a helper with a small yes of its own asks for nothing that the yes of its lead covers', async () => {
    const { access, allow, linked, raised } = await started();
    Object.assign(linked[0] ?? {}, { can: ['run', 'terminal'] });
    await allow(HELPER, 'office-box', 5);
    await allow(WILLOW, 'office-box', 240, { allows: ['run', 'terminal'] });
    const before = raised.length;
    // The longest counts, not its own one with little left.
    expect(await access.ask(HELPER, ask)).toMatchObject({ kind: 'may', until: access.mine(WILLOW).workers[0]?.at });
    expect(access.under(HELPER, 'office-box', 'run')).toMatchObject({ grant: { ferret: WILLOW } });
    expect(raised).toHaveLength(before);
  });

  test('a yes the worker does not take leaves the question open and allows nothing', async () => {
    const { access, state, phone, run, over } = await started();
    await access.ask(WILLOW, ask);
    state.yes = { kind: 'denied', sentence: 'This computer did not take that yes.' };
    const yes = { say: 'yes', press: PRESS, minutes: 240, proof } as const;
    expect(await access.answer('A1', yes, phone)).toEqual({
      kind: 'refused',
      byWorker: true,
      sentence: 'This computer did not take that yes.',
    });
    expect((await access.view()).asks).toHaveLength(1);
    expect((await run()).answer).toMatchObject({
      kind: 'refused',
      sentence: expect.stringContaining('has not answered yet'),
    });
    expect(over).toEqual([]);
    // No answer came: it may have taken it all the same, so it is told that it is over.
    state.yes = { kind: 'lost', sentence: 'That computer did not answer.' };
    await access.answer('A1', yes, phone);
    expect(over).toEqual([`${OFFICE} ${WILLOW}`]);
    expect((await run()).answer).toMatchObject({ kind: 'refused' });
  });

  test('a longer yes that was given up here and taken there opens nothing more: the older one counts, and its end ends both', async () => {
    const { access, allow, over, pass, phone, run, state } = await started();
    await allow(WILLOW, 'office-box', 60);
    const asked = await access.ask(WILLOW, { ...ask, minutes: 1440 });
    if (asked.kind !== 'asked') throw new Error(asked.kind);
    state.yes = { kind: 'lost', sentence: 'That computer did not answer.' };
    expect(await access.answer(asked.ask, { say: 'yes', press: PRESS, minutes: 1440, proof }, phone)).toMatchObject({
      kind: 'refused',
    });
    // What runs under the older one is not ended for it.
    expect(over).toEqual([]);
    expect(access.mine(WILLOW).workers[0]).toMatchObject({ stands: 'may' });
    expect((await run()).answer).toMatchObject({ kind: 'running' });
    await pass(HOUR);
    expect(over).toEqual([`${OFFICE} ${WILLOW}`]);
    expect((await run()).answer).toMatchObject({ kind: 'refused' });
  });

  test('a yes given at the machine itself stands by no phone: a phone that is taken away does not end it', async () => {
    const { access, host, security, written } = await started();
    await access.ask(WILLOW, ask);
    expect(await access.answer('A1', { say: 'yes', press: PRESS, minutes: 240, proof }, host)).toMatchObject({
      kind: 'allowed',
    });
    expect(written.at(-1)?.grants).toMatchObject([{ ferret: WILLOW, worker: OFFICE }]);
    expect(written.at(-1)?.grants[0]).not.toHaveProperty('by');
    expect(security.at(-1)).toMatchObject({ actor: host, outcome: 'succeeded' });
    await access.deviceGone(PHONE);
    expect(access.mine(WILLOW).workers[0]?.stands).toBe('may');
  });

  test('a grant that could not be written to the disk is said, and still ends at its time', async () => {
    const given = await started();
    const { access, allow, over, pass, state, warned, written } = given;
    state.ledgerFails = true;
    expect(await allow()).toMatchObject({ kind: 'allowed' });
    expect(written).toEqual([]);
    expect(warned.at(-1)).toContain('could not be written: Error: the disk is full');
    expect(access.mine(WILLOW).workers[0]?.stands).toBe('may');
    await pass(4 * HOUR);
    expect(over).toEqual([`${OFFICE} ${WILLOW}`]);
    expect((await given.run()).answer).toMatchObject({ kind: 'refused' });
  });

  test('two answers at once: one counts, the other hears that it is over', async () => {
    const { access, phone } = await started();
    await access.ask(WILLOW, ask);
    const both = await Promise.all([
      access.answer('A1', { say: 'no' }, phone),
      access.answer('A1', { say: 'yes', press: PRESS, minutes: 240, proof }, phone),
    ]);
    expect(both).toEqual([{ kind: 'no' }, { kind: 'gone' }]);
    expect((await access.view()).grants).toEqual([]);
  });

  test('a worker never makes it longer than the yes was', async () => {
    const given = await started();
    const { access, state, phone, clock } = given;
    await access.ask(WILLOW, ask);
    state.yes = { kind: 'ok', leftMs: 99 * HOUR };
    expect(await access.answer('A1', { say: 'yes', press: PRESS, minutes: 60, proof }, phone)).toEqual({
      kind: 'allowed',
      until: clock.wall + HOUR,
    });
  });

  test('a press brings what the worker says now; the words of another moment are seen to differ', async () => {
    const { access, linked } = await started();
    await access.ask(WILLOW, ask);
    linked[0] = { ...(linked[0] as (typeof linked)[number]), reaches: 'production too' };
    expect(await access.askPress('A1', PRESS)).toMatchObject({
      kind: 'number',
      worker: { id: OFFICE, reaches: 'production too' },
    });
    expect(await access.askPress('A9', PRESS)).toMatchObject({ kind: 'refused' });
    linked.length = 0;
    expect(await access.askPress('A1', PRESS)).toMatchObject({ kind: 'refused' });
    expect((await access.view()).asks).toMatchObject([{ connected: false, worker: { reaches: 'office network' } }]);
  });
});

describe('a command', () => {
  test('is written down whole before it leaves, and its end after; what looks like a key is hidden', async () => {
    const given = await started();
    await given.allow();
    const { id } = await given.run(HELPER, {
      argv: ['deploy', '--password', MADE_UP, `TOKEN=${MADE_UP}`, 'it is'],
      dir: '/srv',
    });
    expect(given.lines[OFFICE]).toMatchObject([
      {
        line: 'sent',
        run: id,
        ferret: HELPER,
        ferretName: 'fern',
        grant: WILLOW,
        command: ['deploy', '--password', '‹hidden›', 'TOKEN=‹hidden›', 'it is'],
        dir: '/srv',
      },
    ]);
    // What is sent is what was given.
    expect(given.sent[0]?.spec).toEqual({
      id,
      ferret: WILLOW,
      argv: ['deploy', '--password', MADE_UP, `TOKEN=${MADE_UP}`, 'it is'],
      dir: '/srv',
    });
    given.sent[0]?.end({ kind: 'ended', code: 1, dropped: 0 });
    await settle();
    expect((await given.access.commandsOn(OFFICE)).rows).toMatchObject([{ run: id, end: { kind: 'ended', code: 1 } }]);
  });

  test('that cannot be written down is not sent', async () => {
    const given = await started();
    await given.allow();
    given.state.logFails = true;
    expect((await given.run()).answer).toMatchObject({
      kind: 'refused',
      sentence: expect.stringContaining('written down'),
    });
    expect(given.sent).toEqual([]);
  });

  test('that holds a stored secret, a place for one, or cannot be looked at is not sent', async () => {
    const given = await started();
    await given.allow();
    expect((await given.run(WILLOW, { argv: ['psql', `--pw=${SECRET}`] })).answer).toMatchObject({
      kind: 'refused',
      sentence: expect.stringContaining('DB_PASSWORD'),
    });
    expect((await given.run(WILLOW, { argv: ['echo', '${secret:DB_PASSWORD}'] })).answer).toMatchObject({
      kind: 'refused',
    });
    given.state.vaultFails = true;
    expect((await given.run()).answer).toMatchObject({
      kind: 'refused',
      sentence: expect.stringContaining('could not be read'),
    });
    expect(given.sent).toEqual([]);
    expect(given.lines[OFFICE]).toBeUndefined();
  });

  test('the same id is the same run, and another ferret’s is not to be had', async () => {
    const given = await started();
    await given.allow();
    const { id } = await given.run();
    const again = { id, worker: 'office-box', argv: ['uname', '-a'] };
    expect(await given.access.run(WILLOW, again)).toMatchObject({ kind: 'running', run: id });
    expect(await given.access.run(OTHER, again)).toMatchObject({ kind: 'refused' });
    expect(given.sent).toHaveLength(1);
    expect(given.access.runOf(WILLOW, id)).toBeDefined();
    expect(given.access.runOf(OTHER, id)).toBeUndefined();
    const helpers = await given.run(HELPER);
    // A lead sees what its helper runs, never the other way round.
    expect(given.access.runOf(WILLOW, helpers.id)).toBeDefined();
    expect(given.access.runOf(HELPER, id)).toBeUndefined();
    expect(given.access.runsOf(HELPER).runs.map(({ run }) => run)).toEqual([helpers.id]);
  });

  test('the last look is made when it is sent: a yes that ended a moment before sends nothing', async () => {
    const given = await started();
    await given.allow();
    given.state.beforeSend = () => {
      given.clock.wall += 5 * HOUR;
    };
    await given.run();
    await settle();
    expect(given.sent).toEqual([]);
    expect((await given.access.commandsOn(OFFICE)).rows).toMatchObject([{ end: { kind: 'refused' } }]);
  });
});

describe('what ends it', () => {
  const ended = async (act: (given: Awaited<ReturnType<typeof started>>) => unknown) => {
    const given = await started();
    await given.allow();
    given.told.length = 0;
    given.over.length = 0;
    await given.run();
    await act(given);
    await settle();
    return given;
  };

  test('the owner, and the ferret is told', async () => {
    const given = await ended(({ access, host }) => access.endFor(OFFICE, WILLOW, host));
    // At once, and again when the paper goes.
    expect(given.over).toEqual([`${OFFICE} ${WILLOW}`, `${OFFICE} ${WILLOW}`]);
    expect(given.told).toMatchObject([{ ferret: WILLOW, text: expect.stringContaining('The owner ended it.') }]);
    expect(given.security.at(-1)).toMatchObject({
      event: 'worker.commands-ended',
      detail: { commands: 1, reason: 'The owner ended it.' },
    });
    expect((await given.run()).answer).toMatchObject({ kind: 'refused' });
    given.sent[0]?.end({ kind: 'ended', code: null, signal: 'SIGTERM', dropped: 0 });
    await settle();
    expect(given.access.runs.all()[0]?.end).toMatchObject({ because: 'The owner ended it.' });
    expect(await given.access.endFor(OFFICE, WILLOW, given.host)).toBe(false);
  });

  type Given = Awaited<ReturnType<typeof started>>;
  /** A yes to this ferret that the worker is still looking at. */
  const slowYes = async (given: Given, ferret = WILLOW) => {
    const minutes = 300;
    given.linked[0] = { ...(given.linked[0] as (typeof given.linked)[number]) };
    const asked = await given.access.ask(ferret, { ...ask, minutes: 1_440 });
    if (asked.kind !== 'asked') throw new Error(JSON.stringify(asked));
    let say = (): void => undefined;
    given.state.yesWaits = new Promise<void>(done => {
      say = done;
    });
    given.state.yes = { kind: 'ok', leftMs: minutes * 60_000 };
    const answered = given.access.answer(asked.ask, { say: 'yes', press: PRESS, minutes, proof }, given.phone);
    await settle();
    return { say, answered };
  };

  test('the owner’s End does not wait behind another yes: what runs ends at once', async () => {
    const given = await started();
    await given.allow();
    const { say, answered } = await slowYes(given, OTHER);
    const ending = given.access.endFor(OFFICE, WILLOW, given.host);
    expect(given.over).toEqual([`${OFFICE} ${WILLOW}`]);
    say();
    expect(await ending).toBe(true);
    expect(await answered).toMatchObject({ kind: 'allowed' });
    expect(given.over).toEqual([`${OFFICE} ${WILLOW}`, `${OFFICE} ${WILLOW}`]);
    expect((await given.run(OTHER)).answer).toMatchObject({ kind: 'running' });
  });

  test.each([
    ['the phone that said yes was taken away', ({ access }: Given) => access.deviceGone(PHONE)],
    [
      'the ferret has ended',
      ({ access, stands }: Given) => {
        stands[WILLOW] = 'gone';
        return access.ferretChanged(WILLOW);
      },
    ],
  ] as const)('%s: what runs there ends at once, and not behind another yes', async (_what, end) => {
    const given = await started();
    await given.allow();
    const { say, answered } = await slowYes(given, OTHER);
    const ending = end(given);
    await settle();
    expect(given.over).toEqual([`${OFFICE} ${WILLOW}`]);
    say();
    await answered;
    await ending;
    expect((await given.access.view()).grants.some(grant => grant.ferret === WILLOW)).toBe(false);
  });

  test('a command that started while End waited its turn ends with it, also when the first word found no link', async () => {
    const given = await started();
    await given.allow();
    const { say, answered } = await slowYes(given, OTHER);
    const ending = given.access.endFor(OFFICE, WILLOW, given.host);
    // The computer links again and asks who may still run here: the paper still names this one.
    expect(given.grantsOn(OFFICE)).toContain(WILLOW);
    const between = given.run();
    await settle();
    expect(given.sent).toHaveLength(1);
    const before = given.over.length;
    say();
    expect(await ending).toBe(true);
    await answered;
    expect(given.over.slice(before)).toEqual([`${OFFICE} ${WILLOW}`]);
    expect(given.grantsOn(OFFICE)).not.toContain(WILLOW);
    given.sent[0]?.end({ kind: 'ended', code: null, signal: 'SIGTERM', dropped: 0 });
    await between;
    await settle();
    expect(given.access.runs.all()[0]?.end).toMatchObject({ because: 'The owner ended it.' });
  });

  test('a second yes whose answer was lost after End is ended too: the worker may hold it', async () => {
    const given = await started();
    await given.allow();
    const { say, answered } = await slowYes(given);
    const ending = given.access.endFor(OFFICE, WILLOW, given.host);
    given.state.yes = { kind: 'lost', sentence: 'No answer came.' };
    say();
    expect(await answered).toMatchObject({ kind: 'refused' });
    expect(await ending).toBe(true);
    expect(given.over).toEqual([`${OFFICE} ${WILLOW}`, `${OFFICE} ${WILLOW}`]);
  });

  test('End, pressed while a second yes for the same ferret is on its way, ends that one too', async () => {
    const given = await started();
    await given.allow();
    const { say, answered } = await slowYes(given);
    const ending = given.access.endFor(OFFICE, WILLOW, given.host);
    say();
    await Promise.all([ending, answered]);
    expect(given.over).toHaveLength(2);
    expect((await given.run()).answer).toMatchObject({ kind: 'refused' });
  });

  test('the worker’s word about the old yes does not end the new one', async () => {
    const given = await started();
    await given.allow();
    const { say, answered } = await slowYes(given);
    await given.workerOver(OFFICE, WILLOW);
    say();
    expect(await answered).toMatchObject({ kind: 'allowed' });
    await settle();
    expect((await given.run()).answer).toMatchObject({ kind: 'running' });
  });

  test.each(['both', 'wall', 'forward'] as const)('its time, by the clock that says so first (%s)', async which => {
    const given = await ended(async ({ pass }) => {
      await pass(4 * HOUR, which);
      await pass(60_000, 'both');
    });
    expect(given.over).toEqual([`${OFFICE} ${WILLOW}`]);
    expect(given.told).toEqual([]);
    expect((await given.run()).answer).toMatchObject({ kind: 'refused' });
  });

  test('the device the yes came from, or the computer itself, taken away', async () => {
    const byPhone = await ended(({ access }) => access.deviceGone(PHONE));
    // At once, and again when the paper goes.
    expect(byPhone.over).toHaveLength(2);
    const byWorker = await ended(({ access }) => access.deviceGone(OFFICE));
    expect(byWorker.over).toHaveLength(2);
    const byOther = await ended(({ access }) => access.deviceGone(LAB));
    expect(byOther.over).toEqual([]);
  });

  test('the ferret’s chosen end; its crash, a restart or a move does not', async () => {
    const chosen = await ended(async ({ access, stands }) => {
      stands[WILLOW] = 'chosen-end';
      await access.ferretChanged(WILLOW);
    });
    expect(chosen.over).toHaveLength(2);
    const crashed = await ended(({ access }) => access.ferretChanged(WILLOW));
    expect(crashed.over).toEqual([]);
    // One that was not heard of is found by the look each minute.
    const missed = await ended(async ({ stands, pass }) => {
      stands[WILLOW] = 'gone';
      await pass(60_000);
    });
    expect(missed.over).toHaveLength(2);
  });

  test('a waiting question goes with its ferret and with its computer', async () => {
    const { access, stands, closed } = await started();
    await access.ask(WILLOW, ask);
    await access.ask(OTHER, { ...ask, worker: 'lab' });
    stands[WILLOW] = 'chosen-end';
    await access.ferretChanged(WILLOW);
    await access.deviceGone(LAB);
    expect(closed).toEqual([
      { ask: 'A1', how: 'withdrawn' },
      { ask: 'A2', how: 'withdrawn' },
    ]);
  });

  test('the worker’s own word: started again, the ferret is told to ask anew; its time over, nothing is said', async () => {
    const again = await ended(({ workerOver }) => workerOver(OFFICE, WILLOW));
    expect(again.told).toMatchObject([{ text: expect.stringContaining('Ask anew') }]);
    const time = await ended(async ({ workerOver, clock }) => {
      clock.wall += 4 * HOUR - 1_000;
      await workerOver(OFFICE, WILLOW);
    });
    expect(time.told).toEqual([]);
    expect((await time.run()).answer).toMatchObject({ kind: 'refused' });
  });
});

describe('over a restart', () => {
  test('the note is read before any worker links, and names whose grants still run', async () => {
    const first = await started();
    await first.allow();
    await first.access.ask(OTHER, { ...ask, worker: 'lab' });
    const kept = JSON.parse(JSON.stringify(first.written.at(-1)));
    const again = await started(world(kept));
    expect(again.grantsOn(OFFICE)).toEqual([WILLOW]);
    expect(again.grantsOn(LAB)).toEqual([]);
    expect((await again.run()).answer).toMatchObject({ kind: 'running' });
    expect((await again.access.view()).asks).toHaveLength(1);
    await again.pass(4 * HOUR);
    expect(again.grantsOn(OFFICE)).toEqual([]);
  });

  /** The notes of a yes, read by a program that starts again over this list of paired devices. */
  const startedOver = async (paired: readonly string[] | undefined, by: 'phone' | 'host' = 'phone') => {
    const first = await started();
    await first.access.ask(WILLOW, ask);
    await first.access.answer('A1', { say: 'yes', press: PRESS, minutes: 240, proof }, first[by]);
    const again = world(JSON.parse(JSON.stringify(first.written.at(-1))));
    again.state.paired = paired;
    await started(again);
    await settle();
    return again;
  };

  test.each([
    ['the phone was taken away meanwhile', [OFFICE, LAB], 'The device the yes came from was taken away.'],
    ['the worker was taken away meanwhile', [PHONE, LAB], 'The worker computer was taken away.'],
    [
      'the list of phones can not be read',
      undefined,
      'It could not be seen whether the device the yes came from is still paired.',
    ],
  ] as const)('%s: its yes is over, and the worker and the ferret are told', async (_what, paired, because) => {
    const again = await startedOver(paired);
    // Never named to a worker, not even to one that links at once.
    expect(again.state.namedFirst).toEqual([]);
    expect(again.over).toEqual([`${OFFICE} ${WILLOW}`]);
    expect(again.told).toMatchObject([{ ferret: WILLOW, text: expect.stringContaining(because) }]);
    expect(again.security).toMatchObject([{ event: 'worker.commands-ended', detail: { reason: because } }]);
    expect(again.written.at(-1)?.grants).toEqual([]);
    expect((await again.run()).answer).toMatchObject({ kind: 'refused' });
  });

  test.each([
    ['of a phone that is still paired', [PHONE, OFFICE], 'phone'],
    ['given at the machine itself, with a list that can not be read,', undefined, 'host'],
    ['given at the machine itself, whatever phones there are,', [OFFICE], 'host'],
  ] as const)('a yes %s stands', async (_what, paired, by) => {
    const again = await startedOver(paired, by);
    expect(again.state.namedFirst).toEqual([WILLOW]);
    expect([again.over, again.told, again.written]).toEqual([[], [], []]);
  });

  test('what a ferret asks while the list is still looked for waits, and is not lost under the notes', async () => {
    const first = await started();
    await first.allow();
    const again = world(JSON.parse(JSON.stringify(first.written.at(-1))));
    let there = (): void => undefined;
    again.state.pairedWaits = new Promise<void>(done => {
      there = done;
    });
    const begun = again.access.start();
    const asked = again.access.ask(OTHER, { ...ask, worker: 'lab' });
    await settle();
    expect((await again.run()).answer).toMatchObject({ kind: 'refused' });
    expect(again.raised).toEqual([]);
    there();
    await begun;
    expect(await asked).toMatchObject({ kind: 'asked' });
    const { asks, grants } = await again.access.view();
    expect([asks.length, grants.length]).toEqual([1, 1]);
  });

  test('ended while the computer was away: it is not named at the next link', async () => {
    const given = await started();
    await given.allow();
    given.linked.length = 0;
    expect((await given.access.view()).grants).toHaveLength(1);
    await given.access.endFor(OFFICE, WILLOW, given.host);
    expect(given.grantsOn(OFFICE)).toEqual([]);
  });
});

describe('the line of what a computer reaches', () => {
  const change = { press: PRESS, next: 'office network and the printers', proof };

  test('goes to the computer with its passkey, and the pages hear of the new one', async () => {
    const { access, newLines, state } = await started();
    const before = state.changes;
    expect(await access.reaches(OFFICE, change)).toEqual({ kind: 'kept' });
    expect(newLines).toEqual([{ to: OFFICE, ...change }]);
    expect(state.changes).toBe(before + 1);
  });

  test('not taken: said as the computer’s own No only when it was one, and nothing is new', async () => {
    const { access, state } = await started();
    const before = state.changes;
    state.reaches = { kind: 'denied', sentence: 'Not the passkey it knows.' };
    expect(await access.reaches(OFFICE, change)).toEqual({
      kind: 'refused',
      sentence: 'Not the passkey it knows.',
      byWorker: true,
    });
    state.reaches = { kind: 'lost', sentence: 'That computer did not answer.' };
    expect(await access.reaches(OFFICE, change)).toEqual({
      kind: 'refused',
      sentence: 'That computer did not answer.',
    });
    expect(state.changes).toBe(before);
  });
});
