import { describe, it } from 'bun:test';
import should from 'should';
import { agendaTexts, checkItemWords, checkNoticeWords } from '@ferretry/core-asks/contract/v2/testing';
import { ROUNDS_STOPS } from '../../../contract/index.ts';
import {
  AUTONOMY_ASK,
  AUTONOMY_OWN,
  AsksSpecAsks,
  SPEC_APPROVE,
  SPEC_CHANGE,
  SPEC_NOT_NOW,
} from '../../../daemon/adapters/spec-asks.ts';
import { AsksSpecTopics } from '../../../daemon/adapters/spec-topics.ts';

const TASK = { id: 'F1', title: 'Badge colour' } as never;
const PLAN = '## Goal\n\nShip it.\n\n## Done when\n\n- G1: the badge is green';

describe('AsksSpecAsks', () => {
  type Agenda = Record<string, unknown> & {
    topic: string;
    title: string;
    premise: string;
    context: string;
    links: { tasks: string[]; artifacts: unknown[] };
    whereWeAre: string;
    rounds: {
      after?: string;
      action: { type: string; options: { id: string; detail?: string }[]; recommended: string };
    }[];
  };
  type Raised = {
    input: { agenda: Agenda; tabs: { id: string; body: string }[] };
    meta: { raiseKey?: string; requestId: string };
  };
  const view = () => {
    const raised: Raised[] = [];
    const closed: { id: string; reason: string; note?: string }[] = [];
    const queries: { key?: string; state?: string[] }[] = [];
    const asks = {
      // Asks answers a raise of the same key with the agenda the key made: a repeat is no second question.
      raiseAgenda: async (input: Raised['input'], meta: Raised['meta']) => {
        checkItemWords(agendaTexts(input.agenda as never));
        if (!raised.some(each => each.meta.raiseKey === meta.raiseKey)) raised.push({ input, meta });
        return 'A9';
      },
      find: async (query: { key?: string; keyPrefix?: string; state?: string[] }) => {
        queries.push(query);
        return { rows: query.key === 'board.spec:F1:v1' ? [{ id: 'A5' }] : [] };
      },
      close: async (id: string, input: { reason: string; note?: string }) =>
        void closed.push({ id, reason: input.reason, ...(input.note === undefined ? {} : { note: input.note }) }),
    } as unknown as ConstructorParameters<typeof AsksSpecAsks>[0];
    return { raised, closed, queries, adapter: new AsksSpecAsks(asks) };
  };
  const TOPIC = { ferret: 'lead', id: 'A7' };

  it('should raise the owner’s yes as ONE agenda on the task’s topic, linked to the task, keyed by task and version', async () => {
    const { raised, adapter } = view();

    await adapter.approval({ task: TASK, topic: TOPIC, version: 1, markdown: PLAN, reasons: ['owner-idea'] });
    await adapter.approval({ task: TASK, topic: TOPIC, version: 1, markdown: '', reasons: ['owner-idea'] });

    should(raised).have.length(1);
    should(raised[0]?.meta.raiseKey).equal('board.spec:F1:v1');
    const agenda = (raised[0] as Raised).input.agenda;
    should(agenda.topic).equal('A7');
    should(agenda.links).eql({ tasks: ['F1'], artifacts: [] });
    should(agenda.premise).equal('The spec for the task “Badge colour” waits for your yes.\n> Ship it.');
    should(agenda.whereWeAre).equal(
      'The spec waits for your yes.\n\nThe spec says this will be done:\n\n- the badge is green',
    );
    should((raised[0] as Raised).input.tabs.map(tab => tab.id)).eql(['plan']);
    should((raised[0] as Raised).input.tabs[0]?.body).endWith(PLAN);
    should(agenda.rounds).have.length(1);
    should(agenda.rounds[0]?.action.type).equal('choice');
    should(agenda.rounds[0]?.action.options.map((option: { id: string }) => option.id)).eql([
      SPEC_APPROVE,
      SPEC_CHANGE,
      SPEC_NOT_NOW,
    ]);
    should(agenda.rounds[0]?.action.recommended).equal(SPEC_APPROVE);
  });

  it('should say, for a make task only, the real stops of rounds and nothing about money', async () => {
    const { raised, adapter } = view();

    await adapter.approval({
      task: { id: 'F2', title: 'Build it', work: { kind: 'make' } } as never,
      topic: TOPIC,
      version: 1,
      markdown: '',
      reasons: [],
    });
    await adapter.approval({
      task: { id: 'F3', title: 'Find it', work: { kind: 'find-out' } } as never,
      topic: TOPIC,
      version: 1,
      markdown: '',
      reasons: [],
    });

    const after = (index: number) => (raised[index] as Raised).input.agenda.rounds[0]?.after;
    const approve = (index: number) => (raised[index] as Raised).input.agenda.rounds[0]?.action.options[0]?.detail;
    should(after(0)).containEql(ROUNDS_STOPS);
    // Only a make task is built in rounds, so only there another ferret checks it.
    should(approve(0)).equal('Work starts. When it is built, another ferret checks it.');
    should(approve(1)).equal('Work starts.');
    // It names no deadline, because nothing can give a task one. Loops' own test holds the numbers to its limits.
    should(ROUNDS_STOPS).not.containEql('deadline');
    // The only limit a loop has is the login's, and the plan's item says nothing about money: no promise that is not true.
    should(ROUNDS_STOPS).equal('Rounds stop after 6 rounds, or after 2 that did not finish.');
    should(ROUNDS_STOPS).not.match(/money|\$/u);
    should(after(1)).not.containEql('Rounds stop after');
    // The item's own words say nothing about money: there is no limit by default.
    for (const each of raised)
      should(JSON.stringify(each.input).replaceAll(ROUNDS_STOPS, '')).not.match(/money|cost/iu);
  });

  it('should promise no other ferret’s check and no stop of rounds for a plan with no loop', async () => {
    const { raised, adapter } = view();
    await adapter.approval({
      task: { id: 'F2', title: 'Build it', work: { kind: 'make' } } as never,
      topic: TOPIC,
      version: 1,
      markdown: PLAN,
      reasons: [],
      loop: 'Loop: no. A mistake here is easy to see and to undo.',
      noLoop: true,
    });

    const agenda = (raised[0] as Raised).input.agenda;
    should(agenda.whereWeAre).containEql('Loop: no.');
    should(agenda.rounds[0]?.action.options[0]?.detail).equal(
      'Work starts. No other ferret checks it: the spec says no loop.',
    );
    should(JSON.stringify(agenda)).not.match(/another ferret checks|Rounds stop after/u);
  });

  it('should say so when a plan names nothing, and keep the title one line', async () => {
    const { raised, adapter } = view();

    await adapter.approval({
      task: { id: 'F2', title: 'Two\nlines  of   words' } as never,
      topic: TOPIC,
      version: 3,
      markdown: '',
      reasons: [],
    });

    const agenda = (raised[0] as Raised).input.agenda;
    should(agenda.title).equal('Approve the spec: Two lines of words');
    should(agenda.premise).equal('The spec for the task “Two lines of words” waits for your yes.');
    should(agenda.whereWeAre).startWith('The spec waits for your yes.\n\nThe spec names no goals');
  });

  it('should name the yes by the first words of the plan’s goal while the task is still called "New work"', async () => {
    const { raised, adapter } = view();

    await adapter.approval({
      task: { id: 'F2', title: 'New work' } as never,
      topic: TOPIC,
      version: 1,
      markdown: '## Goal\n\nGive slugify a maximum length that never cuts a word in half.',
      reasons: [],
    });

    should((raised[0] as Raised).input.agenda.title).equal('Approve the spec: Give Slugify a Maximum Length');
  });

  it('should close an ask with a sentence that says why when one is given, as withdrawn and never as a yes', async () => {
    const { closed, adapter } = view();

    await adapter.withdraw('spec:F1:v1', 'withdrawn', 'No longer asked here.');

    should(closed).eql([{ id: 'A5', reason: 'withdrawn', note: 'No longer asked here.' }]);
  });

  it('should say the yes of a spec in words the owner reads, with the longest title and many reasons', async () => {
    const { raised, adapter } = view();
    const reasons = ['owner-idea', 'crossed-bound', 'new-decision', 'hard-to-undo-risk'] as const;
    await adapter.approval({
      task: {
        id: 'F1',
        title: 'A plan with a title that goes on and on and on, far past what a title may say',
        work: { kind: 'make', triage: { risk: { tags: ['data'] } } },
      } as never,
      topic: TOPIC,
      version: 12,
      markdown: PLAN,
      reasons,
    });
    const agenda = (raised[0] as Raised).input.agenda;
    should(agenda.title.length).be.belowOrEqual(50);
    should(agenda.title.endsWith('…')).equal(true);
    should(agenda.premise.length).be.belowOrEqual(160);
    should(agenda.whereWeAre).endWith(
      '**Before you say yes:** It changes stored data. It goes past a limit you agreed to before. It makes a decision you have not made yet.',
    );
    should(agenda.premise).equal(
      'The spec for the task “A plan with a title that goes on and on and on, far past what a title may say” waits for your yes.\n> Ship it.',
    );
    should(agenda.premise).not.containEql('F1');
    checkNoticeWords({ title: agenda.title, why: agenda.premise, context: agenda.context });
  });

  it('should raise the topic’s word once with its two option ids, in words that name no task', async () => {
    const { raised, adapter } = view();

    await adapter.autonomy({ topic: TOPIC, title: 'Apples' });
    await adapter.autonomy({ topic: TOPIC, title: 'Apples' });

    should(raised).have.length(1);
    should(raised[0]?.meta.raiseKey).equal('board.autonomy:A7');
    const agenda = (raised[0] as Raised).input.agenda;
    should(agenda.rounds[0]?.action.options.map((option: { id: string }) => option.id)).eql([
      AUTONOMY_OWN,
      AUTONOMY_ASK,
    ]);
    should(agenda.links.tasks).eql([]);
    should(JSON.stringify(agenda)).not.containEql('F1');
  });

  it('should name its topic in its own words, a name that does not fit left out, never cut; a topic with no name read is “this topic”', async () => {
    const said = async (title: string | undefined): Promise<string> => {
      const { raised, adapter } = view();
      await adapter.autonomy({ topic: TOPIC, title });
      const { title: head, premise, context } = (raised[0] as Raised).input.agenda;
      checkNoticeWords({ title: head, why: premise, context });
      return premise;
    };

    should(await said('Apples')).equal(
      'Work on the topic “Apples” needs one answer, once.\nShould its ferrets keep experimenting, running specs and merging on their own, or ask you every time?',
    );
    should(await said('apples and pears '.repeat(14).trim())).startWith('Work on this topic needs one answer, once.\n');
    should(await said('apples and pears '.repeat(4).trim())).startWith('Work on the topic “apples and pears apples');
    should(await said(undefined)).startWith('Work on this topic needs one answer, once.\n');
  });

  it('should recommend asking every time, and say with the topic’s word that each spec needs a yes', async () => {
    const { raised, adapter } = view();

    await adapter.autonomy({ topic: TOPIC, title: 'Apples' });

    const agenda = (raised[0] as Raised).input.agenda;
    const round = agenda.rounds[0] as unknown as { after: string; action: { recommended: string; why: string } };
    should(round.action.recommended).equal(AUTONOMY_ASK);
    should(round.action.why).equal('Choose whether each spec needs your yes.');
    should(round.after).containEql(ROUNDS_STOPS);
    checkNoticeWords({ title: agenda.title, why: agenda.premise, context: agenda.context });
  });

  it('should say no word of a loop, of rounds or of another ferret on any item while Loops is off', async () => {
    const make = { id: 'F1', title: 'Badge colour', work: { kind: 'make' as const } } as never;
    for (const byMerge of [{}, { byMerge: true as const }]) {
      const { raised, adapter } = view();
      const draft = { task: make, topic: TOPIC, version: 1, markdown: PLAN, reasons: [], ...byMerge };
      await adapter.approval({ ...draft, loopsOff: true });
      await adapter.autonomy({ topic: TOPIC, title: undefined, loopsOff: true });
      const said = JSON.stringify(raised.map(each => each.input.agenda));
      should(said).not.match(/\bloops?\b|another ferret|other ferret|Rounds|may run rounds|what rounds cost/u);
      should(said).containEql(
        byMerge.byMerge === true
          ? 'Work starts. It is done when it is merged and the tests are green.'
          : '"detail":"Work starts."',
      );
      should(said).containEql('may be built without asking you.');

      const on = view();
      await on.adapter.approval(draft);
      should(JSON.stringify(on.raised.map(each => each.input.agenda))).containEql(
        byMerge.byMerge === true ? 'No other ferret checks it. It is done when' : 'another ferret checks it.',
      );
    }
  });

  it('should leave the topic out of the plan question while topics are off, never send an empty one', async () => {
    const { raised, adapter } = view();
    await adapter.approval({ task: TASK, topic: undefined, version: 1, markdown: '', reasons: [] });
    should(raised).have.length(1);
    should(Object.keys(raised[0]?.input.agenda ?? {})).not.containEql('topic');
  });

  it('should say so when there is no agenda to raise a question on, never drop it without a word', async () => {
    const adapter = new AsksSpecAsks({ find: async () => ({ rows: [] }), close: async () => undefined } as never);

    should(await adapter.takeBack('spec:F1:v1', 'it changed')).be.undefined();
    const none = 'this build has no agenda to raise it on';
    await should(adapter.approval({ task: TASK, topic: TOPIC, version: 1, markdown: '', reasons: [] })).be.rejectedWith(
      none,
    );
    await should(adapter.autonomy({ topic: TOPIC, title: 'Apples' })).be.rejectedWith(none);
  });

  it('should close the open ask of an entry and nothing for an entry with none', async () => {
    const { closed, adapter } = view();

    should(await adapter.open('spec:F1:v1')).equal('A5');
    should(await adapter.open('spec:F1:v2')).be.undefined();
    await adapter.withdraw('spec:F1:v1', 'withdrawn');
    await adapter.withdraw('spec:F1:v2', 'superseded');

    should(closed).eql([{ id: 'A5', reason: 'withdrawn' }]);
  });

  it('should end the yes as approved and the owner’s no as changes asked or not now, so the topic’s Log can say which', async () => {
    const { closed, adapter } = view();

    await adapter.withdraw('spec:F1:v1', 'approved');
    await adapter.withdraw('spec:F1:v1', 'changes-asked');
    await adapter.withdraw('spec:F1:v1', 'not-now');

    should(closed).eql([
      { id: 'A5', reason: 'approved' },
      { id: 'A5', reason: 'changes-asked' },
      { id: 'A5', reason: 'not-now' },
    ]);
  });

  it('should look for the question among the answered ones too: the owner’s own button answers it before the board hears', async () => {
    const { queries, adapter } = view();

    await adapter.withdraw('spec:F1:v1', 'changes-asked');

    // Its own key, and every item that took the place of an earlier one of this version.
    should(queries).eql([
      { key: 'board.spec:F1:v1', state: ['open', 'answered'] },
      { keyPrefix: 'board.spec:F1:v1:after-', state: ['open', 'answered'] },
    ]);
  });
});

describe('AsksSpecTopics.off', () => {
  it('should see topics go off and come back on the one view it was given', () => {
    let on = true;
    const topics = new AsksSpecTopics({
      get standingTopic() {
        return on ? async () => 'A1' : undefined;
      },
    } as never);
    should(topics.off()).be.false();
    on = false;
    should(topics.off()).be.true();
    on = true;
    should(topics.off()).be.false();
  });
});

describe('AsksSpecTopics', () => {
  const topics = (found: unknown, fails = false) =>
    new AsksSpecTopics({
      topicFields: async () => {
        if (fails) throw new Error('asks is down');
        return found;
      },
    } as never);

  it('should read the owner’s word and his pins, and read an unreadable or missing topic as none', async () => {
    const pins = [{ id: 'dark', text: 'dark mode' }];

    should(await topics({ autonomy: 'own', pinned: pins, title: 't' }).fieldsOf({ ferret: 'lead', id: 'A7' })).eql({
      title: 't',
      autonomy: 'own',
      pinned: pins,
    });
    should(await topics(undefined).fieldsOf({ ferret: 'lead', id: 'A7' })).equal(undefined);
    should(await topics(undefined, true).fieldsOf({ ferret: 'lead', id: 'A7' })).equal(undefined);
    should(await topics(undefined).fieldsOf({ ferret: 'lead', id: 'nope' })).equal(undefined);
    should(await new AsksSpecTopics({} as never).fieldsOf({ ferret: 'lead', id: 'A7' })).equal(undefined);
  });
});

describe('AsksSpecTopics.standing', () => {
  const PROJECT = '11111111-1111-4111-8111-111111111111' as never;

  it('should ask Asks for the project’s ONE standing topic under a key made from the project, named for it', async () => {
    const seen: unknown[] = [];
    const topics = new AsksSpecTopics(
      {
        standingTopic: async (input: unknown) => {
          seen.push(input);
          return 'A44';
        },
      } as never,
      async () => 'Ferretry',
    );

    should(await topics.standing(PROJECT)).eql({ ferret: 'board', id: 'A44' });
    should(seen[0]).containEql({ key: `board.approvals:${PROJECT as string}`, title: 'Approvals · Ferretry' });
  });

  it('should answer none for a build with no topics or a write that fails, and name the project by its id when its name is unknown', async () => {
    should(await new AsksSpecTopics({} as never).standing(PROJECT)).equal(undefined);
    should(
      await new AsksSpecTopics({
        standingTopic: async () => {
          throw new Error('asks is down');
        },
      } as never).standing(PROJECT),
    ).equal(undefined);
    let title = '';
    await new AsksSpecTopics(
      {
        standingTopic: async (input: { title: string }) => {
          title = input.title;
          return 'A1';
        },
      } as never,
      async () => {
        throw new Error('no name');
      },
    ).standing(PROJECT);
    should(title).equal(`Approvals · ${PROJECT as string}`);
  });

  it('should bound a project name Asks would refuse: one line, within its limits, the project id when nothing is left', async () => {
    const made = async (name: string): Promise<{ key: string; title: string; premise: string }> => {
      let input = { key: '', title: '', premise: '' };
      await new AsksSpecTopics(
        {
          standingTopic: async (given: typeof input) => {
            input = given;
            return 'A1';
          },
        } as never,
        async () => name,
      ).standing(PROJECT);
      return input;
    };
    const multiline = await made('Ferretry\r\n  core\u2028team\u0000');
    should(multiline.title).equal('Approvals · Ferretry core team');
    should(multiline.premise).containEql('work on Ferretry core team that');
    const long = await made(`${'x'.repeat(1_999)}😀`);
    should(long.title.length).be.belowOrEqual(120);
    should(long.premise.length).be.belowOrEqual(2_048);
    should(long.title.isWellFormed()).equal(true);
    const half = await made(`${'y'.repeat(79)}😀 tail`);
    should(half.title.isWellFormed()).equal(true);
    should((await made(' \n\t ')).title).equal(`Approvals · ${PROJECT as string}`);
    should((await made('\ud800')).title).equal(`Approvals · ${PROJECT as string}`);
    should(multiline.key).equal(`board.approvals:${PROJECT as string}`);
    should((await made(' \n ')).key).equal(`board.approvals:${PROJECT as string}`);
  });
});
