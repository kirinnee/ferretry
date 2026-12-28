import { describe, it } from 'bun:test';
import should from 'should';
import type { Task, TaskId } from '../../../contract/index.ts';
import {
  actorOf,
  BoardService,
  FerretTasks,
  type FerretTasksPorts,
  requireValidTask,
} from '../../../daemon/lib/board/index.ts';
import { resultWords } from '../../../daemon/lib/work/job-result.ts';
import { WorkService } from '../../../daemon/lib/work/stage-service.ts';
import { MemoryReviewMarks } from '../../support/review-marks.ts';
import { triage } from '../work/fixtures.ts';
import { boardTask, FakeFocus, FakeProjects, MemoryBoardStore, PROJECT, type ServiceWorld, world } from './support.ts';

/** A quick Discovery at work: the ferret `child` holds it, `lead` asked for it. */
const discovery = (more: Partial<Task> = {}, origin?: Task['work']['origin']): Task =>
  boardTask({
    id: 'F2',
    owner: 'lead',
    assignee: 'child',
    work: {
      kind: 'find-out',
      stage: 'work',
      triage: triage({ kind: 'find-out', quick: true }),
      ...(origin === undefined ? {} : { origin }),
    } as never,
    ...more,
  });

const build = (card: Task, tell?: FerretTasksPorts['tell']) => {
  const projects = new FakeProjects(new Map());
  const focus = new FakeFocus();
  const ports = world({ store: MemoryBoardStore.ofParts([card]), projects, focus });
  const service = new BoardService(ports);
  const work = new WorkService(
    {
      store: ports.store,
      clock: ports.clock,
      names: ports.names,
      machineId: ports.machineId,
      serial: ports.serial,
      valid: requireValidTask,
      actorOf: caller => actorOf(caller, ports.names),
      reviews: new MemoryReviewMarks(),
    },
    service,
  );
  const warnings: string[] = [];
  const told: { ferret: string; message: string; key: string; options: unknown }[] = [];
  const subject = new FerretTasks({
    board: service,
    work,
    projectBoards: projects,
    starts: { projectForStart: async () => PROJECT },
    switches: { isOn: async () => true, takesStarts: async () => true },
    projects: { nameOf: async () => 'Ferretry' },
    focus,
    diagnostics: { warn: message => warnings.push(message) },
    bin: 'fy',
    tell:
      tell ??
      (async (ferret: string, message: string, key: string, options?: unknown) =>
        void told.push({ ferret, message, key, options })),
  } as FerretTasksPorts);
  focus.focused.set('child', { id: 'F2' });
  return { subject, ports, warnings, told, focus };
};

const stored = (ports: ServiceWorld): Task => ports.store.cards.get('F2') as Task;

describe('a Discovery that a ferret says it is through with', () => {
  it('should keep it open and tell its ferret, once, to answer with what it found, when the done has no words', async () => {
    const { subject, ports, told } = build(discovery());

    await subject.signalled('child', undefined);

    should(stored(ports).work.stage).equal('work');
    should(stored(ports).work.answer).be.undefined();
    should(told).have.length(1);
    should(told[0]?.ferret).equal('child');
    should(told[0]?.message).containEql('is a Discovery and still open: it ends with what you found.');
    should(told[0]?.message).containEql('fy task answer F2 --text "<the answer>"');
    should(told[0]?.key).equal('unanswered-done-F2');
    should(told[0]?.options).deepEqual({ task: 'F2', start: true });
  });

  it('should start nobody for that when the done was one the board had missed', async () => {
    const { subject, told } = build(discovery());

    await subject.signalled('child', undefined, { still: () => true, wakes: false });

    should(told).have.length(1);
    should(told[0]?.options).deepEqual({ task: 'F2', start: false });
  });

  it('should still keep it open, and say in the log that the ferret could not be told, when the tell is refused', async () => {
    const { subject, ports, warnings } = build(discovery(), async () => {
      throw new Error('the pane is gone');
    });

    await subject.signalled('child', undefined);

    should(stored(ports).work.stage).equal('work');
    should(warnings).have.length(1);
    should(warnings[0]).containEql('has no answer: the pane is gone');
  });

  it('should tell nobody and take the words as its answer when the ferret that holds it says what it found', async () => {
    const { subject, ports, told } = build(discovery());

    await subject.signalled('child', 'It is the cache.');

    should(told).be.empty();
    should(stored(ports).work.answer?.text).containEql('It is the cache.');
  });

  it('should not take the words of a ferret that does not hold it as the answer: it stays open and its holder is not told', async () => {
    const { subject, ports, told, warnings } = build(discovery({ assignee: 'another' }));

    await subject.signalled('child', 'It is the cache.');

    should(warnings).have.length(1);
    should(warnings[0]).containEql("could not record child's done on its task: only the owner");
    should(stored(ports).history.map(event => event.type)).not.containEql('note');
    should(stored(ports).work.stage).equal('work');
    should(stored(ports).work.answer).be.undefined();
    should(told).be.empty();
  });

  it('should tell nobody when the lead that owns it says a plain done while its helper still holds it: the helper will answer', async () => {
    const { subject, ports, told, warnings, focus } = build(discovery());
    focus.focused.set('lead', { id: 'F2' });

    await subject.signalled('lead', undefined);

    should(warnings).be.empty();
    should(stored(ports).history.map(event => event.type)).containEql('note');
    should(stored(ports).work.stage).equal('work');
    should(stored(ports).work.answer).be.undefined();
    should(told).be.empty();
  });

  it('should end by a plain done, with no words, when it is the part of a plan: nobody waits for what it found', async () => {
    const { subject, ports, told, warnings } = build(discovery({}, { kind: 'part', of: 'F9' as TaskId }));

    await subject.signalled('child', undefined);

    should(warnings).be.empty();
    should(told).be.empty();
    should(stored(ports).history.map(event => event.type)).containEql('note');
    should(stored(ports).work.stage).equal('done');
  });
});

describe('what the owner reads under the title of a Discovery', () => {
  const record = (next: readonly TaskId[]) =>
    ({
      task: { id: 'F1' as TaskId, title: 'Find the slow query' },
      by: 'Nova',
      words: '',
      reviewed: false,
      answer: { next },
    }) as const;

  it('should say what was found and nothing of a loop or a review when no task came out of it', () => {
    should(resultWords(record([])).premise).equal('This is what was found.');
  });

  it('should name the tasks that came out of it', () => {
    should(resultWords(record(['F3' as TaskId, 'F4' as TaskId])).premise).equal(
      'This is what was found. Goes on in &F3, &F4.',
    );
  });
});
