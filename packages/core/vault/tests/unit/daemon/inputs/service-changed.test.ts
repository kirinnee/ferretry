import { describe, it } from 'bun:test';
import should from 'should';
import { SESSION } from './grant-fixtures.ts';
import { OWNER, SUDO_RAISE, world } from './world.ts';

/**
 * The list of open requests tells its listeners when it REALLY holds a new state. The ask is announced (by the agenda) a moment
 * before the request is held, so a reader that heard only the ask could read a list without it and never read again.
 */
describe('the wake-up that the list of requests moved', () => {
  it('comes once, after the request is held, even when the journal is slow, and says nothing of the request', async () => {
    const w = world();
    const order: string[] = [];
    w.state.onAgendaRaise = () => void order.push('ask raised');
    w.state.beforeJournal = async () => {
      await new Promise<void>(resolve => setTimeout(resolve, 30));
      order.push('journal written');
    };
    await w.service.raise(SESSION, SUDO_RAISE);
    should(w.moves).have.length(1);
    const [seen] = await Promise.all(w.moves);
    // The list held the new request at the moment of the wake-up; it was said after the ask and after the journal.
    should(seen?.map(request => request.state)).eql(['pending']);
    should(order).eql(['ask raised', 'journal written']);
  });

  it('comes again when a Send does not go through, with the request waiting again in the list', async () => {
    const w = world();
    await w.service.raise(SESSION, SUDO_RAISE);
    const [request] = await w.service.list(OWNER, SESSION);
    if (request === undefined) throw new Error('no request');
    const last = async () => (await Promise.all(w.moves)).at(-1)?.map(each => each.state);
    // A look that is out of date: refused before anything is typed.
    await w.service
      .deliver(SESSION, request.id, w.send(request, { observedDigest: 'f'.repeat(64) }), OWNER)
      .catch(() => undefined);
    should(await last()).eql(['pending']);
    const before = w.moves.length;
    // The target changed under the write: nothing was typed, the request waits again.
    w.state.typed = 'target_changed';
    await w.service.deliver(SESSION, request.id, w.send(request), OWNER).catch(() => undefined);
    // Two wake-ups: the Send began (the request is told as delivering), and it did not go through (waiting again). The
    // second is the one a bar on another screen needs: without it the request stays gone from the list that screen holds.
    should(w.moves.length).equal(before + 2);
    should(await last()).eql(['pending']);
  });

  it('is never allowed to undo a request: a listener that throws leaves it raised and waiting', async () => {
    const w = world();
    w.state.listenerFails = true;
    const view = await w.service.raise(SESSION, SUDO_RAISE);
    should(view.state).equal('pending');
    should((await w.service.list(OWNER, SESSION)).map(request => request.state)).eql(['pending']);
  });

  it('comes again when a request ends, so a bar never stays for one already answered', async () => {
    const w = world();
    await w.service.raise(SESSION, SUDO_RAISE);
    should(w.moves).have.length(1);
    const [request] = await w.service.list(OWNER, SESSION);
    if (request === undefined) throw new Error('no request');
    await w.service.cancel(SESSION, request.id, OWNER);
    const seen = await Promise.all(w.moves);
    should(w.moves.length).be.above(1);
    should(seen.at(-1)).eql([]);
  });
});
