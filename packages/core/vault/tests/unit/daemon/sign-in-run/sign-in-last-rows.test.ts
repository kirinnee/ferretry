import { describe, it } from 'bun:test';
import should from 'should';
import { padInputValue } from '../../../../contract/index.ts';
import type { InputRequestError } from '../../../../daemon/lib/inputs/errors.ts';
import { build, type Built, FERRET, flush, HOST, NAME, ONE_TIME, ORIGIN, pageFacts, SECRET, step } from './world.ts';

// What the owner gets in four places the groups did not reach. Made-up values: nothing here is a real account.
const account = {
  id: 'WORK_SAM',
  label: 'Work',
  username: NAME,
  fields: { username: true, password: true },
  factors: [],
};
const signIn = {
  id: 'si_1',
  account: 'WORK_SAM',
  place: { kind: 'site', domains: ['login.example.com'], match: [] },
  method: { kind: 'password' },
};
const fills = { username: NAME, password: SECRET };
const body = (digest: string, extra: Record<string, unknown> = {}, texts: Record<string, string> = {}) => ({
  deliveryId: `d${Math.random().toString(16).slice(2, 10)}` as never,
  observedDigest: digest,
  fields: Object.entries(texts).map(([field, text]) => ({ field, padded: padInputValue(text) })),
  submit: true as const,
  ...extra,
});
const current = async (t: Built) => {
  const [request] = await t.service.list(HOST, FERRET);
  return request as NonNullable<typeof request>;
};
const savedRun = async (t: Built) => {
  const opened = await t.service.signIns.open(FERRET, {
    page: 'page-1',
    start: ORIGIN,
    first: step('login'),
    signIn: 'si_1',
  });
  if (!opened.ok) throw new Error(opened.error);
  return opened.value;
};

describe('a saved account whose write did not happen', () => {
  it('should read the account again for the same step and type it once, never keep the value it took for the write that did not happen', async () => {
    const t = build({ accounts: [account], signIns: [signIn], fills });
    const run = await savedRun(t);
    const first = run.step(step('login'));
    await flush();
    const request = await current(t);
    t.world.typeResult = 'target_changed';
    await t.service.deliver(FERRET, request.id, body(request.observedDigest as string, { entry: 'WORK_SAM' }), HOST);

    should(await first).equal('moved');
    should(t.typed).eql([]);
    t.world.typeResult = 'typed';
    should(await run.step(step('login'))).equal('typed');

    should(t.fillLog).eql(['username', 'password', 'username', 'password']);
    should(t.typed).eql([NAME, SECRET]);
  });
});

describe('a saved account while the store cannot be read', () => {
  it('should not be offered, and nothing of it is read: the owner types the boxes', async () => {
    const t = build({ accounts: [account], signIns: [signIn], fills, listingFailsFrom: 2 });
    const run = await savedRun(t);
    const pending = run.step(step('login'));
    await flush();
    const request = await current(t);

    should(request.signIn?.saved).equal(undefined);
    should(t.fillLog).eql([]);
    await t.service.signIns.abort(request.id, 'owner');
    await pending;
  });
});

describe('a save the tick asked for that did not work', () => {
  it('should leave no question to answer Save to: a conflict, and Not now still closes it', async () => {
    const way = {
      start: ORIGIN,
      steps: [
        { origin: ORIGIN, kind: 'login' },
        { origin: ORIGIN, kind: 'code', codeFrom: 'app' },
      ],
    };
    const t = build({ way, failFirstSave: true });
    const opened = await t.service.signIns.open(FERRET, { page: 'page-1', start: ORIGIN, first: step('login') });
    if (!opened.ok) throw new Error(opened.error);
    const run = opened.value;
    const pending = run.step(step('login'));
    await flush();
    const request = await current(t);
    await t.service.deliver(
      FERRET,
      request.id,
      body(
        request.observedDigest as string,
        { keepIfWorked: true },
        { username: NAME, password: SECRET, code: ONE_TIME },
      ),
      HOST,
    );
    await pending;
    t.world.facts = pageFacts(['code']);
    await run.step(step('code'));
    await run.end('worked', {});

    const error = await t.service.saveSignIn(FERRET, request.id, { choice: 'save' }, HOST).then(
      () => undefined,
      thrown => thrown as InputRequestError,
    );
    should(error?.code).equal('conflict');
    should(t.saves.map(save => save.mode)).eql(['new']);
    should(await t.service.saveSignIn(FERRET, request.id, { choice: 'not_now' }, HOST)).eql({
      saved: false,
      sentence: 'Nothing was saved.',
    });
  });
});
