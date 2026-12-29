import { describe, it } from 'bun:test';
import should from 'should';
import type {
  ClearJob,
  ClearOutcome,
  PageFacts,
  SignInEnd,
  SignInPageStep,
  SignInStepKind,
  SignInWay,
} from '../../../../contract/index.ts';
import { EphemeralValues } from '../../../../daemon/lib/inputs/ephemeral-values.ts';
import type { InputFieldValue, TypeResult } from '../../../../daemon/lib/inputs/ports.ts';
import { SignInHolder } from '../../../../daemon/lib/sign-in-run/holder.ts';
import {
  boxIdsOf,
  fitOf,
  RUN_SENTENCES,
  type RunSettle,
  type RunView,
  VaultSignInRun,
} from '../../../../daemon/lib/sign-in-run/run.ts';

// Made-up values: nothing here is a real account.
const ORIGIN = 'https://login.example.com';
const NAME = 'sam-example-user';
const SECRET = 'correct-horse-battery-9';
const SECRET_2 = 'second-made-up-secret-7';
const ONE_TIME = '482913';
const FERRET = 'mvv6b4qw-49d0158d';

type Role = 'username' | 'password' | 'code';

/** The page as the browser reads it: a box per role, in the frame of `frameOrigin`. */
function page(
  roles: readonly Role[],
  options: {
    origin?: string;
    frameOrigin?: string;
    lifetime?: string;
    pageId?: string;
    passwordBox?: 'password' | 'text' | 'code';
  } = {},
): PageFacts {
  const origin = options.origin ?? ORIGIN;
  return {
    kind: 'page',
    pageId: options.pageId ?? 'page-1',
    pageLifetime: options.lifetime ?? 'life-1',
    origin,
    secure: true,
    navigationId: 'nav-1',
    fields: roles.map((role, index) => ({
      fieldId: role,
      frameOrigin: options.frameOrigin ?? origin,
      frameId: 'frame-1',
      backendNodeId: index + 1,
      field: boxOf(role, options.passwordBox ?? 'password'),
      box: { x: 0, y: index * 40, w: 200, h: 30 },
      visible: true,
    })),
  };
}

function boxOf(role: Role, passwordBox: 'password' | 'text' | 'code'): PageFacts['fields'][number]['field'] {
  if (role === 'username') return { tag: 'input', type: 'text', name: 'email', autocomplete: 'username' };
  if (role === 'code') return { tag: 'input', type: 'text', name: 'otp', autocomplete: 'one-time-code' };
  if (passwordBox === 'text') return { tag: 'input', type: 'text', name: 'secret-box' };
  if (passwordBox === 'code') return { tag: 'input', type: 'password', name: 'otp', autocomplete: 'one-time-code' };
  return { tag: 'input', type: 'password', name: 'pw', autocomplete: 'current-password' };
}

const stepOf = (kind: 'username' | 'password' | 'login' | 'code', origin = ORIGIN): SignInPageStep => ({
  kind,
  origin,
  fields: (kind === 'login' ? (['username', 'password'] as const) : ([kind] as const)).map(role => ({
    role,
    selector: `#${role}`,
  })),
});

const flush = async (): Promise<void> => {
  for (let tick = 0; tick < 25; tick += 1) await Promise.resolve();
};

function build() {
  const clock = { ms: 1_000_000 };
  const values = new EphemeralValues({ now: () => clock.ms });
  const holder = new SignInHolder(
    {
      values,
      clock: { now: () => clock.ms },
      timers: { after: async () => await new Promise<void>(() => undefined) },
    },
    { ferret: FERRET, page: 'page-1', lifetime: 'life-1' },
  );
  const world = {
    facts: page(['username']) as PageFacts | undefined,
    typeResult: 'typed' as TypeResult,
    clearResult: 'moved' as ClearOutcome,
    typeGate: undefined as Promise<void> | undefined,
    /** The run's own timer (the bounded wait of a stop for a write that has begun) fires at once instead of never. */
    timerFires: false,
    typeThrows: false,
    scriptedFrom: undefined as number | undefined,
    scriptedCalls: 0,
    /** Holds the way lookup, so a call can come while the way is being kept. */
    wayGate: undefined as Promise<void> | undefined,
    /** The way lookup that holds, counted from 1: the first is the way being kept, the second asks where a code comes from. */
    wayGateFrom: 1,
    /** The way Accounts says it kept for this start. */
    way: undefined as SignInWay | undefined,
    clearThrows: false,
  };
  let wayCalls = 0;
  /** What happened to the page and the tab, in order: `clear` then `open`. */
  const order: string[] = [];
  const typed: { values: readonly InputFieldValue[]; proceeded: boolean }[] = [];
  const shown: RunView[] = [];
  const settled: { end: RunSettle; final: boolean }[] = [];
  const tab = { opened: 0, closed: 0, frozen: 0, last: 'frozen' as 'closed' | 'frozen' | 'open' };
  const yoursNotes: (string | undefined)[] = [];
  const cleared = { count: 0, heldAtClear: undefined as boolean | undefined };
  const kept: unknown[] = [];
  const run = new VaultSignInRun({
    timers: { after: async () => (world.timerFires ? undefined : await new Promise<void>(() => undefined)) },
    request: 'req-1' as never,
    page: 'page-1',
    lifetime: 'life-1',
    start: ORIGIN,
    holder,
    surface: {
      look: async () => (world.facts === undefined ? { ok: false } : { ok: true, facts: world.facts }),
      type: async (list, _expected, proceed) => {
        if (world.typeGate !== undefined) await world.typeGate;
        typed.push({ values: list, proceeded: proceed() });
        if (world.typeThrows) throw new Error('the write broke off');
        return world.typeResult;
      },
      clear: async (_job: ClearJob) => {
        cleared.count += 1;
        cleared.heldAtClear = holder.canKeep();
        order.push('clear');
        if (world.clearThrows) throw new Error('the page did not answer');
        return world.clearResult;
      },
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
    tab: {
      close: () => {
        tab.closed += 1;
        tab.last = 'closed';
      },
      freeze: () => {
        tab.frozen += 1;
        tab.last = 'frozen';
      },
      open: () => {
        order.push('open');
        tab.opened += 1;
        tab.last = 'open';
      },
    },
    ways: {
      get: async () => {
        wayCalls += 1;
        if (world.wayGate !== undefined && wayCalls >= world.wayGateFrom) await world.wayGate;
        return world.way;
      },
      keep: async way => void kept.push(way),
    },
  });
  return { run, holder, world, typed, shown, settled, tab, kept, values, clock, yoursNotes, cleared, order };
}

/** Drives one step to the ask, answers it, and returns the step's answer. */
async function answerStep(
  t: ReturnType<typeof build>,
  at: SignInPageStep,
  texts: Record<string, string>,
): Promise<'typed' | 'over' | 'moved' | 'by_hand'> {
  const pending = t.run.step(at);
  await flush();
  should(t.run.answer(new Map(Object.entries(texts)))).equal('taken');
  return await pending;
}

describe('VaultSignInRun: asking and typing', () => {
  it('should ask for a step nothing is held for, then look again, type once with submit and answer typed', async () => {
    const t = build();
    const pending = t.run.step(stepOf('username'));
    await flush();

    should(t.shown.at(-1)?.card.phase).equal('ask');
    should(t.shown.at(-1)?.fields.map(field => field.id)).eql(['username']);
    should(t.run.answer(new Map([['username', NAME]]))).equal('taken');
    should(await pending).equal('typed');
    should(t.typed.map(call => call.values)).eql([[{ field: 'username', text: NAME }]]);
    should(t.shown.at(-1)?.card.steps).eql([{ origin: ORIGIN, kind: 'username', state: 'done' }]);
  });

  it('should type a login step as two values in ONE write', async () => {
    const t = build();
    t.world.facts = page(['username', 'password']);

    should(await answerStep(t, stepOf('login'), { username: NAME, password: SECRET })).equal('typed');
    should(t.typed.length).equal(1);
    should(t.typed[0]?.values).eql([
      { field: 'username', text: NAME },
      { field: 'password', text: SECRET },
    ]);
  });

  it('should ask only for what is not held and type at once what is', async () => {
    const t = build();
    t.world.facts = page(['username', 'password']);
    t.holder.take('username', ORIGIN, NAME);
    const pending = t.run.step(stepOf('login'));
    await flush();

    should(t.shown.at(-1)?.fields.map(field => field.id)).eql(['password']);
    t.run.answer(new Map([['password', SECRET]]));
    should(await pending).equal('typed');
    should(t.typed[0]?.values.map(entry => entry.text)).eql([NAME, SECRET]);
  });

  it('should take the value for the address on the card at Send, and type it only there', async () => {
    const t = build();
    t.world.facts = page(['password'], { origin: ORIGIN });
    const pending = t.run.step(stepOf('password'));
    await flush();
    // The page moved to another address while the owner typed: the value was taken for the card's address.
    t.world.facts = page(['password'], { origin: 'https://accounts.login.example.com' });
    t.run.answer(new Map([['password', SECRET]]));

    should(await pending).equal('moved');
    should(t.typed).eql([]);
  });
});

describe('VaultSignInRun: nothing typed unless every fact holds (each is red without its check)', () => {
  const held = (t: ReturnType<typeof build>) => t.holder.take('password', ORIGIN, SECRET);

  const rows: ReadonlyArray<readonly [string, () => PageFacts]> = [
    ['another subdomain', () => page(['password'], { origin: 'https://accounts.login.example.com' })],
    ['another port', () => page(['password'], { origin: 'https://login.example.com:8443' })],
    ['http for https', () => page(['password'], { origin: 'http://login.example.com' })],
    ['another page lifetime', () => page(['password'], { lifetime: 'life-2' })],
    ['another page', () => page(['password'], { pageId: 'page-2' })],
  ];
  for (const [name, facts] of rows)
    it(`should answer moved and type nothing for ${name}, the value stays held`, async () => {
      const t = build();
      held(t);
      t.world.facts = facts();

      should(await t.run.step(stepOf('password'))).equal('moved');
      should(t.typed).eql([]);
      should(t.holder.has('password')).equal(true);
    });

  it('should answer moved when the page cannot be looked at', async () => {
    const t = build();
    held(t);
    t.world.facts = undefined;

    should(await t.run.step(stepOf('password'))).equal('moved');
    should(t.typed).eql([]);
  });

  it('should stop, type nothing and let go of every value for a box in a frame from elsewhere', async () => {
    const t = build();
    held(t);
    t.holder.take('code', ORIGIN, ONE_TIME);
    t.world.facts = page(['password'], { frameOrigin: 'https://ads.example.net' });

    should(await t.run.step(stepOf('password'))).equal('over');
    should(t.typed).eql([]);
    should(t.holder.has('password')).equal(false);
    should(t.holder.has('code')).equal(false);
    should(t.settled.at(-1)).eql({
      end: { how: 'stopped', why: RUN_SENTENCES.boxElsewhere },
      final: true,
    });
  });

  it('should hand a password aimed at a code box to the owner and type nothing', async () => {
    const t = build();
    held(t);
    t.world.facts = page(['password'], { passwordBox: 'code' });

    should(await t.run.step(stepOf('password'))).equal('by_hand');
    should(t.typed).eql([]);
    should(t.holder.has('password')).equal(false);
    should(t.settled).eql([]);
  });

  it('should hand a password aimed at a plain text box to the owner and type nothing', async () => {
    const t = build();
    held(t);
    t.world.facts = page(['password'], { passwordBox: 'text' });

    should(await t.run.step(stepOf('password'))).equal('by_hand');
    should(t.typed).eql([]);
  });

  it('should type nothing for a value that was taken for another address than the step is at', async () => {
    const t = build();
    t.holder.take('password', 'https://accounts.login.example.com', SECRET);
    t.world.facts = page(['password']);

    should(await t.run.step(stepOf('password'))).equal('moved');
    should(t.typed).eql([]);
    should(t.holder.has('password')).equal(false);
  });

  it('should not type a value held past the 15 minutes: the run ends as the time over and types nothing', async () => {
    const t = build();
    held(t);
    t.world.facts = page(['password']);
    t.clock.ms += 15 * 60 * 1000;

    should(await t.run.step(stepOf('password'))).equal('over');
    should(t.typed).eql([]);
    should(t.settled.at(-1)).eql({ end: { how: 'vault', why: 'time' }, final: true });
    should(t.tab.opened).be.aboveOrEqual(1);
  });

  it('should not type at 14:59 minutes less a second more, and still type at 14:59', async () => {
    const t = build();
    held(t);
    t.world.facts = page(['password']);
    t.clock.ms += 15 * 60 * 1000 - 1000;

    should(await t.run.step(stepOf('password'))).equal('typed');
  });

  it('should answer moved and keep the value when the target refused before the first key', async () => {
    const t = build();
    held(t);
    t.world.facts = page(['password']);
    t.world.typeResult = 'target_changed';

    should(await t.run.step(stepOf('password'))).equal('moved');
    should(t.holder.has('password')).equal(true);
    // Never closed over a secret that was not typed: the tab stays as it was (frozen), and is not opened to the ferret.
    should(t.tab.opened).equal(0);
    should(t.tab.last).equal('frozen');
  });

  it('should count an uncertain write as typed and never type that value again', async () => {
    const t = build();
    held(t);
    t.world.facts = page(['password']);
    t.world.typeResult = 'uncertain';

    should(await t.run.step(stepOf('password'))).equal('typed');
    should(t.holder.has('password')).equal(false);
  });

  it('should type nothing after elsewhere, failed or moved without a new look', async () => {
    const t = build();
    held(t);
    t.world.facts = page(['password'], { origin: 'https://other.example.com' });
    await t.run.step(stepOf('password'));
    t.world.facts = page(['password']);

    should(t.typed).eql([]);
    should(await t.run.step(stepOf('password'))).equal('typed');
    should(t.typed.length).equal(1);
  });
});

describe('VaultSignInRun: a step seen again is a refusal', () => {
  it('should let go of a refused password, ask anew, and never type the old one again', async () => {
    const t = build();
    t.world.facts = page(['password']);
    await answerStep(t, stepOf('password'), { password: SECRET });
    const again = t.run.step(stepOf('password'));
    await flush();

    should(t.holder.has('password')).equal(false);
    // The refused password is gone for saving too: nothing typed and taken stands to be kept.
    should(t.holder.canKeep()).equal(false);
    should(t.shown.at(-1)?.card.phase).equal('ask');
    should(t.shown.at(-1)?.card.steps.at(-1)).eql({
      origin: ORIGIN,
      kind: 'password',
      state: 'now',
      problem: 'refused',
    });
    t.run.answer(new Map([['password', SECRET_2]]));
    should(await again).equal('typed');
    should(t.typed.map(call => call.values[0]?.text)).eql([SECRET, SECRET_2]);
  });

  it('should end as stopped after three refusals', async () => {
    const t = build();
    t.world.facts = page(['password']);
    await answerStep(t, stepOf('password'), { password: SECRET });
    for (const text of ['a-second-secret-1', 'a-third-secret-22']) {
      const pending = t.run.step(stepOf('password'));
      await flush();
      t.run.answer(new Map([['password', text]]));
      await pending;
    }

    should(await t.run.step(stepOf('password'))).equal('over');
    should(t.settled.at(-1)).eql({ end: { how: 'stopped', why: RUN_SENTENCES.refusedThrice }, final: true });
    should(t.holder.over).equal(true);
  });

  it('should not read the same kind on another address as a refusal', async () => {
    const t = build();
    t.world.facts = page(['password']);
    await answerStep(t, stepOf('password'), { password: SECRET });
    t.world.facts = page(['password'], { origin: 'https://sso.example.com' });
    const pending = t.run.step(stepOf('password', 'https://sso.example.com'));
    await flush();

    should(t.shown.at(-1)?.card.steps.map(row => row.problem)).eql([undefined, undefined]);
    t.run.answer(new Map([['password', SECRET_2]]));
    should(await pending).equal('typed');
  });
});

describe('VaultSignInRun: a later call takes the place of a waiting one', () => {
  it('should answer moved to a waiting ask when the next step arrives', async () => {
    const t = build();
    const first = t.run.step(stepOf('username'));
    await flush();
    t.world.facts = page(['password']);
    const second = t.run.step(stepOf('password'));
    await flush();

    should(await first).equal('moved');
    should(t.shown.at(-1)?.fields.map(field => field.id)).eql(['password']);
    t.run.answer(new Map([['password', SECRET]]));
    should(await second).equal('typed');
  });

  it('should answer moved to a waiting ask when a person step, yours or end arrives, and not count it as a refusal', async () => {
    const t = build();
    const first = t.run.step(stepOf('username'));
    await flush();
    await t.run.person({ kind: 'person', origin: ORIGIN });

    should(await first).equal('moved');
    const second = t.run.step(stepOf('username'));
    await flush();

    should(t.shown.at(-1)?.card.steps.every(row => row.problem === undefined)).equal(true);
    await t.run.end('unclear');
    should(await second).equal('moved');
    should(await t.run.step(stepOf('username'))).equal('over');
  });

  it('should refuse a press that comes after the ask was taken over', async () => {
    const t = build();
    const first = t.run.step(stepOf('username'));
    await flush();
    await t.run.person({ kind: 'phone', origin: ORIGIN, number: '42' });
    await first;

    should(t.run.answer(new Map([['username', NAME]]))).equal('not_asked');
  });
});

describe('VaultSignInRun: a step the owner did by hand', () => {
  it('should drop what is unused so nothing held is typed without asking anew', async () => {
    const t = build();
    t.holder.take('password', ORIGIN, SECRET);
    await t.run.person({ kind: 'phone', origin: ORIGIN, number: '42' });

    should(t.holder.has('password')).equal(false);
    should(t.shown.at(-1)?.card.phase).equal('person');
    should(t.shown.at(-1)?.card.number).equal('42');
  });
});

describe('VaultSignInRun: the tab', () => {
  it('should close the tab at the first typed value and not before', async () => {
    const t = build();
    const pending = t.run.step(stepOf('username'));
    await flush();

    should(t.tab.closed).equal(0);
    t.run.answer(new Map([['username', NAME]]));
    await pending;
    should(t.tab.closed).equal(1);
  });

  it('should give the tab back at yours once the typed secret is cleared, and keep it closed when that is unknown', async () => {
    const t = build();
    t.world.facts = page(['password']);
    await answerStep(t, stepOf('password'), { password: SECRET });

    t.world.clearResult = 'unknown';
    should(await t.run.yours('A page needs a press.')).equal('closed');
    const before = t.tab.opened;
    t.world.clearResult = 'cleared';
    should(await t.run.yours('A page needs a press.')).equal('open');
    should(t.tab.opened).equal(before + 1);
  });

  it('should open the tab in the same moment as every end', async () => {
    for (const how of ['worked', 'unclear', 'stopped'] as const) {
      const t = build();
      t.world.facts = page(['password']);
      await answerStep(t, stepOf('password'), { password: SECRET });
      const before = t.tab.opened;
      await t.run.end(how as SignInEnd);

      should(t.tab.opened).equal(before + 1);
    }
  });

  it('should answer over to every call after the end', async () => {
    const t = build();
    await t.run.end('unclear');

    should(await t.run.step(stepOf('username'))).equal('over');
    should(await t.run.person({ kind: 'person', origin: ORIGIN })).equal('over');
    should(await t.run.yours('x')).equal('over');
  });
});

describe('VaultSignInRun: the Vault ends it', () => {
  it('should settle over, drop everything, open the tab and stop typing when the owner presses Stop while typing', async () => {
    const t = build();
    t.world.facts = page(['password']);
    let release: () => void = () => undefined;
    t.world.typeGate = new Promise<void>(resolve => {
      release = resolve;
    });
    t.holder.take('password', ORIGIN, SECRET);
    const pending = t.run.step(stepOf('password'));
    await flush();
    // The stop waits for the write that has begun (bounded), so that what it typed can be emptied: it ends when the write does.
    const stopping = t.run.abort('owner');
    await flush();
    release();
    await stopping;

    should(await pending).equal('over');
    should(t.typed[0]?.proceeded).equal(false);
    should(t.holder.over).equal(true);
    should(t.tab.opened).be.aboveOrEqual(1);
    should(t.settled.at(-1)).eql({ end: { how: 'vault', why: 'owner' }, final: true });
    await t.run.over;
  });

  for (const why of ['ferret', 'time', 'shutdown'] as const)
    it(`should reach drop() when it ends for ${why}`, async () => {
      const t = build();
      t.holder.take('password', ORIGIN, SECRET);
      const pending = t.run.step(stepOf('username'));
      await flush();
      await t.run.abort(why);

      should(await pending).equal('over');
      should(t.holder.has('password')).equal(false);
      should(t.holder.over).equal(true);
    });
});

describe('VaultSignInRun: the end', () => {
  it('should offer no Save for unclear and keep no way', async () => {
    const t = build();
    t.world.facts = page(['password']);
    await answerStep(t, stepOf('password'), { password: SECRET });
    await t.run.end('unclear');

    should(t.run.saving).equal(false);
    should(t.settled.at(-1)).eql({ end: { how: 'unclear' }, final: true });
    should(t.holder.over).equal(true);
    should(t.kept).eql([]);
  });

  it('should offer the Save question at worked with a typed password, naming the address and the username', async () => {
    const t = build();
    t.world.facts = page(['username', 'password']);
    await answerStep(t, stepOf('login'), { username: NAME, password: SECRET });
    await t.run.end('worked');
    const save = t.shown.at(-1)?.card.save;

    should(t.run.saving).equal(true);
    should(save?.uses).eql([
      { role: 'username', origin: ORIGIN },
      { role: 'password', origin: ORIGIN },
    ]);
    should(save?.username).equal(NAME);
    should(save?.askCodeFrom).equal(false);
    should(t.settled.at(-1)).eql({ end: { how: 'worked' }, final: false });
    should(t.kept).eql([{ start: ORIGIN, steps: [{ origin: ORIGIN, kind: 'login' }] }]);
  });

  const nameThenPassword = async (t: ReturnType<typeof build>): Promise<void> => {
    t.world.facts = page(['username'], { origin: 'https://id.example.com' });
    await answerStep(t, stepOf('username', 'https://id.example.com'), { username: NAME });
    t.world.facts = page(['password']);
    await answerStep(t, stepOf('password'), { password: SECRET });
  };

  it('should name the username address apart only when Browsers says every address is one site', async () => {
    const t = build();
    await nameThenPassword(t);
    await t.run.end('worked', { oneSite: true });

    should(t.shown.at(-1)?.card.save?.uses).eql([
      { role: 'username', origin: 'https://id.example.com' },
      { role: 'password', origin: ORIGIN },
    ]);
  });

  it('should name the password address for both values when the addresses are not said to be one site', async () => {
    const t = build();
    await nameThenPassword(t);
    await t.run.end('worked');

    should(t.shown.at(-1)?.card.save?.uses).eql([
      { role: 'username', origin: ORIGIN },
      { role: 'password', origin: ORIGIN },
    ]);
  });

  it('should hand the save the username as typed at the password address unless it is one site', async () => {
    for (const oneSite of [false, true]) {
      const t = build();
      await nameThenPassword(t);
      await t.run.end('worked', oneSite ? { oneSite: true } : undefined);
      let seen: { username?: { origin: string }; password: { origin: string } } | undefined;
      await t.run.keepAccount(async account => {
        seen = account;
      });

      should(seen?.password.origin).equal(ORIGIN);
      should(seen?.username?.origin).equal(oneSite ? 'https://id.example.com' : ORIGIN);
    }
  });

  it('should end at worked with no question when no password was typed, and keep the way all the same', async () => {
    const t = build();
    await answerStep(t, stepOf('username'), { username: NAME });
    await t.run.end('worked');

    should(t.run.saving).equal(false);
    should(t.settled.at(-1)).eql({ end: { how: 'worked' }, final: true });
    should(t.kept.length).equal(1);
  });

  it('should ask where a typed code came from, and carry the person steps into the way', async () => {
    const t = build();
    t.world.facts = page(['password']);
    await answerStep(t, stepOf('password'), { password: SECRET });
    await t.run.person({ kind: 'phone', origin: ORIGIN, number: '7' });
    t.world.facts = page(['code']);
    await answerStep(t, stepOf('code'), { code: ONE_TIME });
    await t.run.end('worked', { pressed: 'Stay signed in' });

    should(t.shown.at(-1)?.card.save?.askCodeFrom).equal(true);
    should(t.shown.at(-1)?.card.save?.pressed).equal('Stay signed in');
    should(t.kept).eql([
      {
        start: ORIGIN,
        steps: [
          { origin: ORIGIN, kind: 'password' },
          { origin: ORIGIN, kind: 'phone' },
          { origin: ORIGIN, kind: 'code' },
        ],
      },
    ]);
  });

  it('should end the run when the wait for a write that has begun runs out, and answer that write over', async () => {
    const t = build();
    t.world.timerFires = true;
    t.world.facts = page(['password']);
    let release: () => void = () => undefined;
    t.world.typeGate = new Promise<void>(resolve => {
      release = resolve;
    });
    t.holder.take('password', ORIGIN, SECRET);
    const pending = t.run.step(stepOf('password'));
    await flush();
    // The write does not end in time: the stop goes on without it, the tab opens and the request is settled.
    await t.run.abort('owner');
    should(t.settled.at(-1)).eql({ end: { how: 'vault', why: 'owner' }, final: true });
    should(t.tab.opened).be.aboveOrEqual(1);
    release();

    should(await pending).equal('over');
    // The late write was told to type nothing: no password goes into a page once the tab is the ferret's again.
    should(t.typed.at(-1)?.proceeded).equal(false);
  });

  it('should put where the sign-in landed into the Save question, beside what was pressed', async () => {
    const t = build();
    t.world.facts = page(['password']);
    await answerStep(t, stepOf('password'), { password: SECRET });
    await t.run.end('worked', { pressed: true, landed: 'https://app.example.com' });

    should(t.shown.at(-1)?.card.save?.landed).equal('https://app.example.com');
  });

  it('should empty the box a stop found being written, once the write is done and before the tab goes back', async () => {
    const t = build();
    t.world.facts = page(['password']);
    let release: () => void = () => undefined;
    t.world.typeGate = new Promise<void>(resolve => {
      release = resolve;
    });
    t.holder.take('password', ORIGIN, SECRET);
    const pending = t.run.step(stepOf('password'));
    await flush();
    const stopping = t.run.abort('owner');
    await flush();
    // The write has not ended: nothing is emptied yet, and the tab has not gone back.
    should(t.cleared.count).equal(0);
    release();
    await stopping;
    await pending;

    should(t.cleared.count).equal(1);
    should(t.order.filter(step => step === 'clear' || step === 'open').slice(0, 2)).eql(['clear', 'open']);
  });

  it('should end once when a second end comes while a stop waits for the write', async () => {
    const t = build();
    t.world.facts = page(['password']);
    let release: () => void = () => undefined;
    t.world.typeGate = new Promise<void>(resolve => {
      release = resolve;
    });
    t.holder.take('password', ORIGIN, SECRET);
    const pending = t.run.step(stepOf('password'));
    await flush();
    const first = t.run.abort('owner');
    await flush();
    await t.run.abort('ferret');
    // The second end returned at once: nothing was emptied, opened or settled by it.
    should(t.cleared.count).equal(0);
    should(t.settled.length).equal(0);
    release();
    await first;
    await pending;

    should(t.settled.filter(each => each.final).length).equal(1);
    should(t.order.filter(step => step === 'clear' || step === 'open').slice(0, 2)).eql(['clear', 'open']);
  });

  it('should close the Save question with the time over: nothing is kept and the tab stays open', async () => {
    const t = build();
    t.world.facts = page(['password']);
    await answerStep(t, stepOf('password'), { password: SECRET });
    await t.run.end('worked');
    await t.run.abort('time');

    should(t.run.saving).equal(false);
    should(t.holder.canKeep()).equal(false);
    should(t.settled.at(-1)).eql({ end: { how: 'vault', why: 'time' }, final: true });
  });
});

describe('VaultSignInRun: no value is in anything it shows', () => {
  it('should hold the password and the code in no view, no card JSON, no settle and no thrown error', async () => {
    const t = build();
    t.world.facts = page(['username', 'password']);
    await answerStep(t, stepOf('login'), { username: NAME, password: SECRET });
    t.world.facts = page(['code']);
    await answerStep(t, stepOf('code'), { code: ONE_TIME });
    await t.run.yours('A page needs a press.');
    await t.run.end('worked', { pressed: true });
    const everything = JSON.stringify({ views: t.shown, settled: t.settled, now: t.run.view(), kept: t.kept });

    should(everything.includes(SECRET)).equal(false);
    should(everything.includes(ONE_TIME)).equal(false);
    // The username is on the Save question by design (it names the account), and nowhere else.
    should(JSON.stringify({ settled: t.settled, kept: t.kept }).includes(NAME)).equal(false);
    should(JSON.stringify(t.shown.slice(0, -1).map(view => view.card.steps)).includes(NAME)).equal(false);
  });
});

describe('VaultSignInRun: the card shows the steps in order', () => {
  it('should keep the kinds of a step the card shows in order', async () => {
    const t = build();
    const kinds: SignInStepKind[] = [];
    t.world.facts = page(['username']);
    await answerStep(t, stepOf('username'), { username: NAME });
    t.world.facts = page(['password']);
    await answerStep(t, stepOf('password'), { password: SECRET });
    for (const row of t.run.view().card.steps) kinds.push(row.kind);

    should(kinds).eql(['username', 'password']);
  });
});

const covered = (facts: PageFacts): PageFacts => ({
  ...facts,
  fields: facts.fields.map(field => ({ ...field, covered: true })),
});

/** The page with one single-character box for each character of a code, as the reader gives them. */
function codeBoxes(count: number): PageFacts {
  const base = page(['code']);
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

const codeStep = (count: number): SignInPageStep => ({
  kind: 'code',
  origin: ORIGIN,
  fields: Array.from({ length: count }, (_, index) => ({ role: 'code' as const, selector: `#c${String(index)}` })),
});

describe('VaultSignInRun: what the ferret reads and what the tab does around a hand-back', () => {
  it('should tell the ferret at yours that it must look or press, and stop telling it at the next step', async () => {
    const t = build();
    t.world.facts = page(['username', 'password']);
    await answerStep(t, stepOf('login'), { username: NAME, password: SECRET });

    should(await t.run.yours('The page needs a press.')).equal('open');
    should(t.yoursNotes.at(-1)).equal('The page needs a press.');
    t.world.facts = page(['code']);
    const next = t.run.step(stepOf('code'));
    await flush();

    should(t.yoursNotes.at(-1)).equal(undefined);
    await t.run.end('unclear');
    await next;
  });

  it('should close the tab again at the next step after yours once a value was typed', async () => {
    const t = build();
    t.world.facts = page(['username', 'password']);
    await answerStep(t, stepOf('login'), { username: NAME, password: SECRET });
    await t.run.yours('The page needs a press.');
    const closedBefore = t.tab.closed;
    t.world.facts = page(['code']);
    const next = t.run.step(stepOf('code'));
    await flush();

    should(t.tab.closed).be.above(closedBefore);
    await t.run.end('unclear');
    await next;
  });

  it('should freeze the tab, not open it, at the next step after yours when nothing was typed yet', async () => {
    const t = build();
    should(await t.run.yours('The page needs a press.')).equal('open');
    const opened = t.tab.opened;
    const frozen = t.tab.frozen;
    const next = t.run.step(stepOf('username'));
    await flush();

    should(t.tab.frozen).be.above(frozen);
    should(t.tab.opened).equal(opened);
    await t.run.end('unclear');
    await next;
  });

  it('should finish a write that has begun and write it down when a later call arrives meanwhile', async () => {
    const t = build();
    t.world.facts = page(['username', 'password']);
    let release: () => void = () => undefined;
    t.world.typeGate = new Promise<void>(resolve => {
      release = resolve;
    });
    const first = t.run.step(stepOf('login'));
    await flush();
    t.run.answer(
      new Map([
        ['username', NAME],
        ['password', SECRET],
      ]),
    );
    await flush();
    const later = t.run.person({ kind: 'person', origin: ORIGIN });
    await flush();
    release();

    should(await first).equal('typed');
    should(await later).equal('noted');
    await t.run.end('worked');
    should(t.kept.length).equal(1);
    should((t.kept[0] as { steps: { kind: string }[] }).steps.map(step => step.kind)).eql(['login', 'person']);
    should(t.shown.some(view => view.card.phase === 'save')).equal(true);
  });
});

describe('VaultSignInRun: a step typed before that comes again means the site began again', () => {
  it('should refuse everything typed from that step on, cut the card and the way back, and count one refusal', async () => {
    const t = build();
    t.world.facts = page(['username']);
    await answerStep(t, stepOf('username'), { username: NAME });
    t.world.facts = page(['password']);
    await answerStep(t, stepOf('password'), { password: SECRET });
    // The site shows the username page again: the password was wrong.
    t.world.facts = page(['username']);
    const again = t.run.step(stepOf('username'));
    await flush();

    should(t.holder.canKeep()).equal(false);
    should(t.shown.at(-1)?.card.steps).eql([{ origin: ORIGIN, kind: 'username', state: 'now', problem: 'refused' }]);
    should(t.shown.at(-1)?.card.phase).equal('ask');
    t.run.answer(new Map([['username', NAME]]));
    await again;
    t.world.facts = page(['password']);
    await answerStep(t, stepOf('password'), { password: SECRET_2 });
    await t.run.end('worked');

    should((t.kept[0] as { steps: { kind: string }[] }).steps.map(step => step.kind)).eql(['username', 'password']);
    should(t.typed.map(call => call.values[0]?.text)).eql([NAME, SECRET, NAME, SECRET_2]);
  });
});

describe('VaultSignInRun: what the Vault will not type goes to the owner by hand', () => {
  it('should answer by_hand and type nothing for a captcha, and go on without stopping', async () => {
    const t = build();
    t.holder.take('password', ORIGIN, SECRET);
    t.world.facts = { ...page(['password']), challenge: { provider: 'recaptcha' } };

    should(await t.run.step(stepOf('password'))).equal('by_hand');
    should(t.typed).eql([]);
    should(t.settled).eql([]);
    should(await t.run.person({ kind: 'person', origin: ORIGIN })).equal('noted');
  });

  it('should answer by_hand for a box that cannot be seen', async () => {
    const t = build();
    t.holder.take('password', ORIGIN, SECRET);
    const hidden = page(['password']);
    t.world.facts = { ...hidden, fields: hidden.fields.map(field => ({ ...field, visible: false })) };

    should(await t.run.step(stepOf('password'))).equal('by_hand');
    should(t.typed).eql([]);
  });

  it('should type into a box that is only covered (a banner, below the edge of the screen)', async () => {
    const t = build();
    t.holder.take('password', ORIGIN, SECRET);
    t.world.facts = covered(page(['password']));

    should(await t.run.step(stepOf('password'))).equal('typed');
    should(t.typed.length).equal(1);
  });

  it('should still stop for a box in a frame from another address', async () => {
    const t = build();
    t.holder.take('password', ORIGIN, SECRET);
    t.world.facts = page(['password'], { frameOrigin: 'https://ads.example.net' });

    should(await t.run.step(stepOf('password'))).equal('over');
    should(t.typed).eql([]);
    let over = false;
    void t.run.over.then(() => {
      over = true;
    });
    await flush();
    // The run's own stop settles `over` too.
    should(over).equal(true);
  });
});

describe('VaultSignInRun: a code with one box for each character', () => {
  it('should type one character into each box in ONE write and show one box on the card', async () => {
    const t = build();
    t.world.facts = codeBoxes(6);
    const pending = t.run.step(codeStep(6));
    await flush();

    should(t.shown.at(-1)?.fields.map(field => field.id)).eql(['code']);
    should(t.run.answer(new Map([['code', ONE_TIME]]))).equal('taken');
    should(await pending).equal('typed');
    should(t.typed.length).equal(1);
    should(t.typed[0]?.values).eql([...ONE_TIME].map((text, index) => ({ field: `code_${String(index + 1)}`, text })));
  });

  it('should refuse a code of another length with the count and take nothing', async () => {
    const t = build();
    t.world.facts = codeBoxes(6);
    const pending = t.run.step(codeStep(6));
    await flush();

    should(t.run.answer(new Map([['code', '48291']]))).equal('wrong_length');
    should(t.run.codeLength).equal(6);
    should(t.holder.has('code')).equal(false);
    should(t.run.answer(new Map([['code', ONE_TIME]]))).equal('taken');
    should(await pending).equal('typed');
  });
});

describe('VaultSignInRun: a page script on any address of the sign-in', () => {
  it('should stop at a step whose address a script ran on, and type nothing', async () => {
    const t = build();
    t.holder.take('password', ORIGIN, SECRET);
    t.world.facts = page(['password']);
    t.world.scriptedFrom = 1;

    should(await t.run.step(stepOf('password'))).equal('over');
    should(t.typed).eql([]);
    should(t.settled.at(-1)).eql({ end: { how: 'stopped', why: RUN_SENTENCES.scripted }, final: true });
  });

  it('should stop and type nothing when a script ran between the look and the write', async () => {
    const t = build();
    t.holder.take('password', ORIGIN, SECRET);
    t.world.facts = page(['password']);
    t.world.scriptedFrom = 2;

    should(await t.run.step(stepOf('password'))).equal('over');
    should(t.typed).eql([]);
    should(t.settled.at(-1)).eql({ end: { how: 'stopped', why: RUN_SENTENCES.scripted }, final: true });
  });
});

describe('VaultSignInRun: a waiting step taken back, a write that broke off, and the tab handed back', () => {
  it('should answer typed to a waiting step whose write had begun, and settle the withdraw only after it', async () => {
    const t = build();
    t.world.facts = page(['username', 'password']);
    let release: () => void = () => undefined;
    t.world.typeGate = new Promise<void>(resolve => {
      release = resolve;
    });
    const waiting = t.run.step(stepOf('login'));
    await flush();
    t.run.answer(
      new Map([
        ['username', NAME],
        ['password', SECRET],
      ]),
    );
    await flush();
    let withdrawn = false;
    const order: string[] = [];
    void waiting.then(() => order.push('step answered'));
    const taken = t.run.withdraw().then(() => {
      withdrawn = true;
      order.push('withdrawn');
    });
    await flush();

    should(withdrawn).equal(false);
    release();
    should(await waiting).equal('typed');
    await taken;
    should(withdrawn).equal(true);
    // The withdraw settles only once the waiting call has its answer.
    should(order).eql(['step answered', 'withdrawn']);
    await t.run.end('worked');
    should(t.shown.some(view => view.card.phase === 'save')).equal(true);
  });

  it('should answer moved to a step still waiting for the owner, and settle the withdraw', async () => {
    const t = build();
    const waiting = t.run.step(stepOf('username'));
    await flush();
    await t.run.withdraw();

    should(await waiting).equal('moved');
    should(t.typed).eql([]);
    should(t.holder.has('username')).equal(false);
  });

  it('should treat a write that threw as typed for the tab, never for the way or the Save', async () => {
    const t = build();
    t.world.facts = page(['password']);
    t.world.typeThrows = true;

    should(await answerStep(t, stepOf('password'), { password: SECRET })).equal('moved');
    should(t.tab.last).equal('closed');
    should(await t.run.yours('The page needs a press.')).equal('open');
    // What may stand half typed in the page is emptied before the tab goes back to the ferret.
    should(t.cleared.count).equal(1);
    await t.run.end('worked');
    should(t.shown.some(view => view.card.phase === 'save')).equal(false);
    should(t.kept).eql([]);
  });

  it('should let go of what is held and not yet typed when the tab goes back to the ferret', async () => {
    const t = build();
    t.holder.take('password', ORIGIN, SECRET);

    should(await t.run.yours('The page needs a press.')).equal('open');
    should(t.holder.has('password')).equal(false);
  });
});

describe('VaultSignInRun: giving the tab back', () => {
  const typedOnce = async (): Promise<ReturnType<typeof build>> => {
    const t = build();
    t.world.facts = page(['password']);
    await answerStep(t, stepOf('password'), { password: SECRET });
    t.order.length = 0;
    return t;
  };

  for (const how of ['stopped', 'unclear'] as const) {
    it(`should empty the typed boxes once before the tab opens at ${how}`, async () => {
      const t = await typedOnce();
      await t.run.end(how);

      should(t.order).eql(['clear', 'open']);
      should(t.cleared.count).equal(1);
    });
  }

  it('should empty the typed boxes before the tab opens when the Vault ends the run', async () => {
    const t = await typedOnce();
    await t.run.abort('owner');

    should(t.order).eql(['clear', 'open']);
  });

  it('should open the tab whatever the clear said: unknown, or no answer at all', async () => {
    const unknown = await typedOnce();
    unknown.world.clearResult = 'unknown';
    await unknown.run.end('stopped');
    should(unknown.order).eql(['clear', 'open']);

    const broke = await typedOnce();
    broke.world.clearThrows = true;
    await broke.run.end('unclear');
    should(broke.order).eql(['clear', 'open']);
  });

  it('should hold no value while the page is asked to empty its boxes', async () => {
    const t = await typedOnce();
    should(t.holder.canKeep()).equal(true);
    await t.run.end('stopped');

    should(t.cleared.count).equal(1);
    should(t.cleared.heldAtClear).equal(false);
  });

  it('should not ask the page to empty anything at worked, or when nothing was typed', async () => {
    const worked = await typedOnce();
    await worked.run.end('worked');
    should(worked.cleared.count).equal(0);
    should(worked.order).eql(['open']);

    const untouched = build();
    await untouched.run.end('stopped');
    should(untouched.cleared.count).equal(0);
  });
});

describe('VaultSignInRun: the Vault ends it while the way is kept', () => {
  it('should never open the Save question after an abort that came between the end and the question', async () => {
    const t = build();
    t.world.facts = page(['password']);
    await answerStep(t, stepOf('password'), { password: SECRET });
    let release: () => void = () => undefined;
    t.world.wayGate = new Promise<void>(resolve => {
      release = resolve;
    });
    const ending = t.run.end('worked');
    await flush();
    await t.run.abort('owner');
    release();
    await ending;

    should(t.run.saving).equal(false);
    should(t.shown.some(view => view.card.phase === 'save')).equal(false);
    should(t.settled.filter(each => each.end.how === 'worked')).eql([]);
    should(t.settled.filter(each => each.end.how === 'vault').length).equal(1);
    should(t.holder.has('password')).equal(false);
  });

  it('should never open the Save question after an end that came while it was worked out where a code comes from', async () => {
    const t = build();
    t.world.facts = page(['username', 'password']);
    await answerStep(t, stepOf('login'), { username: NAME, password: SECRET });
    t.world.facts = page(['code']);
    await answerStep(t, stepOf('code'), { code: ONE_TIME });
    let release: () => void = () => undefined;
    t.world.wayGate = new Promise<void>(resolve => {
      release = resolve;
    });
    t.world.wayGateFrom = 2;
    const ending = t.run.end('worked');
    await flush();
    await t.run.abort('owner');
    release();
    await ending;

    should(t.run.saving).equal(false);
    should(t.shown.some(view => view.card.phase === 'save')).equal(false);
    should(t.settled.filter(each => each.end.how === 'vault').length).equal(1);
    should(t.settled.filter(each => each.end.how === 'worked')).eql([]);
  });

  it('should settle once however many times it is ended while the way is kept', async () => {
    const t = build();
    t.world.facts = page(['password']);
    await answerStep(t, stepOf('password'), { password: SECRET });
    let release: () => void = () => undefined;
    t.world.wayGate = new Promise<void>(resolve => {
      release = resolve;
    });
    const ending = t.run.end('worked');
    await flush();
    await t.run.abort('time');
    await t.run.abort('owner');
    release();
    await ending;

    should(t.settled.filter(each => each.end.how === 'vault').length).equal(1);
  });
});

describe('VaultSignInRun: after the press', () => {
  it('should say typing at once and refuse a second press while a slow site writes', async () => {
    const t = build();
    let release: () => void = () => undefined;
    t.world.typeGate = new Promise<void>(resolve => {
      release = resolve;
    });
    const pending = t.run.step(stepOf('username'));
    await flush();

    should(t.shown.at(-1)?.card.phase).equal('ask');
    should(t.run.answer(new Map([['username', NAME]]))).equal('taken');
    await t.run.shown();
    should(t.shown.at(-1)?.card.phase).equal('typing');
    should(t.run.answer(new Map([['username', NAME]]))).equal('not_asked');

    release();
    should(await pending).equal('typed');
  });

  it('should ask again as before when the page moved while the press was taken', async () => {
    const t = build();
    const pending = t.run.step(stepOf('username'));
    await flush();
    t.world.facts = page(['username'], { origin: 'https://elsewhere.example.com' });
    t.run.answer(new Map([['username', NAME]]));

    should(await pending).equal('moved');
    t.world.facts = page(['username']);
    const again = t.run.step(stepOf('username'));
    await flush();
    should(t.run.view().card.phase).equal('typing');
    should(await again).equal('typed');
  });
});

describe('VaultSignInRun: corners', () => {
  it('should refuse an answer that names other boxes than the card asks for', async () => {
    const t = build();
    const pending = t.run.step(stepOf('username'));
    await flush();

    should(t.run.answer(new Map([['password', SECRET]]))).equal('wrong_boxes');
    should(t.run.answer(new Map([['username', NAME]]))).equal('taken');
    await pending;
  });

  it('should end with no question when a password was typed but no step of the run says where', async () => {
    const t = build();
    t.holder.take('password', ORIGIN, SECRET);
    await t.holder.spendAll(['password'], { page: 'page-1', lifetime: 'life-1', origin: ORIGIN }, async () => true);
    should(t.holder.canKeep()).equal(true);
    await t.run.end('worked');

    should(t.run.saving).equal(false);
    should(t.settled.at(-1)).eql({ end: { how: 'worked' }, final: true });
  });

  it('should carry where a code comes from into the way kept again', async () => {
    const t = build();
    t.world.way = {
      start: ORIGIN,
      steps: [
        { origin: ORIGIN, kind: 'login' },
        { origin: ORIGIN, kind: 'code', codeFrom: 'app' },
      ],
    };
    t.world.facts = page(['username', 'password']);
    // The way is known and begins here: the code of the app is asked with the first card, and typed at its own step.
    await answerStep(t, stepOf('login'), { username: NAME, password: SECRET, code: ONE_TIME });
    t.world.facts = page(['code']);
    should(await t.run.step(stepOf('code'))).equal('typed');
    await t.run.end('worked');

    should(t.kept.at(-1)).eql(t.world.way);
  });

  it('should stop a sign-in that has more steps than a way may hold', async () => {
    const t = build();
    for (let index = 0; index <= 12; index += 1)
      await t.run.person({ kind: 'person', origin: `https://s${String(index)}.example.com` });

    should(t.settled.at(-1)).eql({ end: { how: 'stopped', why: RUN_SENTENCES.tooManySteps }, final: true });
  });

  it("should hand the owner a step whose boxes are not the step's roles, or a password box that is plain text", () => {
    const wrongRoles: SignInPageStep = {
      kind: 'password',
      origin: ORIGIN,
      fields: [{ role: 'username', selector: '#u' }],
    };

    const lookalike = page(['username']);
    const shown = lookalike.fields[0] as PageFacts['fields'][number];
    const maskedName: PageFacts = { ...lookalike, fields: [{ ...shown, field: { ...shown.field, type: 'password' } }] };

    should(fitOf(wrongRoles, page(['username']))).equal('by_hand');
    should(fitOf(stepOf('username'), maskedName)).equal('by_hand');
    should(fitOf(stepOf('password'), page(['password'], { passwordBox: 'text' }))).equal('by_hand');
  });
});

describe('fitOf: a split code is proved as one row from the Vault’s own look', () => {
  type Box = PageFacts['fields'][number];
  /** The boxes of a code with a box for each character: the first marked as a one-time code, the rest called "Digit n". */
  const split = (count: number, tweak: (box: Box, index: number) => Box = box => box) => {
    const codeStep: SignInPageStep = {
      kind: 'code',
      origin: ORIGIN,
      fields: Array.from({ length: count }, (_, index) => ({ role: 'code' as const, selector: `#d${String(index)}` })),
    };
    const ids = boxIdsOf(codeStep);
    const facts: PageFacts = {
      ...page(['code']),
      fields: ids.map((box, index) =>
        tweak(
          {
            fieldId: box.id,
            frameOrigin: ORIGIN,
            frameId: 'frame-1',
            backendNodeId: index + 1,
            field: {
              tag: 'input',
              type: 'text',
              inputmode: 'numeric',
              maxlength: '1',
              label: `Digit ${String(index + 1)}`,
              ...(index === 0 ? { autocomplete: 'one-time-code' } : {}),
              formId: 'verify',
            },
            box: { x: index * 40, y: 0, w: 30, h: 30 },
            visible: true,
          },
          index,
        ),
      ),
    };
    return { codeStep, facts };
  };
  const fit = (count: number, tweak?: (box: Box, index: number) => Box) => {
    const { codeStep, facts } = split(count, tweak);
    return fitOf(codeStep, facts);
  };
  const edit = (change: Partial<Box['field']>) => (box: Box, index: number) =>
    index === 2 ? { ...box, field: { ...box.field, ...change } } : box;

  it('should fit six boxes of which only the first is marked, the others called "Digit n"', () => {
    should(fit(6)).equal('fits');
    should(fit(4)).equal('fits');
    should(fit(8)).equal('fits');
  });

  it('should fit a keypad by type tel or number, and a first box that takes the whole code', () => {
    should(
      fit(6, (box, index) =>
        index === 0 ? box : { ...box, field: { ...box.field, inputmode: undefined, type: 'tel' } },
      ),
    ).equal('fits');
    should(
      fit(6, (box, index) => ({
        ...box,
        field: { ...box.field, inputmode: undefined, type: index === 3 ? 'number' : 'tel' },
      })),
    ).equal('fits');
    should(fit(6, (box, index) => (index === 0 ? { ...box, field: { ...box.field, maxlength: '6' } } : box))).equal(
      'fits',
    );
  });

  it('should leave to the owner a box in another form, a middle box with room for six, a password box or a box that is not numeric', () => {
    should(fit(6, edit({ formId: 'other' }))).equal('by_hand');
    should(fit(6, edit({ maxlength: '6' }))).equal('by_hand');
    should(fit(6, edit({ type: 'password' }))).equal('by_hand');
    should(fit(6, edit({ inputmode: undefined }))).equal('by_hand');
    should(fit(6, edit({ tag: 'textarea' }))).equal('by_hand');
  });

  it('should leave to the owner a split code of which no box is a code box, and a code of nine boxes', () => {
    should(
      fit(6, (box, index) => (index === 0 ? { ...box, field: { ...box.field, autocomplete: undefined } } : box)),
    ).equal('by_hand');
    should(fit(9)).equal('by_hand');
    should(fit(3)).equal('by_hand');
  });

  it('should leave to the owner a box that is hidden, unread or in another frame, and send a box of another address away', () => {
    const at = (change: Partial<Box>) => (box: Box, index: number) => (index === 2 ? { ...box, ...change } : box);
    should(fit(6, at({ visible: false }))).equal('by_hand');
    should(fit(6, at({ unread: true }))).equal('by_hand');
    should(fit(6, at({ frameId: 'frame-2' }))).equal('by_hand');
    // The first box that is not on the address decides: an earlier box that cannot be proved alone must not hide it.
    should(
      fit(6, (box, index) => (index === 1 ? { ...box, frameOrigin: 'https://elsewhere.example.net' } : box)),
    ).equal('elsewhere');
  });

  it('should judge a lone box as before: a marked one fits, and an unmarked one does not', () => {
    should(fit(1, box => box)).equal('fits');
    should(fit(1, box => ({ ...box, field: { ...box.field, autocomplete: undefined } }))).equal('by_hand');
  });
});

describe('VaultSignInRun: a step the owner does by hand is not a row that was sent', () => {
  it('should leave no row for a step answered by_hand, and show the person’s step alone', async () => {
    const t = build();
    t.holder.take('password', ORIGIN, SECRET);
    t.world.facts = { ...page(['password']), challenge: { provider: 'recaptcha' } };

    should(await t.run.step(stepOf('password'))).equal('by_hand');
    should(t.run.view().card.steps).eql([]);
    await t.run.person({ kind: 'person', origin: ORIGIN });

    should(t.run.view().card.steps.map(row => [row.kind, row.state])).eql([['person', 'now']]);
  });

  it('should drop the row of the step just asked when the drive says person, and keep nothing of it in the way', async () => {
    const t = build();
    const asked = t.run.step(stepOf('username'));
    await flush();
    should(t.run.view().card.steps.map(row => [row.kind, row.state])).eql([['username', 'now']]);
    await t.run.person({ kind: 'person', origin: ORIGIN });

    should(await asked).equal('moved');
    should(t.run.view().card.steps.map(row => [row.kind, row.state])).eql([['person', 'now']]);
    should(t.run.view().card.steps.some(row => row.kind === 'username')).equal(false);
  });

  it('should keep the rows of steps that were typed as done', async () => {
    const t = build();
    t.world.facts = page(['username']);
    const first = t.run.step(stepOf('username'));
    await flush();
    t.run.answer(new Map([['username', NAME]]));
    should(await first).equal('typed');
    await t.run.person({ kind: 'person', origin: ORIGIN });

    should(t.run.view().card.steps.map(row => [row.kind, row.state])).eql([
      ['username', 'done'],
      ['person', 'now'],
    ]);
  });
});
