import { it } from 'bun:test';
import should from 'should';
import { COACH_KIND_KEEP, WardenRequestCoach } from '../../daemon/lib/index.ts';
import { StateMachineMembers } from '../../daemon/adapters/state-store.ts';
import { ferretRequestCoachPorts } from '../../daemon/request-coach.ts';
import { wardenAsks } from '../support/asks.ts';

const REF = 'warden:request-coach-kind';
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
  let atLastHold: (() => Promise<void> | void) | undefined;
  let readHold = 0;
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
  let onTurnWrite: (() => Promise<void>) | undefined;
  let turnMemory = {};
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
            readHold = 0;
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
            readHold += 1;
            if (atLastHold !== undefined && readHold === 1 && state.machineNotices?.[REF] !== undefined) {
              const callback = atLastHold;
              atLastHold = undefined;
              await callback();
            }
            return held ? 'a person holds it' : undefined;
          },
          nudge: async (_id: string, message: string) => {
            sent.push(message);
            return 'sent';
          },
        } as never,
        {
          memory: {
            read: async () => turnMemory,
            write: async value => {
              turnMemory = value;
              const callback = onTurnWrite;
              onTurnWrite = undefined;
              await callback?.();
            },
          },
          kindMemory: new StateMachineMembers(statePort as never, REF, { strict: true }),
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
    whileCheckingFinalHold: (fn: typeof atLastHold) => {
      atLastHold = fn;
    },
    onTurnClaim: (fn: typeof onTurnWrite) => {
      onTurnWrite = fn;
    },
    seedKindMemory: (memory: unknown) => {
      state = { ...state, machineNotices: { [REF]: memory } };
    },
    kindMemory: () => state.machineNotices?.[REF],
  };
}

it('full why containing a question prevents coaching, and positive control names the reference', async () => {
  const f = fixture();
  await f.raise('Build passed', { why: 'Will you deploy it?' });
  await f.setup().look();
  should(f.sent).eql([]);
  const news = await f.raise('Patch shipped');
  await f.setup().look();
  should(f.sent).have.length(1);
  should(f.sent[0]).containEql(`^${news}`);
  should(f.sent[0]).containEql(`fy agenda dismiss ${news}`);
});

it('a direct owner instruction in the full reason is never coached as news', async () => {
  const f = fixture();
  await f.raise('Build passed', { why: 'Deploy this build to production before noon.' });
  await f.setup().look();
  should(f.sent).eql([]);
});

it('an explicit question in user-visible tabs is never coached as news', async () => {
  const f = fixture();
  const id = await f.raise('Build passed', {
    tabs: [{ name: 'Release', body: 'Which region should receive the rollout?' }],
  });
  const shown = await f.asks.child(id, 'tabs');
  should(shown.rows.map(row => row.body)).containEql('Which region should receive the rollout?');
  await f.setup().look();
  should(f.sent).eql([]);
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

it('work starting while the final hold check is pending still prevents delivery', async () => {
  const f = fixture();
  await f.raise('Build passed');
  let changed = false;
  f.whileCheckingFinalHold(() => {
    changed = true;
    f.working();
  });
  await f.setup().look();
  should(changed).be.true();
  should(f.sent).eql([]);
});

it('a missing ask raised at the claim is found despite the unchanged fleet snapshot', async () => {
  const f = fixture();
  f.freezeFleet();
  f.onTurnClaim(async () => {
    await f.raise('Choose release region?');
  });
  await f.setup().look();
  should(f.sent).eql([]);
});

it('an ask raised while the final hold check is pending still prevents a missing-ask nudge', async () => {
  const f = fixture();
  f.freezeFleet();
  let opened: string | undefined;
  f.onTurnClaim(async () => {
    f.seedKindMemory({});
    f.whileCheckingFinalHold(async () => {
      opened = await f.raise('Choose release region?');
    });
  });
  await f.setup().look();
  should(opened).not.be.undefined();
  should(f.sent).eql([]);
});

it('newer news behind oldest actual question is found and told once even after restart', async () => {
  const f = fixture();
  await f.raise('Which release region?');
  await f.setup().look();
  should(f.sent).eql([]);
  const id = await f.raise('Patch shipped');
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
        { kind: 'reply', title: 'Patch shipped', why: 'For the record.', raisedBy: 'agent', from },
        { requestId: `full-${index}`, by: from },
      );
    entries[id] = ['claimed'];
  }
  await f.raise('Build passed');
  f.seedKindMemory(entries);
  await f.setup().look();
  should(f.sent).eql([]);
  should(f.kindMemory()).eql(entries);
  f.seedKindMemory({ A1: 17 });
  await f.setup().look();
  should(f.sent).eql([]);
});

it('a claim for a nudge that never happened does not permanently silence that ask', async () => {
  const f = fixture();
  const original = await f.raise('Build passed');
  let another: string | undefined;
  f.onAskClaim(async () => {
    another = await f.raise('Patch shipped');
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
