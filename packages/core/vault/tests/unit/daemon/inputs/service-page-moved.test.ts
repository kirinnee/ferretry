import { describe, it } from 'bun:test';
import should from 'should';
import type { InputRaise, InputTargetFacts } from '../../../../contract/index.ts';
import { padInputValue } from '../../../../daemon/lib/inputs/wire.ts';
import { InputHoldsOverService } from '../../../../daemon/adapters/inputs/holds.ts';
import { page, pageField, SESSION } from './grant-fixtures.ts';
import { OWNER, world, type WorldOptions } from './world.ts';

/**
 * WHO MOVED THE PAGE a code card waits on (docs/input-requests.md, "Who moved the page"), and the freeze the card puts
 * on its tab. The ferret cannot act on the tab while the card waits, so a move is the site's unless the observer says
 * the ferret acted or scripted; what cannot be asked counts as the ferret.
 */

const RAISE: InputRaise = {
  target: { kind: 'page', key: 'app' },
  prompt: 'GitHub asks for a code',
  fields: [{ id: 'code', label: 'Code', sensitivity: 'code', element: { kind: 'selector', selector: '#otp' } }],
  submit: 'owner-default',
};
const ATTRS = { name: 'otp', autocomplete: 'one-time-code', label: 'Code' };
const PROVED = { ownerFrame: 'FRAME-1', ownerLoader: 'LOADER-1' };
const NOW = Date.parse('2026-12-18T12:00:00.000Z');

const facts = (navigationId: string): InputTargetFacts =>
  page({ navigationId }, [pageField('code', { backendNodeId: 7, ...PROVED }, ATTRS)]);

/**
 * A page card raised on document `n1`; every look after `move()` shows `n2` (a redraw of the same field). The site's own
 * redraw is typed into on the same Send; `move(true)` leaves two equally good boxes, which are shown and never typed into.
 */
async function raised(options: Pick<WorldOptions, 'pageSteer' | 'withObserver'> = {}) {
  let shown = facts('n1');
  let ambiguous = false;
  const w = world({
    ...options,
    observe: () => ({ ok: true, facts: shown, names: ['page-1'] }),
    refind: () => ({ ok: true, facts: shown, names: ['page-1'], ...(ambiguous ? { ambiguous: true as const } : {}) }),
  });
  await w.service.raise(SESSION, RAISE);
  const request = await w.pending();
  const send = async () => {
    const body = { ...w.send(request), padded: padInputValue('123456') };
    return await w.service.deliver(SESSION, request.id, body, OWNER).then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
  };
  return {
    w,
    request,
    move: (several = false) => {
      shown = facts('n2');
      ambiguous = several;
    },
    send,
  };
}

describe('who moved the page a code card waits on', () => {
  it('should say nothing while the page has not moved', async () => {
    const { w, request } = await raised({ pageSteer: () => undefined });
    should(w.service.pageMovedBy(request.id)).equal(undefined);
  });

  it('should say the site did when the page redrew and the ferret never acted on it', async () => {
    // Two equally good boxes keep the card open, so the record can still be asked for.
    const { w, request, move, send } = await raised({ pageSteer: () => undefined });
    move(true);
    await send();
    should(w.service.pageMovedBy(request.id)).equal('site');
  });

  it('should say the ferret did when it acted or ran a script on the page', async () => {
    for (const steer of ['acted', 'scripted'] as const) {
      const { w, request, move, send } = await raised({ pageSteer: () => steer });
      move();
      await send();
      should(w.service.pageMovedBy(request.id)).equal('ferret');
    }
  });

  it('should say the ferret did when the observer cannot be asked: what cannot be told is never trusted', async () => {
    for (const withObserver of [true, false]) {
      const { w, request, move, send } = await raised({ withObserver });
      move();
      await send();
      should(w.service.pageMovedBy(request.id)).equal('ferret');
    }
  });

  it('should say the ferret did when its act came just before the raise and the page moved after it', async () => {
    // The act is older than the raise (so a look from the raise would miss it), yet it is the ferret's own navigation.
    const actedAt = NOW - 1_000;
    const asked: number[] = [];
    const { w, request, move, send } = await raised({
      pageSteer: since => {
        asked.push(since);
        return actedAt >= since ? 'acted' : undefined;
      },
    });
    move();
    await send();
    should(w.service.pageMovedBy(request.id)).equal('ferret');
    should(asked.every(since => since < actedAt)).equal(true);
  });

  it('should keep saying the ferret did once it has, whatever the page does next', async () => {
    let steer: 'acted' | undefined = 'acted';
    const { w, request, move, send } = await raised({ pageSteer: () => steer });
    move();
    await send();
    steer = undefined;
    await send();
    should(w.service.pageMovedBy(request.id)).equal('ferret');
  });

  it('should answer nothing once the request has ended', async () => {
    const { w, request, move, send } = await raised({ pageSteer: () => undefined });
    move(true);
    await send();
    await w.service.cancel(SESSION, request.id, OWNER);
    should(w.service.pageMovedBy(request.id)).equal(undefined);
  });
});

describe('the freeze a pending code card puts on its tab', () => {
  const TAB = { kind: 'page', key: 'app' } as never;

  it('should refuse every write to the ferret while the card waits and lift the moment it ends', async () => {
    const { w, request } = await raised({ pageSteer: () => undefined });
    const holds = new InputHoldsOverService(w.service, w.quarantine, () => NOW);
    for (const op of ['type', 'keys', 'press', 'fill', 'navigate', 'open', 'close', 'script'] as const)
      should(holds.decide(TAB, op, 'ferret')).deepEqual({ refused: 'input_pending' });
    should(holds.decide(TAB, 'read', 'ferret')).equal('allow');

    await w.service.cancel(SESSION, request.id, OWNER);

    for (const op of ['type', 'keys', 'press', 'fill', 'navigate', 'open', 'close', 'script'] as const)
      should(holds.decide(TAB, op, 'ferret')).equal('allow');
  });

  it("should lift the freeze at the request's expiry, before the sweep writes its final state", async () => {
    const { w, request } = await raised({ pageSteer: () => undefined });
    const holds = new InputHoldsOverService(w.service, w.quarantine, () => NOW);
    should(holds.decide(TAB, 'type', 'ferret')).deepEqual({ refused: 'input_pending' });
    w.clock.ms = Date.parse(request.expiresAt);
    should(holds.decide(TAB, 'type', 'ferret')).equal('allow');
  });
});
