import { it } from 'bun:test';
import should from 'should';
import { COACH_KIND_KEEP, WardenRequestCoach } from '../../daemon/lib/index.ts';
import { StateMachineMembers } from '../../daemon/adapters/state-store.ts';
import { ferretRequestCoachPorts } from '../../daemon/request-coach.ts';
import { wardenAsks } from '../support/asks.ts';

const REF = 'warden:request-coach';
const FERRET = 'test-ferret';
const AT = '2026-12-19T20:00:00Z';

function fixture() {
  const { store, asks } = wardenAsks();
  const sent: string[] = [];
  let state: { format: number; machineNotices?: Record<string, unknown> } = { format: 1 };
  let overrideFleet = false;
  let rawState = 'idle';
  let held = false;
  let afterClaim: (() => Promise<void> | void) | undefined;
  let view = { state: { status: 'running', turnState: 'your-turn', turnStateAt: AT } };
  const statePort = {
    read: async () => ({ ok: true, value: state }),
    update: async (_key: unknown, edit: (input: unknown) => Record<string, unknown>) => {
      const old = state.machineNotices?.[REF];
      state = edit(state) as typeof state;
      if (state.machineNotices?.[REF] !== old && afterClaim !== undefined) {
        const callback = afterClaim;
        afterClaim = undefined;
        await callback();
      }
      return { ok: true, value: state };
    },
  };
  /** The memory the coach holds: ONE store for the turns and the told asks, over the real state adapter. */
  const memory = new StateMachineMembers(statePort as never, REF, { strict: true });
  let failNextWrite: Error | undefined;
  const setup = () =>
    new WardenRequestCoach(
      ferretRequestCoachPorts(
        {
          asks,
          ferrets: { get: async () => ({ state: rawState }) },
          conversation: {
            transcriptEvents: async () => ({
              ok: true,
              value: { events: [{ kind: 'message', role: 'assistant', text: 'Will you deploy this build?' }] },
            }),
          },
          fleet: async () => {
            if (!overrideFleet) {
              const { rows } = await asks.find({ in: 'machine', state: ['open'] });
              view =
                rows.length === 0
                  ? { state: { status: 'running', turnState: 'your-turn', turnStateAt: AT } }
                  : { state: { status: 'awaiting_question', turnState: 'needs-input', turnStateAt: AT } };
            }
            return [{ config: { id: FERRET, mode: 'auto' }, ...view }];
          },
          allowed: async () => true,
          ownerHold: async () => {
            return held ? 'a person holds it' : undefined;
          },
          nudge: async (_id: string, message: string) => {
            sent.push(message);
            return 'sent';
          },
        } as never,
        {
          memory: {
            read: async () => await memory.read(),
            write: async value => {
              if (failNextWrite !== undefined) {
                const failure = failNextWrite;
                failNextWrite = undefined;
                throw failure;
              }
              await memory.write(value);
            },
          },
          record: () => {},
          nowMs: () => Date.parse(AT) + 60_000,
        },
      ),
    );
  let raiseCount = 0;
  const raise = async (title: string, extra: Record<string, unknown> = {}) =>
    await store
      .view(FERRET)
      .raise(
        { kind: 'reply', title, why: 'For the record.', raisedBy: 'agent', from: FERRET, ...extra },
        { requestId: `review-${++raiseCount}` },
      );
  return {
    setup,
    sent,
    raise,
    asks,
    store,
    freezeFleet: () => {
      overrideFleet = true;
    },
    working: () => {
      rawState = 'working';
    },
    idle: () => {
      rawState = 'idle';
    },
    ownerTakesScreen: () => {
      held = true;
    },
    onAskClaim: (fn: typeof afterClaim) => {
      afterClaim = fn;
    },
    failNextWrite: (message: string) => {
      failNextWrite = new Error(message);
    },
    seedMemory: (memory: unknown) => {
      state = { ...state, machineNotices: { [REF]: memory } };
    },
    memory: () => state.machineNotices?.[REF],
  };
}

it('a question in the full reason prevents coaching, and the positive control names the reference', async () => {
  const f = fixture();
  await f.raise('Build passed', { why: 'Will you deploy it?' });
  await f.setup().look();
  should(f.sent).eql([]);
  const news = await f.raise('Tests passed');
  await f.setup().look();
  should(f.sent).have.length(1);
  should(f.sent[0]).containEql(`^${news}`);
  should(f.sent[0]).containEql(`fy agenda dismiss ${news}`);
});

it('a lone news ask is told once, naming the reference', async () => {
  const f = fixture();
  const news = await f.raise('Build passed');
  await f.setup().look();
  should(f.sent).have.length(1);
  should(f.sent[0]).containEql(`^${news}`);
  should(f.sent[0]).containEql(`fy agenda dismiss ${news}`);
});

it('real owner asks wearing a news title are never coached: an instruction, a restart, a question in a tab or a tab title', async () => {
  const cases: readonly [string, Record<string, unknown>][] = [
    ['an instruction in the reason', { why: 'Deploy this build to production before noon.' }],
    ['a plain imperative in the reason', { why: 'Restart Postgres.' }],
    ['a question in a tab body', { tabs: [{ name: 'Release', body: 'Which region should receive the rollout?' }] }],
    ['a question in a tab title, innocent body', { tabs: [{ name: 'Which region?', body: 'For the record.' }] }],
    ['an innocent tab', { tabs: [{ name: 'Notes', body: 'For the record.' }] }],
  ];
  for (const [label, extra] of cases) {
    const f = fixture();
    const id = await f.raise('Build passed', extra);
    if (extra.tabs !== undefined) {
      const shown = await f.asks.child(id, 'tabs');
      should(shown.rows.length).be.above(0);
    }
    await f.setup().look();
    should([label, f.sent]).eql([label, []]);
  }
});

it('an ask that already holds a raiser message is never coached, even with a closed title and a closed reason', async () => {
  for (const [title, why] of [
    ['Build passed', 'The build passed'],
    ['Build passed', 'For the record.'],
    ['Tests passed', 'FYI'],
  ] as const) {
    const f = fixture();
    await f.raise(title, { why });
    // The Asks stub keeps no message page, so the raiser's message is read through the same `child` the coach calls.
    const child = f.asks.child.bind(f.asks) as (ref: string, which: string, query?: unknown) => Promise<unknown>;
    (f.asks as { child: unknown }).child = async (ref: string, which: string, query?: unknown) =>
      which === 'messages'
        ? { rows: [{ seq: 1, who: FERRET, text: 'Which region should receive the rollout?', at: AT }], next: null }
        : await child(ref, which, query);
    await f.setup().look();
    should([title, why, f.sent]).eql([title, why, []]);
  }
});

it('the reviewers’ round-4 free-text reasons are never coached, and the exact restated reason is', async () => {
  for (const why of [
    'The build passed. Sign the attestation.',
    'The completed build requires a signature.',
    'The build is green, awaiting a signature.',
  ]) {
    const f = fixture();
    await f.raise('Build passed', { why });
    await f.setup().look();
    should([why, f.sent]).eql([why, []]);
  }
  const f = fixture();
  const news = await f.raise('Build passed', { why: 'The build passed' });
  await f.setup().look();
  should(f.sent).have.length(1);
  should(f.sent[0]).containEql(`^${news}`);
});

it('raw work masked by fleet status, work at the claim, and an owner hold at the claim all prevent delivery', async () => {
  for (const change of ['already working', 'starts working', 'owner holds'] as const) {
    const f = fixture();
    await f.raise('Build passed');
    if (change === 'already working') f.working();
    if (change === 'starts working') f.onAskClaim(f.working);
    if (change === 'owner holds') f.onAskClaim(f.ownerTakesScreen);
    await f.setup().look();
    should(f.sent).eql([]);
  }
});

it('a hold opened during the second ask show (the final ask re-read) is NOT delivered', async () => {
  const f = fixture();
  await f.raise('Build passed');
  let reads = 0;
  const show = f.asks.show.bind(f.asks);
  f.asks.show = async id => {
    if (++reads === 2) f.ownerTakesScreen();
    return await show(id);
  };
  await f.setup().look();
  should(reads).equal(2);
  should(f.sent).eql([]);
});

it('a missing ask raised at the claim is found despite the unchanged fleet snapshot', async () => {
  const f = fixture();
  f.freezeFleet();
  f.onAskClaim(async () => {
    await f.raise('Choose release region?');
  });
  await f.setup().look();
  should(f.sent).eql([]);
});

it('newer news behind the oldest actual question is found and told once even after restart', async () => {
  const f = fixture();
  await f.raise('Which release region?');
  await f.setup().look();
  should(f.sent).eql([]);
  const id = await f.raise('Build passed');
  await f.setup().look();
  await f.setup().look();
  should(f.sent).have.length(1);
  should(f.sent[0]).containEql(`^${id}`);
});

it('one full memory of open asks is preserved, and malformed memory refuses the coach', async () => {
  const f = fixture();
  const entries: Record<string, string[]> = {};
  for (let index = 0; index < COACH_KIND_KEEP; index += 1) {
    // The ask store caps each ferret; populate the fleet board with distinct raisers.
    const from = `ferret-${index}`;
    const id = await f.store
      .view(from)
      .raise(
        { kind: 'reply', title: 'Build passed', why: 'For the record.', raisedBy: 'agent', from },
        { requestId: `full-${index}`, by: from },
      );
    entries[`ask:${id}`] = ['claimed'];
  }
  await f.raise('Build passed');
  f.seedMemory(entries);
  await f.setup().look();
  should(f.sent).eql([]);
  should(f.memory()).eql(entries);
  f.seedMemory({ 'ask:A1': 17 });
  await f.setup().look();
  should(f.sent).eql([]);
});

it('a claim for a nudge that never happened does not permanently silence that ask', async () => {
  const f = fixture();
  const original = await f.raise('Build passed');
  let another: string | undefined;
  f.onAskClaim(async () => {
    another = await f.raise('Tests passed');
  });
  const coach = f.setup();
  await coach.look();
  should(f.sent).eql([]);
  if (another === undefined) throw new Error('second ask was not raised');
  await f.store.view(FERRET).close(another as never, { reason: 'withdrawn' }, { requestId: 'withdraw-second' });
  await coach.look();
  should(f.sent).have.length(1);
  should(f.sent[0]).containEql(`^${original}`);
});

it('one transient failure of the claim write leaves nothing claimed, so the ask is told on the next look', async () => {
  const f = fixture();
  const id = await f.raise('Build passed');
  f.failNextWrite('transient failure saving the memory');
  const coach = f.setup();
  const first = await coach.look();
  should(first.coached).eql([]);
  should(f.sent).eql([]);
  // One write per claim: the failed one committed nothing, so the ask is not silenced.
  should(f.memory() ?? {}).eql({});
  const second = await coach.look();
  should(second.coached).eql([FERRET]);
  should(f.sent).have.length(1);
  should(f.sent[0]).containEql(id);
  should(f.memory()).eql({ [`ask:${id}`]: ['claimed'] });
});
