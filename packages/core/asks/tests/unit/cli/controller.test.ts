import { describe, it } from 'bun:test';
import { MAX_AGENDA_SUBJECT_LENGTH } from '@ferretry/core-asks/contract';
import should from 'should';
import { AsksController } from '../../../cli/lib/controller.ts';
import {
  agentItem,
  CapturingOutput,
  humanItem,
  RecordingAgendaGateway,
  resolvedItem,
  SESSION,
  snapshot,
} from './fixtures.ts';

const board = snapshot([humanItem('A1', 'approve the deploy')], {
  resolved: [resolvedItem('A9', 'an old ask')],
});

function build(ownSessionId: string | undefined, result = board) {
  const gateway = new RecordingAgendaGateway(board, result);
  const out = new CapturingOutput();
  return { gateway, out, controller: new AsksController(gateway, out, ownSessionId) };
}

describe('asks controller targeting', () => {
  it('should default to the session the command runs inside', async () => {
    // Arrange
    const { controller, gateway } = build(SESSION);

    // Act
    await controller.list({});

    // Assert
    should(gateway.read).deepEqual([SESSION]);
  });

  it('should let --session target another board', async () => {
    // Arrange
    const { controller, gateway } = build(SESSION);

    // Act
    await controller.list({ session: '  elsewhere  ' });

    // Assert
    should(gateway.read).deepEqual(['elsewhere']);
  });

  it('should refuse to guess when no session is known', async () => {
    // Arrange
    const { controller } = build(undefined);

    // Act + Assert
    await should(controller.list({})).be.rejectedWith(/no session id/u);
  });

  it('should treat a blank session id as absent', async () => {
    // Arrange
    const { controller } = build('   ');

    // Act + Assert
    await should(controller.history({ session: ' ' })).be.rejectedWith(/no session id/u);
  });
});

describe('asks controller reads', () => {
  it('should render the unresolved listing', async () => {
    // Arrange
    const { controller, out } = build(SESSION);

    // Act
    await controller.list({});

    // Assert
    should(out.messages[0]).startWith(`1 open item in ${SESSION}`);
  });

  it('should render the resolution audit', async () => {
    // Arrange
    const { controller, out } = build(SESSION);

    // Act
    await controller.history({});

    // Assert
    should(out.messages[0]).startWith(`Recent resolutions in ${SESSION}`);
  });

  it('should emit the protocol snapshot under --json for both reads', async () => {
    // Arrange
    const { controller, out } = build(SESSION);

    // Act
    await controller.list({ json: true });
    await controller.history({ json: true });

    // Assert
    should(JSON.parse(String(out.messages[0]))).deepEqual(JSON.parse(JSON.stringify(board)));
    should(JSON.parse(String(out.messages[1]))).deepEqual(JSON.parse(JSON.stringify(board)));
  });
});

/** The premise and context every new item a ferret raises must carry. */
const BRIEF = { premise: ['A ferret needs the owner.'], context: ['The work waits on this answer.'] };

describe('asks controller add', () => {
  const after = snapshot([humanItem('A1', 'approve the deploy'), agentItem('A2', 'pick a cluster')]);

  it('should send the ask with sensible defaults for why and how to resolve', async () => {
    // Arrange
    const { controller, gateway } = build(SESSION, after);

    // Act
    await controller.add(['pick', 'a', 'cluster'], { ...BRIEF, title: 'Pick a cluster' });

    // Assert
    should(gateway.applied).deepEqual([
      {
        sessionId: SESSION,
        request: {
          action: 'add',
          source: 'agent-raised',
          sourceRef: null,
          subject: 'pick a cluster',
          title: 'Pick a cluster',
          kind: 'reply',
          why: 'pick a cluster',
          premise: 'A ferret needs the owner.',
          context: 'The work waits on this answer.',
          howToResolve: 'Answer this item on the agenda (it records who answered).',
          ask: { kind: 'open-question' },
        },
      },
    ]);
  });

  it('should name the item it raised by identity, not by matching its subject', async () => {
    // Arrange — two items share a subject; kteam's text match reported whichever it found last.
    const twins = snapshot([agentItem('A1', 'same subject'), agentItem('A2', 'same subject')]);
    const gateway = new RecordingAgendaGateway(snapshot([agentItem('A1', 'same subject')]), twins);
    const out = new CapturingOutput();
    const controller = new AsksController(gateway, out, SESSION);

    // Act
    await controller.add(['same', 'subject'], {
      ...BRIEF,
      title: 'Pick a cluster',
    });

    // Assert
    should(out.messages[0]).startWith('agenda ^A2 recorded');
  });

  it('should read the board before writing so the new id can be identified', async () => {
    // Arrange
    const { controller, gateway } = build(SESSION, after);

    // Act
    await controller.add(['pick', 'a', 'cluster'], { ...BRIEF, title: 'Pick a cluster' });

    // Assert
    should(gateway.read).deepEqual([SESSION]);
  });

  it('should confirm without a reference when the new id cannot be told apart', async () => {
    // Arrange — a concurrent raise leaves two new ids, so neither can be claimed as ours.
    const crowded = snapshot([agentItem('A2', 'ours'), agentItem('A3', 'someone else')]);
    const gateway = new RecordingAgendaGateway(snapshot([]), crowded);
    const out = new CapturingOutput();
    const controller = new AsksController(gateway, out, SESSION);

    // Act
    await controller.add(['ours'], { ...BRIEF, title: 'Pick a cluster' });

    // Assert
    should(out.messages[0]).startWith('agenda item recorded — 2 open items');
  });

  it('should raise the brief a --json-file body describes', async () => {
    // Arrange
    const gateway = new RecordingAgendaGateway(board, board);
    const read: string[] = [];
    const input = {
      read: async (path: string) => {
        read.push(path);
        return JSON.stringify({
          summary: 'Approve the plan',
          premise: ['Two plans are written'],
          context: 'The work waits on the pick.',
          questions: ['Which plan?', 'When?'],
        });
      },
    };
    const controller = new AsksController(gateway, new CapturingOutput(), SESSION, input);

    // Act
    await controller.add([], { jsonFile: '-', title: 'Plan approval' });

    // Assert
    should(read).deepEqual(['-']);
    should(gateway.applied[0]?.request).containDeep({
      action: 'add',
      subject: 'Approve the plan',
      ask: { kind: 'open-question' },
      questions: [{ question: 'Which plan?' }, { question: 'When?' }],
    });
  });

  it('should say a --json-file cannot be read where nothing reads one', async () => {
    // Arrange
    const { controller } = build(SESSION);

    // Act + Assert
    await should(controller.add([], { jsonFile: 'brief.json' })).be.rejectedWith(/--json-file cannot be read here/u);
  });

  it('should refuse an empty ask', async () => {
    // Arrange
    const { controller } = build(SESSION);

    // Act + Assert
    await should(controller.add(['  ', ''], { title: 'T' })).be.rejectedWith(/say what you need/u);
  });

  it('should refuse a card with no title before touching the daemon', async () => {
    // Arrange
    const { controller, gateway } = build(SESSION);

    // Act + Assert
    await should(controller.add(['approve the deploy'], {})).be.rejectedWith(/give the item a title: --title/u);
    should(gateway.read).be.empty();
  });

  it('should refuse a subject too long for one line, pointing at --context', async () => {
    // Arrange
    const { controller, gateway } = build(SESSION);
    const long = 'w'.repeat(MAX_AGENDA_SUBJECT_LENGTH + 1);

    // Act + Assert
    await should(controller.add([long], { title: 'T' })).be.rejectedWith(/put the detail in --context/u);
    should(gateway.read).be.empty();
  });

  it('should flatten a multi-line ask into the single line the wire requires', async () => {
    // Arrange
    const { controller, gateway } = build(SESSION, after);

    // Act
    await controller.add(['line\none', 'line   two'], { ...BRIEF, title: 'T' });

    // Assert
    should(gateway.applied[0]?.request).match({ subject: 'line one line two' });
  });

  it('should reject a bad ask before touching the daemon', async () => {
    // Arrange
    const { controller, gateway } = build(SESSION);

    // Act + Assert
    await should(controller.add(['choose'], { title: 'T', kind: 'choice', option: ['only-one'] })).be.rejected();
    should(gateway.read).be.empty();
  });
});

describe('asks controller resolve and dismiss', () => {
  it('should resolve an item with the answer it carries', async () => {
    // Arrange
    const { controller, gateway, out } = build(SESSION, snapshot([]));

    // Act
    await controller.resolve('^A1', { approve: true, note: '  after the smoke test  ' });

    // Assert
    should(gateway.applied).deepEqual([
      {
        sessionId: SESSION,
        request: {
          action: 'resolve',
          id: 'A1',
          note: 'after the smoke test',
          response: { kind: 'permission', decision: 'approve' },
        },
      },
    ]);
    should(out.messages[0]).equal(`resolved ^A1 — 0 open items in ${SESSION}`);
  });

  it('should send --reason as the note and say the question was withdrawn when a ferret closes it unanswered', async () => {
    // Arrange
    const withdrawn = snapshot([], {
      resolved: [
        resolvedItem('A1', 'which region', {
          resolvedBy: 'agent',
          resolvedByName: 'sol',
          ask: { kind: 'permission' },
          resolutionNote: 'The owner answered in chat',
        }),
      ],
    });
    const { controller, gateway, out } = build(SESSION, withdrawn);

    // Act
    await controller.resolve('^A1', { reason: '  The owner answered in chat  ' });

    // Assert
    should(gateway.applied).deepEqual([
      { sessionId: SESSION, request: { action: 'resolve', id: 'A1', note: 'The owner answered in chat' } },
    ]);
    should(out.messages[0]).startWith('withdrew the unanswered question ^A1');
  });

  it('should answer a yes or no card with --yes and --no', async () => {
    // Arrange
    const { controller, gateway } = build(SESSION, snapshot([]));

    // Act
    await controller.resolve('A1', { yes: true });
    await controller.resolve('A2', { no: true });

    // Assert
    should(gateway.applied.map(call => (call.request as { response?: unknown }).response)).deepEqual([
      { kind: 'multiple-choice', choice: 'Yes' },
      { kind: 'multiple-choice', choice: 'No' },
    ]);
  });

  it('should refuse --yes with another answer', async () => {
    // Arrange
    const { controller, gateway } = build(SESSION);

    // Act + Assert
    await should(controller.resolve('A1', { yes: true, no: true })).be.rejectedWith(/exactly one answer/u);
    await should(controller.resolve('A1', { yes: true, approve: true })).be.rejectedWith(/exactly one answer/u);
    should(gateway.applied).be.empty();
  });

  it('should resolve an item that has no ask and no note', async () => {
    // Arrange
    const { controller, gateway } = build(SESSION, snapshot([]));

    // Act
    await controller.resolve('A1', {});

    // Assert
    should(gateway.applied[0]?.request).deepEqual({ action: 'resolve', id: 'A1' });
  });

  it('should drop a blank note rather than record an empty one', async () => {
    // Arrange
    const { controller, gateway } = build(SESSION, snapshot([]));

    // Act
    await controller.resolve('A1', { note: '   ' });

    // Assert
    should(gateway.applied[0]?.request).deepEqual({ action: 'resolve', id: 'A1' });
  });

  it('should dismiss an item with its note', async () => {
    // Arrange
    const { controller, gateway, out } = build(SESSION, snapshot([]));

    // Act
    await controller.dismiss('^A1', { note: 'no longer relevant' });

    // Assert
    should(gateway.applied[0]?.request).deepEqual({ action: 'dismiss', id: 'A1', note: 'no longer relevant' });
    should(out.messages[0]).equal(`dismissed ^A1 — 0 open items in ${SESSION}`);
  });

  it('should dismiss without a note', async () => {
    // Arrange
    const { controller, gateway } = build(SESSION, snapshot([]));

    // Act
    await controller.dismiss('A1', {});

    // Assert
    should(gateway.applied[0]?.request).deepEqual({ action: 'dismiss', id: 'A1' });
  });

  it('should reject an unparseable reference before touching the daemon', async () => {
    // Arrange
    const { controller, gateway } = build(SESSION);

    // Act + Assert
    await should(controller.resolve('nope', {})).be.rejectedWith(/is not an agenda reference/u);
    await should(controller.dismiss('nope', {})).be.rejectedWith(/is not an agenda reference/u);
    should(gateway.applied).be.empty();
  });

  it('should reject conflicting answers before touching the daemon', async () => {
    // Arrange
    const { controller, gateway } = build(SESSION);

    // Act + Assert
    await should(controller.resolve('A1', { approve: true, reject: true })).be.rejectedWith(/exactly one answer/u);
    should(gateway.applied).be.empty();
  });

  it('should emit the protocol snapshot under --json', async () => {
    // Arrange
    const { controller, out } = build(SESSION, snapshot([]));

    // Act
    await controller.dismiss('A1', { json: true });

    // Assert
    should(JSON.parse(String(out.messages[0])).count).equal(0);
  });
});

describe('asks controller steps and body', () => {
  const withInput = (files: Record<string, string>) => {
    const gateway = new RecordingAgendaGateway(board, board);
    const input = { read: async (path: string) => files[path] ?? '' };
    return { gateway, controller: new AsksController(gateway, new CapturingOutput(), SESSION, input) };
  };

  it('should refuse both bodies reading standard input, and a body-file where nothing reads one', async () => {
    // Arrange
    const { controller } = withInput({});
    const { controller: bare } = build(SESSION);

    // Act + Assert
    await should(controller.add(['x'], { jsonFile: '-', bodyFile: '-' })).be.rejectedWith(
      /cannot both read standard input/u,
    );
    await should(bare.add(['x'], { bodyFile: 'body.md' })).be.rejectedWith(/--body-file cannot be read here/u);
  });
});

describe('asks controller add — the two-decisions warning', () => {
  const withCheck = (_unused: readonly unknown[] | undefined, board = snapshot([])) => {
    const gateway = new RecordingAgendaGateway(board);
    const out = new CapturingOutput();
    const controller = new AsksController(gateway, out, SESSION, undefined, () => Date.UTC(2026, 6, 31, 9));
    return { controller, gateway, out };
  };

  const brief = { ...BRIEF, title: 'Pick a relay' };

  it('should warn, and still open, when the ask looks like two decisions', async () => {
    // Arrange
    const { controller, gateway, out } = withCheck([]);

    // Act
    await controller.add(['Approve the relay? And rename the app?'], brief);

    // Assert
    should(gateway.applied).have.length(1);
    should(out.diagnostics[0]).containEql('This looks like two decisions: the ask asks 2 questions in one line.');
  });
});

describe('asks controller tabs (agenda.tabs.1)', () => {
  const tabbed = snapshot([
    agentItem('A2', 'pick a cluster', {
      whereWeAre: '## Status\nBuilding.',
      tabs: [{ id: 'risks', name: 'Risks', body: 'The export may slip.' }],
    }),
  ]);
  const withTabs = () => {
    const gateway = new RecordingAgendaGateway(tabbed, tabbed);
    const out = new CapturingOutput();
    const files: Record<string, string> = { 'where.md': '## Status\nShipped.', 'risks.md': 'None left.' };
    const input = { read: async (path: string) => files[path] ?? '' };
    return { gateway, out, controller: new AsksController(gateway, out, SESSION, input) };
  };

  it('should raise an item with its main tab and tabs of its own', async () => {
    // Arrange
    const { controller, gateway } = withTabs();

    // Act
    await controller.add(['Pick a cluster'], {
      ...BRIEF,
      title: 'Pick a cluster',
      whereFile: 'where.md',
      tabFile: ['Risks=risks.md'],
    });

    // Assert
    should(gateway.applied[0]?.request).containDeep({
      whereWeAre: '## Status\nShipped.',
      tabs: [{ id: 'risks', name: 'Risks', body: 'None left.' }],
    });
  });

  it('should print one tab exactly as written with show --tab', async () => {
    // Arrange
    const { controller, out } = withTabs();

    // Act
    await controller.show('^A2', { tab: 'main' });
    await controller.show('A2', { tab: 'Risks' });

    // Assert
    should(out.messages).deepEqual(['## Status\nBuilding.', 'The export may slip.']);
  });

  it('should list the tabs in the item’s full print, and how to read one whole', async () => {
    // Arrange
    const { controller, out } = withTabs();

    // Act
    await controller.show('A2', {});

    // Assert
    should(out.messages[0]).containEql('tab Risks: The export may slip.');
    should(out.messages[0]).containEql('tabs: Where we are now · Risks (one in full: agenda show ^A2 --tab <name>)');
  });
});

describe('asks controller add — what it refuses before anything is raised', () => {
  const mine = snapshot([agentItem('A3', 'pick a relay', { title: 'Pick a relay' })]);
  const withBoard = (board = mine) => {
    const gateway = new RecordingAgendaGateway(board);
    const out = new CapturingOutput();
    return { gateway, out, controller: new AsksController(gateway, out, SESSION) };
  };

  it('should say which of --premise and --context an add without a brief is missing, and send nothing', async () => {
    // Arrange
    const { controller, gateway } = withBoard();

    // Act
    const failure = await controller
      .add(['pick', 'a', 'relay'], { title: 'Pick a relay' })
      .catch((error: unknown) => error);

    // Assert
    should((failure as Error).message).match(/^agenda add needs --premise and --context: /u);
    should((failure as Error).message).containEql(
      'say --premise "<what is going on>" --context "<the facts around it>"',
    );
    should(gateway.applied).be.empty();
  });
});

describe('asks controller show --json', () => {
  it('should print the item as JSON, whole', async () => {
    // Arrange
    const item = humanItem('A1', 'approve the deploy');
    const gateway = new RecordingAgendaGateway(snapshot([item]));
    const out = new CapturingOutput();
    const controller = new AsksController(gateway, out, SESSION);

    // Act
    await controller.show('A1', { json: true });

    // Assert
    should(JSON.parse(out.messages[0] ?? '')).deepEqual(item);
  });
});

describe('asks controller show — an item the board lists do not hold', () => {
  it('reads an open item of its own by its number, as show --yaml does, and still says "no agenda item" for one that is nowhere', async () => {
    // Arrange: the lists say nothing of A6, the machine knows it
    const item = humanItem('A6', 'pick a relay');
    class ReadsById extends RecordingAgendaGateway {
      override snapshot(sessionId: string) {
        this.read.push(sessionId);
        return Promise.resolve(snapshot([]));
      }
      override readItem(sessionId: string, id: string) {
        this.read.push(sessionId);
        return id === 'A6'
          ? Promise.resolve(item as never)
          : Promise.reject(Object.assign(new Error('not found'), { status: 404 }));
      }
    }
    const gateway = new ReadsById(snapshot([]));
    const out = new CapturingOutput();
    const controller = new AsksController(gateway, out, SESSION);

    // Act
    await controller.show('A6', { json: true });
    const missing = await controller.show('A7', {}).catch((error: unknown) => error);

    // Assert
    should(JSON.parse(out.messages[0] ?? '')).deepEqual(item);
    should((missing as Error).message).match(/^no agenda item \^?A7 in /u);
  });

  it('says "no agenda item" only for a 404: a busy daemon is an error as it is, also for an item the list holds', async () => {
    // Arrange: A12 is open and in the list; the daemon answers 503 to the read by number
    const listedItem = { ...humanItem('A12', 'pick a relay'), projection: 'header' } as never;
    class Busy extends RecordingAgendaGateway {
      override readItem(): Promise<never> {
        return Promise.reject(Object.assign(new Error('daemon is busy'), { status: 503 }));
      }
    }
    const gateway = new Busy(snapshot([listedItem]));
    const controller = new AsksController(gateway, new CapturingOutput(), SESSION);
    const nowhere = new AsksController(new Busy(snapshot([])), new CapturingOutput(), SESSION);

    // Act
    const busy = await nowhere.show('A12', {}).catch((error: unknown) => error);
    const inList = await controller.show('A12', {}).catch((error: unknown) => error);

    // Assert
    should((busy as Error).message).equal('daemon is busy');
    should((inList as Error).message).equal('daemon is busy');
  });

  it('gives an error that carries no status on as it is: no daemon is not "no agenda item"', async () => {
    // Arrange: nobody answers, so the error has no HTTP status
    class Gone extends RecordingAgendaGateway {
      override readItem(): Promise<never> {
        return Promise.reject(new Error('no daemon answers'));
      }
    }
    const controller = new AsksController(new Gone(snapshot([])), new CapturingOutput(), SESSION);

    // Act
    const gone = await controller.show('A12', {}).catch((error: unknown) => error);

    // Assert
    should((gone as Error).message).equal('no daemon answers');
  });
});

describe('asks controller answer', () => {
  it('has no answer verb any more: the answer travels in the item file', () => {
    should((AsksController.prototype as unknown as { answer?: unknown }).answer).be.undefined();
  });
});

describe('asks controller snooze and unsnooze', () => {
  const NOW = Date.parse('2026-11-04T12:00:00.000Z');
  const build3 = () => {
    const gateway = new RecordingAgendaGateway(snapshot([humanItem('A1', 'approve the deploy')]));
    const out = new CapturingOutput();
    const controller = new AsksController(gateway, out, SESSION, undefined, () => NOW);
    return { gateway, out, controller };
  };

  it('should snooze for a span: until now plus that span', async () => {
    // Arrange
    const { controller, gateway, out } = build3();

    // Act
    await controller.snooze('A1', { for: '4h' });

    // Assert
    should(gateway.applied[0]?.request).deepEqual({ action: 'snooze', id: 'A1', until: '2026-11-04T16:00:00.000Z' });
    should(out.messages[0]).containEql('snoozed until 2026-11-04T16:00:00.000Z ^A1');
  });

  it('should snooze until a time given, naming --until when it is not a time', async () => {
    // Arrange
    const { controller, gateway } = build3();

    // Act
    await controller.snooze('A1', { until: '2026-11-05T09:00:00Z' });
    const failure = await controller.snooze('A1', { until: 'soon' }).catch((error: unknown) => error);

    // Assert
    should(gateway.applied[0]?.request).deepEqual({ action: 'snooze', id: 'A1', until: '2026-11-05T09:00:00.000Z' });
    should((failure as Error).message).startWith('--until "soon" is not a time');
    await should(controller.snooze('A1', { for: 'a while' })).be.rejectedWith(/^--for "in a while" is not a time/u);
  });

  it('should refuse both or neither of --for and --until', async () => {
    // Arrange
    const { controller, gateway } = build3();
    const say = 'say how long or until when: --for <time> (like 4h) or --until <time> (like 17:00), not both';

    // Act / Assert
    await should(controller.snooze('A1', {})).be.rejectedWith(say);
    await should(controller.snooze('A1', { for: '1h', until: '17:00' })).be.rejectedWith(say);
    should(gateway.applied).be.empty();
  });

  it('should bring a parked item back to the list', async () => {
    // Arrange
    const { controller, gateway, out } = build3();

    // Act
    await controller.unsnooze('A1', {});

    // Assert
    should(gateway.applied[0]?.request).deepEqual({ action: 'unsnooze', id: 'A1' });
    should(out.messages[0]).containEql('back on the list ^A1');
  });
});

describe('asks controller add — files it reads', () => {
  it('should raise with the body a --body-file holds', async () => {
    // Arrange
    const gateway = new RecordingAgendaGateway(snapshot([]));
    const controller = new AsksController(gateway, new CapturingOutput(), SESSION, {
      read: async () => 'The long story',
    });

    // Act
    await controller.add(['pick'], { ...BRIEF, title: 'Pick', bodyFile: 'body.md' });

    // Assert
    should(gateway.applied[0]?.request).containEql({ action: 'add', body: 'The long story' });
  });
});

describe('asks controller add — files it cannot read', () => {
  it('should refuse --body-file where no file can be read, and write nothing', async () => {
    // Arrange
    const gateway = new RecordingAgendaGateway(snapshot([]));
    const controller = new AsksController(gateway, new CapturingOutput(), SESSION);

    // Act
    const failure = await controller
      .add(['pick'], { ...BRIEF, title: 'Pick', bodyFile: 'body.md' })
      .catch((e: unknown) => e);

    // Assert
    should((failure as Error).message).equal('--body-file cannot be read here');
    should(gateway.applied).be.empty();
  });
});
