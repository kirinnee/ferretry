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
  answer: WorkMoveResponse = moveOf({ kind: 'make', stage: 'triage' }, { route: 'spec' });
  failure: Error | undefined;

  async triage(id: string, request: WorkTriageRequestInput) {
    this.triages.push({ id, request });
    if (this.failure !== undefined) throw this.failure;
    return this.answer;
  }

  async stage(id: string, request: WorkStageRequestInput) {
    this.stages.push({ id, request });
    if (this.failure !== undefined) throw this.failure;
    return this.answer;
  }
}

const controller = (files: Record<string, string> = {}, agendaOff = false) => {
  const gateway = new FakeWork();
  const output = new CapturingOutput();
  const work = new WorkController({
    gateway,
    output,
    binary: 'fy',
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
    gateway.answer = moveOf({ kind: 'make', stage: 'triage' }, { route: 'discovery', made: [{ id: 'F8' }] });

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
    const said = async (work: object, card: object = {}, extra: Partial<WorkMoveResponse> = {}) => {
      const { gateway, output, work: commands } = controller();
      const answer = moveOf({ kind: 'make', stage: 'triage', ...work }, { route: 'spec', ...extra });
      gateway.answer = { ...answer, card: { ...answer.card, askedBy: 'person', parent: null, ...card } };
      await commands.triage('F7', { ...FLAGS });
      return output.lines.join('\n');
    };
    const plan =
      'Change no file yet. Write the plan now, in this same turn: `fy task stage F7 spec --reason "the plan comes before the code"`, then `fy task spec --template make > /tmp/plan-F7.md`, fill that file in, then `fy task spec F7 --file /tmp/plan-F7.md`. If it needs the owner\'s yes, the Board asks for it by itself. The answer to the last command says which: approved means go on with it now.\n';
    const again =
      'Or, if it is only minutes of work, triage it again as tiny and do it: `fy task triage F7 --kind make --size tiny --risk low`\n';
    const next = '&F7 triaged — next: spec. Move it with `fy task stage F7 <stage>`';

    should(await said({ triage: triage() })).equal(plan + again + next);
    should(await said({ triage: triage({ size: 'medium' }) })).equal(plan + again + next);
    // Not offered where a tiny task would not go straight to work: a ferret's own task, a part of another one, a risk.
    should(await said({ triage: triage() }, { askedBy: 'agent' })).equal(plan + next);
    should(await said({ triage: triage() }, { parent: { id: 'F1' } })).equal(plan + next);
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
    for (const kind of ['act', 'find-out', 'watch'])
      should(await said({ kind, triage: triage() })).equal(planOf(kind) + next);
    // Another next step has its own rules.
    should(await said({ triage: triage() }, {}, { route: 'discovery' })).startWith('&F7 triaged — next: discovery');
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
    // A refusal that is not this one stays as it was.
    gateway.failure = Object.assign(new Error('a make task is built first, then done'), { code: 'blocked-by' });
    should(await refusal(work.stage('F7', 'done', STAGE_FLAGS))).not.containEql('Write it now');
  });

  it('should say a tiny ask went to work, not "next: spec", when the answer stands at work', async () => {
    // Arrange
    const { gateway, output, work } = controller();
    gateway.answer = moveOf({ kind: 'make', stage: 'work' }, { route: 'spec' });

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
  });

  it('should say no word of an agenda or an item there while the Agenda is off: the result goes in the last message', async () => {
    const { gateway, output, work } = controller({}, true);
    gateway.answer = moveOf({ kind: 'make', stage: 'work' }, { route: 'spec' });

    await work.triage('F7', { ...FLAGS, size: 'tiny' });

    should(output.lines[0]).containEql(
      'then finish it with `fy task stage F7 done --reason "<the result in one line>"` and say the result in your last message, in plain words: the owner gets it from there',
    );
    should(output.lines[0]).not.match(/agenda|item/iu);
    should(output.lines[0]).not.containEql('shown to the owner on the task');
  });

  it('should say no word of a loop there', async () => {
    const { gateway, output, work } = controller();
    gateway.answer = moveOf({ kind: 'make', stage: 'work' }, { route: 'spec' });

    await work.triage('F7', { ...FLAGS, size: 'tiny' });

    should(output.lines[0]).endWith("Commit it yourself only where the project's or the owner's rules allow it.");
    should(output.lines[0]).not.match(/loop|round/iu);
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
      gateway.answer = {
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

  it('should print the open work after the triage line when the answer carries it, and nothing more when it does not', async () => {
    // Arrange
    const { gateway, output, work } = controller();
    gateway.answer = moveOf(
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
    gateway.answer = moveOf({ kind: 'make', stage: 'triage' });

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

describe('WorkController.stage', () => {
  it('should send the stage, trimmed, with why, and say where the task is and in which lane', async () => {
    // Arrange
    const { gateway, output, work } = controller();
    gateway.answer = moveOf({ kind: 'make', stage: 'spec' });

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
