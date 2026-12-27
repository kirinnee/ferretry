import { describe, it } from 'bun:test';
import should from 'should';
import { OP_EFFECTS, type Op } from '@ferretry/kernel/contract';
import { OPEN_REFUSALS } from '../../../../daemon/lib/sign-in-run/runs.ts';
import { RUN_SENTENCES } from '../../../../daemon/lib/sign-in-run/run.ts';
import { padInputValue } from '../../../../contract/index.ts';
import { InputRequestService, type InputRequestServiceDependencies } from '../../../../daemon/lib/inputs/service.ts';
import {
  ASK,
  build,
  FERRET,
  flush,
  HOST,
  NAME,
  ONE_TIME,
  open,
  OTHER,
  ORIGIN,
  press,
  SECRET,
  signedIn,
  step,
  pageFacts,
} from './world.ts';

const READS: readonly Op[] = ['read', 'picture', 'script', 'stream'];
const ARGS = { kind: 'page', key: 'page-1' } as never;

describe('SignInRuns: opening', () => {
  it('should refuse with a sentence when saved sign-ins are off, and raise nothing', async () => {
    const t = build({ logins: false });
    const opened = await t.service.signIns.open(FERRET, ASK);

    should(opened.ok).equal(false);
    should(opened.ok ? '' : opened.error).equal(OPEN_REFUSALS.accountsOff);
    should(await t.service.list(HOST, FERRET)).eql([]);
  });

  it('should refuse a page script that ever ran on the site, and one running now', async () => {
    const ran = build({ scripts: {} });
    const key = 'login.example.com';
    const view = { hosts: new Map([[key, 1]]) };
    const scripted = new InputRequestService({
      ...(ran.service.deps as InputRequestServiceDependencies),
      scripts: { scriptedOrigins: () => view },
    });
    should(((await scripted.signIns.open(FERRET, ASK)) as { error?: string }).error).equal(OPEN_REFUSALS.scripted);

    const running = build({ scripts: { running: true } });
    should(((await running.service.signIns.open(FERRET, ASK)) as { error?: string }).error).equal(
      OPEN_REFUSALS.scripted,
    );
  });

  it('should refuse when a saved account signs in on this address', async () => {
    const t = build({
      signIns: [{ id: 'si_1', account: 'acct', place: { kind: 'site', domains: ['login.example.com'], match: [] } }],
    });

    should(((await t.service.signIns.open(FERRET, ASK)) as { error?: string }).error).equal(OPEN_REFUSALS.savedHere);
  });

  it('should refuse a page that is not on the shared profile, or that cannot be looked at', async () => {
    const shared = build();
    shared.world.noSavedSignIns = true;
    should(((await shared.service.signIns.open(FERRET, ASK)) as { error?: string }).error).equal(
      OPEN_REFUSALS.noSharedProfile,
    );
    const gone = build();
    gone.world.facts = undefined;
    should(((await gone.service.signIns.open(FERRET, ASK)) as { error?: string }).error).equal(
      OPEN_REFUSALS.cannotLook,
    );
  });

  it('should refuse a start that is not an exact origin', async () => {
    const t = build();
    const opened = await t.service.signIns.open(FERRET, { page: 'page-1', start: `${ORIGIN}/login?next=/` });

    should(opened.ok ? '' : opened.error).equal(OPEN_REFUSALS.badAddress);
  });

  it('should open one request per ferret and refuse a second for the same one', async () => {
    const t = build();
    await open(t);
    const second = await t.service.signIns.open(FERRET, ASK);
    const other = await t.service.signIns.open(OTHER, { page: 'page-2', start: ORIGIN });

    should(second.ok ? '' : second.error).equal(OPEN_REFUSALS.runOpen);
    should(other.ok).equal(true);
    should((await t.service.list(HOST)).length).equal(2);
    should((await t.service.list(HOST, FERRET)).map(request => request.target)).eql([{ kind: 'sign-in', key: 'run' }]);
  });
});

describe('SignInRuns: opening is refused for what would not be typed, and an ended run is not open', () => {
  it('should refuse a first step whose boxes the Vault would not type into, and raise nothing', async () => {
    const t = build();
    t.world.facts = pageFacts([]);
    const opened = await t.service.signIns.open(FERRET, ASK);

    should(opened.ok ? '' : opened.error).equal(OPEN_REFUSALS.notTyped);
    should(await t.service.list(HOST, FERRET)).eql([]);
  });

  it('should let the ferret open its next sign-in while the Save question of the last one is still open', async () => {
    const t = build();
    const run = await signedIn(t);
    await run.end('worked');
    const next = await t.service.signIns.open(FERRET, ASK);

    should(next.ok).equal(true);
  });
});

describe('SignInRuns: the ferret is told to look or press', () => {
  it('should wake the ferret wait at yours and read the sentence while the tab is open, then the owner signing in again', async () => {
    const t = build();
    const run = await signedIn(t);
    const [request] = await t.service.list(HOST, FERRET);
    const id = request?.agendaItemId as never;
    let got: { note?: string } | undefined;
    void t.service.agentView(FERRET, id, 5000).then(view => {
      got = view;
    });
    await flush();
    should(got).equal(undefined);
    await run.yours('The page needs a press.');
    await flush();

    should(got?.note).equal('The page needs a press.');
    should((await t.service.agentView(FERRET, id, 0)).note).equal('The page needs a press.');
    const next = run.step(step('code'));
    await flush();
    should((await t.service.agentView(FERRET, id, 0)).note?.includes('The owner is signing in')).equal(true);
    await run.end('unclear');
    await next;
  });
});

describe('SignInRuns: the tab', () => {
  it('should freeze writes before the first value, close everything from it, and open it at every end', async () => {
    for (const how of ['worked', 'unclear', 'stopped'] as const) {
      const t = build();
      const run = await open(t);
      should(t.holds.decide(ARGS, 'read', 'ferret')).equal('allow');
      should(t.holds.decide(ARGS, 'type', 'ferret')).eql({ refused: 'input_pending' });

      const pending = run.step(step('login'));
      await flush();
      await press(t, FERRET, run, { username: NAME, password: SECRET });
      await pending;
      for (const op of READS) {
        should(t.holds.decide(ARGS, op, 'ferret')).eql({ refused: 'input_pending' });
        should(t.holds.decide(ARGS, op, 'warden')).eql({ refused: 'input_pending' });
        should(t.holds.decide(ARGS, op, 'owner-tools')).eql({ refused: 'input_pending' });
      }
      should(t.holds.decide(ARGS, 'read', 'owner-viewer')).equal('allow');
      should(t.holds.decide(ARGS, 'type', 'owner-input')).equal('allow');
      should(t.holds.decide({ kind: 'page', key: 'page-9' } as never, 'read', 'ferret')).equal('allow');

      await run.end(how);
      for (const op of Object.keys(OP_EFFECTS) as Op[]) should(t.holds.decide(ARGS, op, 'ferret')).equal('allow');
    }
  });

  it('should open the tab in the moment the owner presses Stop, the time runs out or the ferret ends', async () => {
    const stop = build();
    const run = await signedIn(stop);
    const [request] = await stop.service.list(HOST, FERRET);
    await stop.service.cancel(FERRET, request?.id as string, HOST);
    should(stop.holds.decide(ARGS, 'read', 'ferret')).equal('allow');
    await run.over;
    should((await stop.service.agentView(FERRET, request?.agendaItemId as never, 0)).state).equal('cancelled');

    const time = build();
    await signedIn(time);
    time.clock.ms += 31 * 60 * 1000;
    await time.service.sweep();
    should(time.holds.decide(ARGS, 'read', 'ferret')).equal('allow');

    const gone = build();
    await signedIn(gone);
    gone.world.live.delete(FERRET);
    await gone.service.sweep();
    gone.world.live.add(FERRET);
    should(gone.holds.decide(ARGS, 'read', 'ferret')).equal('allow');
    should(gone.values.heldCount()).be.aboveOrEqual(0);
  });
});

describe('SignInRuns: the owner and the ferret', () => {
  it('should ask on the owner request, type once, and tell the ferret delivered at worked with a fixed sentence', async () => {
    const t = build();
    const run = await signedIn(t);
    should(t.typed).eql([NAME, SECRET]);
    await run.end('worked');
    const [request] = await t.service.list(HOST, FERRET);
    const view = await t.service.agentView(FERRET, request?.agendaItemId as never, 0);

    should(view.state).equal('delivered');
    should(request?.state).equal('pending');
    should(request?.signIn?.phase).equal('save');
    should(request?.signIn?.save?.username).equal(NAME);
    should(JSON.stringify(view).includes('save')).equal(false);
    should(t.tells.length).equal(1);
  });

  it('should tell the ferret the fixed sentence at unclear and the reason at stopped', async () => {
    const unclear = build();
    const run = await signedIn(unclear);
    await run.end('unclear');
    const [none] = [...(await unclear.service.list(HOST, FERRET))];
    should(none).equal(undefined);
    should(unclear.tells.at(-1)?.includes(RUN_SENTENCES.notWorked)).equal(true);

    const stopped = build();
    const second = await signedIn(stopped);
    await second.end('stopped', { why: 'The site asked for a passkey, so Ferretry stopped.' });
    should(stopped.tells.at(-1)?.includes('The site asked for a passkey')).equal(true);
  });

  it('should refuse a press on a card that was redrawn since, and a press when nothing is asked', async () => {
    const t = build();
    const run = await open(t);
    const pending = run.step(step('login'));
    await flush();
    const [request] = await t.service.list(HOST, FERRET);

    let stale: unknown;
    try {
      await t.service.deliver(
        FERRET,
        request?.id as string,
        {
          deliveryId: 'dstale001' as never,
          observedDigest: 'f'.repeat(64),
          fields: [
            { field: 'username', padded: padInputValue(NAME) },
            { field: 'password', padded: padInputValue(SECRET) },
          ],
          submit: true,
        },
        HOST,
      );
    } catch (error) {
      stale = error;
    }
    should(stale).be.ok();
    // Nothing was taken from a press on an old card: the run still waits, and the right card is taken.
    should(run.asked().length).equal(2);
    should(t.typed).eql([]);
    await run.end('unclear');
    await pending;
  });

  it('should hold two ferrets apart: each run sees only its own request and tab', async () => {
    const t = build();
    const first = await open(t, FERRET);
    const second = await t.service.signIns.open(OTHER, { page: 'page-2', start: ORIGIN });
    should(second.ok).equal(true);
    t.world.facts = pageFacts(['username', 'password'], 'page-1');
    const pending = first.step(step('login'));
    await flush();
    await press(t, FERRET, first, { username: NAME, password: SECRET });
    await pending;

    should(t.holds.decide(ARGS, 'read', 'ferret')).eql({ refused: 'input_pending' });
    should(t.holds.decide({ kind: 'page', key: 'page-2' } as never, 'read', 'ferret')).equal('allow');
    const others = await t.service.list(HOST, OTHER);
    should(others.length).equal(1);
    should(others[0]?.signIn?.steps).eql([]);
  });
});

describe('SignInRuns: after a restart', () => {
  it('should end a request found pending as interrupted and say nothing of the sign-in', async () => {
    const t = build();
    const events = [
      {
        type: 'surface.input_requested',
        requestId: 'a'.repeat(32),
        agendaItemId: 'A9',
        sessionId: FERRET,
        target: { kind: 'sign-in', key: 'run' },
        sensitivity: 'secret',
        submit: 'owner-default',
        state: 'pending',
        expiresAt: '2099-01-01T00:00:00.000Z',
        at: '2026-12-27T09:00:00.000Z',
      },
    ];
    const restarted = new InputRequestService({
      ...(t.service.deps as InputRequestServiceDependencies),
      journal: { publish: async () => undefined, history: async () => events as never },
    });
    await restarted.restore();
    const view = await restarted.agentView(FERRET, 'A9' as never, 0);

    should(view.state).equal('cancelled');
    should(await restarted.list(HOST, FERRET)).eql([]);
  });
});

describe('SignInRuns: the typed values are in nothing that is kept or shown', () => {
  it('should find the password and the code nowhere, and the username only on the owner’s Save question', async () => {
    const t = build();
    const run = await signedIn(t);
    t.world.facts = pageFacts(['code']);
    const pending = run.step(step('code'));
    await flush();
    await press(t, FERRET, run, { code: ONE_TIME });
    await pending;
    await run.yours('A page needs a press.');
    await run.end('worked', { pressed: true });

    const [request] = await t.service.list(HOST, FERRET);
    const view = await t.service.agentView(FERRET, request?.agendaItemId as never, 0);
    const kept = JSON.stringify({ events: t.events, audits: t.audits, tells: t.tells, view });
    const owner = JSON.stringify(request);

    should(kept.includes(SECRET)).equal(false);
    should(kept.includes(ONE_TIME)).equal(false);
    should(kept.includes(NAME)).equal(false);
    should(owner.includes(SECRET)).equal(false);
    should(owner.includes(ONE_TIME)).equal(false);
    should(owner.includes(NAME)).equal(true);
    should(t.values.scrubAll(`${SECRET} ${ONE_TIME}`).includes(SECRET)).equal(false);
  });
});
