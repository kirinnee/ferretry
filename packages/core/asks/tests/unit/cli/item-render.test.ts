import { describe, it } from 'bun:test';
import { AgendaSnapshotSchema } from '@ferretry/core-asks/contract';
import should from 'should';
import { renderAgendaHistory, renderAgendaList, renderAgendaMutation } from '../../../cli/lib/item-render.ts';
import { agentItem, humanItem, resolvedItem, SESSION, snapshot } from './fixtures.ts';

const row = (text: string, index: number): string => text.split('\n')[index] ?? '';

describe('attention fixtures', () => {
  it('should be shapes the protocol actually accepts', () => {
    // Act
    const actual = AgendaSnapshotSchema.safeParse(
      snapshot([humanItem('A1', 'approve the deploy'), agentItem('A2', 'pick a cluster')], {
        resolved: [resolvedItem('A3', 'old thing')],
      }),
    );

    // Assert — rendering a shape the wire would reject proves nothing.
    should(actual.success).be.true();
  });
});

describe('attention listing', () => {
  it('should say so when nothing is waiting', () => {
    should(renderAgendaList(snapshot([]))).equal('Nothing on the agenda.');
    should(renderAgendaList(snapshot([]), undefined, { items: [], open: 0, putOff: 0 })).equal(
      'Nothing on the agenda.',
    );
  });

  it('should head the listing with the number of the same rows', () => {
    // Act
    const board = snapshot([humanItem('A1', 'approve the deploy')]);
    const one = renderAgendaList(board, undefined, { items: [], open: 1, putOff: 0 });
    const more = renderAgendaList(board, undefined, { items: [], open: 3, putOff: 1 });
    const unasked = renderAgendaList(board);
    const unread = renderAgendaList(board, undefined, 'unread');

    // Assert
    should(row(one, 0)).equal(`1 open item in ${SESSION} — oldest first`);
    should(row(more, 0)).equal(`3 open items in ${SESSION}, 1 put off — oldest first`);
    should(row(unasked, 0)).equal(`Open items in ${SESSION} — oldest first`);
    should(row(unread, 0)).startWith('The items written on the agenda could not be read now');
    should(row(unread, 1)).equal(`Open items in ${SESSION} — oldest first`);
    should(unread).containEql('approve the deploy');
  });

  it('should list every open item of the ferret once, oldest first, and say whose move each is', () => {
    const written = (id: string, at: string, over: object = {}) =>
      ({
        id,
        type: 'agenda',
        title: `Item ${id}`,
        waiting: 'owner',
        raisedBy: 'agent',
        from: SESSION,
        at,
        ...over,
      }) as never;
    const board = snapshot([humanItem('A1', 'approve the deploy', { waitingSince: '2026-07-31T09:00:00.000Z' })]);
    const list = renderAgendaList(board, undefined, {
      items: [
        written('A4', '2026-07-31T10:00:00.000Z', { waiting: 'snoozed', snoozedUntil: '2026-08-01T09:00:00.000Z' }),
        written('A1', '2026-07-31T09:00:00.000Z', { type: 'question', raisedBy: 'human' }),
        written('A3', '2026-07-31T08:30:00.000Z', { raisedBy: 'daemon', from: undefined }),
        written('A2', '2026-07-31T08:00:00.000Z', { waiting: 'ferret' }),
      ],
      open: 3,
      putOff: 1,
    });

    const lines = list.split('\n');
    should(lines.slice(0, 7)).deepEqual([
      `3 open items in ${SESSION}, 1 put off — oldest first`,
      '  ^A2  [item]  Item A2',
      "      ferret's turn",
      '      whole: fy agenda show A2',
      '  ^A3  [Ferretry]  Item A3',
      "      owner's turn. Ferretry asks it about this ferret: the owner alone answers it, the ferret cannot close it",
      '      whole: fy agenda show A3',
    ]);
    // What the board knows more of is drawn as before, and once.
    should(list.split('approve the deploy').length).equal(2);
    should(lines.slice(-3)).deepEqual([
      '  ^A4  [item]  Item A4',
      '      put off by the owner until 2026-08-01T09:00:00.000Z',
      '      whole: fy agenda show A4',
    ]);
  });

  it('should render an item as its reference, source and subject', () => {
    // Act
    const actual = renderAgendaList(snapshot([humanItem('A1', 'approve  the\n deploy')]));

    // Assert — the subject is flattened so the head of an item is always one line.
    should(row(actual, 1)).equal('  ^A1  [question]  approve the deploy');
  });

  it('should show why, how to resolve, and who raised it', () => {
    // Act
    const actual = renderAgendaList(snapshot([agentItem('A2', 'pick a cluster')]));

    // Assert
    should(row(actual, 3)).equal('      why: nothing else can proceed');
    should(row(actual, 4)).equal('      resolve: answer on the board');
    should(row(actual, 5)).equal('      stage: explainer · since 2026-07-31T09:05:00.000Z · raised by agent sol');
  });

  it('should not invent a name for an unnamed agent', () => {
    // Act
    const actual = renderAgendaList(snapshot([agentItem('A2', 'pick a cluster', { raisedByName: null })]));

    // Assert
    should(actual).containEql('raised by agent');
    should(actual).not.containEql('agent null');
  });

  it('should include context only when there is some', () => {
    // Act
    const withContext = renderAgendaList(snapshot([humanItem('A1', 'x', { context: 'the CI job times out' })]));
    const withBlank = renderAgendaList(snapshot([humanItem('A1', 'x', { context: '   ' })]));

    // Assert
    should(withContext).containEql('      context: the CI job times out');
    should(withBlank).not.containEql('context:');
  });

  it('should print the premise before the context and the decided points after it, only when there are some', () => {
    // Act
    const full = renderAgendaList(
      snapshot([
        humanItem('A1', 'x', {
          premise: '- login expires',
          context: 'keepalive fixes it',
          decided: '- shared account',
        }),
      ]),
    );
    const blank = renderAgendaList(snapshot([humanItem('A1', 'x', { premise: '  ', decided: ' ' })]));

    // Assert
    should(full).containEql('      premise: - login expires');
    should(full).containEql('      decided: - shared account');
    should(full.indexOf('premise:')).be.below(full.indexOf('context:'));
    should(full.indexOf('context:')).be.below(full.indexOf('decided:'));
    should(blank).not.containEql('premise:');
    should(blank).not.containEql('decided:');
  });

  it('should print the ferret’s answer to the owner’s question, saying the options are still open, only when there is one', () => {
    // Act
    const answered = renderAgendaList(
      snapshot([humanItem('A1', 'x', { questionAnswer: 'WAL is the write-ahead log' })]),
    );
    const blank = renderAgendaList(snapshot([humanItem('A1', 'x', { questionAnswer: '  ' })]));

    // Assert
    should(answered).containEql(
      "      answer to the owner's question: WAL is the write-ahead log (the options are still open)",
    );
    should(blank).not.containEql('answer to the owner');
  });

  it('should print the still-open points right after the decided ones, only when there are some', () => {
    // Act
    const full = renderAgendaList(
      snapshot([humanItem('A1', 'x', { decided: '- shared account', stillOpen: '- rollback plan' })]),
    );
    const blank = renderAgendaList(snapshot([humanItem('A1', 'x', { stillOpen: ' ' })]));

    // Assert
    should(full).containEql('      still open: - rollback plan');
    should(full.indexOf('decided:')).be.below(full.indexOf('still open:'));
    should(blank).not.containEql('still open:');
  });

  it('should print the structured brief, and drop a why that only repeats the summary', () => {
    // Act
    const rich = renderAgendaList(
      snapshot([
        humanItem('A1', 'Approve the plan', {
          why: 'Approve the plan',
          terms: [{ term: 'OCI', meaning: 'Oracle Cloud Infrastructure' }],
          questions: [
            {
              question: 'Which plan?',
              options: [{ label: 'Defaults' }, { label: 'Changes' }],
              recommended: 'Defaults',
              why: 'It runs today',
            },
            { question: 'When?' },
          ],
          recommendation: { decision: 'Defaults, today', why: 'Lowest risk' },
          impact: 'You stay logged out',
          urgency: 'today',
          links: [{ label: 'Plan', target: '#F12' }, { target: 'https://example.invalid/pr/1' }],
        }),
      ]),
    );

    // Assert
    should(rich).containEql('      q1: Which plan?');
    should(rich).containEql('        options: "Defaults" | "Changes"');
    should(rich).containEql('        recommended: Defaults — It runs today');
    should(rich).containEql('      q2: When?');
    should(rich).containEql('      recommend: Defaults, today — Lowest risk');
    should(rich).containEql('      impact: You stay logged out — by today');
    should(rich).containEql('      terms: OCI = Oracle Cloud Infrastructure');
    should(rich).containEql('      links: Plan · https://example.invalid/pr/1');
    should(rich).not.containEql('why:');
  });

  it('should print each option detail under the item', () => {
    // Act
    const rich = renderAgendaList(
      snapshot([
        humanItem('A1', 'Approve the plan', {
          optionDetails: [{ label: 'Go', detail: 'Ship it **now**' }],
        }),
      ]),
    );

    // Assert
    should(rich).containEql('      option "Go": Ship it **now**');
  });

  it('should spell out what each ask kind wants from the human', () => {
    // Act
    const permission = renderAgendaList(snapshot([humanItem('A1', 'x', { ask: { kind: 'permission' } })]));
    const review = renderAgendaList(snapshot([humanItem('A1', 'x', { ask: { kind: 'answer-review' } })]));
    const open = renderAgendaList(snapshot([humanItem('A1', 'x', { ask: { kind: 'open-question' } })]));
    const choice = renderAgendaList(
      snapshot([
        humanItem('A1', 'x', {
          ask: { kind: 'multiple-choice', options: [{ label: 'ship it' }, { label: 'hold' }] },
        }),
      ]),
    );

    // Assert
    should(permission).containEql('answers: ← Deny · → Approve');
    should(review).containEql('answers: ← Request changes · → Approve');
    should(open).containEql('answer: write a full answer');
    should(choice).containEql('answers: ← ship it · → hold');
  });

  it('should say several questions want one reply, each answer numbered, and offer them no answers', () => {
    // Act
    const several = renderAgendaList(
      snapshot([
        humanItem('A1', 'x', {
          ask: { kind: 'open-question' },
          questions: [
            { question: 'Which region?', options: [{ label: 'EU' }, { label: 'US' }] },
            { question: 'OK to restart?' },
          ],
        }),
      ]),
    );

    // Assert
    should(several).containEql('answer: one reply, each answer numbered');
    should(several).not.containEql('answers: ←');
  });

  it('should list a form’s fields by id and type, with the options of a pick', () => {
    // Act
    const form = renderAgendaList(
      snapshot([
        humanItem('A1', 'x', {
          kind: 'form',
          ask: { kind: 'open-question' },
          fields: [
            { id: '1', type: 'one', label: 'Which region?', options: [{ label: 'EU' }, { label: 'US' }] },
            { id: '2', type: 'text', label: 'Anything else?' },
          ],
        }),
      ]),
    );

    // Assert
    should(form).containEql('field 1 (one): 1. Which region?: "EU" | "US"');
    should(form).containEql('field 2 (text): 2. Anything else?');
  });

  it('should omit the answer hint for an item with no ask', () => {
    // Act
    const actual = renderAgendaList(snapshot([humanItem('A1', 'x')]));

    // Assert
    should(actual).not.containEql('answer:');
  });

  it('should order items oldest first, whatever order the daemon sent', () => {
    // Arrange
    const newer = humanItem('A2', 'newer', { waitingSince: '2026-07-31T12:00:00.000Z' });
    const older = humanItem('A1', 'older', { waitingSince: '2026-07-31T08:00:00.000Z' });

    // Act — kteam printed "oldest first" and then trusted the daemon's order.
    const actual = renderAgendaList(snapshot([newer, older]));

    // Assert
    should(row(actual, 1)).containEql('older');
  });

  it('should break an equal wait on the item ordinal', () => {
    // Arrange
    const at = '2026-07-31T08:00:00.000Z';
    const second = humanItem('A2', 'second', { waitingSince: at });
    const first = humanItem('A1', 'first', { waitingSince: at });

    // Act
    const actual = renderAgendaList(snapshot([second, first]));

    // Assert
    should(row(actual, 1)).containEql('first');
  });

  it('should warn about unreadable entries while still listing the readable ones', () => {
    // Act — kteam replaced the entire list with this warning, hiding every valid item.
    const actual = renderAgendaList(snapshot([humanItem('A1', 'still urgent')], { parseErrors: 2 }));

    // Assert
    should(row(actual, 0)).equal(
      'Warning: 2 entries on this agenda could not be read; the list below may be incomplete.',
    );
    should(actual).containEql('still urgent');
  });

  it('should count a single unreadable entry in the singular', () => {
    // Act
    const actual = renderAgendaList(snapshot([], { parseErrors: 1 }));

    // Assert
    should(row(actual, 0)).containEql('Warning: 1 entry on this agenda');
    should(row(actual, 1)).equal('Nothing on the agenda.');
  });

  it('should elide a subject longer than the row budget', () => {
    // Act
    const actual = renderAgendaList(snapshot([humanItem('A1', 'q'.repeat(120))]));

    // Assert
    should(actual).containEql(`${'q'.repeat(83)}…`);
  });
});

describe('attention history', () => {
  it('should say so when nothing has been resolved', () => {
    // Act
    const actual = renderAgendaHistory(snapshot([]));

    // Assert
    should(actual).equal('No recorded resolutions.');
  });

  it('should record who resolved an item and when', () => {
    // Act
    const actual = renderAgendaHistory(snapshot([], { resolved: [resolvedItem('A1', 'approve the deploy')] }));

    // Assert
    should(row(actual, 0)).equal(`Recent resolutions in ${SESSION} — newest first`);
    should(row(actual, 1)).equal('  ^A1  approve the deploy · resolved by human at 2026-07-31T10:00:00.000Z');
  });

  it('should name a dismissal as a dismissal', () => {
    // Act
    const actual = renderAgendaHistory(
      snapshot([], { resolved: [resolvedItem('A1', 'stale ask', { disposition: 'dismissed' })] }),
    );

    // Assert
    should(actual).containEql('· dismissed by human at');
  });

  it('should say a ferret closing a question the owner never answered withdrew it', () => {
    // Act
    const withdrawn = renderAgendaHistory(
      snapshot([], {
        resolved: [
          resolvedItem('A1', 'which region', {
            resolvedBy: 'agent',
            resolvedByName: 'sol',
            ask: { kind: 'permission' },
            resolutionNote: 'The owner answered in chat',
          }),
        ],
      }),
    );
    const answered = renderAgendaHistory(
      snapshot([], {
        resolved: [
          resolvedItem('A2', 'deploy?', {
            ask: { kind: 'permission' },
            response: { kind: 'permission', decision: 'approve' },
          }),
        ],
      }),
    );
    const info = renderAgendaHistory(snapshot([], { resolved: [resolvedItem('A3', 'fyi', { resolvedBy: 'agent' })] }));

    // Assert
    should(withdrawn).containEql('· withdrawn by agent');
    should(withdrawn).containEql('The owner answered in chat');
    should(answered).containEql('· resolved by human');
    should(info).containEql('· resolved by agent');
  });

  it('should show the recorded answer and note', () => {
    // Act
    const actual = renderAgendaHistory(
      snapshot([], {
        resolved: [
          resolvedItem('A1', 'approve the deploy', {
            ask: { kind: 'permission' },
            response: { kind: 'permission', decision: 'approve' },
            resolutionNote: 'after the smoke test passed',
          }),
        ],
      }),
    );

    // Assert
    should(actual).containEql('— approved — after the smoke test passed');
  });

  it('should omit a blank note', () => {
    // Act
    const actual = renderAgendaHistory(
      snapshot([], { resolved: [resolvedItem('A1', 'x', { resolutionNote: '   ' })] }),
    );

    // Assert
    should(actual).not.containEql('—  ');
  });

  it('should name the agent that resolved an item', () => {
    // Act
    const actual = renderAgendaHistory(
      snapshot([], { resolved: [resolvedItem('A1', 'x', { resolvedBy: 'agent', resolvedByName: 'sol' })] }),
    );

    // Assert
    should(actual).containEql('resolved by agent sol at');
  });

  it('should order resolutions newest first', () => {
    // Arrange
    const older = resolvedItem('A1', 'older', { resolvedAt: '2026-07-31T09:00:00.000Z' });
    const newer = resolvedItem('A2', 'newer', { resolvedAt: '2026-07-31T11:00:00.000Z' });

    // Act
    const actual = renderAgendaHistory(snapshot([], { resolved: [older, newer] }));

    // Assert
    should(row(actual, 1)).containEql('newer');
  });

  it('should break an equal resolution time on the item ordinal, newest id first', () => {
    // Arrange
    const at = '2026-07-31T09:00:00.000Z';
    const first = resolvedItem('A1', 'first', { resolvedAt: at });
    const second = resolvedItem('A2', 'second', { resolvedAt: at });

    // Act
    const actual = renderAgendaHistory(snapshot([], { resolved: [first, second] }));

    // Assert
    should(row(actual, 1)).containEql('second');
  });

  it('should warn about unreadable entries here too', () => {
    // Act
    const actual = renderAgendaHistory(snapshot([], { parseErrors: 1 }));

    // Assert
    should(row(actual, 0)).containEql('could not be read');
  });
});

describe('attention confirmations', () => {
  it('should report a mutation with the reference and what is still waiting', () => {
    // Act
    const actual = renderAgendaMutation('resolved', '^A3', snapshot([]), { open: 1, putOff: 0 });

    // Assert
    should(actual).equal(`resolved ^A3 — 1 open item in ${SESSION}`);
  });

  it('should report a mutation that names no reference', () => {
    // Act
    const actual = renderAgendaMutation('attention recorded', undefined, snapshot([]), { open: 0, putOff: 2 });

    // Assert
    should(actual).equal(`attention recorded — 0 open items in ${SESSION}, 2 put off`);
  });

  it('should leave the number out when it could not be read, whatever the board holds', () => {
    // Act
    const actual = renderAgendaMutation('dismissed', '^A3', snapshot([humanItem('A1', 'x')]), undefined);

    // Assert
    should(actual).equal(`dismissed ^A3 in ${SESSION}`);
  });

  it('should print what the daemon noted about the raise, line by line', () => {
    // Act
    const actual = renderAgendaMutation(
      'attention ^A2 recorded',
      undefined,
      {
        ...snapshot([humanItem('A2', 'x')]),
        notes: ['&F12 is asking already; this was raised without the card'],
      },
      { open: 1, putOff: 0 },
    );

    // Assert
    should(actual.split('\n')).deepEqual([
      `attention ^A2 recorded — 1 open item in ${SESSION}`,
      'Note: &F12 is asking already; this was raised without the card',
    ]);
  });

  it('should warn when the raise reached no device, and say nothing when one was enrolled', () => {
    // Arrange
    const ONE = { open: 1, putOff: 0 };
    const nobody = { ...snapshot([humanItem('A1', 'x')]), enrolled: 0 };
    const somebody = { ...snapshot([humanItem('A1', 'x')]), enrolled: 2 };

    // Act
    const warned = renderAgendaMutation('attention ^A1 recorded', undefined, nobody, ONE, 'A1');
    const quiet = renderAgendaMutation('attention ^A1 recorded', undefined, somebody, ONE, 'A1');

    // Assert
    should(warned.split('\n')[1]).startWith('Warning: no device will be notified (0 enrolled).');
    should(quiet).equal(`attention ^A1 recorded — 1 open item in ${SESSION}`);
  });
});

describe('writing advice', () => {
  it('should print the daemon warnings under the confirmation, with the fix to run', () => {
    // Arrange
    const warned = {
      ...snapshot([]),
      warnings: ['summary is 120 characters; keep it under 90', 'links ("https://x.example")'],
    };

    // Act
    const actual = renderAgendaMutation('attention A4 recorded', undefined, warned, { open: 0, putOff: 0 }, 'A4');

    // Assert
    should(actual.split('\n')).deepEqual([
      `attention A4 recorded — 0 open items in ${SESSION}`,
      "Reads hard for someone who hasn't followed — withdraw it with `agenda dismiss ^A4` and raise it again:",
      '  - summary is 120 characters; keep it under 90',
      '  - links ("https://x.example")',
    ]);
  });

  it('should name no id when the new item could not be told apart', () => {
    // Arrange
    const warned = { ...snapshot([]), warnings: ['summary is long'] };

    // Act
    const actual = renderAgendaMutation('attention recorded', undefined, warned, undefined);

    // Assert
    should(actual).containEql('withdraw it with `agenda dismiss <id>`');
  });
});

describe('attention listing steps and body', () => {
  it('should number the steps with a tick on the done ones, then show the body', () => {
    // Act
    const actual = renderAgendaList(
      snapshot([
        agentItem('A1', 'log in', {
          steps: ['Run `fy login`', 'Paste the code', 'Press Enter'],
          stepsDone: [0, 2],
          body: 'Some\nnotes',
        }),
      ]),
    );

    // Assert
    should(actual).containEql('steps (2/3 done):');
    should(actual).containEql('1. ✓ Run `fy login`');
    should(actual).containEql('2. · Paste the code');
    should(actual).containEql('3. ✓ Press Enter');
    should(actual).containEql('body: Some notes');
  });
});

describe('attention to-do items', () => {
  it('should say what a task wants and that it waits on the ferret once more information was asked', () => {
    // Act
    const plain = renderAgendaList(snapshot([agentItem('A2', 'log in', { ask: { kind: 'task' } })]));
    const waiting = renderAgendaList(
      snapshot([
        agentItem('A2', 'log in', {
          ask: { kind: 'task' },
          waitingOn: 'ferret',
          askedAt: '2026-07-31T09:10:00.000Z',
        }),
      ]),
    );

    // Assert
    should(plain).containEql('answers: → Mark as done');
    should(plain).not.containEql("ferret's turn");
    should(waiting).containEql("ferret's turn: more information asked 2026-07-31T09:10:00.000Z");
  });
});

describe('agenda turns', () => {
  it('should say whose turn an item is, and what the ferret can do when the owner wrote about it', () => {
    // Act
    const discussed = renderAgendaList(
      snapshot([
        agentItem('A2', 'log in', {
          waitingOn: 'ferret',
          waitingFor: 'discussion',
          askedAt: '2026-07-31T09:10:00.000Z',
        }),
      ]),
    );
    const asked = renderAgendaList(
      snapshot([
        agentItem('A2', 'log in', { waitingOn: 'ferret', waitingFor: 'info', askedAt: '2026-07-31T09:10:00.000Z' }),
      ]),
    );

    // Assert
    should(discussed).containEql("ferret's turn: the owner wrote about this");
    should(discussed).containEql('agenda put');
    should(discussed).not.containEql('agenda surface');
    should(asked).containEql("ferret's turn: more information asked");
    should(asked).not.containEql('the owner wrote about this');
  });

  it('should say when a snoozed item comes back, and what the ferret does with one the owner replied to', () => {
    // Act
    const snoozed = renderAgendaList(
      snapshot([
        {
          ...agentItem('A2', 'log in', { neededBy: '2026-07-31T15:00:00.000Z' }),
          parked: { reason: 'snoozed', at: '2026-07-31T09:00:00.000Z', until: '2026-07-31T17:00:00.000Z' },
        },
      ]),
    );
    const replied = renderAgendaList(
      snapshot([
        { ...agentItem('A3', 'pick a region'), parked: { reason: 'replied', at: '2026-07-31T09:10:00.000Z' } },
      ]),
    );

    // Assert — the deadline comes first, so that is when it wakes
    should(snoozed).containEql('snoozed by the owner until 2026-07-31T15:00:00.000Z');
    should(snoozed).not.containEql('agenda surface');
    should(snoozed).not.containEql("owner's turn");
    should(replied).containEql('resting (since 2026-07-31T09:10:00.000Z), waiting on you: the owner replied');
    should(replied).containEql('agenda put A3');
    should(replied).not.containEql('agenda rest');
    should(replied).not.containEql('agenda surface');
    should(replied).containEql('agenda done');
  });

  it("should say it is the owner's turn on a fresh ask, and print what the item blocks", () => {
    // Act
    const fresh = renderAgendaList(
      snapshot([
        agentItem('A2', 'approve the deploy', {
          blockingNow: true,
          willBlock: 'the 14:00 deploy',
          neededBy: '2026-07-31T14:00:00.000Z',
        }),
      ]),
    );
    const plain = renderAgendaList(snapshot([agentItem('A3', 'pick a color')]));
    const notice = renderAgendaList(snapshot([agentItem('A4', 'build is green', { notice: true, ping: true })]));

    // Assert
    should(fresh).containEql("owner's turn");
    should(fresh).containEql('blocking now: the ferret is stopped until this is answered');
    should(fresh).containEql('will block: the 14:00 deploy');
    should(fresh).containEql('needed by: 2026-07-31T14:00:00.000Z');
    should(plain).not.containEql('blocking now');
    should(plain).not.containEql('needed by');
    should(notice).containEql('notice: read, not answered (pinged)');
    should(notice).not.containEql("owner's turn");
  });
});

describe('attention cards', () => {
  it('should head a titled item by its title, then the ask, then the answers as the swipes point', () => {
    // Act
    const actual = renderAgendaList(
      snapshot([
        humanItem('A1', 'Ship the release now?', {
          title: 'Release',
          kind: 'yesno',
          ask: { kind: 'multiple-choice', options: [{ label: 'Yes' }, { label: 'No' }] },
        }),
      ]),
    );

    // Assert
    should(row(actual, 1)).equal('  ^A1  [question]  Release');
    should(row(actual, 2)).equal('      ask: Ship the release now?');
    should(row(actual, 3)).equal('      answers: ← No · → Yes');
  });

  it('should print Yes and No as ← No · → Yes whichever order the ferret listed them in', () => {
    // Act
    const printed = (labels: readonly string[]) =>
      row(
        renderAgendaList(
          snapshot([
            humanItem('A1', 'Ship the release now?', {
              title: 'Release',
              kind: 'yesno',
              ask: { kind: 'multiple-choice', options: labels.map(label => ({ label })) },
            }),
          ]),
        ),
        3,
      );

    // Assert
    should(printed(['Yes', 'No'])).equal('      answers: ← No · → Yes');
    should(printed(['No', 'Yes'])).equal('      answers: ← No · → Yes');
  });

  it('should lay a permission card with an up answer out left, up, right', () => {
    // Act
    const actual = renderAgendaList(
      snapshot([
        humanItem('A1', 'Run the migration?', {
          title: 'Migration',
          kind: 'permission',
          ask: { kind: 'permission' },
          answers: [
            { direction: 'left', does: 'reject', label: 'Deny' },
            { direction: 'up', does: 'approve', label: 'Always allow' },
            { direction: 'right', does: 'approve', label: 'Allow' },
          ],
        }),
      ]),
    );

    // Assert
    should(actual).containEql('answers: ← Deny · ↑ Always allow · → Allow');
  });

  it('should name a row of three in its buttons’ shorter words, cut at a word, and a row of two in longer ones', () => {
    // Act
    const printed = (labels: readonly string[]) =>
      renderAgendaList(
        snapshot([
          humanItem('A1', 'Which fix?', {
            title: 'Fix',
            kind: 'choice',
            ask: { kind: 'multiple-choice', options: labels.map(label => ({ label })) },
          }),
        ]),
      );

    // Assert
    should(printed(['Lock the whole session row', 'Retry with backoff', 'Do nothing at all'])).containEql(
      'answers: ← Lock the whole… · ↑ Retry with backoff · → Do nothing at all',
    );
    should(printed(['Lock the whole session row', 'Wait'])).containEql('answers: ← Lock the whole session… · → Wait');
  });

  it('should say a Markdown label in its button’s plain words, cut where the button cuts it', () => {
    // Act
    const actual = renderAgendaList(
      snapshot([
        humanItem('A1', 'Which fix?', {
          title: 'Fix',
          kind: 'choice',
          ask: {
            kind: 'multiple-choice',
            options: [{ label: '**Ship** it' }, { label: '**Lock** the whole session row' }, { label: '`Wait`' }],
          },
        }),
      ]),
    );

    // Assert
    should(actual).containEql('answers: ← Ship it · ↑ Lock the whole… · → Wait');
    should(actual).not.containEql('**');
  });

  it('should keep an old item headed by its ask and still show derived answers', () => {
    // Act
    const actual = renderAgendaList(snapshot([humanItem('A1', 'approve the deploy', { ask: { kind: 'permission' } })]));

    // Assert
    should(row(actual, 1)).equal('  ^A1  [question]  approve the deploy');
    should(actual).not.containEql('ask: approve the deploy');
    should(row(actual, 2)).equal('      answers: ← Deny · → Approve');
  });

  it('should name an old item’s options past the third so none is hidden', () => {
    // Act
    const actual = renderAgendaList(
      snapshot([
        humanItem('A1', 'which one', {
          ask: { kind: 'multiple-choice', options: [{ label: 'a' }, { label: 'b' }, { label: 'c' }, { label: 'd' }] },
        }),
      ]),
    );

    // Assert
    should(actual).containEql('also "');
    should(actual).containEql('"d"');
  });
});

describe('a resting item in the list', () => {
  const RESTED = '2026-07-31T09:00:00.000Z';
  const resting = (rest: Record<string, unknown>) =>
    snapshot([
      {
        ...agentItem('A3', 'pick a region'),
        whereWeAre: 'The two regions are priced.',
        parked: { reason: 'replied', at: RESTED },
        resting: { at: RESTED, ...rest },
      } as never,
    ]);

  it('should say how long it has rested, in minutes, hours or days, and where things stand', () => {
    // Act
    const minutes = renderAgendaList(resting({ sub: 'waiting-on-ferret' }), '2026-07-31T09:45:00.000Z');
    const hours = renderAgendaList(resting({ sub: 'waiting-on-ferret' }), '2026-07-31T12:00:00.000Z');
    const days = renderAgendaList(resting({ sub: 'waiting-on-ferret' }), '2026-08-03T09:00:00.000Z');
    const unknown = renderAgendaList(resting({ sub: 'waiting-on-ferret' }));

    // Assert
    should(minutes).containEql('resting 45m (since 2026-07-31T09:00:00.000Z), waiting on you');
    should(hours).containEql('resting 3h (since');
    should(days).containEql('resting 3d (since');
    should(unknown).containEql('resting (since 2026-07-31T09:00:00.000Z)');
    should(minutes).containEql('where we are: The two regions are priced.');
  });

  it('should say what the ferret is working on, and how to bring it back or close it', () => {
    // Act
    const working = renderAgendaList(resting({ sub: 'working', why: 'checking the prices' }), RESTED);

    // Assert
    should(working).containEql('resting 0m (since 2026-07-31T09:00:00.000Z), working: checking the prices');
    should(working).containEql('`agenda put A3` when you need the owner');
    should(working).containEql('`agenda done A3` when nothing more is expected');
  });

  it('should show the resting age of an item waiting on the ferret for information or a discussion, keeping its instructions', () => {
    // Arrange
    const asked = '2026-07-31T09:10:00.000Z';
    const board = snapshot([
      agentItem('A2', 'log in', { waitingOn: 'ferret', waitingFor: 'info', askedAt: asked }),
      agentItem('A3', 'pick a region', { waitingOn: 'ferret', waitingFor: 'discussion', askedAt: asked }),
    ]);

    // Act
    const text = renderAgendaList(board, '2026-07-31T12:10:00.000Z');

    // Assert
    should(text).containEql(`resting 3h (since ${asked}), ferret's turn: more information asked`);
    should(text).containEql(`resting 3h (since ${asked}), ferret's turn: the owner wrote about this`);
    should(text).containEql('`agenda put`');
  });
});
