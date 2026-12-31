import { describe, it } from 'bun:test';
import should from 'should';
import type { PluginClient } from '@ferretry/kernel/manifest';
import type { WorkSpecResponse } from '../../../contract/index.ts';
import { CliInputError } from '../../../cli/lib/errors.ts';
import { ClientSpecGateway, SpecController } from '../../../cli/lib/spec-commands.ts';
import { boardTask, taskResponse } from './fixtures.ts';
import { CapturingOutput } from './related-fixtures.ts';

const answerOf = (
  state: WorkSpecResponse['approval']['state'],
  extra: Partial<WorkSpecResponse> = {},
  work: unknown = { kind: 'make', stage: 'spec', spec: { version: 3, bytes: 1 } },
): WorkSpecResponse => ({
  ...taskResponse(boardTask({ id: 'F7', work: work as never })),
  made: [],
  retriage: [],
  approval: {
    state,
    approver: state === 'waiting-lead' ? 'lead' : 'owner',
    reasons: [{ code: 'owner-idea', text: 'his idea' }],
  },
  ...extra,
});

class FakeSpec {
  readonly calls: { verb: string; id: string; request: unknown }[] = [];
  answer: WorkSpecResponse = answerOf('waiting-owner');
  async write(id: string, request: unknown) {
    this.calls.push({ verb: 'write', id, request });
    return this.answer;
  }
  async approve(id: string, request: unknown) {
    this.calls.push({ verb: 'approve', id, request });
    return this.answer;
  }
  async note(id: string, text: string) {
    this.calls.push({ verb: 'note', id, request: text });
  }
  async supersede(id: string, request: unknown) {
    this.calls.push({ verb: 'supersede', id, request });
    return this.answer;
  }
  list: { lines: string[]; total: number; cut: number } | null = {
    lines: ['&F2 · ready · Badge colour'],
    total: 1,
    cut: 0,
  };
  async openWork(id: string, all: boolean) {
    this.calls.push({ verb: 'openWork', id, request: all });
    return this.list;
  }
}

const controller = (files: Record<string, string> = {}) => {
  const gateway = new FakeSpec();
  const output = new CapturingOutput();
  const spec = new SpecController({
    gateway,
    output,
    binary: 'fy',
    files: {
      readText: async path => {
        const text = files[path];
        if (text === undefined) throw new CliInputError(`no such file ${path}`);
        return text;
      },
    },
  });
  return { gateway, output, spec };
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

describe('SpecController.spec', () => {
  it('should print the template of a kind and write nothing', async () => {
    const { gateway, output, spec } = controller();

    await spec.spec('', { template: 'make' });

    should(gateway.calls).have.length(0);
    should(output.lines.join('\n')).containEql('## Goal');
  });

  it('should refuse a template kind that is not one, a missing task and a missing file', async () => {
    const { spec } = controller();

    should(await refusal(spec.spec('', { template: 'poem' }))).containEql('discovery | make | act | watch');
    should(await refusal(spec.spec('', {}))).containEql('name the task');
    should(await refusal(spec.spec('&f7', {}))).containEql('--file');
  });

  it('should write the file as the spec and say where approval stands', async () => {
    const { gateway, output, spec } = controller({ 'spec.md': '## Goal\n\nx\n' });

    await spec.spec('&f7', { file: 'spec.md' });

    should(gateway.calls[0]).eql({ verb: 'write', id: 'F7', request: { markdown: '## Goal\n\nx\n' } });
    should(output.lines[0]).containEql('spec version 3 written: waiting for the owner');
    // The Board does not try a failed question again: then the ferret asks, or nobody ever does.
    should(output.lines[0]).containEql(
      'Only if the history in `fy task show F7` says that this question could not be raised',
    );
    should(output.lines[0]).containEql('ask the owner yourself');
    // Whether the owner sees it is the daemon's to say, on the next line: nothing here says that they do.
    should(output.lines[0]).not.containEql('question is up');
  });

  it('should put the next step on a line of its own, after a plan and after a yes, when the daemon names one', async () => {
    const { gateway, output, spec } = controller({ 'spec.md': 'x' });
    const next = 'Now start the rounds of &F7 and build nothing yourself: fy round start F7 …';
    gateway.answer = answerOf('approved', { next }, { kind: 'make', stage: 'work' });

    await spec.spec('F7', { file: 'spec.md' });
    await spec.approve('F7', {});

    for (const line of output.lines) should(line.split('\n').at(-1)).equal(next);
    should(output.lines).have.length(2);
  });

  it('should say a spec that needs no yes is approved and the task has moved on, and name the lead’s yes', async () => {
    const { gateway, output, spec } = controller({ 'spec.md': 'x' });
    gateway.answer = answerOf(
      'approved',
      { approval: { state: 'approved', approver: 'none', reasons: [] } },
      { kind: 'make', stage: 'work' },
    );
    await spec.spec('F7', { file: 'spec.md' });
    gateway.answer = answerOf('approved', {}, { kind: 'make', stage: 'work' });
    await spec.approve('F7', {});
    gateway.answer = answerOf('waiting-lead', {}, { kind: 'make', stage: 'spec' });
    await spec.spec('F7', { file: 'spec.md' });

    should(output.lines[0]).containEql('approved (it needed no yes) — the task is at work');
    should(output.lines[1]).containEql('approved — the task is at work');
    should(output.lines[2]).containEql('waiting for a yes, and the lead of the task decides who says it');
  });

  it('should print the answer as JSON on request', async () => {
    const { output, spec } = controller({ 'spec.md': 'x' });

    await spec.spec('F7', { file: 'spec.md', json: true });
    await spec.approve('F7', { json: true });
    await spec.supersede('F7', { words: 'w', json: true });

    for (const line of output.lines) should(JSON.parse(line)).have.property('task');
  });
});

describe('SpecController.approve and supersede', () => {
  it('should send the version read and refuse one that is no number', async () => {
    const { gateway, spec } = controller();

    await spec.approve('F7', { version: '4' });
    should(gateway.calls[0]?.request).eql({ version: 4 });
    should(await refusal(spec.approve('F7', { version: 'x' }))).containEql('--version');
  });

  it('should write who read it, and why it is right, into the story after the yes, and nothing for empty words', async () => {
    const { gateway, spec } = controller();
    await spec.approve('F7', { note: ' Fern read it: it is small. ' });
    await spec.approve('F7', { note: ' ' });
    should(gateway.calls.map(call => call.verb)).eql(['approve', 'note', 'approve']);
    should(gateway.calls[1]?.request).eql('the yes to spec version 3: Fern read it: it is small.');
  });

  it('should send the words and the new text, list the children to re-triage and refuse empty words', async () => {
    const { gateway, output, spec } = controller({ 'new.md': 'new text' });
    gateway.answer = answerOf('waiting-owner', { retriage: [{ id: 'F8' }, { id: 'F9' }] });

    await spec.supersede('F7', { words: 'sqlite', file: 'new.md' });
    const next = 'The owner does NOT see it yet: no open item of yours names &F7.';
    gateway.answer = answerOf('waiting-owner', { next });
    await spec.supersede('F7', { words: 'again' });

    should(gateway.calls[0]?.request).eql({ words: 'sqlite', markdown: 'new text' });
    should(gateway.calls[1]?.request).eql({ words: 'again' });
    should(output.lines[0]).containEql('re-triage &F8, &F9');
    should(output.lines[1]).containEql(`no unfinished child to re-triage\n${next}`);
    should(await refusal(spec.supersede('F7', {}))).containEql('--words');
    should(await refusal(spec.supersede('F7', { words: '  ' }))).containEql('--words');
  });
});

describe('ClientSpecGateway', () => {
  it('should call the three routes with the task in the path and read either spelling of the answer', async () => {
    const calls: { route: string; init: unknown }[] = [];
    const answered = answerOf('waiting-owner');
    const { card, ...rest } = answered;
    const client = {
      call: async (route: string, init: unknown) => {
        calls.push({ route, init });
        return route.startsWith('PUT') ? { ...rest, task: card } : answered;
      },
    } as unknown as PluginClient;
    const gateway = new ClientSpecGateway(client);

    const written = await gateway.write('F7', { markdown: 'x' });
    const approved = await gateway.approve('F7', {});
    const superseded = await gateway.supersede('F7', { words: 'w' });
    await gateway.note('F7', 'why');

    should(calls.map(call => call.route)).eql([
      'PUT /v1/board/tasks/:taskId/spec',
      'POST /v1/board/tasks/:taskId/spec/approve',
      'POST /v1/board/tasks/:taskId/supersede',
      'POST /v1/board/tasks/:taskId',
    ]);
    should(calls[3]?.init).eql({ params: { taskId: 'F7' }, body: { action: 'note', text: 'why' } });
    should(calls[0]?.init).eql({ params: { taskId: 'F7' }, body: { markdown: 'x' } });
    should([written, approved, superseded].map(each => each.card.id)).eql(['F7', 'F7', 'F7']);
  });
});

describe('fy task spec --open-work', () => {
  it('prints the open work with what it is for, writes nothing and asks for the cut list only when told', async () => {
    const { gateway, output, spec } = controller();
    await spec.spec('F7', { openWork: true });
    should(gateway.calls).deepEqual([{ verb: 'openWork', id: 'F7', request: false }]);
    should(output.lines[0]).containEql('Open work of this project (1 tasks, alike ones first)');
    should(output.lines[0]).containEql('"## Fits with the open work"');
    should(output.lines[0]).containEql('&F2 · ready · Badge colour');
    await spec.spec('F7', { openWork: true, all: true });
    should(gateway.calls[1]).deepEqual({ verb: 'openWork', id: 'F7', request: true });
  });

  it('says how many it cut and the command that lists them all', async () => {
    const { gateway, output, spec } = controller();
    gateway.list = { lines: ['&F2 · ready · Badge colour'], total: 161, cut: 160 };
    await spec.spec('F7', { openWork: true });
    should(output.lines[0]).containEql(
      'cut: 160 more open tasks are not shown: `fy task spec F7 --open-work all` lists them',
    );
  });

  it('says what to write when the project has no other open task, and when the task is asked for no fit', async () => {
    const { gateway, output, spec } = controller();
    gateway.list = { lines: [], total: 0, cut: 0 };
    await spec.spec('F7', { openWork: true });
    should(output.lines[0]).containEql('write `nothing fits: no other open task`');
    gateway.list = null;
    await spec.spec('F7', { openWork: true });
    should(output.lines[1]).containEql('is asked for no fit');
  });
});

describe('fy task spec: a plan the owner said yes to before it was written', () => {
  it('says whose yes it is and what to do now; an ordinary approval stays one short line', async () => {
    // Arrange
    const { gateway, output, spec } = controller({ 'spec.md': '# Spec' });
    const text = 'the owner said "Build it" on ^A2';
    const work = { kind: 'make', stage: 'work', spec: { version: 1, bytes: 1 } };
    const approval = { state: 'approved', approver: 'owner', reasons: [{ code: 'his-press', text }] } as const;
    gateway.answer = answerOf('approved', { approval: approval as never }, work);

    // Act
    await spec.spec('F7', { file: 'spec.md' });
    await spec.approve('F7', {});

    // Assert
    should(output.lines[0]).equal(`&F7 spec version 1 written: approved — the task is at work: ${text}`);
    should(output.lines[1]).equal('&F7 spec: approved — the task is at work');
  });
});
