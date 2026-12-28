import { describe, it } from 'bun:test';
import should from 'should';
import type { AskRow, AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { AsksWardenAgenda, NoticeEntries } from '../../daemon/asks.ts';
import { findAll } from '../../daemon/ask-reads.ts';
import { wardenAsks } from '../support/asks.ts';

const item = { subject: 'One thing is stuck', why: 'w', howToResolve: 'h', context: '- &F1 is stuck.' };
const open = async (asks: AsksApiV2) => await findAll(asks, { in: 'machine', state: ['open'] });

const row = (over: Partial<Record<keyof AskRow, unknown>>): AskRow =>
  ({
    id: 'a1',
    ref: '^A1',
    type: 'yesno',
    state: 'open',
    title: 'Which port?',
    urgency: 1,
    waiting: 'ferret',
    about: { kind: 'machine' },
    from: 'f1',
    raisedBy: 'agent',
    at: '2026-07-31T00:00:00.000Z',
    ...over,
  }) as unknown as AskRow;

const reading = (rows: AskRow[]): AsksApiV2 =>
  ({
    find: async () => ({ v: 1, entity: 'ask', rows, next: null, version: 1, indexedAt: '2026-07-31T00:00:00.000Z' }),
  }) as unknown as AsksApiV2;

describe('the "Stuck work" machine item', () => {
  it('should raise one quiet item, keep it while the rows change, and close it when nothing is stuck', async () => {
    // Arrange
    const { asks } = wardenAsks();
    const agenda = new AsksWardenAgenda(asks, new NoticeEntries());

    // Act
    await agenda.standingStuck(item, true);
    await agenda.standingStuck({ ...item, context: '- &F2 is stuck.' }, false);
    const during = await open(asks);
    await agenda.standingStuck(undefined, false);

    // Assert
    should(during).have.length(1);
    should(during[0]?.title).containEql('stuck');
    should(await open(asks)).be.empty();
  });

  it('should write nothing for a list that is not news and has no item open, and raise it when a row joined', async () => {
    // Arrange
    const { asks } = wardenAsks();
    const agenda = new AsksWardenAgenda(asks, new NoticeEntries());

    // Act
    await agenda.standingStuck(item, false);
    const quiet = await open(asks);
    await agenda.standingStuck(item, true);

    // Assert
    should(quiet).be.empty();
    should(await open(asks)).have.length(1);
  });
});

describe('the agenda items that rest on their ferret', () => {
  it('should read a ferret’s own unanswered request, and nothing else', async () => {
    // Arrange
    const agenda = new AsksWardenAgenda(
      reading([
        row({}),
        row({ id: 'a2', ref: '^A2', waiting: 'owner' }),
        row({ id: 'a3', ref: '^A3', waiting: 'snoozed' }),
        row({ id: 'a4', ref: '^A4', type: 'notice' }),
        row({ id: 'a5', ref: '^A5', type: 'topic' }),
        row({ id: 'a6', ref: '^A6', raisedBy: 'daemon' }),
        row({ id: 'a7', ref: '^A7', from: undefined }),
        // Answered, with its ferret's result on it: it sleeps, and nobody is told that it is stuck.
        row({ id: 'a8', ref: '^A8', type: 'agenda' }),
      ]),
      new NoticeEntries(),
    );

    // Act
    const resting = await agenda.restingItems();

    // Assert
    should(resting).eql([{ id: 'a1', ref: '^A1', title: 'Which port?', ferret: 'f1' }]);
  });
});
