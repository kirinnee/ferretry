import { describe, it } from 'bun:test';
import should from 'should';
import {
  AgendaActionRequestSchema,
  AgendaConfirmsSchema,
  AgendaItemSchema,
  agendaConfirmsProblems,
} from '../../../../contract/snapshot/agenda.ts';

const ADD = {
  action: 'add',
  title: 'Jev price correction',
  subject: 'Allow the Jev price correction?',
  why: 'the cap counts with a price 50 times too high',
  howToResolve: 'Allow, Deny or Discard change',
  confirms: 'warden.yaml',
} as const;

const CONFIRMS = {
  path: 'warden.yaml',
  etag: 'a'.repeat(64),
  changes: ['the Jev price the cap counts with goes down from 2 to 0.042'],
};

describe('a confirmation on the agenda', () => {
  it('should carry the file, the held edit’s digest and at least one change, and may be restated', () => {
    // Arrange / Act / Assert
    should(AgendaConfirmsSchema.safeParse(CONFIRMS).success).be.true();
    should(AgendaConfirmsSchema.safeParse({ ...CONFIRMS, restated: true }).success).be.true();
    should(AgendaConfirmsSchema.safeParse({ ...CONFIRMS, changes: [] }).success).be.false();
    should(AgendaConfirmsSchema.safeParse({ ...CONFIRMS, restated: false }).success).be.false();
    should(AgendaConfirmsSchema.safeParse({ ...CONFIRMS, extra: 1 }).success).be.false();
  });

  it('should ride on an item', () => {
    // Arrange
    const item = {
      id: 'A1',
      source: 'agent-raised',
      sourceRef: null,
      subject: ADD.subject,
      why: ADD.why,
      waitingSince: '2026-10-30T09:00:00.000Z',
      howToResolve: ADD.howToResolve,
      raisedBy: 'agent',
      raisedBySession: 's1',
      raisedByName: null,
      confirms: CONFIRMS,
    };

    // Act
    const parsed = AgendaItemSchema.safeParse(item);

    // Assert
    should(parsed.success).be.true();
    should(parsed.data?.confirms).deepEqual(CONFIRMS);
  });

  it('should refuse an add that names a file to confirm: the field is gone, never taken with it passed over', () => {
    // Arrange / Act
    const parsed = AgendaActionRequestSchema.safeParse(ADD);

    // Assert
    should(parsed.success).be.false();
  });

  it('should say what a confirmation may not carry', () => {
    // Arrange
    const clashing = {
      confirms: 'warden.yaml',
      notice: true as const,
      ask: { kind: 'permission' },
      answers: [{ direction: 'right', label: 'Approve', does: 'approve' }],
      kind: 'permission',
      questions: [{ question: 'apply it?' }],
    };

    // Act
    const problems = agendaConfirmsProblems(clashing);

    // Assert
    should(problems).containDeep([
      'a confirmation is answered, so it is not a notice',
      'a confirmation has no ask of its own: its answers are Allow, Deny and Discard change',
      'a confirmation has no answers of its own: they are Allow, Deny and Discard change',
      'a confirmation has no kind of its own: it is a choice',
      'a confirmation asks one thing, whether to apply the change: no questions',
    ]);
  });

  it('should find nothing wrong with an add that confirms nothing', () => {
    // Arrange / Act / Assert
    should(agendaConfirmsProblems({ kind: 'choice', ask: {} })).be.empty();
  });
});
