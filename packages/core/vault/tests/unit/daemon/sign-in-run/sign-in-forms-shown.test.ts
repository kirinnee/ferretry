import { describe, it } from 'bun:test';
import should from 'should';
import { padInputValue } from '../../../../contract/index.ts';
import { build, type Built, FERRET, flush, HOST, NAME, ORIGIN, pageFacts, SECRET, step } from './world.ts';

// W1-12c: a run that WORKED keeps each form it typed into as shown, in the history of the sign-in that covers its address,
// so Use automatically does not ask for that form's picture again. Made-up values: nothing here is a real account.
const SECRET_2 = 'second-made-up-secret-7';
const AUTH = 'https://accounts.example.com';
const account = {
  id: 'WORK_SAM',
  label: 'Work',
  username: NAME,
  fields: { username: true, password: true },
  factors: [],
};
const signIn = (domain = 'login.example.com') => ({
  id: 'si_1',
  account: 'WORK_SAM',
  place: { kind: 'site', domains: [domain], match: [] },
  method: { kind: 'password' },
});
const fills = { username: NAME, password: SECRET };
const body = (digest: string, texts: Record<string, string> = {}, extra: Record<string, unknown> = {}) => ({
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
const deliver = async (t: Built, texts: Record<string, string>, extra: Record<string, unknown> = {}) => {
  const request = await current(t);
  await t.service.deliver(FERRET, request.id, body(request.observedDigest as string, texts, extra), HOST);
  return request;
};
const start = async (t: Built, signInId?: string) => {
  const opened = await t.service.signIns.open(FERRET, {
    page: 'page-1',
    start: ORIGIN,
    first: step('login'),
    ...(signInId === undefined ? {} : { signIn: signInId }),
  });
  if (!opened.ok) throw new Error(opened.error);
  return opened.value;
};
/** A saved account's one press on the first question. */
const savedRun = async (t: Built) => {
  const run = await start(t, 'si_1');
  const pending = run.step(step('login'));
  await flush();
  await deliver(t, {}, { entry: 'WORK_SAM' });
  await pending;
  return run;
};
const saveAnswer = async (t: Built, choice: 'save' | 'not_now') => {
  const request = await current(t);
  return await t.service.saveSignIn(FERRET, request.id, { choice }, HOST);
};
/** The owner types both boxes of the first form, and the run ends as `how`. */
const typedRun = async (t: Built, how: 'worked' | 'unclear' = 'worked') => {
  const run = await start(t);
  const pending = run.step(step('login'));
  await flush();
  await deliver(t, { username: NAME, password: SECRET });
  await pending;
  await run.end(how, {});
  return run;
};

describe('a run that worked keeps the form it typed into as shown', () => {
  it('should write each form a saved account typed into once, for the sign-in it signed in with', async () => {
    const t = build({ accounts: [account], signIns: [signIn()], fills, observer: true });
    const run = await savedRun(t);
    await run.end('worked', {});

    should(t.shown).eql([{ signIn: 'si_1', origin: ORIGIN }]);
  });

  it('should write nothing when the run did not work, and nothing when the owner stopped it', async () => {
    const unclear = build({ accounts: [account], signIns: [signIn()], fills, observer: true });
    await (await savedRun(unclear)).end('unclear', {});
    should(unclear.shown).eql([]);

    const stopped = build({ accounts: [account], signIns: [signIn()], fills, observer: true });
    await savedRun(stopped);
    await stopped.service.signIns.abort((await current(stopped)).id, 'owner');
    should(stopped.shown).eql([]);
  });

  it('should keep a value the site refused out of it: that step typed again and accepted is written once', async () => {
    const t = build({ accounts: [account], signIns: [signIn()], fills, observer: true });
    const run = await savedRun(t);
    const again = run.step(step('login'));
    await flush();
    await deliver(t, { username: NAME, password: SECRET_2 });
    await again;
    await run.end('worked', {});
    await saveAnswer(t, 'save');

    should(t.shown).eql([{ signIn: 'si_1', origin: ORIGIN }]);
  });

  it('should write the form of a new account the Save made, for the sign-in it made, and nothing for Not now', async () => {
    const made = build({ observer: true, followSave: true });
    await typedRun(made);
    should(made.shown).eql([]);
    should((await saveAnswer(made, 'save')).saved).equal(true);
    should(made.shown).eql([{ signIn: `si_${made.saves[0]?.id}`, origin: ORIGIN }]);

    // A sign-in that covers the form is in the listing only from the second read on, so the run itself was not one a saved account opened.
    const declined = build({
      accountsFrom: { call: 2, accounts: [account], signIns: [signIn()] },
      observer: true,
    });
    await typedRun(declined);
    await saveAnswer(declined, 'not_now');
    should(declined.shown).eql([]);
  });

  it('should write a form only at an address the sign-in covers: the name typed elsewhere is not written', async () => {
    const t = build({ accounts: [account], signIns: [signIn('accounts.example.com')], observer: true });
    const run = await start(t);
    const first = run.step(step('username'));
    await flush();
    await deliver(t, { username: NAME });
    await first;
    t.world.facts = pageFacts(['password'], 'page-1', AUTH);
    const second = run.step(step('password', AUTH));
    await flush();
    await deliver(t, { password: SECRET });
    await second;
    await run.end('worked', {});
    await saveAnswer(t, 'save');

    should(t.shown).eql([{ signIn: 'si_1', origin: AUTH }]);
  });

  it('should write only the sign-in that was pressed when two accounts sign in at the address', async () => {
    const other = { ...account, id: 'HOME_SAM', label: 'Home', username: 'other-made-up-name' };
    const t = build({
      accounts: [account, other],
      signIns: [signIn(), { ...signIn(), id: 'si_2', account: 'HOME_SAM' }],
      fills,
      observer: true,
    });
    await (await savedRun(t)).end('worked', {});

    should(t.shown).eql([{ signIn: 'si_1', origin: ORIGIN }]);
  });

  it('should write only the sign-in of the account that was saved when another account signs in at the address', async () => {
    const other = { ...account, id: 'HOME_SAM', label: 'Home', username: 'other-made-up-name' };
    // The other account is in the listing from the second read on, so the run itself was a plain one.
    const t = build({
      accountsFrom: { call: 2, accounts: [other], signIns: [{ ...signIn(), id: 'si_2', account: 'HOME_SAM' }] },
      followSave: true,
      observer: true,
    });
    await typedRun(t);
    should((await saveAnswer(t, 'save')).saved).equal(true);

    should(t.shown).eql([{ signIn: `si_${t.saves[0]?.id}`, origin: ORIGIN }]);
  });

  it('should leave a code-only form out, and write nothing when the run has no observer', async () => {
    const withCode = build({
      accounts: [account],
      signIns: [signIn()],
      fills: { ...fills, totp: '246810' },
      observer: true,
    });
    const run = await start(withCode, 'si_1');
    const first = run.step(step('login'));
    await flush();
    await deliver(withCode, {}, { entry: 'WORK_SAM' });
    await first;
    withCode.world.facts = pageFacts(['code']);
    const second = run.step(step('code'));
    await flush();
    await deliver(withCode, { code: '246810' });
    await second;
    await run.end('worked', {});
    should(withCode.shown.map(each => each.origin)).eql([ORIGIN]);

    const quiet = build({ accounts: [account], signIns: [signIn()], fills });
    await (await savedRun(quiet)).end('worked', {});
    should(quiet.shown).eql([]);
  });
});
