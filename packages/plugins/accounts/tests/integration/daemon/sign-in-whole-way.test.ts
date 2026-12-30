import { describe, it } from 'bun:test';
import should from 'should';
import { AccountSummarySchema, SignInSummarySchema } from '../../../contract/routes/index.ts';
import {
  ACCOUNT,
  FERRET,
  NAME,
  PROFILE,
  readByTheVault,
  SECOND,
  SITE,
  type Stop,
  wholeWayWorld,
  WORD,
} from '../../support/daemon/whole-way-world.ts';

// The whole way of one press, page to daemon and back, over the three real halves (the world says what is real and what is made up).
const ELSEWHERE = 'https://shop.example.net';
/** The name on one page, the password on the next, each at an address of its own. */
const TWO_PAGES: readonly Stop[] = [
  { kind: 'username', origin: SITE },
  { kind: 'password', origin: SECOND },
  { kind: 'home', origin: SITE },
];
const WAY = {
  start: SITE,
  steps: [
    { origin: SITE, kind: 'username' as const },
    { origin: SECOND, kind: 'password' as const },
  ],
};

describe('one press on a saved account, the whole way', () => {
  it('should ask once for an account that never signed in here, type each value at its own address, and be signed in at the next call', async () => {
    const w = await wholeWayWorld({ site: TWO_PAGES, way: WAY });

    const first = await w.sign(`${SITE}/start`);
    const card = await w.request();
    should(first).eql({ status: 'waiting', request: card.id, window: 'machine' });
    should(w.opened).eql([`${SITE}/start`]);
    should(card.signIn?.saved?.entry).equal(ACCOUNT);
    should(card.signIn?.steps.map(step => [step.origin, step.kind])).eql([
      [SITE, 'username'],
      [SECOND, 'password'],
    ]);
    should(w.windows[0]?.typed).eql([]);

    await w.press();
    await w.until('the graph to know the sign-in', async () => (await w.live()).length > 0);

    should(w.windows[0]?.typed).eql([
      { origin: SITE, text: NAME },
      { origin: SECOND, text: WORD },
    ]);
    should(w.cards).have.length(1);
    should(await w.pending()).eql([]);
    // The next call looks at the page: the site holds the sign-in, so no step shows and nobody is asked.
    w.siteShows([{ kind: 'home', origin: SITE }]);
    should(await w.sign(SITE)).eql({
      status: 'signed-in',
      account: { id: ACCOUNT, label: 'Work' },
      profile: PROFILE,
      noStep: true,
    });
    should(w.windows).have.length(2);
    should(w.windows[1]?.typed).eql([]);
    should(await w.pending()).eql([]);
  });

  it('should ask once with the account on the request when the site signed out, though the graph still holds the sign-in', async () => {
    const w = await wholeWayWorld({ site: TWO_PAGES, way: WAY });
    await w.knownHere();

    const answer = await w.sign(`${SITE}/start`);
    const card = await w.request();
    should(answer).eql({ status: 'waiting', request: card.id, window: 'machine' });
    should(card.signIn?.saved?.entry).equal(ACCOUNT);
    // One window to look, which typed nothing, and one for the request.
    should(w.windows.map(each => each.typed)).eql([[], []]);

    await w.press();
    await w.until('both values to be typed', () => w.windows[1]?.typed.length === 2);
    should(w.windows[0]?.typed).eql([]);
    should(w.windows[1]?.typed).eql([
      { origin: SITE, text: NAME },
      { origin: SECOND, text: WORD },
    ]);
    should(w.cards).have.length(1);
  });

  it('should cover a name and a password asked one after the other at one address with one press, though no way is kept yet', async () => {
    const w = await wholeWayWorld({
      site: [
        { kind: 'username', origin: SITE },
        { kind: 'password', origin: SITE },
        { kind: 'home', origin: SITE },
      ],
    });
    await w.sign(SITE);
    const card = await w.request();
    should(card.signIn?.steps.map(step => [step.origin, step.kind])).eql([
      [SITE, 'username'],
      [SITE, 'password'],
    ]);

    await w.press();
    await w.until('the graph to know the sign-in', async () => (await w.live()).length > 0);

    should(w.windows[0]?.typed).eql([
      { origin: SITE, text: NAME },
      { origin: SITE, text: WORD },
    ]);
    should(w.cards).have.length(1);
    should(await w.pending()).eql([]);
  });

  it('should ask again when no way is kept and the password is asked at another address than the name', async () => {
    const w = await wholeWayWorld({ site: TWO_PAGES });
    await w.sign(SITE);
    await w.press();
    await w.until('the page to lead to the other address', () => w.windows[0]?.at === 1);
    const next = await w.request();

    should(w.windows[0]?.typed).eql([{ origin: SITE, text: NAME }]);
    should(next.signIn?.steps.find(step => step.state === 'now')?.origin).equal(SECOND);
    await w.stop();
    should(w.windows[0]?.typed).have.length(1);
  });

  it('should open the one sign-in request for a page whose session ran out, and end signed back in after one press', async () => {
    const w = await wholeWayWorld({
      site: [],
      own: [
        { kind: 'login', origin: SITE },
        { kind: 'home', origin: SITE },
      ],
    });
    await w.knownHere();
    let over = false;

    const came = await w.recovery.signIn(
      { sessionId: FERRET, page: w.own.id, identity: PROFILE, from: new URL(SITE).host, origin: SITE },
      w.control(w.own.id),
      async () => {
        over = true;
      },
    );
    const card = await w.request();
    should(came.kind).equal('waiting');
    should(came.request).equal(card.id);
    should(card.signIn?.saved?.entry).equal(ACCOUNT);
    should(w.carded).eql([]);

    await w.press();
    await w.until('the recovery to end', () => over);

    should(w.own.typed).eql([
      { origin: SITE, text: NAME },
      { origin: SITE, text: WORD },
    ]);
    should(w.presses).eql(['signed-back-in']);
    should(w.cards).have.length(1);
    should(w.windows).eql([]);
  });

  it('should sign in with one press on the ferret’s own page with an account never used before', async () => {
    const w = await wholeWayWorld({
      site: [],
      own: [
        { kind: 'username', origin: SITE },
        { kind: 'password', origin: SITE },
        { kind: 'home', origin: SITE },
      ],
    });

    const offered = await w.offer('#username');
    const card = await w.request();
    should(offered?.request).equal(card.id);
    should(card.signIn?.saved?.entry).equal(ACCOUNT);
    should(w.own.typed).eql([]);

    await w.press();
    await w.until('both values to be typed', () => w.own.typed.length === 2);

    should(w.own.typed).eql([
      { origin: SITE, text: NAME },
      { origin: SITE, text: WORD },
    ]);
    should(w.cards).have.length(1);
    should(w.windows).eql([]);
  });

  it('should type nothing at an address the card did not show, and not offer the account there', async () => {
    const [name] = TWO_PAGES as [Stop];
    const w = await wholeWayWorld({
      site: [name, { kind: 'password', origin: ELSEWHERE }, { kind: 'home', origin: ELSEWHERE }],
      way: WAY,
    });
    await w.sign(SITE);
    await w.press();
    await w.until('the page to lead elsewhere', () => w.windows[0]?.at === 1);
    const next = await w.request();

    should(w.windows[0]?.typed).eql([{ origin: SITE, text: NAME }]);
    should(next.signIn?.saved).equal(undefined);
    should(next.signIn?.steps.find(step => step.state === 'now')?.origin).equal(ELSEWHERE);
    await w.stop();
    should(w.windows[0]?.typed).have.length(1);
  });

  it('should ask again at an address of the account itself when the card of the press did not show it', async () => {
    const w = await wholeWayWorld({
      site: TWO_PAGES,
      way: {
        start: SITE,
        steps: [
          { origin: SITE, kind: 'username' },
          { origin: SITE, kind: 'password' },
        ],
      },
    });
    await w.sign(SITE);
    const card = await w.request();
    should(card.signIn?.steps.map(step => step.origin)).eql([SITE, SITE]);
    await w.press();
    await w.until('the page to lead to the other address', () => w.windows[0]?.at === 1);
    const next = await w.request();

    should(w.windows[0]?.typed).eql([{ origin: SITE, text: NAME }]);
    should(next.signIn?.steps.find(step => step.state === 'now')?.origin).equal(SECOND);
    should(next.signIn?.saved?.entry).equal(ACCOUNT);
    await w.press();
    await w.until('the graph to know the sign-in', async () => (await w.live()).length > 0);
    should(w.windows[0]?.typed).eql([
      { origin: SITE, text: NAME },
      { origin: SECOND, text: WORD },
    ]);
  });

  it('should type nothing when the page turns to another address in the moment of the press', async () => {
    const w = await wholeWayWorld({
      site: [
        { kind: 'login', origin: SITE },
        { kind: 'home', origin: SITE },
      ],
    });
    await w.sign(SITE);
    await w.request();
    const page = w.windows[0];
    if (page === undefined) throw new Error('no window was opened');
    page.beforeType = () => {
      page.stops = [{ kind: 'login', origin: ELSEWHERE }];
    };
    await w.press();
    const next = await w.request();

    should(page.beforeType).equal(undefined);
    should(page.typed).eql([]);
    should(next.signIn?.saved).equal(undefined);
    await w.stop();
    should(page.typed).eql([]);
  });
});

describe('the saved accounts the Vault is told of', () => {
  const AT = '2026-12-29T09:00:00.000Z';
  const steps = [
    { kind: 'username', origin: SITE },
    { kind: 'password', origin: SITE },
  ];
  const proposal = {
    id: 'rp_0123456789abcdef',
    recipe: 'Signs in step by step: username, password.',
    hosts: [SITE],
    steps,
    why: 'The machine read these steps.',
    sessionId: 's1',
    agendaItemId: 'A7',
    agendaSession: 's2',
    proposedAt: AT,
    pin: 'a'.repeat(64),
  };
  const account = AccountSummarySchema.parse({
    id: ACCOUNT,
    label: 'Garden club',
    username: NAME,
    kind: 'login',
    fields: { password: true },
    factors: [],
    signIns: ['si_0000000000000001'],
    createdAt: AT,
    updatedAt: AT,
  });
  const signIn = (extra: object) =>
    SignInSummarySchema.parse({
      id: 'si_0000000000000001',
      account: ACCOUNT,
      place: { kind: 'site', domains: [new URL(SITE).host], match: [new URL(SITE).host] },
      method: { kind: 'password' },
      createdAt: AT,
      updatedAt: AT,
      ...extra,
    });

  it('should still be read whole while a suggestion with steps waits, and after the owner approved one', async () => {
    for (const extra of [
      {},
      { proposals: [proposal] },
      { recipe: proposal.recipe, recipeVersion: 1, recipeHosts: [SITE], recipeSteps: steps },
    ]) {
      const read = await readByTheVault({ accounts: [account], signIns: [signIn(extra)] });
      should(read.signIns.map(each => each.id as string)).eql(['si_0000000000000001']);
      should(read.accounts.map(each => each.id as string)).eql([ACCOUNT]);
    }
  });
});
