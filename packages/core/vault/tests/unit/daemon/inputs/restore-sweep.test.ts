import { describe, it } from 'bun:test';
import should from 'should';
import type { AgendaId } from '../../../../daemon/lib/inputs/wire.ts';
import { SESSION } from './grant-fixtures.ts';
import { SUDO_RAISE, world } from './world.ts';

/**
 * A RESTART ENDS THE CARDS NO PENDING REQUEST WAITS ON (PR 3520 review r6): a request that expired, or ended, while the daemon was down
 * is not revived, so its card and the small agenda made for it would stay open for good. The restore hands the agenda port the
 * question "is this card one a pending request waits on?" once the replay is over, and the port closes the rest.
 */
describe('the inputs restore sweeps the cards of requests that are gone', () => {
  it('asks once, after the replay, and says "waiting" only of the card of a request that is pending again', async () => {
    const first = world();
    await first.service.raise(SESSION, SUDO_RAISE);
    const requested = first.events[0];
    if (requested === undefined) throw new Error('no event');

    // a restart inside the request's time: its request is pending again, so its card is one that is waited on
    const soon = world({ history: [requested] });
    await soon.service.restore();
    should(soon.swept).have.length(1);
    should(soon.swept[0]?.(requested.agendaItemId)).be.true();
    should(soon.swept[0]?.('A404' as AgendaId)).be.false();

    // a restart after it ran out of time while the daemon was down: nothing waits on its card, so the port is told so
    const late = world({ history: [requested] });
    late.clock.ms = Date.parse(requested.expiresAt as string) + 60_000;
    await late.service.restore();
    should(late.swept).have.length(1);
    should(late.swept[0]?.(requested.agendaItemId)).be.false();

    // a request that already ended is not waited on either
    const ended = world({ history: [{ ...requested, state: 'cancelled', reason: 'expired' } as never] });
    await ended.service.restore();
    should(ended.swept[0]?.(requested.agendaItemId)).be.false();
  });
});
