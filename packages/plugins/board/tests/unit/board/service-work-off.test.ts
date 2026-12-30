import { describe, it } from 'bun:test';
import should from 'should';
import { CardCreateRequestSchema } from '../../../contract/index.ts';
import { type BoardCaller, BoardError, BoardService } from '../../../daemon/lib/board/index.ts';
import { WORK_OFF_REFUSAL } from '../../../daemon/lib/board/work-off.ts';
import { world } from './support.ts';

const lead: BoardCaller = { kind: 'ferret', ferret: 'lead' };
const stranger: BoardCaller = { kind: 'ferret', ferret: 'stranger' };
const owner: BoardCaller = { kind: 'owner' };

const orchard = CardCreateRequestSchema.parse({
  kind: 'feature',
  title: 'Water the orchard',
  ask: { text: 'water the orchard', source: 'session:lead' },
});

/** A board where `lead`'s own Work switch reads as `on.now`, and every other ferret's as on. */
const boardWhere = (on: { now: boolean }) => {
  const ports = world({ workOn: async ferret => ferret !== 'lead' || on.now });
  return { service: new BoardService(ports), cards: ports.store.cards };
};

describe('a new task while Work is off for the ferret that asks', () => {
  it('should refuse it in words that send the ferret to the chat, and make nothing', async () => {
    const { service, cards } = boardWhere({ now: false });

    const error = await service.create(orchard, lead).catch((thrown: unknown) => thrown);

    should(error).be.instanceOf(BoardError);
    should((error as BoardError).code).equal('forbidden');
    should((error as BoardError).message).equal(WORK_OFF_REFUSAL);
    should(cards.size).equal(0);
  });

  it('should make another ferret’s task, and its own again once Work is on', async () => {
    const on = { now: false };
    const { service, cards } = boardWhere(on);

    await service.create(orchard, stranger);
    should(cards.size).equal(1);
    on.now = true;
    await service.create(orchard, lead);
    should(cards.size).equal(2);
  });

  it('should still make the owner’s own task, also one for that very ferret', async () => {
    const { service, cards } = boardWhere({ now: false });

    const made = await service.create({ ...orchard, assignee: 'lead' }, owner);

    should(made.card).match({ assignee: 'lead', createdBy: { kind: 'owner' } });
    should(cards.size).equal(1);
  });

  it('should answer a repeat of a task made before the press, never refuse it', async () => {
    const on = { now: true };
    const { service, cards } = boardWhere(on);

    const first = await service.create(orchard, lead, 'orchard-1');
    on.now = false;
    const again = await service.create(orchard, lead, 'orchard-1');

    should(again.card.id).equal(first.card.id);
    should(cards.size).equal(1);
  });

  it('should run a look before the making only when a task is really made: not while Work is off, not for a repeat', async () => {
    const on = { now: false };
    const { service, cards } = boardWhere(on);
    let looks = 0;
    const look = async (): Promise<void> => {
      looks += 1;
    };

    await service.create(orchard, lead, 'orchard-2', look).catch(() => undefined);
    should(looks).equal(0);
    on.now = true;
    await service.create(orchard, lead, 'orchard-2', look);
    await service.create(orchard, lead, 'orchard-2', look);
    should([looks, cards.size]).deepEqual([1, 1]);

    const refused = async (): Promise<void> => {
      throw new BoardError('invalid', 'one like it is open');
    };
    const error = await service.create(orchard, lead, 'orchard-3', refused).catch((thrown: unknown) => thrown);
    should((error as BoardError).message).equal('one like it is open');
    should(cards.size).equal(1);
  });
});
