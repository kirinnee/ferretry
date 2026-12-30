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
  type Built,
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

describe('SignInRuns: every open page hears of the request', () => {
  /** What the list held each time it was announced: the phase of the one request, or `none`. */
  const heard = (t: Built) => {
    const phases: string[] = [];
    const service: InputRequestService = new InputRequestService({
      ...(t.service.deps as InputRequestServiceDependencies),
      changed: () => void phases.push([...service.held.values()][0]?.request.signIn?.phase ?? 'none'),
    });
    return { service, phases };
  };

  it('should be announced when the list holds it, not before', async () => {
    const { service, phases } = heard(build());

    const opened = await service.signIns.open(FERRET, ASK);

    should(opened.ok).equal(true);
    should(phases.length).be.aboveOrEqual(1);
    should(phases).not.containEql('none');
  });

  it('should be announced again when its card goes on to ask', async () => {
    const { service, phases } = heard(build());
    const opened = await service.signIns.open(FERRET, ASK);
    if (!opened.ok) throw new Error(opened.error);
    phases.length = 0;

    void opened.value.step(ASK.first);
    await flush();

    should(phases).containEql('ask');
  });
});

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
    const opened = await t.service.signIns.open(FERRET, { ...ASK, start: `${ORIGIN}/login?next=/` });

    should(opened.ok ? '' : opened.error).equal(OPEN_REFUSALS.badAddress);
  });

  it('should open one request per ferret and refuse a second for the same one', async () => {
    const t = build();
    await open(t);
    const second = await t.service.signIns.open(FERRET, ASK);
    const other = await t.service.signIns.open(OTHER, { ...ASK, page: 'page-2' });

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
    const second = await t.service.signIns.open(OTHER, { ...ASK, page: 'page-2' });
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

describe('SignInRuns: the Save question', () => {
  const saveBody = (choice: 'save' | 'not_now') => ({ choice }) as const;
  const worked = async (t: Built, texts = { username: NAME, password: SECRET }) => {
    const run = await open(t);
    const pending = run.step(step('login'));
    await flush();
    await press(t, FERRET, run, texts);
    await pending;
    await run.end('worked');
    const [request] = await t.service.list(HOST, FERRET);
    return { run, id: request?.id as string };
  };

  it('should keep a new account at the password address once, say so, end the request and open the tab', async () => {
    const t = build();
    const { id } = await worked(t);
    const result = await t.service.saveSignIn(FERRET, id, saveBody('save'), HOST);

    should(result.saved).equal(true);
    should(t.saves.length).equal(1);
    should(t.saves[0]?.match).equal('login.example.com');
    should(t.saves[0]?.mode).equal('new');
    should(t.saves[0]?.fields).eql({ password: SECRET, username: NAME });
    should(await t.service.list(HOST, FERRET)).eql([]);
    should(t.holds.decide(ARGS, 'read', 'ferret')).equal('allow');
    // Kept as a change to the secret store: names and fields only.
    should(JSON.stringify(t.audits).includes(SECRET)).equal(false);
    should(t.audits.length).be.aboveOrEqual(2);
  });

  it('should refuse a second Save, and a Save after the time, and keep nothing twice', async () => {
    const t = build();
    const { id } = await worked(t);
    await t.service.saveSignIn(FERRET, id, saveBody('save'), HOST);
    let again: unknown;
    try {
      await t.service.saveSignIn(FERRET, id, saveBody('save'), HOST);
    } catch (error) {
      again = error;
    }
    should(again).be.ok();
    should(t.saves.length).equal(1);

    const late = build();
    const second = await worked(late);
    late.clock.ms += 31 * 60 * 1000;
    await late.service.sweep();
    let after: unknown;
    try {
      await late.service.saveSignIn(FERRET, second.id, saveBody('save'), HOST);
    } catch (error) {
      after = error;
    }
    should(after).be.ok();
    should(late.saves).eql([]);
  });

  it('should keep the account once when the owner presses Save twice at the same moment', async () => {
    const t = build();
    const { id } = await worked(t);
    const both = await Promise.allSettled([
      t.service.saveSignIn(FERRET, id, saveBody('save'), HOST),
      t.service.saveSignIn(FERRET, id, saveBody('save'), HOST),
    ]);

    should(both.map(each => each.status).sort()).eql(['fulfilled', 'rejected']);
    should(t.saves.length).equal(1);
  });

  it('should keep nothing for not now and say so', async () => {
    const t = build();
    const { id } = await worked(t);
    const result = await t.service.saveSignIn(FERRET, id, saveBody('not_now'), HOST);

    should(result).eql({ saved: false, sentence: 'Nothing was saved.' });
    should(t.saves).eql([]);
    should(await t.service.list(HOST, FERRET)).eql([]);
  });

  it('should not offer a password shorter than the minimum, and keep nothing', async () => {
    const t = build();
    const run = await open(t);
    const pending = run.step(step('login'));
    await flush();
    await press(t, FERRET, run, { username: NAME, password: 'short1' });
    await pending;
    await run.end('worked');

    should(await t.service.list(HOST, FERRET)).eql([]);
    should(t.saves).eql([]);
  });

  it('should update the account of that username that already signs in at the password address, and add the username address', async () => {
    const accounts = [
      { id: 'WORK_SAM', label: 'Work', username: NAME, fields: { username: true, password: true }, factors: [] },
    ];
    const signIns = [
      { id: 'si_1', account: 'WORK_SAM', place: { kind: 'site', domains: ['accounts.example.com'], match: [] } },
    ];
    const t = build({ accounts, signIns });
    const run = await open(t);
    const first = run.step(step('username'));
    await flush();
    await press(t, FERRET, run, { username: NAME });
    await first;
    t.world.facts = pageFacts(['password'], 'page-1', 'https://accounts.example.com');
    const second = run.step(step('password', 'https://accounts.example.com'));
    await flush();
    await press(t, FERRET, run, { password: SECRET });
    await second;
    await run.end('worked', { oneSite: true });
    const [request] = await t.service.list(HOST, FERRET);
    const result = await t.service.saveSignIn(FERRET, request?.id as string, saveBody('save'), HOST);

    should(result.saved).equal(true);
    should(t.saves.map(save => [save.id, save.match, save.mode])).eql([
      ['WORK_SAM', 'accounts.example.com', 'update'],
      ['WORK_SAM', 'login.example.com', 'update'],
    ]);
    should(t.saves[1]?.fields).eql({});
  });
});

describe('SignInRuns: the way reaches Accounts through the real hook', () => {
  const codeStepAfterLogin = async (t: Built) => {
    const run = await open(t);
    const login = run.step(step('login'));
    await flush();
    await press(t, FERRET, run, { username: NAME, password: SECRET });
    await login;
    t.world.facts = pageFacts(['code']);
    const code = run.step(step('code'));
    await flush();
    await press(t, FERRET, run, { code: ONE_TIME });
    await code;
    return run;
  };

  it('should hand the provider the start, the addresses and the kinds of a sign-in that worked, and nothing else', async () => {
    const t = build({ hook: { way: 'none' } });
    const run = await signedIn(t);
    await run.end('worked');

    should(t.keptWays).eql([{ start: ORIGIN, steps: [{ origin: ORIGIN, kind: 'login' }] }]);
    const sent = JSON.stringify(t.keptWays);
    for (const value of [NAME, SECRET, ONE_TIME]) should(sent.includes(value)).equal(false);
  });

  it('should keep where a code comes from, from the Save answer, with the way the provider holds', async () => {
    const t = build({ hook: { way: 'kept' } });
    const run = await codeStepAfterLogin(t);
    await run.end('worked');
    const [request] = await t.service.list(HOST, FERRET);
    should(request?.signIn?.save?.askCodeFrom).equal(true);
    await t.service.saveSignIn(FERRET, request?.id as string, { choice: 'not_now', codeFrom: 'app' }, HOST);

    const last = t.keptWays.at(-1) as { steps: { kind: string; codeFrom?: string }[] };
    should(last.steps.map(each => [each.kind, each.codeFrom])).eql([
      ['login', undefined],
      ['code', 'app'],
    ]);
  });

  it('should read a way the provider answers for another start as no way', async () => {
    const t = build({ hook: { way: 'other' } });
    const run = await codeStepAfterLogin(t);
    await run.end('worked');
    const [request] = await t.service.list(HOST, FERRET);

    // The other site's way says where its code comes from; it is not this site's, so this site's code is still asked about.
    should(request?.signIn?.save?.askCodeFrom).equal(true);
  });

  it('should end a sign-in that worked without a way when the provider has none or answers something unreadable', async () => {
    for (const hook of [{ way: 'broken' as const }, { way: 'none' as const, keepWay: false }]) {
      const t = build({ hook });
      const run = await signedIn(t);
      await run.end('worked');
      const [request] = await t.service.list(HOST, FERRET);

      should(request?.signIn?.phase).equal('save');
    }
  });

  it('should say saved but only for the password address when the username address cannot be added', async () => {
    const accounts = [
      { id: 'WORK_SAM', label: 'Work', username: NAME, fields: { username: true, password: true }, factors: [] },
    ];
    const signIns = [
      { id: 'si_1', account: 'WORK_SAM', place: { kind: 'site', domains: ['accounts.example.com'], match: [] } },
    ];
    const t = build({ accounts, signIns, failSecondSave: true });
    const run = await open(t);
    const first = run.step(step('username'));
    await flush();
    await press(t, FERRET, run, { username: NAME });
    await first;
    t.world.facts = pageFacts(['password'], 'page-1', 'https://accounts.example.com');
    const second = run.step(step('password', 'https://accounts.example.com'));
    await flush();
    await press(t, FERRET, run, { password: SECRET });
    await second;
    await run.end('worked', { oneSite: true });
    const [request] = await t.service.list(HOST, FERRET);
    const result = await t.service.saveSignIn(FERRET, request?.id as string, { choice: 'save' }, HOST);

    should(result).eql({ saved: true, sentence: 'Saved, but only for accounts.example.com.' });
    should(t.audits.length).be.aboveOrEqual(2);
  });
});

describe('SignInRuns: two addresses, a changed password, an unanswered page', () => {
  const accounts = [
    { id: 'WORK_SAM', label: 'Work', username: NAME, fields: { username: true, password: true }, factors: [] },
  ];
  const signIns = [
    { id: 'si_1', account: 'WORK_SAM', place: { kind: 'site', domains: ['accounts.example.com'], match: [] } },
  ];
  /** The name typed at the default address, the password at another one. */
  const nameThenPassword = async (t: Built) => {
    const run = await open(t);
    const first = run.step(step('username'));
    await flush();
    await press(t, FERRET, run, { username: NAME });
    await first;
    t.world.facts = pageFacts(['password'], 'page-1', 'https://accounts.example.com');
    const second = run.step(step('password', 'https://accounts.example.com'));
    await flush();
    await press(t, FERRET, run, { password: SECRET });
    await second;
    return run;
  };
  const saveIt = async (t: Built) => {
    const [request] = await t.service.list(HOST, FERRET);
    return await t.service.saveSignIn(FERRET, request?.id as string, { choice: 'save' }, HOST);
  };

  it('should add the username address to the account only when Browsers says it is one site', async () => {
    const together = build({ accounts, signIns });
    await (await nameThenPassword(together)).end('worked', { oneSite: true });
    await saveIt(together);
    should(together.saves.map(save => save.match)).eql(['accounts.example.com', new URL(ORIGIN).host]);

    const apart = build({ accounts, signIns });
    await (await nameThenPassword(apart)).end('worked');
    await saveIt(apart);
    should(apart.saves.map(save => save.match)).eql(['accounts.example.com']);
  });

  it('should say the password of the account was changed when an account that is there is saved over', async () => {
    const t = build({ accounts, signIns });
    await (await nameThenPassword(t)).end('worked', { oneSite: true });

    should(await saveIt(t)).eql({ saved: true, sentence: 'The password of Work was changed.' });
  });

  it('should say Saved for an account that is new', async () => {
    const t = build();
    await (await signedIn(t)).end('worked');

    should((await saveIt(t)).sentence).equal('Saved. Ferretry will ask you before it signs in with it.');
  });

  it('should open the tab after two seconds at most when the page does not answer the clear', async () => {
    const waits: number[] = [];
    const fire: (() => void)[] = [];
    const t = build({
      clear: async () => await new Promise(() => undefined),
      timers: {
        after: async ms => {
          waits.push(ms);
          if (ms === 2000) await new Promise<void>(resolve => void fire.push(resolve));
          else await new Promise<void>(() => undefined);
        },
      },
    });
    const run = await signedIn(t);
    const ending = run.end('stopped');
    await flush();

    should(t.holds.decide(ARGS, 'type', 'ferret')).eql({ refused: 'input_pending' });
    should(waits.includes(2000)).equal(true);
    for (const release of fire) release();
    await ending;

    should(t.holds.decide(ARGS, 'type', 'ferret')).equal('allow');
  });
});

describe('SignInRuns: a saved account of a run that worked tells Accounts the page is signed in', () => {
  const accounts = [
    { id: 'WORK_SAM', label: 'Work', username: NAME, fields: { username: true, password: true }, factors: [] },
  ];
  const signIns = [
    { id: 'si_1', account: 'WORK_SAM', place: { kind: 'site', domains: ['accounts.example.com'], match: [] } },
  ];
  const nameThenPassword = async (t: Built) => {
    const run = await open(t);
    const first = run.step(step('username'));
    await flush();
    await press(t, FERRET, run, { username: NAME });
    await first;
    t.world.facts = pageFacts(['password'], 'page-1', 'https://accounts.example.com');
    const second = run.step(step('password', 'https://accounts.example.com'));
    await flush();
    await press(t, FERRET, run, { password: SECRET });
    await second;
    return run;
  };
  const save = async (t: Built, choice: 'save' | 'not_now' = 'save') => {
    const [request] = await t.service.list(HOST, FERRET);
    return await t.service.saveSignIn(FERRET, request?.id as string, { choice }, HOST);
  };
  const ended = (t: Built): string => new Date(t.clock.ms).toISOString();

  it('should tell Accounts of a NEW account: its id, the page and its lifetime, the host and the moment the run ended', async () => {
    const t = build();
    const run = await signedIn(t);
    await run.end('worked');
    const endedAt = ended(t);
    t.clock.ms += 5 * 60_000;
    await save(t);

    should(t.signed.length).equal(1);
    should(t.signed[0]).match({ account: t.saves[0]?.id, page: 'page-1', host: new URL(ORIGIN).host, at: endedAt });
    should(typeof t.signed[0]?.lifetime).equal('string');
    should(JSON.stringify(t.signed).includes(SECRET) || JSON.stringify(t.signed).includes(NAME)).equal(false);
  });

  it('should tell Accounts of an UPDATED account under the id it already has', async () => {
    const t = build({ accounts, signIns });
    await (await nameThenPassword(t)).end('worked');
    await save(t);

    should(t.signed.map(each => [each.account, each.host])).eql([['WORK_SAM', 'accounts.example.com']]);
  });

  it('should tell Accounts once for each host the save covers: two when it is one site, one when it is not', async () => {
    const together = build({ accounts, signIns });
    await (await nameThenPassword(together)).end('worked', { oneSite: true });
    await save(together);
    should(together.signed.map(each => each.host)).eql(['accounts.example.com', new URL(ORIGIN).host]);

    const apart = build({ accounts, signIns });
    await (await nameThenPassword(apart)).end('worked');
    await save(apart);
    should(apart.signed.map(each => each.host)).eql(['accounts.example.com']);
  });

  it('should tell Accounts of one host only when the username address could not be added', async () => {
    const t = build({ accounts, signIns, failSecondSave: true });
    await (await nameThenPassword(t)).end('worked', { oneSite: true });
    await save(t);

    should(t.signed.map(each => each.host)).eql(['accounts.example.com']);
  });

  it('should tell Accounts nothing after a run that ended unclear, after Not now, or after a save that failed', async () => {
    const unclear = build();
    await (await signedIn(unclear)).end('unclear');
    let refused = false;
    await save(unclear).catch(() => {
      refused = true;
    });
    should(refused).equal(true);
    should(unclear.signed).eql([]);

    const later = build();
    await (await signedIn(later)).end('worked');
    await save(later, 'not_now');
    should(later.signed).eql([]);

    const failed = build({ failFirstSave: true });
    await (await signedIn(failed)).end('worked');
    should((await save(failed)).saved).equal(false);
    should(failed.signed).eql([]);
  });

  it('should keep the account saved when Accounts refuses the report, or has no such method', async () => {
    const refuses = build({ signedInFails: true });
    await (await signedIn(refuses)).end('worked');
    should((await save(refuses)).saved).equal(true);

    const without = build({ noSignedIn: true });
    await (await signedIn(without)).end('worked');
    should((await save(without)).saved).equal(true);
    should(without.signed).eql([]);
  });
});
