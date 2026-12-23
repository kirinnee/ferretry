import { describe, it } from 'bun:test';
import { ferretStanding } from '@ferretry/core-gate/contract/testing';
import should from 'should';
import { type SignInStopId, SignInStopListSchema } from '../../../../contract/routes/index.ts';
import { signInStopRoutes } from '../../../../daemon/lib/runtime/mounts/sign-in-stops.ts';
import { SignInStops, STOP_WAIT_MS } from '../../../../daemon/lib/sign-in-stop/service.ts';
import { driverOf } from '../mounts/driver.ts';

/**
 * A STOPPED SIGN-IN (W1-17): one request per stop, the picture held in memory only while it is open, "I'll finish it" and
 * "Stop" carried back to the machine, and the ferret told once on a stop.
 */

const PICTURE = 'iVBORw0KGgo=';
const stopId = (n: number): SignInStopId => `ss_${n.toString(16).padStart(24, '0')}`;

function world() {
  const state = { now: 1_000_000, next: 1, asks: 0 };
  const raised: { ferret: string; id: string; ferretDoes: string; why: string; context: string }[] = [];
  const closed: { id: string; reason: string }[] = [];
  const told: { ferret: string; stop: string; message: string }[] = [];
  const stops = new SignInStops({
    asks: {
      raise: async (ferret, card) => {
        raised.push({ ferret, id: card.id, ferretDoes: card.ferretDoes, why: card.why, context: card.context });
        state.asks += 1;
        return { ok: true, id: `A${String(state.asks)}` };
      },
      close: async (id, reason) => void closed.push({ id, reason }),
      openStops: async () => [{ id: 'A9' }],
    },
    notifier: { tell: async (ferret, stop, message) => void told.push({ ferret, stop, message }) },
    accountOf: async signIn => (signIn === 'si_0000000000000001' ? { id: 'ACC_01', label: 'Work GitHub' } : undefined),
    nowMs: () => state.now,
    ids: () => stopId(state.next++),
  });
  return { stops, state, raised, closed, told };
}

const ASK = {
  ferret: 'f1',
  identity: 'work',
  host: 'github.example',
  signIn: 'si_0000000000000001',
  step: 'unknown',
  why: 'the page shows nothing this sign-in can read as a step',
  picture: PICTURE,
} as const;

describe('a stopped sign-in', () => {
  it('should raise ONE request for a stop, worded from the machine’s own facts, and name the account', async () => {
    const { stops, raised } = world();
    const stop = await stops.raise(ASK);
    should(stop?.request).equal('A1');
    should(raised).have.length(1);
    should(raised[0]?.context).containEql('github.example').and.containEql('unknown');
    const [card] = stops.cards();
    should(card).match({ ferret: 'f1', profile: 'work', host: 'github.example', step: 'unknown', ask: 'A1' });
    should(card?.account).eql({ id: 'ACC_01', label: 'Work GitHub' });
    should(card?.picture).equal(PICTURE);
  });

  it('should refuse a step it does not know, raising nothing', async () => {
    const { stops, raised } = world();
    should(await stops.raise({ ...ASK, step: 'sudo' })).equal(undefined);
    should(raised).have.length(0);
  });

  it('should leave the picture out when the browser could not take one, and keep the request', async () => {
    const { stops } = world();
    const { picture: _picture, ...bare } = ASK;
    await stops.raise(bare);
    should(stops.cards()[0]?.picture).equal(undefined);
  });

  it('should settle "finish" back to the machine, drop the picture and close the ask, telling nobody', async () => {
    const { stops, closed, told } = world();
    const stop = await stops.raise(ASK);
    const id = stops.cards()[0]?.id as SignInStopId;
    should(await stops.answer(id, 'finish')).eql({ kind: 'answered', choice: 'finish' });
    should(await stop?.choice).equal('finish');
    should(stops.cards()).have.length(0);
    should(closed).eql([{ id: 'A1', reason: 'withdrawn' }]);
    should(told).have.length(0);
  });

  it('should settle "stop" back to the machine and TELL THE FERRET once', async () => {
    const { stops, told } = world();
    const stop = await stops.raise(ASK);
    const id = stops.cards()[0]?.id as SignInStopId;
    await stops.answer(id, 'stop');
    should(await stop?.choice).equal('stop');
    should(told).have.length(1);
    should(told[0]).match({ ferret: 'f1', stop: id });
    should(told[0]?.message).containEql('stopped this sign-in');
    // Answering again changes nothing and tells nobody twice.
    should(await stops.answer(id, 'stop')).eql({ kind: 'no-request' });
    should(told).have.length(1);
  });

  it('should answer no-request for an id it does not hold', async () => {
    const { stops } = world();
    should(await stops.answer(stopId(77), 'finish')).eql({ kind: 'no-request' });
  });

  it('should close the window and tell the ferret when the owner leaves it too long', async () => {
    const { stops, state, told, closed } = world();
    const stop = await stops.raise(ASK);
    state.now += STOP_WAIT_MS - 1;
    await stops.sweep();
    should(stops.cards()).have.length(1);
    state.now += 1;
    await stops.sweep();
    should(await stop?.choice).equal('stop');
    should(stops.cards()).have.length(0);
    should(closed).eql([{ id: 'A1', reason: 'expired' }]);
    should(told).have.length(1);
  });

  it('should settle a request as gone, telling nobody, when its ferret ends', async () => {
    const { stops, told, closed } = world();
    const stop = await stops.raise(ASK);
    should(stops.hasOpen('f1')).equal(true);
    await stops.ferretEnded('f1');
    should(await stop?.choice).equal('gone');
    should(stops.hasOpen('f1')).equal(false);
    should(closed).eql([{ id: 'A1', reason: 'source-gone' }]);
    should(told).have.length(0);
  });

  it('should close orphaned requests after a restart', async () => {
    const { stops, closed } = world();
    await stops.closeOrphans();
    should(closed).eql([{ id: 'A9', reason: 'source-gone' }]);
  });
});

describe('the stopped sign-in routes', () => {
  it('should list the cards with their pictures and answer one through the owner route', async () => {
    const { stops } = world();
    const stop = await stops.raise(ASK);
    const call = driverOf(signInStopRoutes(stops));
    const listed = await call('GET', '/v1/sign-in-stops');
    should(listed.status).equal(200);
    const [card] = SignInStopListSchema.parse(listed.body).cards;
    should(card?.picture).equal(PICTURE);
    const answered = await call('POST', '/v1/sign-in-stops/:id/answer', {
      params: { id: card?.id as string },
      body: { choice: 'finish' },
    });
    should(answered.body).eql({ kind: 'answered', choice: 'finish' });
    should(await stop?.choice).equal('finish');
    should(SignInStopListSchema.parse((await call('GET', '/v1/sign-in-stops')).body).cards).have.length(0);
  });

  it('should refuse a bad id and a choice that is not one of the two', async () => {
    const { stops } = world();
    await stops.raise(ASK);
    const call = driverOf(signInStopRoutes(stops));
    should(
      (await call('POST', '/v1/sign-in-stops/:id/answer', { params: { id: 'nope' }, body: { choice: 'stop' } })).status,
    ).equal(400);
    const [card] = stops.cards();
    should(
      (
        await call('POST', '/v1/sign-in-stops/:id/answer', {
          params: { id: card?.id as string },
          body: { choice: 'sign-in' },
        })
      ).status,
    ).equal(400);
  });
});

describe('the stopped sign-in routes and a ferret', () => {
  it('should refuse a ferret, which may neither read a picture nor answer for the owner', async () => {
    const { stops } = world();
    await stops.raise(ASK);
    const call = driverOf(signInStopRoutes(stops));
    const standing = ferretStanding('f1' as never);
    const [card] = stops.cards();
    should((await call('GET', '/v1/sign-in-stops', { standing })).status).equal(403);
    should(
      (
        await call('POST', '/v1/sign-in-stops/:id/answer', {
          params: { id: card?.id as string },
          body: { choice: 'finish' },
          standing,
        })
      ).status,
    ).equal(403);
    should(stops.cards()).have.length(1);
  });
});
