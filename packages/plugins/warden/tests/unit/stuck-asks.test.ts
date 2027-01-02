import { describe, it } from 'bun:test';
import should from 'should';
import type { AskRow, AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { AsksWardenAgenda, NoticeEntries } from '../../daemon/asks.ts';
import { findAll } from '../../daemon/ask-reads.ts';
import { wardenAsks } from '../support/asks.ts';

const item = { subject: 'One thing is stuck', why: 'w', howToResolve: 'h', context: '- &F1 is stuck.' };
/** The machine's own items (`in: 'machine'` reads every open ask of the machine, a ferret's too). */
const open = async (asks: AsksApiV2) =>
  (await findAll(asks, { in: 'machine', state: ['open'] })).filter(ask => ask.about.kind === 'machine');
const openOn = async (asks: AsksApiV2, ferret: string) =>
  await findAll(asks, { in: `ferret:${ferret}`, state: ['open'] });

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

describe('the "Stuck work" items', () => {
  it('should raise one quiet item for each ferret, about that ferret, and keep the machine item for the rest', async () => {
    // Arrange
    const { asks } = wardenAsks();
    const agenda = new AsksWardenAgenda(asks, new NoticeEntries());

    // Act
    await agenda.standingStuck('ada', item, true);
    await agenda.standingStuck('cy', { ...item, context: '- &F2 is stuck.' }, true);
    await agenda.standingStuck(undefined, { ...item, context: '- &F3 is stuck.' }, true);

    // Assert
    const onAda = await openOn(asks, 'ada');
    const onCy = await openOn(asks, 'cy');
    should(onAda).have.length(1);
    should(onAda[0]?.about).containEql({ kind: 'ferret', ref: 'ada' });
    should(onCy).have.length(1);
    should(onCy[0]?.about).containEql({ kind: 'ferret', ref: 'cy' });
    should(await open(asks)).have.length(1);
    should((await asks.show(onAda[0]!.id))?.raiseKey).equal('warden.stuck-work:ada');
    should((await asks.show(onCy[0]!.id))?.raiseKey).equal('warden.stuck-work:cy');
    should([...(await agenda.stuckFerrets())].sort()).eql(['ada', 'cy']);
  });

  it('should keep one item while the rows change, and close only the ferret whose rows are gone', async () => {
    // Arrange
    const { asks } = wardenAsks();
    const agenda = new AsksWardenAgenda(asks, new NoticeEntries());
    await agenda.standingStuck('ada', item, true);
    await agenda.standingStuck('cy', item, true);

    // Act
    await agenda.standingStuck('ada', { ...item, context: '- &F2 is stuck.' }, false);
    const during = await openOn(asks, 'ada');
    await agenda.standingStuck('ada', undefined, false);

    // Assert
    should(during).have.length(1);
    should(during[0]?.title).containEql('stuck');
    should(await openOn(asks, 'ada')).be.empty();
    should(await openOn(asks, 'cy')).have.length(1);
    should(await agenda.stuckFerrets()).eql(['cy']);
  });

  it('should write nothing for a machine list that is not news once its item was closed, and raise it when a row joined', async () => {
    // Arrange
    const { asks } = wardenAsks();
    const agenda = new AsksWardenAgenda(asks, new NoticeEntries());
    await agenda.standingStuck(undefined, item, true);
    await agenda.standingStuck(undefined, undefined, false);

    // Act
    await agenda.standingStuck(undefined, item, false);
    const quiet = await open(asks);
    await agenda.standingStuck(undefined, item, true);

    // Assert
    should(quiet).be.empty();
    should(await open(asks)).have.length(1);
  });

  it('should raise the item of a ferret that never had one, and leave it closed after the owner closed it until a row of that ferret joined', async () => {
    // Arrange
    const { asks } = wardenAsks();
    const agenda = new AsksWardenAgenda(asks, new NoticeEntries());

    // Act: rows listed on the machine item before, so no row of ada is news, yet ada has no item
    await agenda.standingStuck('ada', item, false);
    const first = await openOn(asks, 'ada');
    await asks.close(first[0]!.id, { reason: 'dismissed' }, { requestId: 'owner-close-ada' });
    await agenda.standingStuck('ada', item, false);
    const closed = await openOn(asks, 'ada');
    await agenda.standingStuck('ada', item, true);

    // Assert
    should(first).have.length(1);
    should(closed).be.empty();
    should(await openOn(asks, 'ada')).have.length(1);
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
