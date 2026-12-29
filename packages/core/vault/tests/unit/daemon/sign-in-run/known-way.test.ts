import { inspect } from 'node:util';
import { describe, it } from 'bun:test';
import should from 'should';
import {
  SIGN_IN_APP_CODE_SECONDS,
  SIGN_IN_HOLD_SECONDS,
  type PageFacts,
  type SignInEndDetail,
  type SignInPageStep,
  type SignInWay,
  type SignInWayStep,
} from '../../../../contract/index.ts';
import { EphemeralValues } from '../../../../daemon/lib/inputs/ephemeral-values.ts';
import type { InputFieldValue } from '../../../../daemon/lib/inputs/ports.ts';
import { SignInHolder } from '../../../../daemon/lib/sign-in-run/holder.ts';
import { nextStepOf, originOf, planOf } from '../../../../daemon/lib/sign-in-run/known-way.ts';
import { RUN_SENTENCES, type RunSettle, type RunView, VaultSignInRun } from '../../../../daemon/lib/sign-in-run/run.ts';

// A known way asked at once (docs/input-requests.md, "A sign-in is one request: a known way"). Made-up values: nothing here is a
// real account. Each row names the cure it is red without; the mutations were run once and are said in the commit's report.
const A = 'https://login.example.com';
const B = 'https://accounts.example.com';
const NAME = 'sam-example-user';
const SECRET = 'correct-horse-battery-9';
const SECRET_2 = 'second-made-up-secret-7';
const ONE_TIME = '482913';
const FERRET = 'mvv6b4qw-49d0158d';

type Role = 'username' | 'password' | 'code';
type Kind = 'username' | 'password' | 'login' | 'code';

function page(roles: readonly Role[], origin = A, frameOrigin = origin): PageFacts {
  return {
    kind: 'page',
    pageId: 'page-1',
    pageLifetime: 'life-1',
    origin,
    secure: true,
    navigationId: 'nav-1',
    fields: roles.map((role, index) => ({
      fieldId: role,
      frameOrigin,
      frameId: 'frame-1',
      backendNodeId: index + 1,
      field:
        role === 'username'
          ? { tag: 'input', type: 'text', name: 'email', autocomplete: 'username' }
          : role === 'code'
            ? { tag: 'input', type: 'text', name: 'otp', autocomplete: 'one-time-code' }
            : { tag: 'input', type: 'password', name: 'pw', autocomplete: 'current-password' },
      box: { x: 0, y: index * 40, w: 200, h: 30 },
      visible: true,
    })),
  };
}

/** A code with a box for each character, each one marked as a one-time code (the way `run.test.ts` builds it). */
function codeBoxes(count: number, origin = B): PageFacts {
  const base = page(['code'], origin);
  const template = base.fields[0] as PageFacts['fields'][number];
  return {
    ...base,
    fields: Array.from({ length: count }, (_, index) => ({
      ...template,
      fieldId: `code_${String(index + 1)}`,
      backendNodeId: index + 1,
    })),
  };
}

const stepOf = (kind: Kind, origin = A): SignInPageStep => ({
  kind,
  origin,
  fields: (kind === 'login' ? (['username', 'password'] as const) : ([kind] as const)).map(role => ({
    role,
    selector: `#${role}`,
  })),
});

const codeStep = (count: number, origin = B): SignInPageStep => ({
  kind: 'code',
  origin,
  fields: Array.from({ length: count }, (_, index) => ({ role: 'code' as const, selector: `#c${String(index)}` })),
});

const flush = async (): Promise<void> => {
  for (let tick = 0; tick < 25; tick += 1) await Promise.resolve();
};

const way = (...steps: SignInWayStep[]): SignInWay => ({ start: A, steps });
/** username at the start, password and an app code at another address. */
const THREE = way(
  { origin: A, kind: 'username' },
  { origin: B, kind: 'password' },
  { origin: B, kind: 'code', codeFrom: 'app' },
);

/** `gate`: the way is not read until it opens (a slow store), so a later call can come while it is read. */
function build(
  known: SignInWay | undefined,
  gate?: Promise<void>,
  keep: { taken?: boolean; takenThrows?: boolean; saveThrows?: boolean } | null = {},
  /** A saved account the owner may press: `usable: false` is one that cannot be used at any address, `makesCode` one that makes codes. */
  account?: { usable?: boolean; makesCode?: boolean; usableAt?: (call: number) => Promise<boolean> },
) {
  const clock = { ms: 1_000_000 };
  const values = new EphemeralValues({ now: () => clock.ms });
  const holder = new SignInHolder(
    { values, clock: { now: () => clock.ms }, timers: { after: async () => await new Promise<void>(() => undefined) } },
    { ferret: FERRET, page: 'page-1', lifetime: 'life-1' },
  );
  const world = {
    facts: page(['username']) as PageFacts | undefined,
    scriptedFrom: undefined as number | undefined,
    scriptedCalls: 0,
  };
  const typed: (readonly InputFieldValue[])[] = [];
  const shown: RunView[] = [];
  const settled: { end: RunSettle; final: boolean }[] = [];
  const kept: unknown[] = [];
  const yoursNotes: (string | undefined)[] = [];
  /** What the save was handed (test only: the holder runs it, once, with the addresses). */
  /** What the keeper was asked: whose account, at which address. */
  const asked: { username: string | undefined; origin: string }[] = [];
  let usableCalls = 0;
  /** The roles the saved account was read for, in order (never the values). */
  const filled: string[] = [];
  const saved: { username?: string; usernameAt?: string; password: string; passwordAt: string }[] = [];
  const run = new VaultSignInRun({
    timers: { after: async () => await new Promise<void>(() => undefined) },
    request: 'req-1' as never,
    page: 'page-1',
    lifetime: 'life-1',
    start: A,
    holder,
    surface: {
      look: async () => (world.facts === undefined ? { ok: false } : { ok: true, facts: world.facts }),
      type: async list => {
        typed.push(list);
        return 'typed';
      },
      clear: async () => 'moved',
      scripted: () => {
        world.scriptedCalls += 1;
        return world.scriptedFrom !== undefined && world.scriptedCalls >= world.scriptedFrom;
      },
    },
    board: {
      show: async view => void shown.push(view),
      settle: async (end, final) => void settled.push({ end, final }),
      yours: why => void yoursNotes.push(why),
    },
    tab: { close: () => undefined, freeze: () => undefined, open: () => undefined },
    ...(keep === null
      ? {}
      : {
          keeper: {
            taken: async (username, origin) => {
              asked.push({ username, origin });
              if (keep.takenThrows === true) throw new Error('the list cannot be read');
              return keep.taken === true;
            },
            save: async account => {
              if (keep.saveThrows === true) throw new Error('the store broke off');
              saved.push({
                ...(account.username === undefined
                  ? {}
                  : { username: account.username.value, usernameAt: account.username.origin }),
                password: account.password.value,
                passwordAt: account.password.origin,
              });
              return true;
            },
          },
        }),
    ways: {
      get: async () => {
        if (gate !== undefined) await gate;
        return known;
      },
      keep: async next => void kept.push(next),
    },
    ...(account === undefined
      ? {}
      : {
          saved: {
            offer: { entry: 'ACC', label: 'Work', username: NAME, makesCode: account.makesCode === true },
            signIn: 'si_1',
            usable: async (origin: string) => {
              usableCalls += 1;
              const answer = account.usableAt === undefined ? true : await account.usableAt(usableCalls);
              return answer && account.usable !== false && origin === A;
            },
            fill: async (role: string) => {
              filled.push(role);
              return { text: role === 'username' ? NAME : role === 'password' ? SECRET : ONE_TIME };
            },
            signedIn: async () => undefined,
          },
        }),
  });
  return { run, holder, world, typed, shown, settled, kept, clock, values, yoursNotes, saved, asked, filled };
}
type T = ReturnType<typeof build>;

const last = (t: T): RunView => t.shown.at(-1) as RunView;
const texts = (t: T): string[] => t.typed.flatMap(list => list.map(value => value.text));
const press = (t: T, entries: Record<string, string>, keepIfWorked = false) =>
  t.run.answer(new Map(Object.entries(entries)), keepIfWorked);

/** The first step is asked with every box of the way; the owner presses once. Returns the first step's pending answer. */
async function pressedOnce(
  t: T,
  entries: Record<string, string> = { username: NAME, password: SECRET, code: ONE_TIME },
  keepIfWorked = false,
) {
  const pending = t.run.step(stepOf('username'));
  await flush();
  should(press(t, entries, keepIfWorked)).equal('taken');
  should(await pending).equal('typed');
}

/** A step handed in that the card asks about: left waiting, then the run is ended by the owner. */
async function asked(t: T, at: SignInPageStep): Promise<RunView> {
  const pending = t.run.step(at);
  await flush();
  const card = last(t);
  await t.run.abort('owner');
  await pending;
  return card;
}

describe('a known way: what is asked at once', () => {
  it('should ask every box of the way in ONE card, each step shown with its own address, the first as now', async () => {
    const t = build(THREE);
    const pending = t.run.step(stepOf('username'));
    await flush();

    const card = last(t).card;
    should(card.mode).equal('all');
    should(card.phase).equal('ask');
    should(last(t).fields.map(field => field.id)).eql(['username', 'password', 'code']);
    should(card.steps).eql([
      { origin: A, kind: 'username', state: 'now' },
      { origin: B, kind: 'password', state: 'next' },
      { origin: B, kind: 'code', state: 'next' },
    ]);
    should(card.changed).equal(undefined);
    await t.run.abort('owner');
    await pending;
  });

  it('should ask again with every box when the page moved before the press: nothing was taken yet', async () => {
    const t = build(THREE);
    const pending = t.run.step(stepOf('username'));
    await flush();
    const second = t.run.step(stepOf('username'));
    await flush();

    should(last(t).fields.map(field => field.id)).eql(['username', 'password', 'code']);
    should(await pending).equal('moved');
    should(press(t, { username: NAME, password: SECRET, code: ONE_TIME })).equal('taken');
    should(await second).equal('typed');
  });

  it('should answer moved when a later call came while the way was being read, and still ask after it', async () => {
    let open = (): void => undefined;
    const t = build(
      THREE,
      new Promise<void>(resolve => {
        open = resolve;
      }),
    );
    const first = t.run.step(stepOf('username'));
    await flush();
    const second = t.run.step(stepOf('username'));
    await flush();
    open();

    should(await first).equal('moved');
    await flush();
    should(last(t).card.mode).equal('all');
    await t.run.abort('owner');
    should(await second).equal('over');
  });

  it('should ask nothing for a step further on before the owner pressed: the way is left and it is asked step by step', async () => {
    const t = build(THREE);
    const first = t.run.step(stepOf('username'));
    await flush();
    t.world.facts = page(['password'], B);
    const second = t.run.step(stepOf('password', B));
    await flush();

    should(await first).equal('moved');
    should(last(t).card.mode).equal('steps');
    should(last(t).card.changed).equal(true);
    should(last(t).fields.map(field => field.id)).eql(['password']);
    await t.run.abort('owner');
    await second;
  });

  const noPlan: ReadonlyArray<readonly [string, SignInWay | undefined, SignInPageStep]> = [
    ['no way kept', undefined, stepOf('username')],
    ['a first step at another address', THREE, stepOf('username', B)],
    ['a first step of another kind', THREE, stepOf('login')],
    ['a way with one box only', way({ origin: A, kind: 'password' }), stepOf('password')],
    [
      'a way that would ask a box twice',
      way({ origin: A, kind: 'login' }, { origin: B, kind: 'password' }),
      stepOf('login'),
    ],
  ];
  for (const [name, kept, first] of noPlan)
    it(`should ask step by step, as today, for ${name}`, async () => {
      const t = build(kept);
      t.world.facts =
        first.kind === 'login'
          ? page(['username', 'password'], first.origin)
          : page([first.kind as Role], first.origin);
      const pending = t.run.step(first);
      await flush();

      should(last(t).card.mode).equal('steps');
      should(last(t).card.steps.length).equal(1);
      should(last(t).fields.map(field => field.id)).eql(first.fields.map(field => field.role));
      await t.run.abort('owner');
      await pending;
    });

  it('should read the way once, at the first step, and never trust a way that is not one', async () => {
    const broken = { start: A, steps: 'nope' } as unknown as SignInWay;
    const other = { ...THREE, start: B };
    for (const bad of [
      broken,
      other,
      { ...THREE, steps: [{ origin: 'http://login.example.com', kind: 'username' }] },
    ]) {
      const t = build(bad as SignInWay);
      const pending = t.run.step(stepOf('username'));
      await flush();
      should(last(t).card.mode).equal('steps');
      await t.run.abort('owner');
      await pending;
    }
  });
});

describe('a known way: each value is typed only at its own step', () => {
  it('should type the first step at once, the next steps with no question, each value once and at its own address', async () => {
    const t = build(THREE);
    await pressedOnce(t);
    should(texts(t)).eql([NAME]);
    should(last(t).card.steps).eql([
      { origin: A, kind: 'username', state: 'done' },
      { origin: B, kind: 'password', state: 'next' },
      { origin: B, kind: 'code', state: 'next' },
    ]);

    t.world.facts = page(['password'], B);
    should(await t.run.step(stepOf('password', B))).equal('typed');
    t.world.facts = page(['code'], B);
    should(await t.run.step(stepOf('code', B))).equal('typed');

    should(texts(t)).eql([NAME, SECRET, ONE_TIME]);
    should(t.shown.filter(view => view.card.phase === 'ask').length).equal(1);
    should(last(t).card.steps.map(step => step.state)).eql(['done', 'done', 'done']);
  });

  it('should refuse a second press: the card is not asking any more', async () => {
    const t = build(THREE);
    await pressedOnce(t);
    should(press(t, { username: NAME, password: SECRET, code: ONE_TIME })).equal('not_asked');
  });

  it('should take none of the values when one of them cannot be taken (an empty box)', async () => {
    const t = build(THREE);
    const pending = t.run.step(stepOf('username'));
    await flush();

    should(press(t, { username: NAME, password: '', code: ONE_TIME })).equal('wrong_boxes');
    should(t.holder.has('username')).equal(false);
    should(t.holder.has('code')).equal(false);
    await t.run.abort('owner');
    await pending;
  });

  it('should take nothing and keep nothing when the press does not carry every box', async () => {
    const t = build(THREE);
    const pending = t.run.step(stepOf('username'));
    await flush();

    should(press(t, { username: NAME })).equal('wrong_boxes');
    should(t.holder.has('username')).equal(false);
    await t.run.abort('owner');
    await pending;
  });

  const elsewhere: ReadonlyArray<readonly [string, string]> = [
    ['another subdomain', 'https://evil.accounts.example.com'],
    ['another port', 'https://accounts.example.com:8443'],
    ['http for https', 'http://accounts.example.com'],
    ['another site', 'https://accounts.example.net'],
  ];
  for (const [name, origin] of elsewhere)
    it(`should type nothing at ${name}, let go of everything held and ask step by step, the site changed`, async () => {
      const t = build(THREE);
      await pressedOnce(t);
      t.world.facts = page(['password'], origin);
      const card = await asked(t, stepOf('password', origin));

      should(texts(t)).eql([NAME]);
      should(card.card.mode).equal('steps');
      should(card.card.changed).equal(true);
      should(card.fields.map(field => field.id)).eql(['password']);
      should(card.card.steps.map(step => step.state)).eql(['done', 'now']);
      should(t.holder.has('code')).equal(false);
    });

  it('should type nothing for a step of another kind and let go of what is held', async () => {
    const t = build(THREE);
    await pressedOnce(t);
    t.world.facts = page(['username', 'password'], B);
    const card = await asked(t, stepOf('login', B));

    should(texts(t)).eql([NAME]);
    should(card.card.changed).equal(true);
    should(t.holder.has('password')).equal(false);
  });

  it('should ask a step one more than the way has, and type nothing held into it', async () => {
    const t = build(way({ origin: A, kind: 'username' }, { origin: B, kind: 'password' }));
    await pressedOnce(t, { username: NAME, password: SECRET });
    t.world.facts = page(['password'], B);
    should(await t.run.step(stepOf('password', B))).equal('typed');
    t.world.facts = page(['code'], B);
    const card = await asked(t, stepOf('code', B));

    should(texts(t)).eql([NAME, SECRET]);
    should(card.card.changed).equal(true);
    should(card.card.mode).equal('steps');
    should(card.fields.map(field => field.id)).eql(['code']);
  });

  it('should type a way with a step fewer: what was held for the step that never came goes at the end, nothing of it is kept', async () => {
    const t = build(THREE);
    await pressedOnce(t);
    t.world.facts = page(['password'], B);
    should(await t.run.step(stepOf('password', B))).equal('typed');
    should(t.holder.has('code')).equal(true);
    await t.run.end('worked', {});

    should(t.holder.has('code')).equal(false);
    should(texts(t)).eql([NAME, SECRET]);
    should(t.run.saving).equal(true);
    should(last(t).card.mode).equal('steps');
    should(last(t).card.steps.map(step => step.state)).eql(['done', 'done']);
    should(t.kept.at(-1)).eql(way({ origin: A, kind: 'username' }, { origin: B, kind: 'password' }));
  });

  it('should not type a later step before an earlier one: another order asks the earlier step and types it from no held value', async () => {
    const t = build(THREE);
    await pressedOnce(t);
    // The code comes before the password: it is the way's step further on, so it takes its own value.
    t.world.facts = page(['code'], B);
    should(await t.run.step(stepOf('code', B))).equal('typed');
    // Then the password: an earlier step of the way, no longer the next one. Nothing held is typed.
    t.world.facts = page(['password'], B);
    const card = await asked(t, stepOf('password', B));

    should(texts(t)).eql([NAME, ONE_TIME]);
    should(card.card.changed).equal(true);
    should(card.fields.map(field => field.id)).eql(['password']);
  });

  it('should stop and let go of everything for a box in a frame from elsewhere at a later step', async () => {
    const t = build(THREE);
    await pressedOnce(t);
    t.world.facts = page(['password'], B, 'https://ads.example.net');

    should(await t.run.step(stepOf('password', B))).equal('over');
    should(texts(t)).eql([NAME]);
    should(t.holder.has('code')).equal(false);
    should(t.holder.has('password')).equal(false);
    should(t.settled.at(-1)).eql({ end: { how: 'stopped', why: RUN_SENTENCES.boxElsewhere }, final: true });
  });

  it('should stop at a page script between two steps and let go of what is held', async () => {
    const t = build(THREE);
    await pressedOnce(t);
    t.world.scriptedFrom = t.world.scriptedCalls + 1;
    t.world.facts = page(['password'], B);

    should(await t.run.step(stepOf('password', B))).equal('over');
    should(texts(t)).eql([NAME]);
    should(t.holder.has('password')).equal(false);
    should(t.settled.at(-1)?.end).eql({ how: 'stopped', why: RUN_SENTENCES.scripted });
  });

  it('should hand a step it will not type to the owner and let go of what is held', async () => {
    const t = build(THREE);
    await pressedOnce(t);
    t.world.facts = { ...page(['password'], B), challenge: { provider: 'recaptcha' } };

    should(await t.run.step(stepOf('password', B))).equal('by_hand');
    should(texts(t)).eql([NAME]);
    should(t.holder.has('password')).equal(false);
    should(t.holder.has('code')).equal(false);
    should(t.run.view().card.changed).equal(true);
  });
});

describe('a known way: the site refuses, the time runs out, the owner stops', () => {
  it('should ask a refused password alone with the problem, type each value once, and let go of what came after it', async () => {
    const t = build(
      way(
        { origin: A, kind: 'username' },
        { origin: B, kind: 'password' },
        { origin: B, kind: 'code', codeFrom: 'app' },
      ),
    );
    await pressedOnce(t);
    t.world.facts = page(['password'], B);
    should(await t.run.step(stepOf('password', B))).equal('typed');
    // The site shows the password again: it said no.
    const again = t.run.step(stepOf('password', B));
    await flush();

    should(last(t).card.mode).equal('steps');
    should(last(t).card.steps.at(-1)).eql({ origin: B, kind: 'password', state: 'now', problem: 'refused' });
    should(last(t).fields.map(field => field.id)).eql(['password']);
    should(t.holder.has('code')).equal(false);
    should(press(t, { password: SECRET_2 })).equal('taken');
    should(await again).equal('typed');
    should(texts(t)).eql([NAME, SECRET, SECRET_2]);
  });

  it('should ask an app code that waited more than 30 seconds again, with the problem too_old, and no other box', async () => {
    const t = build(THREE);
    await pressedOnce(t);
    t.world.facts = page(['password'], B);
    await t.run.step(stepOf('password', B));
    t.clock.ms += SIGN_IN_APP_CODE_SECONDS * 1000;
    t.world.facts = page(['code'], B);
    const pending = t.run.step(stepOf('code', B));
    await flush();

    should(last(t).fields.map(field => field.id)).eql(['code']);
    should(last(t).card.steps.at(-1)).eql({ origin: B, kind: 'code', state: 'now', problem: 'too_old' });
    should(texts(t)).eql([NAME, SECRET]);
    should(press(t, { code: '135790' })).equal('taken');
    should(await pending).equal('typed');
    should(texts(t).at(-1)).equal('135790');
  });

  it('should type an app code younger than 30 seconds', async () => {
    const t = build(THREE);
    await pressedOnce(t);
    t.clock.ms += (SIGN_IN_APP_CODE_SECONDS - 1) * 1000;
    t.world.facts = page(['password'], B);
    await t.run.step(stepOf('password', B));
    t.world.facts = page(['code'], B);

    should(await t.run.step(stepOf('code', B))).equal('typed');
    should(texts(t).at(-1)).equal(ONE_TIME);
  });

  it('should ask an email code only at its page, and not before: it is no box of the first card', async () => {
    const t = build(way({ origin: A, kind: 'login' }, { origin: B, kind: 'code' }));
    t.world.facts = page(['username', 'password']);
    const first = t.run.step(stepOf('login'));
    await flush();
    should(last(t).fields.map(field => field.id)).eql(['username', 'password']);
    should(press(t, { username: NAME, password: SECRET })).equal('taken');
    should(await first).equal('typed');

    t.world.facts = page(['code'], B);
    const second = t.run.step(stepOf('code', B));
    await flush();
    should(last(t).fields.map(field => field.id)).eql(['code']);
    should(last(t).card.mode).equal('all');
    should(press(t, { code: ONE_TIME })).equal('taken');
    should(await second).equal('typed');
  });

  it('should let go of a split code of the wrong length at its page and ask it again there, typing nothing of it', async () => {
    const t = build(way({ origin: A, kind: 'login' }, { origin: B, kind: 'code', codeFrom: 'app' }));
    t.world.facts = page(['username', 'password']);
    const first = t.run.step(stepOf('login'));
    await flush();
    should(press(t, { username: NAME, password: SECRET, code: '12345' })).equal('taken');
    should(await first).equal('typed');

    t.world.facts = codeBoxes(6);
    const second = t.run.step(codeStep(6));
    await flush();

    should(texts(t)).eql([NAME, SECRET]);
    should(last(t).card.phase).equal('ask');
    should(last(t).fields.map(field => field.id)).eql(['code']);
    should(t.run.answer(new Map([['code', '12345']]))).equal('wrong_length');
    should(press(t, { code: ONE_TIME })).equal('taken');
    should(await second).equal('typed');
    should(texts(t).slice(-6)).eql([...ONE_TIME]);
  });

  it('should let go of everything held 15 minutes after the first value and end as the time over', async () => {
    const t = build(THREE);
    await pressedOnce(t);
    t.clock.ms += SIGN_IN_HOLD_SECONDS * 1000;
    t.world.facts = page(['password'], B);

    should(await t.run.step(stepOf('password', B))).equal('over');
    should(texts(t)).eql([NAME]);
    should(t.holder.has('password')).equal(false);
    should(t.settled.at(-1)?.end).eql({ how: 'vault', why: 'time' });
  });

  for (const why of ['owner', 'ferret', 'shutdown'] as const)
    it(`should let go of every value not typed yet when the Vault ends it (${why}) in the middle`, async () => {
      const t = build(THREE);
      await pressedOnce(t);
      await t.run.abort(why);

      should(t.holder.has('password')).equal(false);
      should(t.holder.has('code')).equal(false);
      should(t.settled.at(-1)?.end).eql({ how: 'vault', why });
    });
});

describe('a known way: a step of a person', () => {
  // The code from the app is asked at once, before the person's step, so it is held when that step comes.
  const withPerson = way(
    { origin: A, kind: 'login' },
    { origin: A, kind: 'code', codeFrom: 'app' },
    { origin: B, kind: 'phone' },
  );

  it('should let go of what is held at a person step the way has, and never type after it; the site did not change', async () => {
    const t = build(withPerson);
    t.world.facts = page(['username', 'password']);
    const first = t.run.step(stepOf('login'));
    await flush();
    press(t, { username: NAME, password: SECRET, code: ONE_TIME });
    await first;

    should(await t.run.person({ kind: 'phone', origin: B, number: '42' })).equal('noted');
    should(t.holder.has('code')).equal(false);
    should(t.run.view().card.mode).equal('steps');
    should(t.run.view().card.changed).equal(undefined);
  });

  it('should say the site changed at a person step the way does not have', async () => {
    const t = build(withPerson);
    t.world.facts = page(['username', 'password']);
    const first = t.run.step(stepOf('login'));
    await flush();
    press(t, { username: NAME, password: SECRET, code: ONE_TIME });
    await first;

    should(await t.run.person({ kind: 'person', origin: 'https://other.example.com' })).equal('noted');
    should(t.holder.has('code')).equal(false);
    should(t.run.view().card.changed).equal(true);
  });

  it('should ask two boxes at once before a person step and the password alone at its own page after it', async () => {
    const t = build(
      way(
        { origin: A, kind: 'username' },
        { origin: A, kind: 'code', codeFrom: 'app' },
        { origin: B, kind: 'phone' },
        { origin: B, kind: 'password' },
      ),
    );
    t.world.facts = page(['username']);
    const first = t.run.step(stepOf('username'));
    await flush();
    should(t.run.view().fields.map(field => field.id)).eql(['username', 'code']);
    press(t, { username: NAME, code: ONE_TIME });
    await first;
    t.world.facts = page(['code']);
    await t.run.step(stepOf('code'));
    should(await t.run.person({ kind: 'phone', origin: B, number: '42' })).equal('noted');
    t.world.facts = page(['password'], B);
    const last = t.run.step(stepOf('password', B));
    await flush();

    should(t.run.view().fields.map(field => field.id)).eql(['password']);
    should(t.run.view().card.mode).equal('steps');
    press(t, { password: SECRET });
    await last;
    should(texts(t)).eql([NAME, ONE_TIME, SECRET]);
  });

  it('should let go of what is held when the ferret is given the tab back', async () => {
    const t = build(THREE);
    await pressedOnce(t);
    should(await t.run.yours('The page needs a press.')).equal('open');

    should(t.holder.has('password')).equal(false);
    should(t.run.view().card.mode).equal('steps');
    should(t.run.view().card.changed).equal(true);
  });
});

describe('a known way: the end and the secrets', () => {
  it('should not show a step ahead on the Save question, and keep the way that was seen', async () => {
    const t = build(THREE);
    await pressedOnce(t);
    t.world.facts = page(['password'], B);
    await t.run.step(stepOf('password', B));
    t.world.facts = page(['code'], B);
    await t.run.step(stepOf('code', B));
    await t.run.end('worked', {});

    should(last(t).card.phase).equal('save');
    should(last(t).card.mode).equal('steps');
    should(last(t).card.steps.every(step => step.state === 'done')).equal(true);
    should(t.kept.at(-1)).eql(THREE);
  });

  it('should find no value in anything the run shows, keeps or prints', async () => {
    const t = build(THREE);
    await pressedOnce(t);
    t.world.facts = page(['password'], B);
    await t.run.step(stepOf('password', B));
    t.world.facts = page(['code'], B);
    const pending = t.run.step(stepOf('code', B));
    await pending;
    await t.run.end('worked', {});

    // The Save question names the username by design (it is plain text on the page afterwards); a password and a code are in nothing.
    const reach = JSON.stringify([t.shown, t.settled, t.kept, t.yoursNotes, t.holder, t.run.view()]);
    const printed = `${inspect(t.holder)} ${String(t.holder)} ${inspect(t.run.view(), { depth: 6 })}`;
    for (const secret of [SECRET, SECRET_2, ONE_TIME]) {
      should(reach.includes(secret)).equal(false);
      should(printed.includes(secret)).equal(false);
    }
    should(JSON.stringify([t.settled, t.kept, t.yoursNotes, t.holder]).includes(NAME)).equal(false);
    should(`${inspect(t.holder)} ${String(t.holder)}`.includes(NAME)).equal(false);
  });
});

describe('known-way: the plan, as a plain function', () => {
  it('should answer only for a valid way that begins at the page and asks two boxes or more', () => {
    should(planOf(THREE, A, { origin: A, kind: 'username' })?.asked).eql([
      { role: 'username', origin: A },
      { role: 'password', origin: B },
      { role: 'code', origin: B },
    ]);
    should(planOf(THREE, A, { origin: B, kind: 'username' })).equal(undefined);
    should(planOf(THREE, A, { origin: A, kind: 'login' })).equal(undefined);
    should(planOf(undefined, A, { origin: A, kind: 'username' })).equal(undefined);
    should(planOf(THREE, B, { origin: A, kind: 'username' })).equal(undefined);
  });

  it('should find the next step with the same address and kind, never an earlier one', () => {
    const plan = planOf(THREE, A, { origin: A, kind: 'username' });
    if (plan === undefined) throw new Error('a plan was expected');
    should(nextStepOf(plan, { origin: B, kind: 'password' })).equal(1);
    should(nextStepOf(plan, { origin: B, kind: 'code' })).equal(2);
    should(nextStepOf(plan, { origin: A, kind: 'username' })).equal(-1);
    should(nextStepOf(plan, { origin: A, kind: 'password' })).equal(-1);
    should(originOf(plan, 'code')).equal(B);
  });
});

/** The whole way, followed to its end: the first step is pressed (with the mark when asked), the others come by themselves. */
async function followed(t: T, keepIfWorked: boolean): Promise<void> {
  await pressedOnce(t, undefined, keepIfWorked);
  t.world.facts = page(['password'], B);
  await t.run.step(stepOf('password', B));
  t.world.facts = page(['code'], B);
  await t.run.step(stepOf('code', B));
}

describe('a known way: "Save for next time, if the sign-in works"', () => {
  it('should save the account once at the end with no question, each value for its own address, and keep no code', async () => {
    const t = build(THREE);
    await followed(t, true);
    await t.run.end('worked', {});

    should(t.saved).eql([{ username: NAME, usernameAt: B, password: SECRET, passwordAt: B }]);
    should(t.run.saving).equal(false);
    should(t.shown.some(view => view.card.phase === 'save' || view.card.save !== undefined)).equal(false);
    should(t.settled.map(each => each.final)).eql([false, true]);
    should(t.holder.has('code')).equal(false);
    should(JSON.stringify([t.shown, t.settled, t.kept]).includes(SECRET)).equal(false);
  });

  it('should open the question when the mark was not pressed', async () => {
    const t = build(THREE);
    await followed(t, false);
    await t.run.end('worked', {});

    should(t.saved).eql([]);
    should(t.run.saving).equal(true);
  });

  const asksAnyway: ReadonlyArray<readonly [string, SignInEndDetail | undefined]> = [
    ['a ferret pressed a button after the password', { pressed: 'Not now' }],
    ['it landed on another address', { landed: B }],
  ];
  for (const [name, detail] of asksAnyway)
    it(`should open the question and save nothing when ${name}`, async () => {
      const t = build(THREE);
      await followed(t, true);
      await t.run.end('worked', detail);

      should(t.saved).eql([]);
      should(t.run.saving).equal(true);
    });

  it('should open the question when the site left the way, though the mark was pressed', async () => {
    const t = build(way({ origin: A, kind: 'username' }, { origin: B, kind: 'password' }));
    await pressedOnce(t, { username: NAME, password: SECRET }, true);
    t.world.facts = page(['password'], 'https://accounts.example.net');
    const asking = t.run.step(stepOf('password', 'https://accounts.example.net'));
    await flush();
    press(t, { password: SECRET });
    await asking;
    await t.run.end('worked', {});

    should(t.saved).eql([]);
    should(t.run.saving).equal(true);
  });

  it('should open the question after a refusal, though the mark was pressed', async () => {
    const t = build(way({ origin: A, kind: 'username' }, { origin: B, kind: 'password' }));
    await pressedOnce(t, { username: NAME, password: SECRET }, true);
    t.world.facts = page(['password'], B);
    await t.run.step(stepOf('password', B));
    const again = t.run.step(stepOf('password', B));
    await flush();
    press(t, { password: SECRET_2 });
    await again;
    await t.run.end('worked', {});

    should(t.saved).eql([]);
    should(t.run.saving).equal(true);
  });

  it('should leave an account that is there already alone: the question opens', async () => {
    const t = build(THREE, undefined, { taken: true });
    await followed(t, true);
    await t.run.end('worked', {});

    should(t.saved).eql([]);
    should(t.run.saving).equal(true);
  });

  it('should open the question when no keeper can be asked', async () => {
    const t = build(THREE, undefined, null);
    await followed(t, true);
    await t.run.end('worked', {});

    should(t.run.saving).equal(true);
  });

  for (const how of ['unclear', 'stopped'] as const)
    it(`should save nothing when the sign-in ends ${how}, the mark pressed`, async () => {
      const t = build(THREE);
      await followed(t, true);
      await t.run.end(how);

      should(t.saved).eql([]);
    });

  for (const why of ['owner', 'ferret', 'shutdown', 'time'] as const)
    it(`should save nothing when the Vault ends it (${why}) in the middle, the mark pressed`, async () => {
      const t = build(THREE);
      await pressedOnce(t, undefined, true);
      await t.run.abort(why);

      should(t.saved).eql([]);
      should(t.holder.has('password')).equal(false);
    });

  it('should keep the tick for a later press: an email code after the first card still saves', async () => {
    const t = build(way({ origin: A, kind: 'login' }, { origin: B, kind: 'code' }));
    t.world.facts = page(['username', 'password']);
    const first = t.run.step(stepOf('login'));
    await flush();
    press(t, { username: NAME, password: SECRET }, true);
    await first;
    t.world.facts = page(['code'], B);
    const second = t.run.step(stepOf('code', B));
    await flush();
    should(press(t, { code: ONE_TIME })).equal('taken');
    await second;
    await t.run.end('worked', {});

    should(t.saved.map(each => each.password)).eql([SECRET]);
    should(t.run.saving).equal(false);
  });

  it('should read an unreadable list as an account that is there: the question opens', async () => {
    const t = build(THREE, undefined, { takenThrows: true });
    await followed(t, true);
    await t.run.end('worked', {});

    should(t.saved).eql([]);
    should(t.run.saving).equal(true);
  });

  it('should ask for any account at the address when no username was typed, and save at an address with none', async () => {
    const nameless = way({ origin: A, kind: 'code', codeFrom: 'app' }, { origin: B, kind: 'password' });
    const there = build(nameless, undefined, { taken: true });
    there.world.facts = page(['code']);
    const pending = there.run.step(stepOf('code'));
    await flush();
    press(there, { code: ONE_TIME, password: SECRET }, true);
    await pending;
    there.world.facts = page(['password'], B);
    await there.run.step(stepOf('password', B));
    await there.run.end('worked', {});

    should(there.asked).eql([{ username: undefined, origin: B }]);
    should(there.saved).eql([]);
    should(there.run.saving).equal(true);

    const none = build(nameless);
    none.world.facts = page(['code']);
    const again = none.run.step(stepOf('code'));
    await flush();
    press(none, { code: ONE_TIME, password: SECRET }, true);
    await again;
    none.world.facts = page(['password'], B);
    await none.run.step(stepOf('password', B));
    await none.run.end('worked', {});

    should(none.saved.map(each => each.username)).eql([undefined]);
    should(none.run.saving).equal(false);
  });

  it('should say the save did not work, keep nothing and ask no question, when the save throws', async () => {
    const t = build(THREE, undefined, { saveThrows: true });
    await followed(t, true);
    await t.run.end('worked', {});

    should(t.saved).eql([]);
    should(t.run.saving).equal(false);
    should(t.run.failedSave).equal(true);
    should(last(t).card.phase).equal('save');
    should(last(t).card.save?.failed).equal(true);
    should(last(t).card.save?.askCodeFrom).equal(false);
    should(t.holder.has('password')).equal(false);
    should(JSON.stringify(t.shown).includes(SECRET)).equal(false);
    await t.run.closeSave();
    should(t.run.failedSave).equal(false);
  });

  describe('a username box no step ever took', () => {
    // The password comes first; the site never asks for the username, though the first card did.
    const skipped = way({ origin: A, kind: 'password' }, { origin: B, kind: 'username' });
    const typedPassword = async (t: T, keepIfWorked: boolean) => {
      t.world.facts = page(['password']);
      const pending = t.run.step(stepOf('password'));
      await flush();
      should(press(t, { password: SECRET, username: NAME }, keepIfWorked)).equal('taken');
      await pending;
      await t.run.end('worked', {});
    };

    it('should not show or name the account after a username nothing typed, and open the question even with the mark', async () => {
      const t = build(skipped);
      await typedPassword(t, true);

      should(t.saved).eql([]);
      should(t.run.saving).equal(true);
      const offer = last(t).card.save;
      should(offer?.username).equal(undefined);
      should(offer?.name).equal(new URL(A).host);
      should(JSON.stringify(offer).includes(NAME)).equal(false);
      should(offer?.uses.map(use => use.role)).eql(['password']);
    });
  });

  it('should take nothing for a mark on a press that does not ask every box at once', async () => {
    const t = build(undefined);
    const stepByStep = t.run.step(stepOf('username'));
    await flush();
    should(press(t, { username: NAME }, true)).equal('bad_mark');
    should(t.holder.has('username')).equal(false);
    await t.run.abort('owner');
    await stepByStep;
  });

  it('should take nothing for a mark on the press that asks a later box alone (an email code)', async () => {
    const t = build(way({ origin: A, kind: 'login' }, { origin: B, kind: 'code' }));
    t.world.facts = page(['username', 'password']);
    const first = t.run.step(stepOf('login'));
    await flush();
    press(t, { username: NAME, password: SECRET });
    await first;
    t.world.facts = page(['code'], B);
    const second = t.run.step(stepOf('code', B));
    await flush();

    should(press(t, { code: ONE_TIME }, true)).equal('bad_mark');
    should(t.holder.has('code')).equal(false);
    await t.run.abort('owner');
    await second;
  });
});

describe('a saved account with no kept way: a way guessed, one press', () => {
  const kinds = (t: T): string[] => last(t).card.steps.map(step => step.kind);
  /** The page shows this step and the run is asked about it; the answer is still pending. */
  const arrive = (t: T, roles: Parameters<typeof page>[0], kind: Parameters<typeof stepOf>[0], origin = A) => {
    t.world.facts = page(roles, origin);
    return t.run.step(stepOf(kind, origin));
  };

  it('should ask a username page for its password too, at the same address, and take ONE press for both pages', async () => {
    const t = build(undefined, undefined, {}, {});
    const first = arrive(t, ['username'], 'username');
    await flush();

    should(last(t).card.mode).equal('all');
    should(kinds(t)).eql(['username', 'password']);
    should(last(t).card.steps.map(step => step.origin)).eql([A, A]);
    should(t.run.pressSaved('ACC')).equal('taken');
    should(await first).equal('typed');
    const second = arrive(t, ['password'], 'password');
    should(await second).equal('typed');

    should(texts(t)).eql([NAME, SECRET]);
  });

  it('should add the code from the app when the account makes one: one press for all three pages', async () => {
    const t = build(undefined, undefined, {}, { makesCode: true });
    const first = arrive(t, ['username'], 'username');
    await flush();

    should(kinds(t)).eql(['username', 'password', 'code']);
    t.run.pressSaved('ACC');
    await first;
    await arrive(t, ['password'], 'password');
    await arrive(t, ['code'], 'code');

    should(texts(t)).eql([NAME, SECRET, ONE_TIME]);
  });

  it('should guess a login page only when the account makes a code, and nothing for any other first step', async () => {
    const withCode = build(undefined, undefined, {}, { makesCode: true });
    const login = arrive(withCode, ['username', 'password'], 'login');
    await flush();
    should(kinds(withCode)).eql(['login', 'code']);
    await withCode.run.abort('owner');
    await login;

    for (const [account, kind] of [
      [{}, 'login'],
      [{ makesCode: true }, 'password'],
    ] as const) {
      const t = build(undefined, undefined, {}, account);
      const pending = arrive(t, kind === 'login' ? ['username', 'password'] : ['password'], kind);
      await flush();
      should(last(t).card.mode).equal('steps');
      await t.run.abort('owner');
      await pending;
    }
  });

  it('should end as worked when no code page comes though one was guessed, and keep a way without a code', async () => {
    const t = build(undefined, undefined, {}, { makesCode: true });
    const first = arrive(t, ['username'], 'username');
    await flush();
    t.run.pressSaved('ACC');
    await first;
    await arrive(t, ['password'], 'password');
    await t.run.end('worked', {});

    should(t.settled.at(-1)?.end.how).equal('worked');
    const way = t.kept.at(-1) as SignInWay;
    should(way.steps.map(step => step.kind)).eql(['username', 'password']);
    should(last(t).card.changed).equal(undefined);
  });

  it('should type nothing at a password page of another address, ask again and not say the site changed', async () => {
    const t = build(undefined, undefined, {}, {});
    const first = arrive(t, ['username'], 'username');
    await flush();
    t.run.pressSaved('ACC');
    await first;
    const second = arrive(t, ['password'], 'password', B);
    await flush();

    should(texts(t)).eql([NAME]);
    should(last(t).card.phase).equal('ask');
    should(last(t).card.changed).equal(undefined);
    should(last(t).card.saved).equal(undefined);
    should(last(t).card.mode).equal('steps');
    await t.run.abort('owner');
    await second;
  });

  it('should ask again, without saying the site changed, when another kind of page comes than the one guessed', async () => {
    const t = build(undefined, undefined, {}, { makesCode: true });
    const first = arrive(t, ['username'], 'username');
    await flush();
    t.run.pressSaved('ACC');
    await first;
    const second = arrive(t, ['code'], 'code');
    await flush();

    // A code page right after the name page is not the guess's password and not the app's code: nothing typed, nothing read, asked anew.
    should(texts(t)).eql([NAME]);
    should(t.filled).eql(['username']);
    should(last(t).card.phase).equal('ask');
    should(last(t).card.changed).equal(undefined);
    should(last(t).fields.map(field => field.id)).eql(['code']);
    await t.run.abort('owner');
    await second;
  });

  it('should ask the code, type nothing and not say changed, when a code page comes after the guessed name and password', async () => {
    const t = build(undefined, undefined, {}, {});
    const first = arrive(t, ['username'], 'username');
    await flush();
    t.run.pressSaved('ACC');
    await first;
    await arrive(t, ['password'], 'password');
    const code = arrive(t, ['code'], 'code');
    await flush();

    should(texts(t)).eql([NAME, SECRET]);
    should(t.filled).eql(['username', 'password']);
    should(last(t).card.phase).equal('ask');
    should(last(t).card.changed).equal(undefined);
    should(last(t).fields.map(field => field.id)).eql(['code']);
    await t.run.abort('owner');
    await code;
  });

  it('should note a person’s step after the guessed name and password, and not say changed', async () => {
    const t = build(undefined, undefined, {}, {});
    const first = arrive(t, ['username'], 'username');
    await flush();
    t.run.pressSaved('ACC');
    await first;
    await arrive(t, ['password'], 'password');

    should(await t.run.person({ kind: 'phone', origin: A, number: '42' })).equal('noted');
    should(last(t).card.changed).equal(undefined);
  });

  it('should ask both boxes with one Send when the owner types instead of pressing the saved account', async () => {
    const t = build(undefined, undefined, {}, {});
    const first = arrive(t, ['username'], 'username');
    await flush();

    should(last(t).fields.map(field => field.id)).eql(['username', 'password']);
    should(press(t, { username: NAME, password: SECRET })).equal('taken');
    await first;
    await arrive(t, ['password'], 'password');

    should(texts(t)).eql([NAME, SECRET]);
  });

  it('should ask step by step, as today, when the saved account cannot be used here or there is none', async () => {
    for (const account of [{ usable: false }, undefined]) {
      const t = build(undefined, undefined, {}, account);
      const pending = arrive(t, ['username'], 'username');
      await flush();

      should(last(t).card.mode).equal('steps');
      should(kinds(t)).eql(['username']);
      should(last(t).fields.map(field => field.id)).eql(['username']);
      should(last(t).card.saved).equal(undefined);
      await t.run.abort('owner');
      await pending;
    }
  });

  it('should never let an older read of the account write over the plan of a newer call, whatever the older one answered', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const t = build(
      undefined,
      undefined,
      {},
      {
        makesCode: true,
        usableAt: async call => {
          if (call === 1) {
            await gate;
            return false;
          }
          return true;
        },
      },
    );
    const older = arrive(t, ['username'], 'username');
    await flush();
    const newer = arrive(t, ['username'], 'username');
    await flush();
    release();
    await flush();

    should(await older).equal('moved');
    should(last(t).card.mode).equal('all');
    await t.run.abort('owner');
    await newer;
  });
});
