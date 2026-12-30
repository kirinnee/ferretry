import { describe, it } from 'bun:test';
import { SIGN_IN_SAVED_HERE } from '@ferretry/core-vault/contract';
import { holdSentence } from '../../../daemon/holds/index.ts';
import should from 'should';
import { DRIVE_WORDS } from '../../../daemon/tools/sign-in-drive.ts';
import {
  FRESH_NO_STEP,
  FRESH_UNREAD,
  OFFER_WORDS,
  SignInDoors,
  TabActs,
  WHOLE_WORDS,
} from '../../../daemon/tools/sign-in-doors.ts';
import { actsSince, FakeRun, FakeTab, snapshot, StepClock } from '../../support/sign-in-run.ts';

/**
 * THE TWO DOORS INTO A SIGN-IN RUN: `browser_request_input` on a ferret's page, and `sign_in` with no saved account. Every
 * refusal is today's call (door 1) or a sentence (door 2); a run opens only when the daemon's own reader says so.
 */

interface Options {
  readonly pages?: ReturnType<typeof snapshot>[];
  readonly secure?: boolean;
  readonly profile?: string | undefined;
  readonly vault?: 'refuses' | 'absent' | 'saved-here';
  readonly lease?: 'refused' | 'absent';
  /** What Accounts names for the page; a throw is an Accounts that failed. */
  readonly saved?: string | 'fails';
  readonly allowed?: boolean;
  readonly opens?: boolean;
  /** Which element each name is, as the page input target would see it (a name that is missing is an element of its own). */
  readonly elements?: Record<string, number>;
  /** Looks that fail: the n-th look of the boxes (1 = the ferret's) answers nothing. */
  readonly failLook?: number;
  readonly navigations?: readonly [string, string];
  /** The page's lifetime in the ferret's look and in the reader's look. */
  readonly lifetimes?: readonly [string, string];
  /** How the page changes between looks: `each` shows the next page of the list at each look, `alternate` flips between the first two. */
  readonly advance?: 'each' | 'alternate';
}

const PASSWORD = [snapshot('password', { doc: 'a' })];

function world(options: Options = {}) {
  const run = new FakeRun();
  const tab = new FakeTab(options.pages ?? PASSWORD);
  const clock = new StepClock();
  const log = {
    opened: [] as unknown[],
    released: 0,
    closed: [] as string[],
    windows: [] as unknown[],
    why: [] as string[],
    looks: [] as unknown[],
    asked: [] as unknown[],
  };
  let looked = 0;
  let released: () => void = () => undefined;
  const done = new Promise<void>(resolve => {
    released = resolve;
  });
  // The drive ends at the first step: no typing, just the wiring.
  run.onStep = () => 'over';
  const guide =
    options.lease === 'absent'
      ? undefined
      : {
          ...(options.saved === undefined
            ? {}
            : {
                savedFor: async (ask: unknown) => {
                  log.asked.push(ask);
                  if (options.saved === 'fails') throw new Error('the accounts cannot be read');
                  return options.saved === '' ? undefined : options.saved;
                },
              }),
          beginSignIn: async () =>
            options.lease === 'refused'
              ? { refused: 'Another sign-in is running.' }
              : {
                  release: () => {
                    log.released += 1;
                    released();
                  },
                },
        };
  const doors = new SignInDoors({
    vault: () =>
      options.vault === 'absent'
        ? ({} as never)
        : {
            openSignIn: async (_ferret: unknown, ask: unknown) => {
              log.opened.push(ask);
              return options.vault === 'refuses'
                ? { ok: false, error: 'A saved account signs in there.' }
                : options.vault === 'saved-here' && (ask as { signIn?: string }).signIn === undefined
                  ? { ok: false, error: SIGN_IN_SAVED_HERE }
                  : { ok: true, value: run };
            },
          },
    guide: () => guide as never,
    profileOf: async () => ('profile' in options ? options.profile : 'agent'),
    secure: async () => options.secure === true,
    acts: new TabActs(),
    boxes: async (_ferret, _page, named) => {
      looked += 1;
      log.looks.push(named);
      if (options.failLook === looked) return undefined;
      return {
        lifetime: options.lifetimes?.[looked - 1] ?? 'life',
        navigationId: options.navigations?.[looked - 1] ?? 'n1',
        boxes: named.map(box => {
          const name = box.kind === 'ref' ? `ref:${box.ref}` : box.selector;
          return {
            frameId: 'main',
            backendNodeId: options.elements?.[name] ?? 1_000 + [...name].reduce((sum, ch) => sum + ch.charCodeAt(0), 0),
          };
        }),
      };
    },
    why: word => void log.why.push(word),
    tabOf: () => tab,
    sleep: clock.sleep,
    nowMs: clock.nowMs,
    window: {
      allowed: async () => options.allowed !== false,
      open: async ask => {
        log.windows.push(ask);
        return options.opens === false ? undefined : { id: 'win', lifetime: undefined };
      },
      close: async (_ferret, page) => {
        log.closed.push(page);
      },
    },
  });
  if (options.advance === 'each')
    tab.beforeRead = () => {
      tab.at = tab.reads - 1;
    };
  if (options.advance === 'alternate')
    tab.beforeRead = () => {
      tab.at = (tab.reads - 1) % 2;
    };
  return { doors, run, tab, log, done, clock };
}

const ask = (boxes: readonly (string | { readonly ref: string })[] = ['#password']) => ({
  ferret: 'f1',
  page: { id: 'page1' },
  boxes: boxes.map(box =>
    typeof box === 'string' ? { kind: 'selector' as const, selector: box } : { kind: 'ref' as const, ref: box.ref },
  ),
});

/** What a real page shows: the reader names a box by a structural path, the ferret by "#password" or by the ref of its own read. */
const PATH = 'body:nth-of-type(1) > form:nth-of-type(1) > div:nth-of-type(2) > input:nth-of-type(1)';

describe("door 1: browser_request_input on a ferret's page", () => {
  it('should open a run when the reader is sure and the boxes are the ones it proved, and hold the tab until it ends', async () => {
    const w = world();
    const answer = await w.doors.offer(ask());
    should(answer).eql({ request: 'req_fake', sentence: OFFER_WORDS });
    should(w.log.opened).eql([
      {
        page: 'page1',
        start: 'https://login.example.com',
        first: {
          kind: 'password',
          origin: 'https://login.example.com',
          fields: [{ role: 'password', selector: '#password' }],
        },
      },
    ]);
    await w.done;
    should(w.log.released).equal(1);
    should(w.doors.holds('page1')).equal(false);
  });

  it('should hold the tab from the moment the run opens', async () => {
    const w = world();
    let held: boolean | undefined;
    w.run.onStep = () => {
      held = w.doors.holds('page1');
      return 'over';
    };
    await w.doors.offer(ask());
    await w.done;
    should(held).equal(true);
  });

  it("should answer nothing, so the call is today's request, when the page is not a step the reader is sure of", async () => {
    const w = world({ pages: [snapshot('home')] });
    should(await w.doors.offer(ask())).equal(undefined);
    should(w.log.opened).eql([]);
  });

  it('should answer nothing for a secure ferret and a page outside the shared profile, saying why', async () => {
    const secure = world({ secure: true });
    should(await secure.doors.offer(ask())).equal(undefined);
    should(secure.log.why).eql(['secure-ferret']);
    const incognito = world({ profile: undefined });
    should(await incognito.doors.offer(ask())).equal(undefined);
    should(incognito.log.why).eql(['no-profile']);
  });

  it('should answer nothing when the ferret names other boxes than the reader proved, or more, or fewer', async () => {
    for (const named of [['#other'], ['#password', '#extra'], []]) {
      const w = world();
      should(await w.doors.offer(ask(named))).equal(undefined);
      should(w.log.opened).eql([]);
      should(w.log.why).eql(['other-boxes']);
    }
  });

  it("should open the run when the reader names the box by its structural path and the ferret by '#password': the same element", async () => {
    const w = world({
      pages: [snapshot('password', { doc: 'a', selector: PATH })],
      elements: { [PATH]: 7, '#password': 7 },
    });
    should(await w.doors.offer(ask(['#password']))).not.equal(undefined);
    should(w.log.opened).have.length(1);
    should(w.log.why).eql([]);
  });

  it('should count a box named by ref like a selector: the same element opens the run', async () => {
    const w = world({
      pages: [snapshot('password', { doc: 'a', selector: PATH })],
      elements: { [PATH]: 7, 'ref:e12': 7 },
    });
    should(await w.doors.offer(ask([{ ref: 'e12' }]))).not.equal(undefined);
    should(w.log.looks).eql([[{ kind: 'ref', ref: 'e12' }], [{ kind: 'selector', selector: PATH }]]);
  });

  it('should open no run for another box of the same page (a search field), however alike the names look', async () => {
    const w = world({
      pages: [snapshot('password', { doc: 'a', selector: PATH })],
      elements: { [PATH]: 7, '#search': 9 },
    });
    should(await w.doors.offer(ask(['#search']))).equal(undefined);
    should(w.log.opened).eql([]);
    should(w.log.why).eql(['other-boxes']);
  });

  it('should say no-step when the reader is not sure of the page, and never open a look of the boxes for it', async () => {
    const w = world({ pages: [snapshot('home', { doc: 'a' })] });
    should(await w.doors.offer(ask())).equal(undefined);
    should(w.log.why).eql(['no-step']);
    should(w.log.looks).eql([]);
  });

  it('should open no run when the two looks are of another document, or one of them fails, or one box is named twice', async () => {
    const moved = world({ navigations: ['n1', 'n2'] });
    should(await moved.doors.offer(ask())).equal(undefined);
    const reborn = world({ lifetimes: ['life-1', 'life-2'] });
    should(await reborn.doors.offer(ask())).equal(undefined);
    for (const failLook of [1, 2]) {
      const w = world({ failLook });
      should(await w.doors.offer(ask())).equal(undefined);
      should(w.log.why).eql(['other-boxes']);
    }
    const twice = world({ pages: [snapshot('login', { doc: 'a' })], elements: { '#u': 4, '#p': 5 } });
    should(await twice.doors.offer(ask(['#u', '#u']))).equal(undefined);
    should(twice.log.opened).eql([]);
  });

  it("should answer nothing, and give the profile's turn back, when the Vault will not open the run", async () => {
    const w = world({ vault: 'refuses' });
    should(await w.doors.offer(ask())).equal(undefined);
    should(w.log.why).eql(['vault: A saved account signs in there.']);
    should(w.log.released).equal(1);
    should(w.doors.holds('page1')).equal(false);
  });

  it('should open the same run with the one account Accounts names, when a saved account signs in there', async () => {
    const w = world({ vault: 'saved-here', saved: 'si_0000000000000001' });

    should(await w.doors.offer(ask())).eql({ request: 'req_fake', sentence: WHOLE_WORDS });

    should(w.log.asked).eql([{ ferret: 'f1', identity: 'agent', origin: 'https://login.example.com' }]);
    should(w.log.opened).have.length(2);
    should(w.log.opened[0]).not.have.property('signIn');
    should(w.log.opened[1]).eql({ ...(w.log.opened[0] as object), signIn: 'si_0000000000000001' });
  });

  it('should leave the page to the ordinary request when Accounts names no clear account, or cannot say', async () => {
    for (const saved of ['', 'fails']) {
      const w = world({ vault: 'saved-here', saved });

      should(await w.doors.offer(ask())).equal(undefined);

      should(w.log.opened).have.length(1);
      should(w.log.released).equal(1);
      should(w.log.why).eql([`vault: ${SIGN_IN_SAVED_HERE}`]);
    }
  });

  it("should answer nothing when the Vault offers no run, or the profile's turn is not free", async () => {
    const none = world({ vault: 'absent' });
    should(await none.doors.offer(ask())).equal(undefined);
    should(none.log.why).eql(['no-vault']);
    const busy = world({ lease: 'refused' });
    should(await busy.doors.offer(ask())).equal(undefined);
    should(busy.log.opened).eql([]);
    should(busy.log.why).eql(['turn-taken']);
    should(await world({ lease: 'absent' }).doors.offer(ask())).equal(undefined);
  });
});

describe('door 1: a page that is still loading', () => {
  it('should look once more after a short wait when the first look finds no step', async () => {
    const w = world({ pages: [snapshot('home', { doc: 'a' }), snapshot('password', { doc: 'a' })], advance: 'each' });
    should(await w.doors.offer(ask())).not.equal(undefined);
    // Two looks at the page, then the drive's own first read once the run is open.
    should(w.tab.reads).equal(3);
    should(w.clock.t).be.aboveOrEqual(700);
  });

  it("should answer today's request after that one more look, not after a long wait", async () => {
    const w = world({ pages: [snapshot('home', { doc: 'a' })] });
    should(await w.doors.offer(ask())).equal(undefined);
    should(w.tab.reads).equal(2);
    should(w.clock.t).equal(700);
    should(w.log.why).eql(['no-step']);
  });
});

describe('door 2: sign_in with no saved account', () => {
  const url = 'https://login.example.com/start';

  it("should open the machine's own window, take the sign-in as one request, and close the window at the end", async () => {
    const w = world();
    const answer = await w.doors.fresh({ ferret: 'f1', profile: 'agent', url });
    should(answer).eql({ status: 'waiting', request: 'req_fake' });
    should(w.log.windows).eql([{ ferret: 'f1', identity: 'agent', url }]);
    await w.done;
    // The window closes after the turn is given back, in the one place that ends the drive.
    await Promise.resolve();
    should(w.log.closed).eql(['win']);
  });

  it('should stop, asking for the login page itself, when the page shows no sign-in step, and close the window', async () => {
    const w = world({ pages: [snapshot('home')] });
    const answer = await w.doors.fresh({ ferret: 'f1', profile: 'agent', url });
    should(answer).eql({ status: 'stopped', why: FRESH_NO_STEP, noStep: true });
    should(w.log.closed).eql(['win']);
    should(w.log.opened).eql([]);
  });

  it('should not say "no step" of a page that could never be read', async () => {
    const w = world();
    w.tab.beforeRead = () => {
      throw new Error('the page did not load');
    };
    const answer = await w.doors.fresh({ ferret: 'f1', profile: 'agent', url });
    should(answer).eql({ status: 'stopped', why: FRESH_UNREAD });
    should(w.log.closed).eql(['win']);
    should(w.log.opened).eql([]);
  });

  it('should wait for a page that draws its boxes by its own script: the step at the third look, taken once the next look shows the same', async () => {
    const w = world({
      pages: [snapshot('home', { doc: 'a' }), snapshot('home', { doc: 'a' }), snapshot('password', { doc: 'a' })],
      advance: 'each',
    });
    const answer = await w.doors.fresh({ ferret: 'f1', profile: 'agent', url });
    should(answer).eql({ status: 'waiting', request: 'req_fake' });
    // Third look: the step. Fourth: the same step on the same document, so it is taken (the drive's own read is the fifth).
    should(w.tab.reads).equal(5);
    should(w.clock.t).be.aboveOrEqual(3 * 700);
    should(w.log.opened).have.length(1);
  });

  it('should give up after 15 seconds when no step ever appears, and close the window', async () => {
    const w = world({ pages: [snapshot('home')] });
    const answer = await w.doors.fresh({ ferret: 'f1', profile: 'agent', url });
    should(answer).eql({ status: 'stopped', why: FRESH_NO_STEP, noStep: true });
    should(w.clock.t).be.aboveOrEqual(15_000);
    should(w.clock.t).be.below(15_000 + 700);
    should(w.log.closed).eql(['win']);
    should(w.log.opened).eql([]);
  });

  it('should look again after a redirect: the step on the new document is taken once it stands twice', async () => {
    const w = world({
      pages: [
        snapshot('password', { doc: 'first' }),
        snapshot('password', { doc: 'provider' }),
        snapshot('password', { doc: 'provider' }),
      ],
      advance: 'each',
    });
    should((await w.doors.fresh({ ferret: 'f1', profile: 'agent', url })).status).equal('waiting');
    // Two looks at the new document, then the drive's own read.
    should(w.tab.reads).equal(4);
  });

  it('should not take a step that is there and gone again', async () => {
    const w = world({
      pages: [snapshot('password', { doc: 'a' }), snapshot('home', { doc: 'a' })],
      advance: 'alternate',
    });
    const answer = await w.doors.fresh({ ferret: 'f1', profile: 'agent', url });
    should(answer).eql({ status: 'stopped', why: FRESH_NO_STEP, noStep: true });
    should(w.log.opened).eql([]);
    should(w.log.closed).eql(['win']);
  });

  it('should stop when the owner turned the browser off, no window opened, or the address is not https', async () => {
    should((await world({ allowed: false }).doors.fresh({ ferret: 'f1', profile: 'agent', url })).status).equal(
      'stopped',
    );
    should((await world({ opens: false }).doors.fresh({ ferret: 'f1', profile: 'agent', url })).status).equal(
      'stopped',
    );
    const plain = world();
    should(
      (await plain.doors.fresh({ ferret: 'f1', profile: 'agent', url: 'http://login.example.com/' })).status,
    ).equal('stopped');
    should(plain.log.windows).eql([]);
  });

  it('should hand the one saved sign-in Accounts chose to the Vault as it is, and never set it by itself', async () => {
    const chosen = world();
    await chosen.doors.fresh({ ferret: 'f1', profile: 'agent', url, signIn: 'si_0000000000000005' });
    should((chosen.log.opened[0] as { signIn?: string }).signIn).equal('si_0000000000000005');
    const plain = world();
    await plain.doors.fresh({ ferret: 'f1', profile: 'agent', url });
    should(Object.keys(plain.log.opened[0] as object)).not.containEql('signIn');
    // Door 1 never names a sign-in: whatever the ferret sends, the run asks without one.
    const door1 = world();
    await door1.doors.offer(ask());
    should(Object.keys(door1.log.opened[0] as object)).not.containEql('signIn');
  });

  it('should say savedAt, with the host of the page, when a saved account signs in where the address led, and give everything back', async () => {
    const w = world({ vault: 'saved-here' });
    const answer = await w.doors.fresh({ ferret: 'f1', profile: 'agent', url });
    should(answer).match({ status: 'stopped', why: SIGN_IN_SAVED_HERE });
    should((answer as { savedAt?: string }).savedAt).equal('login.example.com');
    should(w.log.closed).eql(['win']);
    should(w.log.released).equal(1);
  });

  it('should say why the Vault refused, close the window and give the turn back', async () => {
    const w = world({ vault: 'refuses' });
    const answer = await w.doors.fresh({ ferret: 'f1', profile: 'agent', url });
    should(answer).eql({ status: 'stopped', why: 'A saved account signs in there.' });
    should(w.log.closed).eql(['win']);
    should(w.log.released).equal(1);
  });

  it("should not open a run, nor give anything to a ferret, when the machine's window shows only a chooser", async () => {
    const w = world({ pages: [snapshot('picker')] });
    await w.doors.fresh({ ferret: 'f1', profile: 'agent', url });
    // No step is readable, so no run opened and nothing was given to a ferret.
    should(w.run.yoursSaid).eql([]);
  });
});

describe('what is done to a tab while a run holds it', () => {
  it("should say, in the run's words, that the owner is signing in on this tab", () => {
    const said = holdSentence('input_pending', '%browser:app', 'agent', true);
    should(said).match(/The owner is signing in on this tab/);
    should(said).not.equal(holdSentence('input_pending', '%browser:app', 'agent'));
  });

  it("should count a ferret's write on this tab and on its whole browser, and the owner's takeover, from the moment a run began", () => {
    const acts = new TabActs();
    acts.record('p1', { by: 'ferret', what: 'click' });
    const since = actsSince(acts, 'f1', 'p1');
    acts.record('p1', { by: 'ferret', what: 'click' });
    acts.record('f1', { by: 'ferret', what: 'other' });
    acts.record('p2', { by: 'ferret', what: 'other' });
    acts.record('f2', { by: 'ferret', what: 'other' });
    acts.record('p1', { by: 'owner' });
    should(since()).eql([{ by: 'ferret', what: 'click' }, { by: 'ferret', what: 'other' }, { by: 'owner' }]);
  });

  it("should list every one of the owner's keystrokes, never bundling one into an older one", () => {
    const acts = new TabActs();
    const since = actsSince(acts, 'f1', 'p1');
    for (let n = 0; n < 5; n += 1) acts.record('p1', { by: 'owner' });
    acts.record('p2', { by: 'owner' });
    acts.record('p1', { by: 'owner' });
    should(since()).have.length(6);
  });

  it('should count the owner typing during a run although the owner also typed there before it began', () => {
    const acts = new TabActs();
    acts.record('p1', { by: 'owner' });
    const since = actsSince(acts, 'f1', 'p1');
    should(since()).eql([]);
    acts.record('p1', { by: 'owner' });
    should(since()).eql([{ by: 'owner' }]);
  });

  it("should count the owner typing again, unasked, after a person's step the owner was asked for", () => {
    const acts = new TabActs();
    const read = acts.since('f1', 'p1');
    let seen = read(Number.POSITIVE_INFINITY).newest;
    // The person's step: the owner typed there because the run asked for it, and the run took that act into account.
    acts.record('p1', { by: 'owner' });
    const asked = read(seen);
    should(asked.list).eql([{ by: 'owner' }]);
    seen = asked.newest;
    // Unasked, after the mark.
    acts.record('p1', { by: 'owner' });
    should(read(seen).list).eql([{ by: 'owner' }]);
  });

  it("should still count an act on this tab after more than 4096 acts of another ferret's tab were listed", () => {
    const acts = new TabActs();
    const read = acts.since('f1', 'p1');
    for (let n = 0; n < 5_000; n += 1) acts.record('p9', { by: 'ferret', what: 'other' });
    // The list is full (and trimmed) when the mark is taken: a place in it would not move when one more act joined.
    const mark = read(Number.POSITIVE_INFINITY).newest;
    acts.record('p1', { by: 'ferret', what: 'click', selector: '#now' });
    should(read(mark).list).eql([{ by: 'ferret', what: 'click', selector: '#now' }]);
  });

  it("should keep the drive's words fixed", () => {
    should(DRIVE_WORDS.ownerTook).match(/owner took the tab over/);
  });
});

describe('an act that is still running on a tab', () => {
  it("should be in flight from its start to its end, on this tab or on the ferret's whole browser", () => {
    const acts = new TabActs();
    const busy = acts.busy('f1', 'p1', 'https://login.example.com');
    should(busy()).equal(false);
    const click = acts.begin('p1', { by: 'ferret', what: 'click' });
    should(busy()).equal(true);
    click.end();
    should(busy()).equal(false);
    const open = acts.begin('f1', { by: 'ferret', what: 'other' });
    should(busy()).equal(true);
    open.end();
    should(busy()).equal(false);
    acts.begin('p2', { by: 'ferret', what: 'other' });
    acts.begin('f2', { by: 'ferret', what: 'other' });
    should(busy()).equal(false);
  });

  it('should not count a page the ferret opened on another site as running on this tab', () => {
    const acts = new TabActs();
    const busy = acts.busy('f1', 'p1', 'https://login.example.com');
    acts.begin('f1', { by: 'ferret', what: 'other', address: 'https://elsewhere.example.net/news' });
    should(busy()).equal(false);
    acts.begin('f1', { by: 'ferret', what: 'other', address: 'https://app.example.com/' });
    should(busy()).equal(true);
  });

  it('should list an act only when it ENDS, in the order they ended, so the list only grows', () => {
    const acts = new TabActs();
    const read = actsSince(acts, 'f1', 'p1');
    const first = acts.begin('p1', { by: 'ferret', what: 'click', selector: '#a' });
    should(read()).eql([]);
    first.end();
    first.end();
    should(read()).eql([{ by: 'ferret', what: 'click', selector: '#a' }]);
    acts.begin('p1', { by: 'ferret', what: 'other' }).end();
    should(read()).eql([
      { by: 'ferret', what: 'click', selector: '#a' },
      { by: 'ferret', what: 'other' },
    ]);
  });
});

describe('a run that ended before any value was typed', () => {
  it('should offer no second run on the same document (Stop too), and offer one on a new document', async () => {
    const w = world();
    should(await w.doors.offer(ask())).not.equal(undefined);
    await w.done;
    await new Promise(resolve => setTimeout(resolve, 0));
    should(await w.doors.offer(ask())).equal(undefined);
    should(w.log.opened).have.length(1);
    should(w.log.why).eql(['spent']);
    w.tab.pages[0] = snapshot('password', { doc: 'other' });
    should(await w.doors.offer(ask())).not.equal(undefined);
  });
});

describe('door 3: a recovery of a saved account whose session ran out', () => {
  const hole = (live?: () => boolean) => ({
    ferret: 'f1',
    page: 'page1',
    signIn: 'si_1',
    identity: 'agent',
    origin: 'https://login.example.com',
    ...(live === undefined ? {} : { live }),
  });

  it('should open the run for the named saved sign-in with the turn LENT, hold the tab and never begin or give back a turn of its own', async () => {
    const w = world({ lease: 'absent' });
    const opened = await w.doors.whole(hole());

    should(opened?.request).equal('req_fake');
    should(opened?.sentence).equal(WHOLE_WORDS);
    should(w.log.opened).eql([
      {
        page: 'page1',
        start: 'https://login.example.com',
        first: {
          kind: 'password',
          origin: 'https://login.example.com',
          fields: [{ role: 'password', selector: '#password' }],
        },
        signIn: 'si_1',
      },
    ]);
    should(w.doors.holds('page1')).equal(true);
    should(await opened?.settled).equal('refused');
    should(w.doors.holds('page1')).equal(false);
    should(w.log.released).equal(0);
  });

  it('should settle as answered only when the drive ended the run as worked', async () => {
    const w = world({ pages: [snapshot('password', { doc: 'a' }), snapshot('home', { doc: 'b' })] });
    w.run.onStep = () => {
      w.tab.at += 1;
      return 'typed';
    };
    const opened = await w.doors.whole(hole());

    should(await opened?.settled).equal('answered');
    should(w.run.ended.map(each => each.how)).eql(['worked']);
  });

  it('should settle as refused when the Vault ended the run first (Stop, the time)', async () => {
    const w = world();
    w.run.onStep = () => 'wait';
    const opened = await w.doors.whole(hole());
    await new Promise(resolve => setTimeout(resolve, 0));
    w.run.finish();

    should(await opened?.settled).equal('refused');
  });

  it('should answer nothing, saying why, when the run cannot be opened: no Vault, the Vault says no, a secure ferret, another profile, the tab held, a page that is not at the address', async () => {
    const cases: ReadonlyArray<readonly [string, Parameters<typeof world>[0], string]> = [
      ['no Vault', { vault: 'absent' }, 'no-vault'],
      ['a refusal', { vault: 'refuses' }, 'vault: A saved account signs in there.'],
      ['a secure ferret', { secure: true }, 'secure-ferret'],
      ['another profile', { profile: 'elsewhere' }, 'no-profile'],
      ['a page the reader is not sure of', { pages: [snapshot('home')] }, 'no-look'],
    ];
    for (const [name, options, word] of cases) {
      const w = world(options);
      should({ name, opened: await w.doors.whole(hole()) }).eql({ name, opened: undefined });
      should(w.log.why).eql([word]);
    }
    const w = world();
    should(await w.doors.whole({ ...hole(), origin: 'https://other.example.com' })).equal(undefined);
    should(w.log.why).eql(['no-step']);
    should(w.log.opened).eql([]);
  });

  it('should open no second run while one holds the tab, and none again on a document where a run ended before anything was typed', async () => {
    const w = world();
    w.run.onStep = () => 'wait';
    const first = await w.doors.whole(hole());
    should(await w.doors.whole(hole())).equal(undefined);
    should(w.log.why).eql(['turn-taken']);
    w.run.finish();
    await first?.settled;

    const again = await w.doors.whole(hole());
    should(again).equal(undefined);
    should(w.log.why.at(-1)).equal('spent');
  });

  it("should give the run the turn the recovery lends: a turn that ended is the run's turn that ended", async () => {
    let live = true;
    const w = world();
    w.run.onStep = () => 'wait';
    const opened = await w.doors.whole(hole(() => live));
    live = false;
    w.run.finish();

    should(await opened?.settled).equal('refused');
  });
});
