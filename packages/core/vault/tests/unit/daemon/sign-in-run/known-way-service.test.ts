import { describe, it } from 'bun:test';
import should from 'should';
import { padInputValue, type SignInWay } from '../../../../contract/index.ts';
import type { InputRequestError } from '../../../../daemon/lib/inputs/errors.ts';
import {
  build,
  flush,
  FERRET,
  HOST,
  NAME,
  ONE_TIME,
  ORIGIN,
  open,
  pageFacts,
  press,
  SECRET,
  step,
  type Built,
} from './world.ts';

// A known way through the real input service: the card the owner reads, the digest a press carries, what a deliver may carry.
const WAY: SignInWay = {
  start: ORIGIN,
  steps: [
    { origin: ORIGIN, kind: 'login' },
    { origin: ORIGIN, kind: 'code', codeFrom: 'app' },
  ],
};

const known = (): Built => {
  const t = build({ hook: {} });
  t.keptWays.push(WAY);
  return t;
};

const body = (digest: string, extra: Record<string, unknown> = {}, texts: Record<string, string> = {}) => ({
  deliveryId: `d${Math.random().toString(16).slice(2, 10)}` as never,
  observedDigest: digest,
  fields: Object.entries(texts).map(([field, text]) => ({ field, padded: padInputValue(text) })),
  submit: true as const,
  ...extra,
});

const refusal = async (promise: Promise<unknown>): Promise<InputRequestError | undefined> =>
  await promise.then(
    () => undefined,
    error => error as InputRequestError,
  );

describe('a known way through the input service', () => {
  it('should raise ONE request with every box, take one press, and type the code at its own step with no second question', async () => {
    const t = known();
    const run = await open(t);
    const pending = run.step(step('login'));
    await flush();
    const [request] = await t.service.list(HOST, FERRET);

    should(request?.signIn?.mode).equal('all');
    should(request?.fields.map(field => field.id)).eql(['username', 'password', 'code']);
    await press(t, FERRET, run, { username: NAME, password: SECRET, code: ONE_TIME });
    should(await pending).equal('typed');

    t.world.facts = pageFacts(['code']);
    should(await run.step(step('code'))).equal('typed');
    should(t.typed).eql([NAME, SECRET, ONE_TIME]);
    should(t.cards.length).equal(1);
  });

  it('should refuse a press that carries the digest of an older card, and take nothing', async () => {
    const t = known();
    const run = await open(t);
    const pending = run.step(step('login'));
    await flush();
    const [request] = await t.service.list(HOST, FERRET);
    const old = request?.observedDigest as string;
    await press(t, FERRET, run, { username: NAME, password: SECRET, code: ONE_TIME });
    await pending;

    const error = await refusal(
      t.service.deliver(
        FERRET,
        request?.id as string,
        body(old, {}, { username: NAME, password: SECRET, code: ONE_TIME }),
        HOST,
      ),
    );
    should(error?.code).equal('conflict');
    should(t.typed).eql([NAME, SECRET]);
  });

  it('should refuse a mark that is not taken yet, with nothing taken and the card still asking', async () => {
    const t = known();
    const run = await open(t);
    const pending = run.step(step('login'));
    await flush();
    const [request] = await t.service.list(HOST, FERRET);

    const error = await refusal(
      t.service.deliver(
        FERRET,
        request?.id as string,
        body(
          request?.observedDigest as string,
          { keepIfWorked: true },
          { username: NAME, password: SECRET, code: ONE_TIME },
        ),
        HOST,
      ),
    );
    should(error?.code).equal('bad_request');
    should(t.typed).eql([]);
    should((await t.service.list(HOST, FERRET))[0]?.signIn?.phase).equal('ask');
    await t.service.signIns.abort(request?.id as string, 'owner');
    await pending;
  });
});
