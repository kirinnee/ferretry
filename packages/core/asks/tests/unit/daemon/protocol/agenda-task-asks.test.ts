import { describe, it } from 'bun:test';
import should from 'should';
import { type AgendaTaskAsk, AgendaItemSchema } from '../../../../contract/snapshot/agenda.ts';
import {
  taskAgendaReference,
  isGeneratedTaskAgendaAsk,
  parseTaskAgendaReference,
} from '../../../../contract/snapshot/agenda-task-asks.ts';

const AT = '2026-11-03T09:00:00.000Z';
const LATER = '2026-11-03T10:00:00.000Z';

const gate = (taskId: string, entry = 1, outcome: 'close' | 'reopen-with-agenda' = 'close'): AgendaTaskAsk['gate'] => ({
  cardId: taskId,
  laneId: 'tested',
  laneName: 'Ready to try',
  entry,
  projectId: 'p-1',
  options: [{ id: 'o0', label: 'Done', outcome }],
});
const open = (taskId: string, entry = 1): AgendaTaskAsk => ({ gate: gate(taskId, entry), at: AT });
const answered = (taskId: string, entry = 1): AgendaTaskAsk => ({
  ...open(taskId, entry),
  answer: { at: LATER, response: { kind: 'multiple-choice', choice: 'Done' }, receipt: 'a'.repeat(64) },
});

describe('the card agenda reference', () => {
  it('should name the card, and read back only a card', () => {
    should(taskAgendaReference('F12')).equal('card-agenda:F12');
    should(parseTaskAgendaReference('card-agenda:F12')).equal('F12');
    should(parseTaskAgendaReference('card-agenda:F0')).be.undefined();
    should(parseTaskAgendaReference('card-agenda:F12:x')).be.undefined();
    should(parseTaskAgendaReference('gate:F12:tested:1')).be.undefined();
    should(parseTaskAgendaReference(null)).be.undefined();
  });
});

describe('an agenda item’s card asks', () => {
  const item = (taskAsks: readonly AgendaTaskAsk[]) => ({
    id: 'A6',
    source: 'task',
    sourceRef: 'card-agenda:F412',
    subject: 'Try it: open the Board',
    why: '&F412 reached Released.',
    waitingSince: AT,
    howToResolve: 'Answer the card’s ask here.',
    kind: 'reply',
    ask: { kind: 'open-question' },
    task: { id: 'F412' },
    cardAsks: taskAsks,
    raisedBy: 'daemon',
    raisedBySession: null,
    raisedByName: null,
  });

  it('should carry each card ask once', () => {
    should(AgendaItemSchema.safeParse(item([open('F412'), open('F412', 2)])).success).be.true();
    const twice = AgendaItemSchema.safeParse(item([open('F412'), answered('F412')]));
    should(twice.success).be.false();
    should(twice.error?.issues.map(issue => issue.message)).containEql('an agenda carries each ask about a task once');
  });

  it('should carry the turn an ask woke the agenda out of, and read without it', () => {
    const woke = {
      waitingSince: AT,
      resting: { sub: 'working' as const, at: AT },
      parked: { reason: 'replied' as const, at: AT },
    };
    const withBoth = AgendaItemSchema.safeParse({
      ...item([{ ...open('F412'), woke }]),
    });
    should(withBoth.success).be.true();
    should(withBoth.data?.cardAsks?.[0]?.woke?.resting?.sub).equal('working');
    should(AgendaItemSchema.safeParse(item([open('F412')])).success).be.true();
    should(AgendaItemSchema.safeParse(item([{ ...open('F412'), woke: { waitingSince: 'soon' } }])).success).be.false();
  });
});

describe('the generated card agenda ask', () => {
  const tryIt = (answer?: AgendaTaskAsk['answer']): AgendaTaskAsk => ({
    gate: gate('F12', 1, 'reopen-with-agenda'),
    at: AT,
    howToTest: '1. The badge counts unread items.\n2. Open the Inbox.',
    ...(answer === undefined ? {} : { answer }),
  });
  const SUBJECT = 'Try it: the badge counts unread items.';
  const daemon = {
    raisedBy: 'daemon' as const,
    sourceRef: 'card-agenda:F12',
    ask: { kind: 'open-question' as const },
    subject: SUBJECT,
    generatedSubject: SUBJECT,
    cardAsks: [tryIt()],
  };

  it('should hold while the subject is still exactly the one the daemon last wrote', () => {
    should(isGeneratedTaskAgendaAsk(daemon)).be.true();
  });

  it('should stop holding once anyone rewrote the subject, however long ago (no revision tail is read)', () => {
    should(isGeneratedTaskAgendaAsk({ ...daemon, subject: 'Should the badge also change keyboard focus?' })).be.false();
    // Even a rewrite in the lane's own words is the rewriter's once a generated subject is on record.
    should(isGeneratedTaskAgendaAsk({ ...daemon, subject: 'Try it: and the focus ring too?' })).be.false();
  });

  it('should stop holding once the item asks questions, fields, steps or a non-open ask of its own', () => {
    should(isGeneratedTaskAgendaAsk({ ...daemon, questions: [{ question: 'Which?' }] })).be.false();
    should(isGeneratedTaskAgendaAsk({ ...daemon, fields: [{ id: 'f', label: 'Name', type: 'text' }] })).be.false();
    should(isGeneratedTaskAgendaAsk({ ...daemon, steps: ['Open the app'] })).be.false();
    should(isGeneratedTaskAgendaAsk({ ...daemon, ask: { kind: 'permission' } })).be.false();
  });

  it('should never hold for an item that is not the daemon’s card agenda', () => {
    should(isGeneratedTaskAgendaAsk({ ...daemon, raisedBy: 'agent' })).be.false();
    should(isGeneratedTaskAgendaAsk({ ...daemon, sourceRef: 'gate:F12:tested:1' })).be.false();
    should(isGeneratedTaskAgendaAsk({ ...daemon, sourceRef: null })).be.false();
  });

  it('should keep the generated subject on the stored item, so an old app may drop it', () => {
    const parsed = AgendaItemSchema.safeParse({
      id: 'A1',
      source: 'task',
      sourceRef: 'card-agenda:F12',
      subject: SUBJECT,
      generatedSubject: SUBJECT,
      why: 'F12 reached Ready to try.',
      context: null,
      waitingSince: AT,
      howToResolve: 'Try it.',
      raisedBy: 'daemon',
      raisedBySession: null,
      raisedByName: null,
    });
    should(parsed.success).be.true();
    should(parsed.success && parsed.data.generatedSubject).equal(SUBJECT);
  });
});
