import { describe, it } from 'bun:test';
import should from 'should';
import { splitAgendaTitle } from '../../../contract/index.ts';
import { run } from './harness.ts';

const TREE = {
  topic: { id: 'A1', title: 'Big topic', state: 'open', lead: 'lead' },
  top: ['F1', 'F2'],
  tasks: [],
  lanes: { spec: 2 },
  counts: { total: 2, open: 2, closed: 0 },
  todo: [{ id: 'F1', title: 'First', stage: 'spec', lane: 'spec', who: 'lead', waits: [] }],
  truncated: false,
};

describe('fy board decisions', () => {
  it('should print the ranked decisions the daemon answers, and ask for a topic with --topic', async () => {
    const answer = {
      decisions: [
        {
          key: 'ask:A5',
          kind: 'decision',
          ask: { id: 'A5', title: 'Pick one', topic: 'A1', urgency: 1 },
          blocked: ['F1'],
          frees: ['F1', 'F2'],
          weight: 4,
        },
      ],
      topic: 'A1',
    };
    const result = await run('board decisions', {
      options: { topic: 't1' },
      answers: { 'GET /v1/board/work/decisions': answer },
    });
    should(result.code).equal(0);
    should(result.out)
      .match(/1\. \^A5 Pick one/u)
      .and.match(/frees 2 \(weight 4\): &F1 &F2/u);
    should(result.calls[0]?.init).eql({ query: { topic: 'A1' } });
  });

  it('should print JSON with --json', async () => {
    const result = await run('board decisions', {
      options: { json: true },
      answers: { 'GET /v1/board/work/decisions': { decisions: [] } },
    });
    should(JSON.parse(result.out)).eql({ decisions: [] });
  });
});

describe('fy topic tasks', () => {
  it('should draw the topic’s live to-do list', async () => {
    const result = await run('topic tasks', { args: ['T1'], answers: { 'GET /v1/board/topics/:ask': TREE } });
    should(result.code).equal(0);
    should(result.out)
      .match(/#T1 Big topic/u)
      .and.match(/&F1 \[spec\] First — lead/u);
  });

  it('should refuse what is no topic, on stderr, exit 1, with the cure', async () => {
    const result = await run('topic tasks', { args: ['topic'] });
    should(result.code).equal(1);
    should(result.err).match(/"topic" is no topic: write it like T12/u);
  });
});

describe('fy topic split and move', () => {
  it('should raise ONE agenda on the topic for the owner, with the tasks that would move', async () => {
    const result = await run('topic split', {
      args: ['T1', 'F1'],
      options: { title: 'Small topic', why: 'It holds two themes.' },
      answers: {
        'GET /v1/board/topics/:ask': TREE,
        'GET /v1/topics/:id': {
          etag: 'A1.v1',
          topic: { title: 'Big topic', premise: 'Why it exists', context: '', tabs: [] },
        },
        'GET /v1/agendas': { agendas: [] },
        'POST /v1/agendas': { id: 'A5', etag: 'A5.v1' },
      },
    });
    should(result.code).equal(0);
    should(result.out).match(/asked the owner \(\^A5\)/u);
    const posted = result.calls.find(call => call.route === 'POST /v1/agendas')?.init as {
      body: { agenda: { title: string; links: { tasks: string[] } } };
      headers: Record<string, string>;
    };
    should(posted.body.agenda.title).equal(splitAgendaTitle('Big topic', 'Small topic'));
    should(posted.body.agenda.links.tasks).eql(['F1']);
    should(posted.headers['x-fy-request-id']).be.a.String();
  });

  it('should refuse a suggestion with no reason before it asks anything of Asks', async () => {
    const result = await run('topic split', { args: ['T1', 'F1'], options: { title: 'Small topic' }, answers: {} });
    should(result.code).equal(1);
    should(result.err).match(/--why/u);
    should(result.calls).eql([]);
  });

  it('should move the tasks the owner said Split to', async () => {
    const result = await run('topic move', {
      args: ['T1', 'F1', 'F2'],
      options: { to: 'T2', agenda: 'A5' },
      answers: { 'POST /v1/board/topics/:ask/move': { from: 'A1', to: 'A2', moved: ['F1', 'F2'], already: [] } },
    });
    should(result.code).equal(0);
    should(result.out).equal('moved &F1 &F2 from #T1 to #T2\n');
    should(result.calls[0]?.init).eql({ params: { ask: 'A1' }, body: { to: 'A2', tasks: ['F1', 'F2'], agenda: 'A5' } });
  });
});
