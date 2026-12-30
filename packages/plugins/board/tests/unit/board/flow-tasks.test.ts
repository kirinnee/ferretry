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
import {
  boardTask,
  DIRECTORY,
  FakeFocus,
  FakeProjects,
  MemoryBoardStore,
  PROJECT,
  type ServiceWorld,
  world,
} from './support.ts';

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

const build = (card: Task) => {
  const projects = new FakeProjects(new Map());
  const focus = new FakeFocus();
  const ports = world({ store: MemoryBoardStore.ofParts([card]), projects, focus, helpers: DIRECTORY });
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
  const news: string[] = [];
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
    news: async (_task: Task, _key: string, line: string) => void news.push(line),
  } as FerretTasksPorts);
  focus.focused.set('child', { id: 'F2' });
  return { subject, ports, warnings, news, focus };
};

const stored = (ports: ServiceWorld): Task => ports.store.cards.get('F2') as Task;

describe('a Discovery that a ferret says it is through with', () => {
  it('should stay open when the helper that holds it says so: its words are a note, and its lead reads one line', async () => {
    const { subject, ports, news } = build(discovery());

    await subject.signalled('child', 'It is the cache.');

    should(stored(ports).work.stage).equal('work');
    should(stored(ports).work.answer).be.undefined();
    should(JSON.stringify(stored(ports).history)).containEql('It is the cache.');
    should(news).have.length(1);
    should(news[0]).containEql('says &F2 is done (next: fy task stage F2 done).');
  });

  it('should take the words of its lead as the answer', async () => {
    const { subject, ports, news, focus } = build(discovery({ assignee: 'lead' }));
    focus.focused.set('lead', { id: 'F2' });

    await subject.signalled('lead', 'It is the cache.');

    should(news).be.empty();
    should(stored(ports).work.stage).equal('done');
    should(stored(ports).work.answer?.text).containEql('It is the cache.');
  });

  it('should end by a done of its lead with no words, and the story says that none stand', async () => {
    const { subject, ports, focus } = build(discovery({ assignee: 'lead' }));
    focus.focused.set('lead', { id: 'F2' });

    await subject.signalled('lead', undefined);

    should(stored(ports).work.stage).equal('done');
    should(stored(ports).work.answer).be.undefined();
    should(JSON.stringify(stored(ports).history)).containEql('a word on what it found');
  });

  it('should not hear a ferret that does not hold it', async () => {
    const { subject, ports, news, warnings } = build(discovery({ assignee: 'another' }));

    await subject.signalled('child', 'It is the cache.');

    should(warnings).have.length(1);
    should(warnings[0]).containEql("could not record child's done on its task: only the owner");
    should(stored(ports).history.map(event => event.type)).not.containEql('note');
    should(stored(ports).work.stage).equal('work');
    should(news).be.empty();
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
