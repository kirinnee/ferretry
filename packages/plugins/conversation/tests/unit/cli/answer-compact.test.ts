import { describe, it } from 'bun:test';
import should from 'should';
import { AnswerQuestionController, InterruptController } from '../../../cli/lib/answer/controller.ts';
import { planAnswer } from '../../../cli/lib/answer/plan.ts';
import { CompactAtController } from '../../../cli/lib/compact-at/controller.ts';
import { CommandError } from '../../../cli/lib/errors.ts';
import type { AnswerRequest, CompactAtPatch, FerretCompactAt, Question } from '../../../contract/index.ts';
import { at } from '../../support/instant.ts';

const out = (): { lines: string[]; out(line: string): void; note(line: string): void } => {
  const lines: string[] = [];
  return { lines, out: line => lines.push(line), note: line => lines.push(`note: ${line}`) };
};

const asked = (toolUseId = 'tool-1'): Question => ({
  format: 1,
  toolUseId,
  text: 'Ship it?',
  options: [{ label: 'yes' }, { label: 'no' }],
  multiple: false,
  askedAt: at('2026-11-06T09:00:00.000Z'),
});

describe('planAnswer', () => {
  it('should answer with labels against the question the ferret is waiting on', () => {
    should(planAnswer({ labels: ['yes'] }, asked())).deepEqual({ toolUseId: 'tool-1', labels: ['yes'] });
  });

  it('should drop blank labels rather than sending empty choices', () => {
    should(planAnswer({ labels: ['  ', 'no'] }, asked()).labels).deepEqual(['no']);
  });

  it('should carry a free-form Other response and a single response', () => {
    should(planAnswer({ other: 'not yet' }, asked('t'))).deepEqual({ toolUseId: 't', labels: [], other: 'not yet' });
    should(planAnswer({ responses: ['yes'] }, asked('t'))).deepEqual({
      toolUseId: 't',
      labels: [],
      responses: ['yes'],
    });
  });

  it('should refuse an answer that chose nothing, more responses than questions, and a ferret asking nothing', () => {
    should(() => planAnswer({ labels: [' '] }, asked())).throw(/provide labels/);
    should(() => planAnswer({ responses: ['a', 'b'] }, asked())).throw(/asked 1 question\(s\); pass exactly one/);
    should(() => planAnswer({ labels: ['yes'] }, undefined)).throw(/no pending question/);
  });

  it('takes one response per question of a tabbed form, and no more', () => {
    const tabbed = {
      ...asked('t'),
      more: [{ text: 'Second?', options: [{ label: 'x' }], multiple: false }],
    };
    should(planAnswer({ responses: ['a', 'b'] }, tabbed).responses).deepEqual(['a', 'b']);
    should(() => planAnswer({ responses: ['a', 'b', 'c'] }, tabbed)).throw(/asked 2 question\(s\)/);
  });
});

describe('answer and interrupt', () => {
  const gatewayOf = (sent: AnswerRequest[], question: Question | null = asked()) => ({
    question: async () => question ?? undefined,
    answer: async (_ferret: string, request: AnswerRequest) => void sent.push(request),
    interrupt: async () => undefined,
  });

  it('should read the pending question, send the answer to it and say it was answered', async () => {
    const sent: AnswerRequest[] = [];
    const output = out();
    await new AnswerQuestionController(gatewayOf(sent), output).execute('hadi', { labels: ['yes'] });
    should(sent).deepEqual([{ toolUseId: 'tool-1', labels: ['yes'] }]);
    should(output.lines).deepEqual(['hadi: answered']);
  });

  it('should send nothing when no question is waiting', async () => {
    const sent: AnswerRequest[] = [];
    await new AnswerQuestionController(gatewayOf(sent, null), out()).execute('hadi', { labels: ['yes'] }).then(
      () => should.fail(undefined, undefined, 'expected a refusal'),
      error => should(error).be.instanceOf(CommandError),
    );
    should(sent).be.empty();
  });

  it('should interrupt and print JSON on request', async () => {
    const output = out();
    const called: string[] = [];
    const gateway = { ...gatewayOf([]), interrupt: async (ferret: string) => void called.push(ferret) };
    await new InterruptController(gateway, output).execute('hadi', { json: true });
    should(called).deepEqual(['hadi']);
    should(JSON.parse(output.lines[0] ?? '')).deepEqual({ ferret: 'hadi', interrupted: true });
  });
});

describe('CompactAtController', () => {
  const reading: FerretCompactAt = { effective: 250_000, restartRequired: false, note: 'Takes effect now.' };
  const make = () => {
    const writes: CompactAtPatch[] = [];
    const gateway = {
      read: async () => reading,
      write: async (_ferret: string, change: CompactAtPatch) => {
        writes.push(change);
        return { effective: 250_000, restartRequired: true, note: 'Changed; applies at the next restart.' } as const;
      },
    };
    return { writes, gateway };
  };

  it('should read the ferret’s own size, and without one say only what the daemon says', async () => {
    const read = async (answer: FerretCompactAt) => {
      const output = out();
      await new CompactAtController({ ...make().gateway, read: async () => answer }, output).run('hadi', undefined);
      return output.lines;
    };
    should(await read({ ...reading, own: 250_000 })).deepEqual(['compact at 250k', 'Takes effect now.']);
    should(await read({ ...reading, own: 'auto', effective: 'auto' })).deepEqual([
      'compact at Auto',
      'Takes effect now.',
    ]);
    should(await read({ effective: 'auto', restartRequired: false, note: 'Its runtime decides.' })).deepEqual([
      'Its runtime decides.',
    ]);
  });

  it('should set a size, auto or inherit, and say what the daemon said', async () => {
    const { writes, gateway } = make();
    const output = out();
    const controller = new CompactAtController(gateway, output);
    await controller.run('hadi', '250k');
    await controller.run('hadi', 'auto');
    await controller.run('hadi', 'INHERIT');
    should(writes).deepEqual([{ compactAt: 250_000 }, { compactAt: 'auto' }, { compactAt: 'inherit' }]);
    should(output.lines).have.length(3);
  });

  it('should refuse an unusable value and a blank ferret before calling the daemon', async () => {
    const { writes, gateway } = make();
    const controller = new CompactAtController(gateway, out());
    await controller.run('hadi', 'soon').then(
      () => should.fail(undefined, undefined, 'expected a refusal'),
      error => should(error).be.instanceOf(CommandError),
    );
    await controller.run('  ', undefined).then(
      () => should.fail(undefined, undefined, 'expected a refusal'),
      error => should(error.message).match(/name the ferret/),
    );
    should(writes).be.empty();
  });
});
