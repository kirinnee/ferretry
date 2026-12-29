import { describe, it } from 'bun:test';
import should from 'should';
import { padInputValue, SIGN_IN_HOLD_SECONDS } from '../../../../contract/index.ts';
import type { InputRequestError } from '../../../../daemon/lib/inputs/errors.ts';
import { OPEN_REFUSALS } from '../../../../daemon/lib/sign-in-run/runs.ts';
import { ASK, build, type Built, FERRET, flush, HOST, NAME, ORIGIN, pageFacts, SECRET, step } from './world.ts';

// ONE PRESS ON A SAVED ACCOUNT through the real input service. Made-up values: nothing here is a real account.
const SECRET_2 = 'second-made-up-secret-7';
const CODE_FROM_KEY = '246810';
const OTHER = 'https://accounts.example.net';

const account = (over: Record<string, unknown> = {}) => ({
  id: 'WORK_SAM',
  label: 'Work',
  username: NAME,
  fields: { username: true, password: true },
  factors: [],
  ...over,
});
const withCode = account({
  factors: [{ id: 'F1', kind: 'totp', automatic: true, addedAt: '2026-12-01T00:00:00.000Z', label: 'Authy' }],
});
const signIn = (over: Record<string, unknown> = {}) => ({
  id: 'si_1',
  account: 'WORK_SAM',
  place: { kind: 'site', domains: ['login.example.com'], match: [] },
  method: { kind: 'password' },
  ...over,
});
const fills = { username: NAME, password: SECRET, totp: CODE_FROM_KEY };
const THROUGH = {
  start: ORIGIN,
  steps: [
    { origin: ORIGIN, kind: 'login' },
    { origin: ORIGIN, kind: 'code', codeFrom: 'app' },
  ],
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

const openSaved = async (t: Built, signInId: string | null = 'si_1') => {
  const opened = await t.service.signIns.open(FERRET, {
    ...ASK,
    ...(signInId === null ? {} : { signIn: signInId }),
  });
  return opened;
};
const started = async (t: Built) => {
  const opened = await openSaved(t);
  if (!opened.ok) throw new Error(opened.error);
  return opened.value;
};
const current = async (t: Built) => {
  const [request] = await t.service.list(HOST, FERRET);
  return request as NonNullable<typeof request>;
};
/** The owner presses the saved account on the question that stands: `entry` alone. */
const pressSaved = async (t: Built, extra: Record<string, unknown> = {}) => {
  const request = await current(t);
  return await t.service.deliver(
    FERRET,
    request.id,
    body(request.observedDigest as string, { entry: 'WORK_SAM', ...extra }),
    HOST,
  );
};

describe('a saved account: what is offered and when the run opens', () => {
  it('should offer the one saved account on the first question, by names only, with the steps it covers', async () => {
    const t = build({ accounts: [withCode], signIns: [signIn()], fills });
    const run = await started(t);
    const pending = run.step(step('login'));
    await flush();
    const request = await current(t);

    should(request.signIn?.saved).eql({ entry: 'WORK_SAM', label: 'Work', username: NAME, makesCode: true });
    // No way is kept, so the next page is guessed for an account that makes codes: the code from the app, at the same address.
    should(request.signIn?.steps).eql([
      { origin: ORIGIN, kind: 'login', state: 'now' },
      { origin: ORIGIN, kind: 'code', state: 'next' },
    ]);
    should(JSON.stringify(request).includes(SECRET)).equal(false);
    should(t.fillLog).eql([]);
    await t.service.signIns.abort(request.id, 'owner');
    await pending;
  });

  const refused: ReadonlyArray<readonly [string, Parameters<typeof build>[0]]> = [
    ['an id nothing in the listing has', { accounts: [account()], signIns: [signIn({ id: 'si_9' })] }],
    [
      'a sign-in for a terminal',
      { accounts: [account()], signIns: [signIn({ place: { kind: 'terminal', program: 'ssh', host: 'box' } })] },
    ],
    [
      'a sign-in that is not a password one',
      { accounts: [account()], signIns: [signIn({ method: { kind: 'google' } })] },
    ],
    [
      'a sign-in through another account',
      { accounts: [account()], signIns: [signIn({ via: { account: { id: 'X', label: 'x' } } })] },
    ],
    [
      'a sign-in for another site',
      {
        accounts: [account()],
        signIns: [signIn({ place: { kind: 'site', domains: ['shop.example.org'], match: [] } })],
      },
    ],
    [
      'an account with no password',
      { accounts: [account({ fields: { username: true, password: false } })], signIns: [signIn()] },
    ],
    ['an account that is not there', { accounts: [], signIns: [signIn()] }],
  ];
  for (const [name, options] of refused)
    it(`should refuse to open, in one fixed sentence and with nothing raised, for ${name}`, async () => {
      const t = build({ ...options, fills });
      const opened = await openSaved(t);

      should(opened.ok).equal(false);
      should(opened.ok ? '' : opened.error).equal(OPEN_REFUSALS.savedNotUsable);
      should(t.cards).eql([]);
    });

  it('should keep refusing a site a saved account signs in at when no account was chosen, as today', async () => {
    const t = build({ accounts: [account()], signIns: [signIn()], fills });
    const opened = await openSaved(t, null);

    should(opened.ok ? '' : opened.error).equal(OPEN_REFUSALS.savedHere);
  });
});

describe('a saved account: one press', () => {
  it('should type the account at its step with nothing asked, read each value once, and end with no question', async () => {
    const t = build({ accounts: [account()], signIns: [signIn()], fills });
    const run = await started(t);
    const pending = run.step(step('login'));
    await flush();
    const request = await current(t);
    await pressSaved(t);

    should(await pending).equal('typed');
    should(t.typed).eql([NAME, SECRET]);
    should(t.fillLog).eql(['username', 'password']);
    await run.end('worked', {});
    should(t.saves).eql([]);
    should(t.signed.map(report => [report.account, report.host])).eql([['WORK_SAM', new URL(ORIGIN).host]]);
    should((await t.service.list(HOST, FERRET)).every(each => each.state !== 'pending')).equal(true);
    should(JSON.stringify(t.audits)).containEql('WORK_SAM');
    should(JSON.stringify(t.audits)).containEql('"source":"saved"');
    should(JSON.stringify(t.audits)).containEql('si_1');
    const error = await refusal(t.service.saveSignIn(FERRET, request.id, { choice: 'save' }, HOST));
    should(error?.code).equal('conflict');
  });

  it('should cover every step the request showed at that press, and the code the account makes, each used once', async () => {
    const t = build({ accounts: [withCode], signIns: [signIn()], fills, way: THROUGH });
    const run = await started(t);
    const pending = run.step(step('login'));
    await flush();
    const request = await current(t);
    should(request.signIn?.steps.map(each => each.kind)).eql(['login', 'code']);
    await pressSaved(t);
    await pending;
    t.world.facts = pageFacts(['code']);
    should(await run.step(step('code'))).equal('typed');

    should(t.typed).eql([NAME, SECRET, CODE_FROM_KEY]);
    should(t.fillLog).eql(['username', 'password', 'totp']);
    await run.end('worked', {});
    should(t.saves).eql([]);
  });

  it('should ask again for a step the press did not cover (one at another address), offer the account for it, and type nothing by itself', async () => {
    const both = signIn({ place: { kind: 'site', domains: ['login.example.com', 'accounts.example.net'], match: [] } });
    const t = build({ accounts: [account()], signIns: [both], fills });
    const run = await started(t);
    const first = run.step(step('login'));
    await flush();
    await pressSaved(t);
    await first;
    t.world.facts = pageFacts(['password'], 'page-1', OTHER);
    const second = run.step(step('password', OTHER));
    await flush();
    const request = await current(t);

    should(request.signIn?.phase).equal('ask');
    should(request.signIn?.saved?.entry).equal('WORK_SAM');
    should(request.fields.map(field => field.id)).eql(['password']);
    should(t.fillLog).eql(['username', 'password']);
    await pressSaved(t);
    should(await second).equal('typed');
    should(t.fillLog).eql(['username', 'password', 'password']);
  });

  it('should ask a code the account cannot make as a box at its step, and offer the account for it only when it makes codes', async () => {
    const t = build({ accounts: [account()], signIns: [signIn()], fills });
    const run = await started(t);
    const first = run.step(step('login'));
    await flush();
    await pressSaved(t);
    await first;
    t.world.facts = pageFacts(['code']);
    const second = run.step(step('code'));
    await flush();
    const request = await current(t);

    should(request.signIn?.saved).equal(undefined);
    should(request.fields.map(field => field.id)).eql(['code']);
    await t.service.signIns.abort(request.id, 'owner');
    await second;
  });

  it('should fetch nothing and offer nothing at an address the sign-in does not sign in at', async () => {
    const t = build({ accounts: [account()], signIns: [signIn()], fills });
    const run = await started(t);
    const first = run.step(step('login'));
    await flush();
    await pressSaved(t);
    await first;
    t.world.facts = pageFacts(['password'], 'page-1', OTHER);
    const second = run.step(step('password', OTHER));
    await flush();
    const request = await current(t);

    should(request.signIn?.saved).equal(undefined);
    should(request.fields.map(field => field.id)).eql(['password']);
    should(t.fillLog).eql(['username', 'password']);
    await t.service.signIns.abort(request.id, 'owner');
    await second;
  });

  it('should refuse a press of an older card, a second press, boxes with it, another account and the mark: nothing is read', async () => {
    const t = build({ accounts: [account()], signIns: [signIn()], fills });
    const run = await started(t);
    const pending = run.step(step('login'));
    await flush();
    const request = await current(t);
    const old = request.observedDigest as string;
    const send = async (digest: string, extra: Record<string, unknown>, texts: Record<string, string> = {}) =>
      await refusal(t.service.deliver(FERRET, request.id, body(digest, extra, texts), HOST));

    should((await send(old, { entry: 'OTHER_ACCOUNT' }))?.code).equal('bad_request');
    should((await send(old, { entry: 'WORK_SAM' }, { username: NAME }))?.code).equal('bad_request');
    should((await send(old, { entry: 'WORK_SAM', keepIfWorked: true }))?.code).equal('bad_request');
    should((await send(old, { entry: 'WORK_SAM', signIn: 'si_other' }))?.code).equal('bad_request');
    should(t.fillLog).eql([]);
    await pressSaved(t);
    await pending;
    should((await send(old, { entry: 'WORK_SAM' }))?.code).equal('conflict');
    should((await send('f'.repeat(64), { entry: 'WORK_SAM' }))?.code).equal('conflict');
    should(t.fillLog).eql(['username', 'password']);
  });

  it('should end the sign-in 15 minutes after the press at the latest, though the holder started no timer of its own', async () => {
    const scheduled: number[] = [];
    const t = build({
      accounts: [account()],
      signIns: [signIn()],
      fills,
      timers: {
        after: async ms => {
          scheduled.push(ms);
          return await new Promise<void>(() => undefined);
        },
      },
    });
    const run = await started(t);
    const pending = run.step(step('login'));
    await flush();
    const before = scheduled.length;
    await pressSaved(t);
    await pending;

    should(scheduled.slice(before).filter(ms => ms === SIGN_IN_HOLD_SECONDS * 1000).length).be.aboveOrEqual(1);
  });
});

describe('a saved account: a value the site refused, an account that is gone', () => {
  it('should never offer a refused value again: the step is asked as typed boxes with the problem, and the owner’s password updates the account', async () => {
    const t = build({ accounts: [account()], signIns: [signIn()], fills });
    const run = await started(t);
    const first = run.step(step('login'));
    await flush();
    await pressSaved(t);
    await first;
    // The site shows the same step again: it said no to the saved password.
    const again = run.step(step('login'));
    await flush();
    const request = await current(t);

    should(request.signIn?.saved).equal(undefined);
    should(request.signIn?.steps.at(-1)).eql({ origin: ORIGIN, kind: 'login', state: 'now', problem: 'refused' });
    should(t.fillLog).eql(['username', 'password']);
    await t.service.deliver(
      FERRET,
      request.id,
      body(request.observedDigest as string, {}, { username: NAME, password: SECRET_2 }),
      HOST,
    );
    should(await again).equal('typed');
    should(t.typed).eql([NAME, SECRET, NAME, SECRET_2]);
    await run.end('worked', {});

    should(await t.service.saveSignIn(FERRET, request.id, { choice: 'save' }, HOST)).eql({
      saved: true,
      sentence: 'The password of Work was changed.',
    });
  });

  it('should stop reading and ask typed boxes with the problem when the account is gone at the next step', async () => {
    const way = {
      start: ORIGIN,
      steps: [
        { origin: ORIGIN, kind: 'username' },
        { origin: ORIGIN, kind: 'password' },
      ],
    };
    const t = build({
      accounts: [account()],
      signIns: [signIn()],
      fills,
      way,
      accountsFrom: { call: 4, accounts: [], signIns: [] },
    });
    t.world.facts = pageFacts(['username']);
    const opened = await t.service.signIns.open(FERRET, {
      page: 'page-1',
      start: ORIGIN,
      first: step('username'),
      signIn: 'si_1',
    });
    if (!opened.ok) throw new Error(opened.error);
    const run = opened.value;
    const first = run.step(step('username'));
    await flush();
    await pressSaved(t);
    await first;
    t.world.facts = pageFacts(['password']);
    const second = run.step(step('password'));
    await flush();
    const request = await current(t);

    should(t.typed).eql([NAME]);
    should(t.fillLog).eql(['username']);
    should(request.signIn?.saved).equal(undefined);
    should(request.signIn?.steps.at(-1)).eql({
      origin: ORIGIN,
      kind: 'password',
      state: 'now',
      problem: 'saved_unusable',
    });
    should(request.fields.map(field => field.id)).eql(['password']);
    await t.service.signIns.abort(request.id, 'owner');
    await second;
  });

  it('should ask typed boxes with the problem when the account cannot be read, and say nothing of why', async () => {
    const t = build({ accounts: [account()], signIns: [signIn()], fills, fillThrowsFrom: 2 });
    const run = await started(t);
    const pending = run.step(step('login'));
    await flush();
    await pressSaved(t);
    await flush();
    const request = await current(t);

    should(t.typed).eql([]);
    should(request.signIn?.steps.at(-1)).eql({
      origin: ORIGIN,
      kind: 'login',
      state: 'now',
      problem: 'saved_unusable',
    });
    should(request.fields.map(field => field.id)).eql(['username', 'password']);
    should(JSON.stringify([request, t.events, t.tells, t.audits]).includes('could not be read')).equal(false);
    await t.service.signIns.abort(request.id, 'owner');
    await pending;
  });

  it('should find no saved value in the request, the journal, the events, the audit, the notices or the cards', async () => {
    const t = build({ accounts: [withCode], signIns: [signIn()], fills, way: THROUGH });
    const run = await started(t);
    const first = run.step(step('login'));
    await flush();
    await pressSaved(t);
    await first;
    t.world.facts = pageFacts(['code']);
    await run.step(step('code'));
    await run.end('worked', {});

    const reach = JSON.stringify([
      await t.service.list(HOST, FERRET),
      t.events,
      t.audits,
      t.tells,
      t.cards,
      t.closed,
      t.signed,
      t.keptWays,
    ]);
    for (const value of [SECRET, CODE_FROM_KEY]) should(reach.includes(value)).equal(false);
  });
});

describe('a saved account: the ferret reads none of it, and a read cut short lets go', () => {
  it('should show a ferret only the state and one sentence while the account is offered, pressed and after the end', async () => {
    const t = build({ accounts: [withCode], signIns: [signIn()], fills });
    const run = await started(t);
    const pending = run.step(step('login'));
    await flush();
    const request = await current(t);
    const reads: unknown[] = [await t.service.agentView(FERRET, request.id, 0)];
    await pressSaved(t);
    await pending;
    reads.push(await t.service.agentView(FERRET, request.id, 0));
    await run.end('worked', {});
    reads.push(await t.service.agentView(FERRET, request.id, 0));

    const seen = JSON.stringify([reads, t.events, t.tells]);
    for (const word of ['WORK_SAM', 'Work', NAME, SECRET, CODE_FROM_KEY, 'makesCode'])
      should(seen.includes(word)).equal(false);
  });

  it('should type nothing, and keep nothing it read, when the sign-in is stopped while the account is being read', async () => {
    let release = (): void => undefined;
    const until = new Promise<void>(resolve => {
      release = resolve;
    });
    const t = build({ accounts: [account()], signIns: [signIn()], fills, fillGate: { at: 2, until } });
    const run = await started(t);
    const pending = run.step(step('login'));
    await flush();
    const request = await current(t);
    await pressSaved(t);
    await flush();
    await t.service.signIns.abort(request.id, 'owner');
    release();

    should(await pending).equal('over');
    should(t.typed).eql([]);
    should(JSON.stringify([t.events, t.audits, t.tells, t.cards]).includes(SECRET)).equal(false);
  });

  it('should stop at the next step, type nothing and ask again, when the page moved on while the account was being read', async () => {
    let release = (): void => undefined;
    const until = new Promise<void>(resolve => {
      release = resolve;
    });
    const t = build({ accounts: [account()], signIns: [signIn()], fills, fillGate: { at: 2, until } });
    const run = await started(t);
    const first = run.step(step('login'));
    await flush();
    await pressSaved(t);
    await flush();
    // A newer look at the page takes over while the first is still reading the account.
    const second = run.step(step('login'));
    await flush();
    release();

    should(await first).equal('moved');
    const request = await current(t);
    should(t.typed.includes(SECRET) && t.typed.length > 2).equal(false);
    await t.service.signIns.abort(request.id, 'owner');
    await second;
  });
});
