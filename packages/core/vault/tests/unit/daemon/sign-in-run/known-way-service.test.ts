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

  it('should refuse the mark on a request that does not ask every box at once, with nothing taken and the request still asking', async () => {
    const t = build({ hook: {} });
    const run = await open(t);
    const pending = run.step(step('login'));
    await flush();
    const [request] = await t.service.list(HOST, FERRET);

    const error = await refusal(
      t.service.deliver(
        FERRET,
        request?.id as string,
        body(request?.observedDigest as string, { keepIfWorked: true }, { username: NAME, password: SECRET }),
        HOST,
      ),
    );
    should(error?.code).equal('bad_request');
    should(t.typed).eql([]);
    should((await t.service.list(HOST, FERRET))[0]?.signIn?.phase).equal('ask');
    await t.service.signIns.abort(request?.id as string, 'owner');
    await pending;
  });

  const through = async (t: Built, mark: boolean) => {
    const run = await open(t);
    const pending = run.step(step('login'));
    await flush();
    const [request] = await t.service.list(HOST, FERRET);
    await t.service.deliver(
      FERRET,
      request?.id as string,
      body(request?.observedDigest as string, mark ? { keepIfWorked: true } : {}, {
        username: NAME,
        password: SECRET,
        code: ONE_TIME,
      }),
      HOST,
    );
    await pending;
    t.world.facts = pageFacts(['code']);
    await run.step(step('code'));
    await run.end('worked', {});
    return request?.id as string;
  };

  it('should save the account through the Save answer once the sign-in worked, with no question, and audit it', async () => {
    const t = known();
    const id = await through(t, true);

    should(t.saves.map(save => save.fields)).eql([{ password: SECRET, username: NAME }]);
    should(t.saves.map(save => save.mode)).eql(['new']);
    should(t.audits.length).be.aboveOrEqual(2);
    const error = await refusal(t.service.saveSignIn(FERRET, id, { choice: 'save' }, HOST));
    should(error?.code).equal('conflict');
    should(t.saves.length).equal(1);
  });

  it('should open the question and save nothing when the mark was not pressed', async () => {
    const t = known();
    const id = await through(t, false);

    should(t.saves).eql([]);
    should(await t.service.saveSignIn(FERRET, id, { choice: 'not_now' }, HOST)).eql({
      saved: false,
      sentence: 'Nothing was saved.',
    });
  });
});

/** The audit lines of a value KEPT in an account (they name the field), not the line that the request was raised. */
const keptEntries = (t: Built) =>
  t.audits
    .map(entry => (entry as unknown[])[0] as { field?: string; actor: { kind: string } })
    .filter(entry => entry.field !== undefined);

describe('a known way through the input service: an account that is there already', () => {
  const accountsAt = 'https://accounts.example.com';
  const accounts = [
    { id: 'WORK_SAM', label: 'Work', username: NAME, fields: { username: true, password: true }, factors: [] },
  ];
  const signIns = [
    { id: 'si_1', account: 'WORK_SAM', place: { kind: 'site', domains: ['accounts.example.com'], match: [] } },
  ];

  it('should never change it by the mark alone: the question opens, and the owner decides', async () => {
    const t = build({
      accounts,
      signIns,
      way: {
        start: ORIGIN,
        steps: [
          { origin: ORIGIN, kind: 'username' },
          { origin: accountsAt, kind: 'password' },
        ],
      },
    });
    const run = await open(t);
    const first = run.step(step('username'));
    await flush();
    const [request] = await t.service.list(HOST, FERRET);
    await t.service.deliver(
      FERRET,
      request?.id as string,
      body(request?.observedDigest as string, { keepIfWorked: true }, { username: NAME, password: SECRET }),
      HOST,
    );
    await first;
    t.world.facts = pageFacts(['password'], 'page-1', accountsAt);
    await run.step(step('password', accountsAt));
    await run.end('worked', {});

    should(t.saves).eql([]);
    const [open_] = await t.service.list(HOST, FERRET);
    should(await t.service.saveSignIn(FERRET, open_?.id as string, { choice: 'save' }, HOST)).eql({
      saved: true,
      sentence: 'The password of Work was changed.',
    });
  });
});

describe('a known way through the input service: the mark and the accounts of the machine', () => {
  const accountsAt = 'https://accounts.example.com';
  const there = [
    { id: 'WORK_SAM', label: 'Work', username: NAME, fields: { username: true, password: true }, factors: [] },
  ];
  const signInsAt = (domain: string) => [
    { id: 'si_1', account: 'WORK_SAM', place: { kind: 'site', domains: [domain], match: [] } },
  ];
  const THROUGH = {
    start: ORIGIN,
    steps: [
      { origin: ORIGIN, kind: 'login' },
      { origin: ORIGIN, kind: 'code', codeFrom: 'app' },
    ],
  };
  const full = { username: NAME, password: SECRET, code: ONE_TIME };

  /** The first press (with the mark) and the code step; ends as worked. Returns the request id. */
  const marked = async (t: Built): Promise<string> => {
    const run = await open(t);
    const pending = run.step(step('login'));
    await flush();
    const [request] = await t.service.list(HOST, FERRET);
    await t.service.deliver(
      FERRET,
      request?.id as string,
      body(request?.observedDigest as string, { keepIfWorked: true }, full),
      HOST,
    );
    await pending;
    t.world.facts = pageFacts(['code']);
    await run.step(step('code'));
    await run.end('worked', {});
    return request?.id as string;
  };

  it('should make a NEW account or nothing: one that came in since the check is never changed, and the sentence says so', async () => {
    const t = build({
      way: THROUGH,
      accountsFrom: { call: 3, accounts: there, signIns: signInsAt('login.example.com') },
    });
    await marked(t);

    should(t.saves).eql([]);
    should(keptEntries(t)).eql([]);
  });

  it('should read a list that cannot be read as an account that is there: the question opens', async () => {
    const t = build({ way: THROUGH, listingFailsFrom: 2 });
    const id = await marked(t);

    should(t.saves).eql([]);
    should(await t.service.saveSignIn(FERRET, id, { choice: 'not_now' }, HOST)).eql({
      saved: false,
      sentence: 'Nothing was saved.',
    });
  });

  const nameless = {
    start: ORIGIN,
    steps: [
      { origin: ORIGIN, kind: 'code', codeFrom: 'app' },
      { origin: accountsAt, kind: 'password' },
    ],
  };
  const namelessRun = async (t: Built): Promise<string> => {
    t.world.facts = pageFacts(['code']);
    const opened = await t.service.signIns.open(FERRET, { page: 'page-1', start: ORIGIN, first: step('code') });
    if (!opened.ok) throw new Error(opened.error);
    const run = opened.value;
    const pending = run.step(step('code'));
    await flush();
    const [request] = await t.service.list(HOST, FERRET);
    await t.service.deliver(
      FERRET,
      request?.id as string,
      body(request?.observedDigest as string, { keepIfWorked: true }, { code: ONE_TIME, password: SECRET }),
      HOST,
    );
    await pending;
    t.world.facts = pageFacts(['password'], 'page-1', accountsAt);
    await run.step(step('password', accountsAt));
    await run.end('worked', {});
    return request?.id as string;
  };

  it('should open the question when no username was typed and ANY account signs in at the address', async () => {
    const t = build({ way: nameless, accounts: there, signIns: signInsAt('accounts.example.com') });
    await namelessRun(t);

    should(t.saves).eql([]);
  });

  it('should save without a name at an address no account signs in at', async () => {
    const t = build({ way: nameless });
    await namelessRun(t);

    should(t.saves.map(save => save.fields)).eql([{ password: SECRET }]);
  });

  it('should write the save down in the name of whoever ticked, not of whoever pressed the email code', async () => {
    const DEVICE = { kind: 'owner', actor: { kind: 'device', deviceId: 'd2' }, carrier: 'direct' } as const;
    const t = build({
      way: {
        start: ORIGIN,
        steps: [
          { origin: ORIGIN, kind: 'login' },
          { origin: ORIGIN, kind: 'code' },
        ],
      },
    });
    const run = await open(t);
    const first = run.step(step('login'));
    await flush();
    const [request] = await t.service.list(HOST, FERRET);
    await t.service.deliver(
      FERRET,
      request?.id as string,
      body(request?.observedDigest as string, { keepIfWorked: true }, { username: NAME, password: SECRET }),
      HOST,
    );
    await first;
    t.world.facts = pageFacts(['code']);
    const second = run.step(step('code'));
    await flush();
    const [asking] = await t.service.list(HOST, FERRET);
    await t.service.deliver(
      FERRET,
      request?.id as string,
      body(asking?.observedDigest as string, {}, { code: ONE_TIME }),
      DEVICE,
    );
    await second;
    await run.end('worked', {});

    should(t.saves.length).equal(1);
    const actors = keptEntries(t).map(entry => entry.actor.kind);
    should(actors.length).be.aboveOrEqual(1);
    should(actors.every(kind => kind === 'host')).equal(true);
  });
});
