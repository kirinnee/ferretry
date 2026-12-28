import { describe, it } from 'bun:test';
import should from 'should';
import type { PluginClient } from '@ferretry/kernel/manifest';
import type { WorkMoveResponse, WorkStageRequestInput, WorkTriageRequestInput } from '../../../contract/index.ts';
import { ClientWorkGateway, type TriageFlags, WorkController } from '../../../cli/lib/work-commands.ts';
import { CliInputError } from '../../../cli/lib/errors.ts';
import { boardTask, taskResponse } from './fixtures.ts';
import { CapturingOutput } from './related-fixtures.ts';
import { triage } from '../work/fixtures.ts';

const NO_FLAGS: TriageFlags = {
  tag: [],
  no: [],
  assume: [],
  assumeBlocking: [],
  discovery: [],
  perf: [],
};
const FLAGS: TriageFlags = { ...NO_FLAGS, kind: 'make', size: 'small', risk: 'low' };
const STAGE_FLAGS = { settle: [] as readonly string[] };

const moveOf = (work: unknown, extra: Partial<WorkMoveResponse> = {}): WorkMoveResponse => ({
  ...taskResponse(boardTask({ id: 'F7', ...(work === undefined ? {} : { work: work as never }) })),
  made: [],
  ...extra,
});

class FakeWork {
  readonly triages: { id: string; request: WorkTriageRequestInput }[] = [];
  readonly stages: { id: string; request: WorkStageRequestInput }[] = [];
  reply: WorkMoveResponse = moveOf({ kind: 'make', stage: 'triage' }, { route: 'spec' });
  failure: Error | undefined;

  async triage(id: string, request: WorkTriageRequestInput) {
    this.triages.push({ id, request });
    if (this.failure !== undefined) throw this.failure;
    return this.reply;
  }

  readonly answers: { id: string; request: unknown }[] = [];
  readonly unknowns: { id: string; request: unknown }[] = [];

  async answer(id: string, request: unknown) {
    this.answers.push({ id, request });
    return this.reply;
  }

  async unknown(id: string, request: unknown) {
    this.unknowns.push({ id, request });
    return this.reply;
  }

  async stage(id: string, request: WorkStageRequestInput) {
    this.stages.push({ id, request });
    if (this.failure !== undefined) throw this.failure;
    return this.reply;
  }
}

const controller = (files: Record<string, string> = {}, loopsOff = false, agendaOff = false, watchesOff = false) => {
  const gateway = new FakeWork();
  const output = new CapturingOutput();
  const work = new WorkController({
    gateway,
    output,
    binary: 'fy',
    loopsOff: async () => loopsOff,
    watchesOff: async () => watchesOff,
    agendaOff: async () => agendaOff,
    files: {
      readText: async path => {
        const text = files[path];
        if (text === undefined) throw new CliInputError(`no such file ${path}`);
        return text;
      },
    },
  });
  return { gateway, output, work };
};

const refusal = async (work: Promise<unknown>): Promise<string> => {
  try {
    await work;
  } catch (error) {
    if (error instanceof CliInputError) return error.message;
    throw error;
  }
  throw new Error('expected a refusal');
};

describe('WorkController.triage', () => {
  it('should build every flag into the record and say where the task goes next', async () => {
    // Arrange
    const { gateway, output, work } = controller();
    gateway.reply = moveOf({ kind: 'make', stage: 'triage' }, { route: 'discovery', made: [{ id: 'F8' }] });

    // Act
    await work.triage('&f7', {
      ...FLAGS,
      risk: 'high',
      tag: ['data'],
      no: ['easyToUndo'],
      goalUnclear: true,
      assume: ['a'],
      assumeBlocking: ['b'],
      discovery: ['scoping'],
      emergency: true,
      perf: ['latency'],
      perfMode: 'felt',
    });

    // Assert
    should(gateway.triages[0]?.id).equal('F7');
    should(gateway.triages[0]?.request).eql({
      triage: {
        kind: 'make',
        size: 'small',
        clarity: {
          answers: {
            doneCheckable: true,
            placeKnown: true,
            approachKnown: true,
            inputsReachable: true,
            noBlockingUnknowns: true,
            easyToUndo: false,
          },
          goalUnclear: true,
        },
        assumptions: [
          { text: 'a', blocking: false },
          { text: 'b', blocking: true },
        ],
        discovery: ['scoping'],
        risk: { level: 'high', tags: ['data'] },
        emergency: true,
        performance: { params: ['latency'], mode: 'felt' },
      },
    });
    should(output.lines[0]).match(/&F7 triaged — next: discovery; made &F8\. Move it with `fy task stage F7 <stage>`/u);
  });

  it('should say first that no file changes before the plan, and how to say it is only minutes of work', async () => {
    const said = async (work: object, card: object = {}, extra: Partial<WorkMoveResponse> = {}, flags: object = {}) => {
      const { gateway, output, work: commands } = controller();
      const answer = moveOf({ kind: 'make', stage: 'triage', ...work }, { route: 'spec', ...extra });
      gateway.reply = { ...answer, card: { ...answer.card, askedBy: 'person', parent: null, ...card } };
      await commands.triage('F7', { ...FLAGS, ...flags });
      return output.lines.join('\n');
    };
    const plan =
      'Change no file yet. Write the plan now, in this same turn: `fy task stage F7 spec --reason "the plan comes before the code"`, then `fy task spec --template make > /tmp/plan-F7.md`, fill that file in, then `fy task spec F7 --file /tmp/plan-F7.md`. If it needs the owner\'s yes, the Board asks for it by itself. The answer to the last command says which: approved means go on with it now.\n';
    const again =
      'Or, if it is only minutes of work, triage it again as tiny and do it: `fy task triage F7 --kind make --size tiny --risk low`\n';
    const next = '&F7 triaged — next: spec. Move it with `fy task stage F7 <stage>`';

    should(await said({ triage: triage() })).equal(plan + again + next);
    should(await said({ triage: triage({ size: 'medium' }) })).equal(plan + again + next);
    should(await said({ triage: triage() }, {}, {}, { loop: 'no', loopWhy: 'easy to see' })).equal(plan + again + next);
    // One that was tiny and grew: what is changed stays, and "tiny" is not offered to it again.
    should(await said({ triage: triage() }, {}, { grew: true })).equal(
      plan.replace(
        'Change no file yet.',
        'It is not tiny any more, so it gets a plan. What you changed stays: leave it where it is, change no file more, and say in the plan what is there already.',
      ) + next,
    );
    // Not offered where a tiny task would not go straight to work: a loop, a risk. Whoever asked for it, it is offered.
    should(await said({ triage: triage() }, { askedBy: 'agent' })).equal(plan + again + next);
    should(await said({ triage: triage() }, { parent: { id: 'F1' } })).equal(plan + again + next);
    should(await said({ triage: triage() }, {}, {}, { loop: 'yes', loopWhy: 'it hurts' })).equal(plan + next);
    should(await said({ triage: triage({ risk: { level: 'medium', tags: [] } }) })).equal(plan + next);
    should(await said({ triage: triage({ risk: { level: 'low', tags: ['data'] } }) })).equal(plan + next);
    should(await said({ triage: triage({ size: 'tiny' }) })).equal(plan + next);
    should(await said({ triage: triage() }, {}, { made: [{ id: 'F8' as never }] })).startWith(
      `${plan}&F7 triaged — next: spec; made &F8`,
    );
    // Nor where the command would drop what the ferret said: an assumption, a speed to keep.
    const kept: readonly Parameters<typeof triage>[0][] = [
      { assumptions: [{ text: 'a', blocking: false }] },
      { performance: { params: ['latency'], mode: 'felt' } },
    ];
    for (const over of kept) should(await said({ triage: triage(over) })).equal(plan + next);
    // Whatever the kind, the plan comes first, with the template of that kind; only a make task is offered the tiny way out.
    const planOf = (kind: string): string => plan.replace('--template make', `--template ${kind}`);
    for (const kind of ['act', 'find-out']) should(await said({ kind, triage: triage() })).equal(planOf(kind) + next);
    should(await said({ kind: 'watch', triage: triage() })).startWith(
      `${planOf('watch')}${next}\nStart it with \`fy watch start F7 `,
    );
    // Another next step has its own rules.
    should(await said({ triage: triage() }, {}, { route: 'discovery' })).startWith('&F7 triaged — next: discovery');
  });

  it('should say what is still open after a move, and cut a reason that is too long instead of refusing it', async () => {
    const { gateway, output, work } = controller();
    gateway.reply = { ...moveOf({ kind: 'make', stage: 'work' }), next: 'Still open: it still waits on &F9.' };
    await work.stage('F7', 'work', { ...STAGE_FLAGS, reason: 'x'.repeat(5_000) });
    should(output.lines.join('\n')).match(
      /&F7 is at work.*\nStill open: it still waits on &F9\.\nYour reason was longer than/u,
    );
  });

  it('should name the plan as the next command when a task still at triage is moved to done', async () => {
    const { gateway, work } = controller();
    gateway.failure = Object.assign(new Error('a task at triage cannot move to done'), { code: 'blocked-by' });
    const said = await refusal(work.stage('F7', 'done', STAGE_FLAGS));
    should(said).containEql('a task at triage cannot move to done');
    should(said).containEql('fy task stage F7 spec --reason "the plan comes before the code"');
    should(said).containEql('fy task spec F7 --file /tmp/plan-F7.md');
    // At spec there is no stage to go to and a written plan waits for the owner: the words say so, and never "stage F7 spec".
    gateway.failure = Object.assign(new Error('a task at spec cannot move to done'), { code: 'blocked-by' });
    const atSpec = await refusal(work.stage('F7', 'done', STAGE_FLAGS));
    should(atSpec).containEql('a task at spec cannot move to done');
    should(atSpec).not.containEql('task stage F7 spec');
    should(atSpec).not.containEql('Write it now');
    should(atSpec).containEql("it waits for the owner's yes; do not write it again, end your turn");
    // Something thrown that is no Error comes out as it was, with no next command added.
    gateway.failure = 'plain words' as never;
    let thrown: unknown;
    try {
      await work.stage('F7', 'done', STAGE_FLAGS);
    } catch (error) {
      thrown = error;
    }
    should(thrown).equal('plain words');
    // The words a ferret's own command is refused with mean the same two things.
    const none =
      '&F7 has no approved spec: write it (fy task spec) and get its yes (fy task approve) before it moves to work';
    gateway.failure = Object.assign(new Error(`${none}. It is truly at spec: fy task stage F7 spec --reason "…"`), {
      code: 'blocked-by',
    });
    should(await refusal(work.stage('F7', 'done', STAGE_FLAGS))).containEql('Write it now');
    gateway.failure = Object.assign(new Error(none), { code: 'blocked-by' });
    should(await refusal(work.stage('F7', 'done', STAGE_FLAGS))).containEql('do not write it again, end your turn');
    // A refusal that is not this one stays as it was.
    gateway.failure = Object.assign(new Error('a make task is built first, then done'), { code: 'blocked-by' });
    should(await refusal(work.stage('F7', 'done', STAGE_FLAGS))).not.containEql('Write it now');
  });

  it('should say a tiny ask went to work, not "next: spec", when the answer stands at work', async () => {
    // Arrange
    const { gateway, output, work } = controller();
    gateway.reply = moveOf({ kind: 'make', stage: 'work' }, { route: 'spec' });

    // Act
    await work.triage('F7', { ...FLAGS, size: 'tiny' });

    // Assert
    should(output.lines[0]).containEql('&F7 triaged — tiny, low risk and clear: it is at work');
    should(output.lines[0]).not.containEql('next: spec');
    should(output.lines[0]).containEql('then put the result on ONE item');
    should(output.lines[0]).containEql('agenda add --file f');
    should(output.lines[0]).not.containEql('hand it on');
    should(output.lines[0]).containEql('It lies in the folder, not committed');
    should(output.lines[0]).containEql('Commit it');
    should(output.lines[0]).containEql('rules allow it. If the owner asked for a loop and none could run here');
  });

  it('should say no word of an agenda or an item there while the Agenda is off: the result goes in the last message', async () => {
    const { gateway, output, work } = controller({}, false, true);
    gateway.reply = moveOf({ kind: 'make', stage: 'work' }, { route: 'spec' });

    await work.triage('F7', { ...FLAGS, size: 'tiny' });

    should(output.lines[0]).containEql(
      'then finish it with `fy task stage F7 done --reason "<the result in one line>"` and say the result in your last message, in plain words: the owner gets it from there',
    );
    should(output.lines[0]).containEql('say so in that message: "You asked for a loop.');
    should(output.lines[0]).not.match(/agenda|item/iu);
    should(output.lines[0]).not.containEql('shown to the owner on the task');
  });

  it('should tell how a Watch starts and never to finish it, and who can switch watches on where they are off', async () => {
    const said = async (stage: 'work' | 'triage', loopsOff = false, agendaOff = false, watchesOff = false) => {
      const { gateway, output, work } = controller({}, loopsOff, agendaOff, watchesOff);
      gateway.reply = moveOf({ kind: 'watch', stage }, { route: 'spec' });
      await work.triage('F7', { ...FLAGS, kind: 'watch' });
      return output.lines[0] ?? '';
    };
    const tiny = await said('work');
    should(tiny).containEql('&F7 triaged — a tiny Watch, at work. Start it with `fy watch start F7 ');
    should(tiny).containEql('never mark it done before');
    should(tiny).not.containEql('task stage F7 done');
    should(await said('triage')).match(/next: spec[\s\S]+\nStart it with `fy watch start F7 /u);
    // Loops off says nothing of a Watch: watches are on by themselves.
    should(await said('work', true)).equal(tiny);
    const off = await said('work', true, false, true);
    should(off).containEql(
      'Watches are off here. Ask the owner on the agenda to switch them on: `fy plugin on loops --with-needs`',
    );
    should(off).not.containEql('watch start');
    should(await said('triage', true, true, true)).containEql('Ask the owner in your last message');
  });

  it('should say how a Discovery ends, and of a task that has to wait only what the daemon says: no plan and no start', async () => {
    const { gateway, output, work } = controller();
    gateway.reply = moveOf({ kind: 'find-out', stage: 'work' }, { route: 'discovery' });
    await work.triage('F7', { ...FLAGS, kind: 'discovery' });
    should(output.lines[0]).startWith('&F7 is a Discovery and at work: find it out, change nothing.');
    should(output.lines[0]).containEql('fy task answer F7 --text "<what you found>"');

    for (const kind of ['watch', 'make'] as const) {
      gateway.reply = moveOf({ kind, stage: 'triage' }, { route: 'spec', next: '&F7 is tiny and waits in New.' });
      await work.triage('F7', { ...FLAGS, kind, size: 'tiny' });
      should(output.lines.at(-1)).equal('&F7 triaged. &F7 is tiny and waits in New.');
    }
  });

  it('should say no word of a loop there while Loops is off', async () => {
    const { gateway, output, work } = controller({}, true);
    gateway.reply = moveOf({ kind: 'make', stage: 'work' }, { route: 'spec' });

    await work.triage('F7', { ...FLAGS, size: 'tiny' });

    should(output.lines[0]).endWith("Commit it yourself only where the project's or the owner's rules allow it.");
    should(output.lines[0]).not.match(/loop|round/iu);
  });

  it('should send loop or no loop with its one line why, and his own words only when they were given', async () => {
    const { gateway, work } = controller();

    await work.triage('F7', { ...FLAGS, loop: 'no', loopWhy: 'one wording, easy to undo' });
    await work.triage('F7', { ...FLAGS, loop: 'yes', loopWhy: 'he asked for it', loopSaid: 'let two look at it' });

    should(gateway.triages.map(each => each.request.loop)).eql([
      { answer: 'no', why: 'one wording, easy to undo' },
      { answer: 'yes', why: 'he asked for it', said: 'let two look at it' },
    ]);
  });

  it('should send the topic as people write it, and refuse a word that is none', async () => {
    const { gateway, work } = controller();
    await work.triage('F7', { ...FLAGS, topic: '#T12' });
    await work.triage('F7', { ...FLAGS, topic: 'T12' });
    should(gateway.triages.map(each => each.request.topic)).eql(['A12', 'A12']);
    await should(work.triage('F7', { ...FLAGS, topic: 'Shop engine' })).be.rejectedWith(/--topic: "Shop engine"/);
    // The sign of an item names no topic, and the sentence says how a topic is written.
    await should(work.triage('F7', { ...FLAGS, topic: '^A12' })).be.rejectedWith(
      /--topic: "\^A12" is no topic: write it like T12/,
    );
  });

  it('should leave the loop out of the request when no flag names it', async () => {
    const { gateway, work } = controller();

    await work.triage('F7', FLAGS);

    should(Object.keys(gateway.triages[0]?.request ?? {})).eql(['triage']);
  });

  it('should send a name with the triage, from flags and from a file, and none when it is empty', async () => {
    const { gateway, work } = controller({ 't.yaml': JSON.stringify({ triage: triage() }) });

    await work.triage('F7', { ...FLAGS, title: ' Wrong note count ' });
    await work.triage('F7', { ...NO_FLAGS, file: 't.yaml', title: 'Wrong note count' });
    await work.triage('F7', { ...FLAGS, title: '  ' });

    should(gateway.triages.map(each => each.request.title)).eql(['Wrong note count', 'Wrong note count', undefined]);
    should(Object.keys(gateway.triages[2]?.request ?? {})).eql(['triage']);
  });

  it('should say in one last line that a title somebody set stays, and nothing when the name was taken', async () => {
    for (const [stage, title, last] of [
      ['triage', 'Pebble search', 'The title stays "Pebble search": somebody set it, it was not cut from the wish.'],
      ['work', 'Pebble search', 'The title stays "Pebble search": somebody set it, it was not cut from the wish.'],
      ['triage', 'Wrong note count', undefined],
    ] as const) {
      const { gateway, output, work } = controller();
      gateway.reply = {
        ...taskResponse(boardTask({ id: 'F7', title, work: { kind: 'make', stage } as never })),
        made: [],
        route: 'spec',
      };
      await work.triage('F7', { ...FLAGS, title: 'Wrong note count' });
      const said = output.lines[0] ?? '';
      if (last === undefined) should(said).not.containEql('The title stays');
      else should(said.split('\n').at(-1)).equal(last);
    }
  });

  it('should refuse a name of more than five words before anything is written', async () => {
    const { gateway, work } = controller();

    should(await refusal(work.triage('F7', { ...FLAGS, title: 'one two three four five six' }))).containEql('6 words');

    should(gateway.triages).be.empty();
  });

  it('should refuse a loop answer that is no yes or no, one without a why, and a why or his words without an answer', async () => {
    const { gateway, work } = controller();
    const cases: readonly (readonly [Partial<TriageFlags>, string])[] = [
      [{ loop: 'maybe', loopWhy: 'who knows' }, '--loop takes yes or no, not "maybe"'],
      [{ loop: 'yes' }, 'say why: --loop-why'],
      [{ loop: 'no', loopWhy: '  ' }, 'say why: --loop-why'],
      [{ loopWhy: 'one wording' }, '--loop-why and --loop-said go with --loop yes|no'],
      [{ loopSaid: 'just do it' }, '--loop-why and --loop-said go with --loop yes|no'],
    ];

    for (const [flags, words] of cases)
      should(await refusal(work.triage('F7', { ...FLAGS, ...flags }))).containEql(words);

    should(gateway.triages).be.empty();
  });

  it('should print the open work after the triage line when the answer carries it, and nothing more when it does not', async () => {
    // Arrange
    const { gateway, output, work } = controller();
    gateway.reply = moveOf(
      { kind: 'make', stage: 'triage' },
      {
        route: 'spec',
        openWork: { lines: ['&F9 · open · Badge colour'], total: 45, cut: 44 },
      },
    );

    // Act
    await work.triage('F7', FLAGS);

    // Assert
    const text = output.lines.join('\n');
    should(text).containEql('&F7 triaged — next: spec');
    should(text).containEql('&F9 · open · Badge colour');
    should(text).containEql('44 more open tasks are not shown');
    should(text).containEql('--open-work all');

    // Act: no list in the answer
    const second = controller();
    await second.work.triage('F7', FLAGS);

    // Assert
    should(second.output.lines.join('\n')).not.containEql('open-work');
  });

  it('should default what the flags leave out: no performance, absolute mode, no discovery, not an emergency', async () => {
    // Arrange
    const { gateway, work } = controller();

    // Act
    await work.triage('F7', { ...FLAGS, perf: ['cost'] });
    await work.triage('F7', FLAGS);

    // Assert
    const [withPerf, without] = gateway.triages.map(
      call => (call.request as { triage: Record<string, unknown> }).triage,
    );
    should(withPerf?.performance).eql({ params: ['cost'], mode: 'absolute' });
    should(without).not.have.property('performance');
    should(without?.discovery).equal(null);
    should(without?.emergency).equal(false);
  });

  it('should fall back to the spec route in its words when the daemon names none', async () => {
    // Arrange
    const { gateway, output, work } = controller();
    gateway.reply = moveOf({ kind: 'make', stage: 'triage' });

    // Act
    await work.triage('F7', FLAGS);

    // Assert
    should(output.lines[0]).match(/next: spec\./u);
  });

  it('should read the record from a file, the triage key or not, and print JSON when asked', async () => {
    // Arrange
    const record = [
      'kind: act',
      'size: tiny',
      'clarity:',
      '  answers: { doneCheckable: true, placeKnown: true, approachKnown: true, inputsReachable: true, noBlockingUnknowns: true, easyToUndo: true }',
      '  goalUnclear: false',
      'assumptions: []',
      'discovery: null',
      'risk: { level: low, tags: [] }',
      'emergency: false',
    ].join('\n');
    const { gateway, output, work } = controller({
      'bare.yaml': record,
      'keyed.yaml': `triage:\n${record.replace(/^/gmu, '  ')}`,
    });

    // Act
    await work.triage('F7', { ...NO_FLAGS, file: 'bare.yaml' });
    await work.triage('F7', { ...NO_FLAGS, file: 'keyed.yaml', json: true });

    // Assert
    should(gateway.triages.map(call => (call.request as { triage: { kind: string } }).triage.kind)).eql(['act', 'act']);
    const printed = JSON.parse(output.lines[1] ?? '{}') as Record<string, unknown>;
    should(printed).have.property('task').and.not.have.property('card');
  });

  it('should refuse a file that is empty, not a mapping, or not a record, naming what is wrong', async () => {
    // Arrange
    const { gateway, work } = controller({ 'empty.yaml': '  ', 'list.yaml': '- a', 'bad.yaml': 'kind: nope' });

    // Act
    const empty = await refusal(work.triage('F7', { ...NO_FLAGS, file: 'empty.yaml' }));
    const list = await refusal(work.triage('F7', { ...NO_FLAGS, file: 'list.yaml' }));
    const bad = await refusal(work.triage('F7', { ...NO_FLAGS, file: 'bad.yaml' }));

    // Assert
    should(empty).match(/empty/u);
    should(list).match(/mapping/u);
    should(bad).match(/kind/u);
    should(gateway.triages).eql([]);
  });

  it('should refuse a typo in --no and a missing kind, size or risk before any call', async () => {
    // Arrange
    const { gateway, work } = controller();

    // Act
    const typo = await refusal(work.triage('F7', { ...FLAGS, no: ['placeknown'] }));
    const kind = await refusal(work.triage('F7', { ...FLAGS, kind: undefined }));
    const size = await refusal(work.triage('F7', { ...FLAGS, size: undefined }));
    const risk = await refusal(work.triage('F7', { ...FLAGS, risk: undefined }));
    const id = await refusal(work.triage('nonsense', FLAGS));

    // Assert
    should(typo).match(/"placeknown" is not a clarity question; --no takes one of doneCheckable \|/u);
    should([kind, size, risk].map(text => /--(kind|size|risk)/u.exec(text)?.[1])).eql(['kind', 'size', 'risk']);
    should(id).match(/F\d|task/u);
    should(gateway.triages).eql([]);
  });

  it('should print a refusal of the daemon with its code and who may do it', async () => {
    // Arrange
    const { gateway, work } = controller();
    gateway.failure = Object.assign(new Error('only the owner may triage &F7'), { code: 'forbidden' });

    // Act
    const said = await refusal(work.triage('F7', FLAGS));

    // Assert
    should(said).match(/only the owner may triage &F7 \(forbidden\)/u);
  });

  it('should let a failure that is not a board refusal through', async () => {
    // Arrange
    const { gateway, work } = controller();
    gateway.failure = new Error('socket closed');

    // Act
    const error = await work.triage('F7', FLAGS).then(
      () => undefined,
      (caught: unknown) => caught,
    );

    // Assert
    should((error as Error).message).equal('socket closed');
  });
});

describe('WorkController.loop', () => {
  it('should send the answer alone, with its why, and keep his words only when they were given', async () => {
    const { gateway, output, work } = controller();

    await work.loop('&f7', 'no', { why: 'one wording, easy to undo' });
    await work.loop('F7', 'yes', { why: 'he asked for it', said: 'let two look at it' });

    should(gateway.triages).eql([
      { id: 'F7', request: { loop: { answer: 'no', why: 'one wording, easy to undo' } } },
      { id: 'F7', request: { loop: { answer: 'yes', why: 'he asked for it', said: 'let two look at it' } } },
    ]);
    should(output.lines).eql(['&F7: loop no.', '&F7: loop yes (his words kept).']);
  });

  it('should end well and say what is left when the answer is written and the plan has to be written again', async () => {
    const { gateway, output, work } = controller();
    gateway.reply = moveOf(
      { kind: 'make', stage: 'spec' },
      { next: 'The answer is written, but write the plan again.' },
    );

    await work.loop('F7', 'yes', { why: 'he said so', said: 'loop it' });

    should(output.lines).eql(['&F7: loop yes (his words kept). The answer is written, but write the plan again.']);
  });

  it('should say how to end the rounds that still run, with the real id, and nothing when none does', async () => {
    const { gateway, output, work } = controller();
    gateway.reply = moveOf({ kind: 'make', stage: 'work' }, { rounds: 'running' });
    await work.loop('F7', 'no', { why: 'he said so', said: 'no loop' });
    gateway.reply = moveOf({ kind: 'make', stage: 'work' }, { rounds: 'not-known' });
    await work.loop('F7', 'no', { why: 'one wording' });
    gateway.reply = moveOf({ kind: 'make', stage: 'spec' }, { route: 'spec', rounds: 'running' });
    await work.triage('F7', { ...FLAGS, loop: 'no', loopWhy: 'one wording' });
    gateway.reply = moveOf({ kind: 'make', stage: 'work' });
    await work.loop('F7', 'no', { why: 'one wording' });

    const end = 'them now with `fy round stop F7`, then build it yourself.';
    should(output.lines[0]).equal(`&F7: loop no (his words kept). Its rounds still run: end ${end}`);
    should(output.lines[1]).equal(`&F7: loop no. If its rounds still run, end ${end}`);
    should(output.lines[2]).endWith(`<stage>\`. Its rounds still run: end ${end}`);
    should(output.lines[3]).equal('&F7: loop no.');
  });

  it('should print what the daemon answered with --json', async () => {
    const { output, work } = controller();

    await work.loop('F7', 'no', { why: 'one wording', json: true });

    should(JSON.parse(output.lines[0] ?? '')).have.properties(['task', 'made']);
  });

  it('should refuse an answer that is no yes or no, and one without a why or with a blank one', async () => {
    const { gateway, work } = controller();

    should(await refusal(work.loop('F7', 'maybe', { why: 'who knows' }))).containEql('say yes or no: fy task loop F7');
    should(await refusal(work.loop('F7', 'yes', {}))).containEql('say why: --why');
    should(await refusal(work.loop('F7', 'no', { why: '  ' }))).containEql('say why: --why');

    should(gateway.triages).be.empty();
  });
});

describe('WorkController.stage', () => {
  it('should send the stage, trimmed, with why, and say where the task is and in which lane', async () => {
    // Arrange
    const { gateway, output, work } = controller();
    gateway.reply = moveOf({ kind: 'make', stage: 'spec' });

    // Act
    await work.stage('F7', ' spec ', { ...STAGE_FLAGS, reason: 'clear' });

    // Assert
    should(gateway.stages[0]).eql({ id: 'F7', request: { stage: 'spec', reason: 'clear' } });
    should(output.lines[0]).match(/&F7 is at spec/u);
  });

  it('should record a clear discovery from --clear and --settle, and settle alone', async () => {
    // Arrange
    const { gateway, work } = controller();

    // Act
    await work.stage('F7', 'discovery', { settle: ['a'], clear: true });
    await work.stage('F7', 'discovery', { settle: ['b'] });

    // Assert
    should(gateway.stages.map(call => call.request)).eql([
      { stage: 'discovery', discovery: { outcome: { outcome: 'clear' }, settle: ['a'] } },
      { stage: 'discovery', discovery: { settle: ['b'] } },
    ]);
  });

  it('should read what discovery found from a file, and refuse a file together with flags, or an unreadable one', async () => {
    // Arrange
    const { gateway, work } = controller({
      'd.yaml': 'outcome:\n  outcome: fanned-out\n  children: [F8]\n',
      'blank.yaml': ' ',
    });

    // Act
    await work.stage('F7', 'discovery', { ...STAGE_FLAGS, discoveryFile: 'd.yaml', json: true });
    const both = await refusal(work.stage('F7', 'discovery', { settle: [], discoveryFile: 'd.yaml', clear: true }));
    const blank = await refusal(work.stage('F7', 'discovery', { ...STAGE_FLAGS, discoveryFile: 'blank.yaml' }));

    // Assert
    should(gateway.stages[0]?.request).eql({
      stage: 'discovery',
      discovery: { outcome: { outcome: 'fanned-out', children: ['F8'] } },
    });
    should(both).match(/either as --discovery-file or as --clear/u);
    should(blank).match(/empty/u);
  });

  it('should refuse a stage that is not one and an empty stage before any call', async () => {
    // Arrange
    const { gateway, work } = controller();

    // Act
    const wrong = await refusal(work.stage('F7', 'sideways', STAGE_FLAGS));
    const empty = await refusal(work.stage('F7', '  ', STAGE_FLAGS));

    // Assert
    should(wrong).match(/stage/u);
    should(empty).match(/name the stage to move to: fy task stage F7 <stage>/u);
    should(gateway.stages).eql([]);
  });
});

describe('ClientWorkGateway', () => {
  it('should call the two routes with the task in the path and read the task back from either spelling', async () => {
    // Arrange
    const calls: { route: string; init: unknown }[] = [];
    const answered = moveOf({ kind: 'make', stage: 'spec' }, { route: 'spec' });
    const { card, ...rest } = answered;
    const client = {
      call: async (route: string, init: unknown) => {
        calls.push({ route, init });
        return route.endsWith('/triage') ? { ...rest, task: card } : answered;
      },
    } as unknown as PluginClient;
    const gateway = new ClientWorkGateway(client);

    // Act
    const triaged = await gateway.triage('F7', { triage: {} as never });
    const staged = await gateway.stage('F7', { stage: 'spec' });

    // Assert
    should(calls.map(call => call.route)).eql([
      'POST /v1/board/tasks/:taskId/triage',
      'POST /v1/board/tasks/:taskId/stage',
    ]);
    should(calls[1]?.init).eql({ params: { taskId: 'F7' }, body: { stage: 'spec' } });
    should(triaged.card.id).equal('F7');
    should(staged.card.id).equal('F7');
  });
});

describe('WorkController.answer and unknown', () => {
  const FOUND = { next: [] as readonly string[] };

  it('should send the answer with its next tasks, and say what was made and what is still open', async () => {
    const { gateway, output, work } = controller();
    const reply = moveOf(
      { kind: 'find-out', stage: 'done' },
      { made: [{ id: 'F8' }], next: 'Each is triaged by itself.' },
    );
    gateway.reply = { ...reply, card: { ...reply.card, goesOn: { open: 1, total: 1 } } };

    await work.answer('&f7', {
      text: 'It is the pictures.',
      next: ['Make | Small pictures | the list | loads small ones'],
    });

    should(gateway.answers).eql([
      {
        id: 'F7',
        request: {
          answer: 'It is the pictures.',
          next: [{ kind: 'make', title: 'Small pictures', change: 'the list | loads small ones' }],
        },
      },
    ]);
    should(output.lines).eql([
      '&F7 is answered and done. New next task: &F8. It goes on: 1 of 1 next tasks open.\nEach is triaged by itself.',
    ]);
  });

  it('should read the answer from a file, and refuse a file beside the flags', async () => {
    const files = {
      'a.yaml':
        'answer: It is the pictures.\nnext:\n  - kind: watch\n    title: List stays fast\n    change: looks each day\n',
    };
    const { gateway, work } = controller(files);
    gateway.reply = moveOf({ kind: 'find-out', stage: 'done' });
    await work.answer('F7', { ...FOUND, file: 'a.yaml' });
    should(gateway.answers[0]?.request).match({ answer: 'It is the pictures.', next: [{ kind: 'watch' }] });
    await should(work.answer('F7', { ...FOUND, file: 'a.yaml', text: 'x' })).rejectedWith(/not both/u);
  });

  it('should refuse an answer with nothing in it and a next task with a part missing, before any call', async () => {
    const { gateway, work } = controller();
    await should(work.answer('F7', FOUND)).rejected();
    await should(work.answer('F7', { text: 'x', next: ['make | Small pictures'] })).rejectedWith(/is not a next task/u);
    should(gateway.answers).be.empty();
  });

  it('should send a question, and refuse an empty one', async () => {
    const { gateway, output, work } = controller();
    gateway.reply = moveOf({ kind: 'make', stage: 'work' }, { next: '&F8 is the Discovery.' });
    await work.unknown('F7', 'Which key does the printer use?', { size: 'small' });
    should(gateway.unknowns).eql([
      { id: 'F7', request: { question: 'Which key does the printer use?', size: 'small' } },
    ]);
    should(output.lines).eql(['&F8 is the Discovery.']);
    await should(work.unknown('F7', ' ', {})).rejectedWith(/ask the question/u);
  });
});
