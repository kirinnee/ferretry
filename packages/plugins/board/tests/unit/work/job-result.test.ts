import { describe, it } from 'bun:test';
import should from 'should';
import type { Task, TaskId } from '../../../contract/index.ts';
import {
  closingWords,
  finishOf,
  plainWords,
  isHisJob,
  type OwnItem,
  parseResultEntry,
  resultEntry,
  type ResultRecord,
  resultWords,
  roomForResult,
  shownFrom,
  tellsResult,
  toldEarlier,
} from '../../../daemon/lib/work/job-result.ts';
import { ResultService } from '../../../daemon/lib/work/job-result-service.ts';
import { workTask } from '../../support/work.ts';
import { roadRig } from '../../support/road.ts';
import { triage } from './fixtures.ts';

const T = (minute: number): string => `2026-12-24T10:${String(minute).padStart(2, '0')}:00.000Z`;
const FERRET = { kind: 'ferret', name: 'Nova', ferret: 'nova' } as const;
const staged = (to: string, minute: number, reason: string | null = null) =>
  ({ type: 'staged', from: null, to, reason, lane: null, at: T(minute), actor: FERRET, seq: minute }) as never;
const note = (text: string, minute: number) =>
  ({ type: 'note', text, at: T(minute), actor: FERRET, seq: minute }) as never;
const TRIAGED = { type: 'triaged', at: T(0), actor: FERRET, seq: 0 } as never;
const ID = 'F1' as TaskId;

/** The owner's own tiny ask, triaged at :00, at work at :01 and built at :03. */
const job = (stage = 'built', history: readonly never[] = [staged('built', 3)], size = 'tiny'): Task =>
  workTask(
    { stage: stage as never, triage: triage({ size: size as never }) },
    {
      id: ID,
      title: 'Fix the typing mistake',
      owner: 'nova',
      assignee: null,
      parent: null,
      askedBy: 'person',
      createdAt: T(0),
      history: [TRIAGED, staged('work', 1), ...history] as never,
    },
  );

describe('from when an item of a ferret above can be the result', () => {
  it('should be the first pull request of this work, else its finish', () => {
    const pull = (minute: number, field = 'pr') =>
      ({ type: 'linked', field, value: 'x', at: T(minute), actor: FERRET, seq: minute }) as never;
    for (const [history, from] of [
      [[staged('built', 9)], T(9)],
      [[pull(3), pull(5), staged('built', 9)], T(3)],
      [[pull(3, 'branch'), staged('built', 9)], T(9)],
      [[staged('built', 9), pull(11)], T(9)],
      [[pull(3), staged('built', 5), staged('work', 6), staged('built', 9)], T(9)],
    ] as const) {
      const task = job('built', history);
      should(shownFrom(task, finishOf(task) as never)).equal(from);
    }
  });
});

describe('when a job is finished', () => {
  it('should be at its first built or done since its last work began', () => {
    should(finishOf(job())).eql({ begunAt: T(1), at: T(3) });
    should(finishOf(job('done', [staged('built', 3), staged('done', 9)]))).eql({ begunAt: T(1), at: T(3) });
    should(finishOf(job('built', [staged('built', 3), staged('work', 5), staged('built', 7)]))).eql({
      begunAt: T(5),
      at: T(7),
    });
  });
  it('should not be while it is at work, or while its loop stopped and asks', () => {
    should(finishOf(job('work', []))).be.undefined();
    should(finishOf(job('stalled', [staged('stalled', 3)]))).be.undefined();
  });
  it('should fall back to when the task was made, and be nothing without a move', () => {
    const bare = { ...job(), history: [staged('done', 4)] as never };
    should(finishOf(bare)).eql({ begunAt: T(0), at: T(4) });
    should(finishOf({ ...bare, history: [] })).be.undefined();
  });
  it('should name one entry per finish and read back only its own', () => {
    const entry = resultEntry(ID, { begunAt: T(1), at: T(3) });
    should(entry).equal(`result:F1:${String(Date.parse(T(3)))}`);
    should(parseResultEntry(entry)).equal('F1');
    should(parseResultEntry('no-review:F1:v1')).be.undefined();
  });
});

describe('whose job it is', () => {
  it('should be the owner’s own triaged ask, never a helper’s, a ferret’s own or a dropped one', () => {
    should(isHisJob(job())).be.true();
    should(isHisJob({ ...job(), parent: { id: 'F9' } as never })).be.false();
    should(isHisJob({ ...job(), askedBy: 'ferret' } as never)).be.false();
    should(isHisJob({ ...job(), dropped: { at: T(4) } as never })).be.false();
    should(isHisJob({ ...job(), history: [staged('built', 3)] as never })).be.false();
  });
});

describe('the words', () => {
  const finish = { begunAt: T(1), at: T(3) };
  it('should be the ferret’s own: its done, else its last line, else the reason of its move', () => {
    const task = job('built', [staged('built', 3, 'the word is right now'), note('done: fixed the word "recieve"', 4)]);
    should(closingWords(task, finish, 'All good.')).equal('fixed the word "recieve"');
    should(closingWords(job('built', [staged('built', 3, 'the word is right now')]), finish, ' All good. ')).equal(
      'All good.',
    );
    should(closingWords(job('built', [staged('built', 3, 'the word is right now')]), finish, ' ')).equal(
      'the word is right now',
    );
    should(closingWords(job(), finish, undefined)).equal('');
    should(closingWords({ history: [] }, finish, undefined)).equal('');
  });
  it('should not take a done from before this work', () => {
    const task = { ...job(), history: [note('done: something older', 0), staged('work', 1)] as never };
    should(closingWords(task, finish, undefined)).equal('');
  });
  it('should say who says it, and warn of nothing', () => {
    const record: ResultRecord = { task: job(), by: 'Nova', words: 'Its checks ran: 3 of 3 passed.', reviewed: false };
    should(resultWords(record)).eql({
      premise: 'Finished without a loop.',
      context: 'Nova says: Its checks ran: 3 of 3 passed.',
    });
    should(JSON.stringify(resultWords(record))).not.match(/review|nobody|looked/iu);
  });
  it('should put a short text on the card exactly as written: code, names, lists and all', () => {
    const words = [
      '## Done',
      'Run `__init__.py` and `src/**/*.ts`:',
      '```sh',
      'bun test',
      '```',
      '- one',
      '- two',
    ].join('\n');
    should(plainWords(words)).eql(words);
    const record: ResultRecord = { task: job(), by: 'Nova', words, reviewed: false };
    should(resultWords(record).context).eql('Nova says:\n\n' + words);
  });
  it('should cut a long text at a sentence, keep its true warnings from the END, and say it was cut', () => {
    const steps = Array.from(
      { length: 30 },
      (_, at) => 'Step ' + String(at) + ': there was no change, only a rename of the card.',
    ).join(' ');
    const words =
      steps +
      '\n' +
      '```\nconst x = 1;\n```\nWarning: real mail was never sent.\nThe old rows are deleted and cannot come back.';
    const shown = plainWords(words, 600);
    should(shown.length).be.belowOrEqual(600);
    should(shown).containEql('Warning: real mail was never sent.');
    should(shown).containEql('The old rows are deleted and cannot come back.');
    should(shown).containEql('Shortened. Its full words are longer.');
    // The warnings stand FIRST under one line that says where they come from; then the head, cut at a sentence.
    should(shown.startsWith('Read first, from further down:\n- ')).be.true();
    should(shown.indexOf('Warning: real mail')).be.below(shown.indexOf('Step 0'));
    should(shown.split('Warning: real mail was never sent.')).have.length(2);
    should(
      shown
        .split('\n')
        .find(line => line.startsWith('Step 0'))
        ?.endsWith('.'),
    ).be.true();
    should(shown).not.containEql('const x');
  });
  it('should show a long paragraph with its warning last once, not its beginning twice, and keep couldn\u2019t and cannot', () => {
    const lead = 'The card shows the time in the corner now. ';
    const words =
      lead.repeat(60) +
      'I couldn\u2019t check the real mail. This cannot run on the old box. I did not test the phone.';
    const shown = plainWords(words, 500);
    should(shown.split('The card shows the time in the corner now.').length - 1).be.below(14);
    should(shown).containEql('I couldn\u2019t check the real mail.');
    should(shown).containEql('This cannot run on the old box.');
    should(shown).containEql('I did not test the phone.');
    should(shown).match(/\n- I couldn\u2019t/u);
  });
  it('should keep a line that warns inside a block of code, say where code was left out, and never eat what follows an unclosed block', () => {
    const filler = 'A plain sentence of the report. '.repeat(50);
    const closed = plainWords(
      filler + '\n```\nWARNING: 3 rows were deleted and cannot come back\nrm -rf x\n```\nBye.',
      500,
    );
    should(closed).containEql('Code left out here.');
    should(closed).containEql('WARNING: 3 rows were deleted and cannot come back');
    should(closed).not.containEql('rm -rf');
    const open = plainWords(filler + '\n```\nnever closed\nThe real mail was never sent.', 500);
    should(open).containEql('The real mail was never sent.');
  });
  it('should keep the LAST warning when the room is short, and show them in the order of the text', () => {
    const lead = 'The card shows the time in the corner now. '.repeat(70);
    const long = (word: string): string => `${word} ${'x'.repeat(100)} and it cannot be undone.`;
    const words = `${lead}\n${long('First')}\n${long('Second')}\n${long('Third')}\nThe old rows are deleted and cannot come back.\nI did not test real mail.`;
    const shown = plainWords(words, 700);
    should(shown.length).be.belowOrEqual(700);
    should(shown).containEql('I did not test real mail.');
    should(shown).containEql('The old rows are deleted and cannot come back.');
    should(shown.indexOf('The old rows')).be.below(shown.indexOf('I did not test real mail.'));
    // Warnings first: they stand before the beginning of the text, and "Shortened." stays last.
    should(shown.indexOf('I did not test real mail.')).be.below(shown.indexOf('The card shows the time'));
    should(shown.endsWith('Shortened. Its full words are longer.')).be.true();
  });
  it('should cut a long list without full stops at a line, show all of a text that fits once its code is left out, and put no second mark on a list warning', () => {
    const list = Array.from({ length: 80 }, (_, at) => `- changed part ${String(at)} of the card`).join('\n');
    const shown = plainWords(list, 400);
    should(shown.split('\n')[0]).match(/^- changed part \d+ of the card$/u);
    should(shown).not.match(/- changed part \d+ of th$/mu);
    const fits = 'Intro line.\n' + '```' + '\n' + 'const x = 1;\n'.repeat(40) + '```' + '\nBye.';
    should(plainWords(fits, 200)).eql('Intro line.\nCode left out here.\nBye.');
    const warned = plainWords(list + '\n- Real mail was not sent', 400);
    should(warned).containEql('\n- Real mail was not sent');
    should(warned).not.containEql('- - Real mail');
  });
  it('should keep a list of points apart from the lines above it, and call those lines by a word that is true for a plain "only" too', () => {
    const list = Array.from({ length: 80 }, (_, at) => `- changed part ${String(at)} of the card`).join('\n');
    const shown = plainWords(`${list}\nThere is only a rename left.\n- Real mail was not sent`, 700);
    const lines = shown.split('\n');
    should(lines[0]).equal('Read first, from further down:');
    // An empty line and "From the start:" stand between the lines above and the list, so markdown cannot make ONE list of both.
    should(shown).containEql('\n\nFrom the start:\n\n- changed part 0 of the card');
    should(shown).containEql('There is only a rename left.');
    // The line that really warns stands on top of the plain "only" one, though it comes first in the text only by chance.
    should(shown.indexOf('Real mail was not sent')).be.below(shown.indexOf('There is only a rename left.'));
    should(shown.length).be.belowOrEqual(700);
  });
  it('should show the part around the warning word of a long warning sentence, not its first characters', () => {
    const lead = 'A plain sentence of the report. '.repeat(60);
    const warning = `${'Word '.repeat(60)}but the old rows cannot come back ${'after '.repeat(60)}end.`;
    const shown = plainWords(`${lead}\n${warning}`, 1000);
    should(shown).containEql('cannot come back');
    should(shown).containEql('… ');
    should(shown.length).be.belowOrEqual(1000);
    // A long sentence whose only mark is a weak word is cut around it too; one with no mark at all is cut at its start.
    const weak = plainWords(`${lead}\n${'Word '.repeat(80)}only a rename ${'after '.repeat(80)}end.`, 1000);
    should(weak).containEql('only a rename');
  });
  it('should leave a name or a path as it is in a long text, and cut nothing in a word', () => {
    const words = 'See __init__.py and src/**/*.ts. ' + 'Plain words of the report go on. '.repeat(60);
    const shown = plainWords(words, 400);
    should(shown).containEql('__init__.py');
    should(shown).containEql('src/**/*.ts');
    should(shown.split('\n')[0]?.endsWith('.')).be.true();
  });
  it('should say, when the owner asked for a loop and none could run, why, and not only that it finished without one', () => {
    const base: ResultRecord = { task: job(), by: 'Nova', words: 'Done.', reviewed: false };
    // While Loops is off: no word of a loop, whatever was asked or passed before.
    should(resultWords({ ...base, askedLoopNone: 'one-runtime', loopsOff: true }).premise).equal('It is finished.');
    should(resultWords({ ...base, reviewed: true, loopsOff: true }).premise).equal('It is finished.');
    should(resultWords({ ...base, askedLoopNone: 'one-runtime' }).premise).equal(
      'You asked for a loop. None could run: this computer has only one runtime.',
    );
    should(resultWords({ ...base, askedLoopNone: 'no-git' }).premise).equal(
      'You asked for a loop. None could run: the folder has no git.',
    );
    // A round that passed it says that, whatever was once asked.
    should(resultWords({ ...base, reviewed: true, askedLoopNone: 'no-git' }).premise).equal(
      'One other ferret reviewed it.',
    );
  });
  it('should say first that the change is not committed, in a line that fits', () => {
    const base: ResultRecord = { task: job(), by: 'Nova', words: 'Done.', reviewed: false, notCommitted: true };
    should(resultWords(base).premise).equal('The change lies in the folder, not committed. Finished without a loop.');
    for (const askedLoopNone of ['one-runtime', 'no-git', 'no-plan', 'empty-part'] as const)
      should(resultWords({ ...base, askedLoopNone }).premise.length).be.belowOrEqual(160);
  });
  it('should show the beginning of a very long last line', () => {
    const words = 'word '.repeat(2_000);
    const { context } = resultWords({ task: job(), by: 'Nova', words, reviewed: false });
    should(context).startWith('Nova says: word word');
    should(context.length).be.below(1_300);
  });
  it('should say that a round passed it, and leave out a line nobody wrote', () => {
    should(resultWords({ task: job(), by: 'Nova', words: '', reviewed: true })).eql({
      premise: 'One other ferret reviewed it.',
      context: '',
    });
  });
});

describe('an item the ferret raised itself', () => {
  const finish = { begunAt: T(1), at: T(3) };
  const item = (more: Partial<OwnItem> = {}): OwnItem => ({
    ...{ id: 'A23', words: 'Done.', offersCommit: false, tasks: [], at: T(3), open: true, gotIt: true },
    ...more,
  });
  it('should stay the result once he answered its Commit it: no second one is raised', () => {
    const pressed = { gotIt: false, open: false, offersCommit: true };
    should(tellsResult(ID, finish, item(pressed))).be.true();
    should(tellsResult(ID, finish, item({ ...pressed, tasks: ['F1'], at: T(0) }))).be.true();
    should(tellsResult(ID, finish, item({ ...pressed, tasks: ['F2'] }))).be.false();
    should(tellsResult(ID, finish, item({ ...pressed, at: T(0) }))).be.false();
  });
  it('should be the result when it names the task or was raised in this work', () => {
    should(tellsResult(ID, finish, item())).be.true();
    should(tellsResult(ID, finish, item({ tasks: ['F1'], at: T(0) }))).be.true();
    should(tellsResult(ID, finish, item({ open: false }))).be.true();
    should(tellsResult(ID, finish, item({ gotIt: false }))).be.true();
  });
  it('should not be the result when it names another task, is older, or was a question that is answered', () => {
    should(tellsResult(ID, finish, item({ tasks: ['F2'] }))).be.false();
    should(tellsResult(ID, finish, item({ at: T(0) }))).be.false();
    should(tellsResult(ID, finish, item({ gotIt: false, open: false }))).be.false();
    should(tellsResult(ID, finish, item({ tasks: ['F1'], gotIt: false, open: false }))).be.false();
  });
});

describe('a result told before the work began', () => {
  const finish = { begunAt: T(5), at: T(7) };
  const item = (more: Partial<OwnItem> = {}): OwnItem => ({
    ...{ id: 'A4', words: 'Word count added.', offersCommit: false, tasks: [], at: T(3), open: true, gotIt: true },
    ...more,
  });
  it('should have room since the finish before it, else since the task was made', () => {
    should(roomForResult(job('built', [staged('built', 7)]), finish)).equal(T(0));
    const again = [staged('built', 3), staged('work', 5), staged('built', 7)];
    should(roomForResult(job('built', again), finish)).equal(T(3));
  });
  it('should be a Got it about this task, never a question or an older one', () => {
    should(toldEarlier(ID, T(0), item())).be.true();
    should(toldEarlier(ID, T(0), item({ tasks: ['F1'], open: false }))).be.true();
    should(toldEarlier(ID, T(0), item({ tasks: ['F2'] }))).be.false();
    should(toldEarlier(ID, T(0), item({ gotIt: false }))).be.false();
    should(toldEarlier(ID, T(4), item())).be.false();
  });
  it('should be the one result when it was built by then (05a as it was), and not when that is not known', async () => {
    for (const builtBefore of [true, false]) {
      const { world, service } = rig(job('built', [staged('work', 5), staged('built', 7)]));
      world.now = Date.parse(T(7)) + 1_000;
      world.own = [item()];
      world.builtBefore = builtBefore;
      world.notCommitted = true;
      service.moved(ID);
      await ended(world, service);
      should(world.left).have.length(builtBefore ? 0 : 1);
      should(world.facts.map(fact => fact.item)).eql(builtBefore ? ['A4'] : []);
    }
  });
});

const rig = (task: Task | undefined = job()) => {
  const world = {
    task: task as Task | undefined,
    now: Date.parse(T(3)) + 1_000,
    working: true,
    /** What happens once while a task is read: after its stage was, before the answer is there. */
    meanwhile: undefined as (() => void) | undefined,
    /** What happens while a result is put on a task. */
    putMeanwhile: undefined as ((task: TaskId) => void) | undefined,
    withoutLoop: false,
    reviewed: false,
    own: [] as OwnItem[],
    /** The items of one ferret, when they differ from `own`: a lead's and its helper's. */
    ownOf: {} as Record<string, OwnItem[]>,
    /** Whether a ferret can have an item (the Agenda is on). */
    itemsOn: true,
    /** What was put on the task for the owner to read: nobody told the result. */
    left: [] as { line: string; toRead: string; key: string }[],
    /** The items the Board itself raised before it stopped doing so. */
    before: [] as string[],
    /** The tasks with something the owner has not read, and why it ended. */
    unread: [] as Task[],
    over: [] as string[],
    ...{ hears: new Set<string>(), above: {} as Record<string, readonly string[]> },
    /** Who hears news of a ferret's work when that is not the ferret itself (its interactive lead); an entry with no ferret is nobody. */
    hearer: {} as Record<string, string | undefined>,
    names: { nova: 'Nova', lumen: 'Lumen' } as Record<string, string>,
    warned: [] as string[],
    fails: false,
    /** The chat of the ferret cannot be read. */
    mute: false,
    lastWords: 'The word is right now.',
    /** The story of the tasks takes nothing and gives nothing. */
    storyFails: false,
    /** More than one task, by its number. */
    tasks: undefined as Record<string, Task> | undefined,
    scans: 0,
    finished: [] as Task[],
    scanFails: false,
    notCommitted: false as boolean | undefined,
    builtBefore: false,
    facts: [] as { item: string; line: string | undefined; offer: boolean }[],
    /** In whose name each fact was put on an item. */
    factBy: [] as string[],
  };
  const road = roadRig(world);
  const make = () => {
    const door = road.door();
    return new ResultService({
      get: async id => {
        const read = world.tasks === undefined ? world.task : world.tasks[id];
        const { meanwhile } = world;
        world.meanwhile = undefined;
        meanwhile?.();
        return read;
      },
      finished: async () => {
        world.scans += 1;
        if (world.scanFails) throw new Error('the board is busy');
        return world.finished;
      },
      now: () => world.now,
      withoutLoop: async () => world.withoutLoop,
      reviewed: async () => world.reviewed,
      notCommitted: async () => world.notCommitted,
      builtBefore: async () => world.builtBefore,
      nameOf: async ferret => world.names[ferret] ?? ferret,
      above: async ferret => world.above[ferret] ?? [],
      working: async () => world.working,
      itemsOn: () => world.itemsOn,
      lastWords: async () => {
        if (world.mute) throw new Error('the chat is gone');
        return world.lastWords;
      },
      items: {
        own: async ferret => {
          if (world.fails) throw new Error('asks is down');
          return world.ownOf[ferret] ?? world.own;
        },
        naming: async (task, ferrets, since) => {
          if (world.fails) throw new Error('asks is down');
          return ferrets
            .flatMap(ferret => world.ownOf[ferret] ?? [])
            .filter(item => item.tasks.includes(task) && (item.written ?? item.at) >= since);
        },
        known: async entry => world.before.includes(entry),
        addFact: async (ferret, item, fact) => {
          world.factBy.push(ferret);
          world.facts.push({ item, line: fact.line, offer: fact.offer !== undefined });
          return true;
        },
      },
      road: {
        look: async words => await door.look('result', words),
        hand: async word => await door.hand('said', word),
        begun: door.begun,
      },
      unread: {
        tasks: async () => {
          if (world.storyFails) throw new Error('the board is busy');
          return world.unread;
        },
        put: async (task, line, toRead, key) => {
          if (world.storyFails) throw new Error('the board is busy');
          world.left.push({ line, toRead, key });
          world.putMeanwhile?.(task);
        },
        end: async (_task, why) => void world.over.push(why),
      },
      warn: message => void world.warned.push(message),
    });
  };
  return { world, service: make(), make, sent: road.sent };
};

/** The quiet the Board keeps after a turn ends (the agenda reminder may still send the ferret to raise its own item). */
const QUIET = 30_000;
/** A turn of nova ends, the ferret is idle, and the quiet has passed: what the clock now sees. */
const ended = async (world: { working: boolean; now: number }, service: ResultService): Promise<void> => {
  await service.turnEnded('nova');
  world.working = false;
  world.now += QUIET + 1_000;
  await service.tidy();
};

const TEN = 10 * 60_000;
const ENTRY = `result:F1:${String(Date.parse(T(3)))}`;
const itsItem = (over: Partial<OwnItem> = {}): OwnItem => ({
  ...{ id: 'A23', words: 'Done.', offersCommit: false, tasks: ['F1'], at: T(3), open: true, gotIt: true },
  ...over,
});

describe('a result nobody told: the one ferret that hears it, then the task, and never an item of the Board', () => {
  /** Nova runs, or may be started; Lumen is above it. */
  const reachable = (task?: Task) => {
    const it = rig(task);
    it.world.hears.add('nova').add('lumen');
    it.world.above['nova'] = ['lumen'];
    it.service.moved(ID);
    return it;
  };
  it('should tell the ferret once, and say what to do and who is asked next', async () => {
    const { world, service, sent } = reachable();
    await ended(world, service);
    await service.tidy();
    await service.tidy();
    should(sent).have.length(1);
    should(sent[0]).containEql({ to: 'nova' });
    should(sent[0]?.text).equal(
      '&F1 is finished, and no item of yours tells the owner. Put the result on an item that names &F1 (its links, or its words) as you would for anything the owner should read. If none does in 10 minutes, it goes to the ferret above you, and with none left it stands on the task.',
    );
    should(world.left).eql([]);
  });
  it('should tell its interactive lead, and nobody else, when the ferret wrote nothing at its end', async () => {
    const { world, service, sent } = reachable();
    world.hearer['nova'] = 'lumen';
    world.lastWords = '';
    await ended(world, service);
    should(sent.map(each => each.to)).eql(['lumen']);
    should(sent[0]?.text).endWith('Nova wrote nothing at its end: look at &F1.');
  });
  it('should give the answer of a question, not its last words', async () => {
    const answer = { text: 'The tent is dry.', at: T(3) };
    const { world, service, sent } = reachable({
      ...job(),
      work: { ...job().work, kind: 'find-out', answer },
    } as unknown as Task);
    world.hearer['nova'] = 'lumen';
    await ended(world, service);
    should(sent[0]?.text).endWith("Nova's last words: The tent is dry.");
    world.now += TEN;
    await service.tidy();
    should(world.left[0]?.toRead).containEql('The tent is dry.');
    should(world.left[0]?.toRead).not.containEql('The word is right now.');
  });
  it('should put it on the task when its ferret did nothing in ten minutes, and ask nobody above it', async () => {
    const { world, service, sent } = reachable();
    await ended(world, service);
    world.now += TEN - 1_000;
    await service.tidy();
    should([sent.length, world.left]).eql([1, []]);
    world.now += 2_000;
    await service.tidy();
    await service.tidy();
    should(sent.map(each => each.to)).eql(['nova']);
    should(world.left).eql([
      {
        line: 'Nova finished it, and no ferret told you the result.',
        toRead: 'Finished without a loop.\n\nNova says: The word is right now.',
        key: ENTRY,
      },
    ]);
  });
  it('should be through with an item of its own raised in those ten minutes', async () => {
    const { world, service, sent } = reachable();
    await ended(world, service);
    world.own = [itsItem()];
    world.now += TEN + 1_000;
    await service.tidy();
    world.own = [];
    world.now += TEN;
    await service.tidy();
    should([sent.length, world.left]).eql([1, []]);
  });
  it('should be through with an item of its lead that names the task, and not with one that does not', async () => {
    for (const [item, left] of [
      [itsItem({ by: 'lumen', at: T(20) }), 0],
      [itsItem({ by: 'lumen', at: T(20), tasks: [] }), 1],
    ] as const) {
      const { world, service, sent } = reachable();
      await ended(world, service);
      world.ownOf = { lumen: [item] };
      world.now += TEN;
      await service.tidy();
      should(world.left).have.length(left);
      should(sent.map(each => each.to)).eql(['nova']);
    }
  });
  it('should take a Got it of its lead for the result only when it was written since the job was finished, also when it names the task', async () => {
    const over = Date.parse(finishOf(job())?.at ?? '');
    const when = (ms: number): string => new Date(ms).toISOString();
    for (const [times, told] of [
      [{ at: when(over - 1) }, 1],
      [{ at: when(over) }, 0],
      [{ at: when(over - 1), written: when(over) }, 0],
      [{ at: when(over - 2), written: when(over - 1) }, 1],
    ] as const) {
      const { world, service, sent } = reachable();
      world.task = { ...job(), createdAt: T(0) };
      world.ownOf = { nova: [], lumen: [itsItem({ by: 'lumen', ...times })] };
      await ended(world, service);
      should(sent).have.length(told);
    }
  });
  it('should take a Got it from before the work, when it was built by then, of the ferret itself and never of its lead', async () => {
    for (const [ferret, told] of [
      ['nova', 0],
      ['lumen', 1],
    ] as const) {
      const { world, service, sent } = reachable();
      world.builtBefore = true;
      world.ownOf = { nova: [], [ferret]: [itsItem({ by: ferret, at: T(0) })] };
      await ended(world, service);
      should(sent).have.length(told);
    }
  });
  it('should put it on the task at once when its one hearer cannot hear: nobody above it is asked in its place', async () => {
    const { world, service, sent } = reachable();
    world.hears.delete('nova');
    await ended(world, service);
    should([sent, world.left.length]).eql([[], 1]);
    // The rule names nobody for it (a ferret with no interactive lead and no lead at all): the same.
    const unheard = reachable();
    unheard.world.hearer['nova'] = undefined;
    await ended(unheard.world, unheard.service);
    should([unheard.sent, unheard.world.left.length]).eql([[], 1]);
    const alone = rig();
    alone.service.moved(ID);
    await ended(alone.world, alone.service);
    should([alone.sent, alone.world.left.length]).eql([[], 1]);
  });
  it('should ask nobody twice over a restart, and go on where it was, also long after the job ended', async () => {
    const { world, service, sent, make } = reachable();
    await ended(world, service);
    world.finished = [job()];
    await make().tidy();
    should(sent).have.length(1);
    world.now += TEN;
    await make().tidy();
    await make().tidy();
    should(sent.map(each => each.to)).eql(['nova']);
    should(world.left).have.length(1);
    // The computer was off over the night: what was on its way arrives, and what he read since is not put there again.
    world.now += 14 * 60 * 60_000;
    await make().tidy();
    should(world.left).have.length(1);
    await make().tidy();
    should(world.left).have.length(1);
    should(sent).have.length(1);
  });
  it('should say one message for all the results of one ferret', async () => {
    const { world, service, sent } = reachable();
    const get = world.task as Task;
    service.moved('F2' as TaskId);
    world.tasks = { F1: get, F2: { ...get, id: 'F2' as TaskId } };
    await ended(world, service);
    should(sent).have.length(1);
    should(sent[0]?.text).startWith('There is more than one thing to look at:\n- &F1 is finished');
    should(sent[0]?.text).containEql('\n- &F2 is finished');
    // Each of the two stands on its own task when its ferret did nothing, and nobody above it is told of either.
    world.now += TEN;
    await service.tidy();
    should([sent.length, world.left.length]).eql([1, 2]);
  });
  it('should stop when the task is dropped, or at work again, meanwhile', async () => {
    for (const now of [
      { ...job(), dropped: { reason: 'Not needed', at: T(9) } } as Task,
      job('work', [staged('work', 9)]),
    ]) {
      const { world, service, sent } = reachable();
      await ended(world, service);
      world.task = now;
      world.now += TEN;
      await service.tidy();
      world.now += TEN;
      await service.tidy();
      should([sent.length, world.left]).eql([1, []]);
    }
  });
  it('should ask about the commit in the words to the ferret, and say it on the task at the end', async () => {
    const { world, service, sent } = reachable();
    world.notCommitted = true;
    world.above = {};
    await ended(world, service);
    should(sent[0]?.text).containEql(
      'Its change lies in the folder, not committed: ask the owner on the same item whether to commit it or to leave it.',
    );
    world.now += TEN;
    await service.tidy();
    should(world.left[0]?.toRead).startWith('The change lies in the folder, not committed. Finished without a loop.');
  });
  it('should leave a finish alone that the Board raised its own item for before this rule', async () => {
    const { world, service, sent } = reachable();
    world.before = [ENTRY];
    await ended(world, service);
    world.now += 3 * TEN;
    await service.tidy();
    should([sent, world.left]).eql([[], []]);
  });
  it('should go to the task at once with the Agenda off: no ferret can raise an item', async () => {
    const { world, service, sent } = reachable();
    world.itemsOn = false;
    await ended(world, service);
    should([sent, world.left.length]).eql([[], 1]);
  });
  it('should come again when it could not be put there, and say why', async () => {
    const { world, service } = rig();
    world.mute = true;
    service.moved(ID);
    await ended(world, service);
    should(world.warned).have.length(1);
    should(world.warned[0]).containEql('the chat is gone');
    world.mute = false;
    await service.tidy();
    should(world.left).have.length(1);
  });
});

describe('what the owner has not read on a task', () => {
  const NOBODY = 'Nova finished it, and no ferret told you the result.';
  const marked = (over: object = {}): Task =>
    ({
      ...job(),
      worldBlocks: [{ kind: 'unread-result', on: null, freedBy: 'by-hand', since: T(20), note: NOBODY }],
      ...over,
    }) as unknown as Task;
  const why = async (task: Task, item?: OwnItem): Promise<readonly string[]> => {
    const { world, service } = rig();
    world.unread = [task];
    world.ownOf = item === undefined ? {} : { nova: [item] };
    await service.tidy();
    return world.over;
  };
  it('should stay while nobody told him', async () => {
    should(await why(marked())).eql([]);
    should(await why(marked(), itsItem({ at: T(2) }))).eql([]);
    should(await why(marked(), itsItem({ at: T(25), tasks: [] }))).eql([]);
  });
  it('should end with an item that tells the result, a drop, and new work on it', async () => {
    should(await why(marked(), itsItem({ at: T(25) }))).eql(['an item tells the owner']);
    should(await why(marked({ dropped: { reason: 'x', at: T(30) } }))).eql(['the task was dropped']);
    should(await why({ ...job('work', [staged('work', 30)]), worldBlocks: marked().worldBlocks } as Task)).eql([
      'the task is at work again',
    ]);
    should(await why(job())).eql([]);
  });
  it('should stay with anything else beside it, as words of theirs that no ferret read, until it was read or the task is dropped', async () => {
    for (const [task, over] of [
      [marked(), []],
      [{ ...job('work', [staged('work', 30)]), worldBlocks: marked().worldBlocks } as Task, []],
      [marked({ dropped: { reason: 'x', at: T(30) } }), ['the task was dropped']],
    ] as const) {
      const { world, service } = rig();
      const blocks = (task.worldBlocks ?? []).map(block => ({
        ...block,
        note: 'There is more than one thing to read.',
      }));
      world.unread = [{ ...task, worldBlocks: blocks } as Task];
      world.ownOf = { nova: [itsItem({ at: T(25) })] };
      await service.tidy();
      should(world.over).eql([...over]);
    }
  });
  it('should be asked again when it cannot be read', async () => {
    const { world, service } = rig();
    world.unread = [marked()];
    world.fails = true;
    await service.tidy();
    should(world.warned).have.length(1);
    should(world.over).eql([]);
    world.fails = false;
    world.storyFails = true;
    await service.tidy();
    should(world.warned[1]).equal('the tasks with a result nobody read were not looked at: the board is busy');
  });
});

describe('a task a helper holds: only a lead may raise an item', () => {
  const held = (): Task => ({ ...job(), assignee: 'helper' }) as Task;
  it('should settle on the lead’s item that names the task: no word to anybody', async () => {
    const { world, service, sent } = rig(held());
    world.hears.add('helper');
    world.ownOf = { helper: [], nova: [itsItem()] };
    service.moved(ID);
    await ended(world, service);
    world.now += 11 * 60_000;
    await service.tidy();
    should([sent, world.left]).eql([[], []]);
  });
  it('should not take an item of the lead that names no task, or another one, as the result of this one', async () => {
    for (const tasks of [[], ['F2']]) {
      const { world, service, sent } = rig(held());
      world.hears.add('helper');
      world.ownOf = { helper: [], nova: [itsItem({ tasks, at: T(4) })] };
      service.moved(ID);
      await ended(world, service);
      should(sent).have.length(1);
    }
  });
  it('should say that the change is not committed on the lead’s item, in the lead’s name', async () => {
    const { world, service } = rig(held());
    world.notCommitted = true;
    world.ownOf = { helper: [], nova: [itsItem({ by: 'nova' })] };
    service.moved(ID);
    await ended(world, service);
    should(world.facts).eql([{ item: 'A23', line: 'The change lies in the folder, not committed.', offer: true }]);
    should(world.factBy).eql(['nova']);
    should(world.left).eql([]);
  });
});

describe('a result whose change is not committed', () => {
  const LINE = 'The change lies in the folder, not committed.';
  const own = (more: Partial<OwnItem> = {}): OwnItem => ({
    ...{ id: 'A23', words: 'One seed reader', offersCommit: false, tasks: [], at: T(3), open: true, gotIt: true },
    ...more,
  });
  const told = async (items: readonly OwnItem[], git: 'not-committed' | 'committed' | 'no-time' = 'not-committed') => {
    const it = rig();
    it.world.own = [...items];
    it.world.notCommitted = git === 'no-time' ? undefined : git === 'not-committed';
    it.service.moved(ID);
    await ended(it.world, it.service);
    return it;
  };
  it('should be said on the ferret’s own item, and no second item is raised', async () => {
    const { world, service } = await told([own()]);
    should(world.facts).eql([{ item: 'A23', line: LINE, offer: true }]);
    should(world.left).eql([]);
    await service.tidy();
    should(world.facts).have.length(1);
  });
  it('should go on the item he still has open, else on the newest', async () => {
    const closed = own({ id: 'A30', open: false, at: T(9) });
    should((await told([closed, own()])).world.facts.map(fact => fact.item)).eql(['A23']);
    should((await told([own({ id: 'A29', open: false }), closed])).world.facts.map(fact => fact.item)).eql(['A30']);
  });
  it('should say nothing when an item offers it already, when it is committed, or when nobody can tell', async () => {
    should((await told([own(), own({ id: 'A24', offersCommit: true })])).world.facts).eql([]);
    should((await told([own()], 'committed')).world.facts).eql([]);
  });
  it('should stand on the task when the ferret told nothing', async () => {
    const { world } = await told([]);
    should(world.left.map(each => each.toRead.startsWith(LINE))).eql([true]);
    should(world.facts).eql([]);
  });
  it('should wait for a git that has no time, but five minutes at most: then he has the result without it', async () => {
    const { world, service } = await told([], 'no-time');
    should(world.left).eql([]);
    world.now = Date.parse(T(3)) + 5 * 60_000;
    await service.tidy();
    should(world.left.map(each => each.toRead.startsWith(LINE))).eql([false]);
  });
  it('should not be asked for a job that ended more than an hour ago', async () => {
    const { world, service } = rig();
    world.own = [own()];
    world.notCommitted = true;
    world.now = Date.parse(T(3)) + 61 * 60_000;
    service.moved(ID);
    await service.tidy();
    should(world.facts).eql([]);
  });
  it('should ask on the item that names this job although an item without a name of another job offers the commit', async () => {
    const named = own({ id: 'A23', tasks: ['F1'], at: T(4), open: true });
    const other = own({ id: 'A24', tasks: [], at: T(8), open: true, offersCommit: true });
    should((await told([named, other])).world.facts.map(fact => fact.item)).eql(['A23']);
  });
  it('should ask on the item that names this job, not on a newer open small one of the same file', async () => {
    const named = own({ id: 'A23', tasks: ['F1'], at: T(4), open: false });
    const other = own({ id: 'A24', tasks: [], at: T(8), open: true });
    should((await told([other, named])).world.facts.map(fact => fact.item)).eql(['A23']);
  });
  it('should reach its ferret when he presses Commit it, with what he wrote', async () => {
    const { world, service, sent } = rig();
    world.now = Date.parse(T(33));
    world.hears.add('nova');
    await service.commit(ID, undefined, { answerId: 'a1', at: T(30) });
    await service.commit(ID, 'on a branch please', { answerId: 'a2', at: T(31) });
    should(sent[0]?.text).startWith('The owner pressed "Commit it" on the result of &F1. Commit what you changed');
    should(sent[1]?.text).containEql('and wrote: on a branch please. Commit what you changed');
    // Asks hands the same answer on once more: it is the same message.
    await service.commit(ID, undefined, { answerId: 'a1', at: T(30) });
    world.task = undefined;
    await service.commit(ID, undefined, { answerId: 'a3', at: T(32) });
    should([sent.length, world.left]).eql([2, []]);
  });
});

describe('when the result of a job is looked for', () => {
  it('should come when its ferret has been quiet since its turn ended, once, also when the task is then done', async () => {
    const { world, service } = rig();
    service.moved(ID);
    await service.tidy();
    should(world.left).eql([]);
    await service.turnEnded('somebody else');
    should(world.left).eql([]);
    await ended(world, service);
    should(world.left.map(each => each.toRead)).eql(['Finished without a loop.\n\nNova says: The word is right now.']);
    world.task = job('done', [staged('built', 3), staged('done', 9)]);
    service.moved(ID);
    await ended(world, service);
    await service.tidy();
    should(world.left).have.length(1);
  });
  it('should wait while the reminder may still send the ferret to raise its own item (built, turn ends without an item)', async () => {
    const { world, service } = rig();
    service.moved(ID);
    await service.turnEnded('nova');
    world.working = false;
    world.now += 1_000;
    await service.tidy();
    should(world.left).eql([]);
    // The reminder is answered: the ferret raises its own item, in a turn of its own.
    world.working = true;
    world.now += 5_000;
    await service.tidy();
    world.own = [
      { ...{ id: 'A23', words: 'Done.', offersCommit: false }, tasks: ['F1'], at: T(3), open: true, gotIt: true },
    ];
    world.working = false;
    world.now += QUIET + 1_000;
    await service.tidy();
    should(world.left).eql([]);
  });
  it('should raise its own after the quiet when the reminder is off or not answered', async () => {
    const { world, service } = rig();
    service.moved(ID);
    await service.turnEnded('nova');
    world.working = false;
    world.now += QUIET - 1_000;
    await service.tidy();
    should(world.left).eql([]);
    world.now += 2_000;
    await service.tidy();
    should(world.left).have.length(1);
  });
  it('should keep the quiet when the job was finished more than five minutes before the turn ended', async () => {
    const { world, service } = rig();
    service.moved(ID);
    world.now += 6 * 60_000;
    await service.turnEnded('nova');
    world.working = false;
    world.now += 1_000;
    await service.tidy();
    should(world.left).eql([]);
    world.now += QUIET;
    await service.tidy();
    should(world.left).have.length(1);
  });
  it("should not call the job late while the reminder's turn runs (built long before the turn ended)", async () => {
    const { world, service } = rig();
    service.moved(ID);
    world.now += 4 * 60_000 + 50_000;
    await service.turnEnded('nova');
    world.working = true;
    world.now += 31_000 + 2_000;
    await service.tidy();
    should(world.left).eql([]);
  });
  it('should tell the owner thirty minutes after the finish for a ferret that never has a quiet half minute', async () => {
    const { world, service } = rig();
    service.moved(ID);
    // Turns of two minutes, one right after the other: never thirty quiet seconds, never idle for long.
    for (let minute = 0; minute < 28; minute += 2) {
      await service.turnEnded('nova');
      world.working = true;
      world.now += 2 * 60_000;
      await service.tidy();
    }
    should(world.left).eql([]);
    await service.turnEnded('nova');
    world.now += 2 * 60_000 + 1_000;
    await service.tidy();
    should(world.left).have.length(1);
  });
  it('should start the quiet again when a new turn ends', async () => {
    const { world, service } = rig();
    service.moved(ID);
    await service.turnEnded('nova');
    world.working = false;
    world.now += QUIET - 5_000;
    await service.turnEnded('nova');
    world.now += 10_000;
    await service.tidy();
    should(world.left).eql([]);
    world.now += QUIET;
    await service.tidy();
    should(world.left).have.length(1);
  });
  it('should tell once after a restart that falls inside the quiet', async () => {
    const { world, service, make } = rig();
    service.moved(ID);
    await service.turnEnded('nova');
    world.working = false;
    world.finished = [job()];
    world.now += 5_000;
    const restarted = make();
    await restarted.tidy();
    await restarted.tidy();
    await service.tidy();
    should(world.left).have.length(1);
  });
  it('should come on the clock when its ferret stopped, or its turn goes on for long', async () => {
    const stopped = rig();
    stopped.world.working = false;
    stopped.service.moved(ID);
    await stopped.service.tidy();
    should(stopped.world.left).have.length(1);
    const long = rig();
    long.service.moved(ID);
    long.world.now += 5 * 60_000;
    await long.service.tidy();
    should(long.world.left).have.length(1);
  });
  it('should not come when the ferret raised one itself', async () => {
    const { world, service } = rig();
    world.own = [
      { ...{ id: 'A23', words: 'Done.', offersCommit: false }, tasks: ['F1'], at: T(3), open: true, gotIt: true },
    ];
    service.moved(ID);
    await ended(world, service);
    world.own = [];
    await service.tidy();
    should(world.left).eql([]);
  });
  it('should not come while the loop of a tiny job stopped and asks, and come when it is built after all', async () => {
    const { world, service } = rig(job('stalled', [staged('stalled', 2)]));
    world.working = false;
    service.moved(ID);
    await service.tidy();
    should(world.left).eql([]);
    world.task = job();
    service.moved(ID);
    await service.tidy();
    should(world.left).have.length(1);
  });
  it('should serve a bigger task only when it was decided that it needs no loop', async () => {
    const { world, service } = rig(job('built', undefined, 'medium'));
    service.moved(ID);
    await ended(world, service);
    should(world.left).eql([]);
    world.withoutLoop = true;
    service.moved(ID);
    await ended(world, service);
    should(world.left).have.length(1);
  });
  it('should say it was reviewed when the loop of a tiny job passed', async () => {
    const { world, service } = rig();
    world.reviewed = true;
    service.moved(ID);
    await ended(world, service);
    should(world.left[0]?.toRead).startWith('One other ferret reviewed it.');
  });
  it('should forget a task that is gone', async () => {
    const { world, service } = rig();
    world.task = undefined;
    service.moved(ID);
    await ended(world, service);
    world.task = job();
    await ended(world, service);
    should(world.left).eql([]);
  });
  it('should be told when the task was finished while a look still read it at work', async () => {
    const { world, service } = rig(job('work', [staged('work', 1)]));
    world.working = false;
    service.moved(ID);
    world.meanwhile = () => {
      world.task = job();
      service.moved(ID);
    };
    await service.tidy();
    should(world.left).eql([]);
    await service.tidy();
    should(world.left).have.length(1);
  });
  it('should be told for the second finish when that came while the look still wrote about another task', async () => {
    const { world, service } = rig();
    world.working = false;
    const other = { ...job(), id: 'F2' } as Task;
    world.tasks = { F1: job(), F2: other };
    service.moved(ID);
    service.moved('F2' as TaskId);
    world.now = Date.parse(T(5));
    world.putMeanwhile = task => {
      if (task !== 'F2') return;
      world.putMeanwhile = undefined;
      world.now = Date.parse(T(9));
      world.tasks = {
        F1: job('built', [staged('work', 1), staged('built', 3), staged('work', 6), staged('built', 8)]),
        F2: other,
      };
      service.moved(ID);
    };
    await service.tidy();
    should(world.left).have.length(2);
    await service.tidy();
    should(world.left.map(({ key }) => key)).eql([
      ENTRY,
      ENTRY.replace('F1', 'F2'),
      `result:F1:${String(Date.parse(T(8)))}`,
    ]);
  });
  it('should be told for the second finish when that came while the first was seen on an item', async () => {
    const { world, service } = rig();
    world.working = false;
    world.own = [itsItem({ tasks: [] })];
    service.moved(ID);
    world.now = Date.parse(T(9));
    world.meanwhile = () => {
      world.task = job('built', [staged('work', 1), staged('built', 3), staged('work', 6), staged('built', 8)]);
      service.moved(ID);
    };
    await service.tidy();
    should(world.left).eql([]);
    await service.tidy();
    should(world.left).have.length(1);
  });
  it('should be tried again when it could not be raised', async () => {
    const { world, service } = rig();
    world.fails = true;
    service.moved(ID);
    await ended(world, service);
    should(world.warned[0]).containEql('was not told yet: asks is down');
    world.fails = false;
    world.working = false;
    await service.tidy();
    should(world.left).have.length(1);
  });
  it('should come after a restart for what ended just before it, and never for old results', async () => {
    const { world, make } = rig();
    world.working = false;
    world.finished = [job()];
    world.now = Date.parse(T(3)) + 2 * 60 * 60_000;
    await make().tidy();
    should(world.left).eql([]);
    world.now = Date.parse(T(9));
    const started = make();
    world.scanFails = true;
    await started.tidy();
    should(world.warned[0]).containEql('the board is busy');
    world.scanFails = false;
    await started.tidy();
    await started.tidy();
    should(world.left).have.length(1);
    should(world.scans).equal(3);
  });
  it('should bring what the owner wrote to its ferret, else to its interactive lead when that hears for it, else keep it whole on the task', async () => {
    const heard = { answerId: 'a1', at: T(3) };
    const { world, service, sent } = rig();
    world.hears.add('nova');
    await service.wrote(ID, 'the other word is still wrong', heard);
    should(sent).have.length(1);
    should(sent[0]?.text).equal('The owner wrote about &F1, which you finished: the other word is still wrong');
    world.task = undefined;
    await service.wrote(ID, 'gone', { ...heard, answerId: 'a2' });
    should(sent).have.length(1);

    const lead = rig();
    lead.world.hearer['nova'] = 'lumen';
    lead.world.hears.add('lumen');
    await lead.service.wrote(ID, 'the other word is still wrong', heard);
    should(lead.sent.map(each => each.to)).eql(['lumen']);
    should(lead.sent[0]?.text).equal(
      'This is about &F1 (Fix the typing mistake), which Nova finished: it comes to you because you are above Nova. The owner wrote about &F1: the other word is still wrong',
    );
    should(lead.world.left).eql([]);

    // It could be put nowhere: the answer is not taken, so it comes again.
    const busy = rig();
    busy.world.storyFails = true;
    await should(busy.service.wrote(ID, 'still wrong', heard)).rejectedWith(
      'what is to be said about F1 could not be handed on yet',
    );
    should(busy.world.left).eql([]);

    const nobody = rig();
    const long = 'still wrong. '.repeat(400).trim();
    await nobody.service.wrote(ID, long, heard);
    await nobody.service.commit(ID, undefined, { ...heard, answerId: 'a3' });
    should(nobody.world.left).eql([
      { line: 'No ferret could read what you answered.', toRead: `You wrote: ${long}`, key: 'said:F1:a1' },
      {
        line: 'No ferret could read what you answered.',
        toRead: 'You pressed "Commit it", and no ferret could be asked to: the change still lies in the folder.',
        key: 'said:F1:a3',
      },
    ]);
  });
});
