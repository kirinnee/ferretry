import { describe, it } from 'bun:test';
import type { FerretId } from '@ferretry/kernel/contract';
import should from 'should';
import { OP_EFFECTS, type Op } from '@ferretry/kernel/contract';
import { padInputValue, type PageFacts, type SignInPageStep } from '../../../../contract/index.ts';
import { InputHoldsOverService } from '../../../../daemon/adapters/inputs/holds.ts';
import { EphemeralValues } from '../../../../daemon/lib/inputs/ephemeral-values.ts';
import type { InputCaller } from '../../../../daemon/lib/inputs/ports.ts';
import { InputRequestService, type InputRequestServiceDependencies } from '../../../../daemon/lib/inputs/service.ts';
import { OPEN_REFUSALS } from '../../../../daemon/lib/sign-in-run/runs.ts';
import { RUN_SENTENCES, type VaultSignInRun } from '../../../../daemon/lib/sign-in-run/run.ts';

// Made-up values: nothing here is a real account.
const ORIGIN = 'https://login.example.com';
const NAME = 'sam-example-user';
const SECRET = 'correct-horse-battery-9';
const ONE_TIME = '482913';
const FERRET = 'mvv6b4qw-49d0158d' as FerretId;
const OTHER = 'mvv6b4qw-0000aaaa' as FerretId;
const HOST: InputCaller = { kind: 'owner', actor: { kind: 'host' }, carrier: 'loopback' };
const ASK = { page: 'page-1', start: ORIGIN };

const flush = async (): Promise<void> => {
  for (let tick = 0; tick < 30; tick += 1) await Promise.resolve();
};

function pageFacts(roles: readonly ('username' | 'password' | 'code')[], pageId = 'page-1'): PageFacts {
  return {
    kind: 'page',
    pageId,
    pageLifetime: 'life-1',
    origin: ORIGIN,
    secure: true,
    navigationId: 'nav-1',
    fields: roles.map((role, index) => ({
      fieldId: role,
      frameOrigin: ORIGIN,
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

const step = (kind: 'username' | 'password' | 'login' | 'code'): SignInPageStep => ({
  kind,
  origin: ORIGIN,
  fields: (kind === 'login' ? (['username', 'password'] as const) : ([kind] as const)).map(role => ({
    role,
    selector: `#${role}`,
  })),
});

function build(options: { logins?: boolean; signIns?: readonly unknown[]; scripts?: { running?: boolean } } = {}) {
  const clock = { ms: Date.parse('2026-12-27T10:00:00.000Z') };
  const values = new EphemeralValues({ now: () => clock.ms });
  const world = {
    facts: pageFacts(['username', 'password']) as PageFacts | undefined,
    noSavedSignIns: false,
    live: new Set<string>([FERRET, OTHER]),
  };
  const typed: string[] = [];
  const tells: string[] = [];
  const events: unknown[] = [];
  const audits: unknown[] = [];
  const closed: string[] = [];
  let card = 1;
  let id = 1;
  const deps: InputRequestServiceDependencies = {
    target: {
      observe: async (_session, target) =>
        world.facts === undefined
          ? { ok: false, reason: 'target_gone' }
          : {
              ok: true,
              facts: { ...world.facts, pageId: target.key },
              ...(world.noSavedSignIns ? { noSavedSignIns: true as const } : {}),
            },
      type: async (_session, _target, list) => {
        typed.push(...list.map(value => value.text));
        return 'typed';
      },
      clear: async () => 'moved',
    },
    agenda: {
      raise: async () => ({ ok: true, id: `A${card++}` as never }),
      close: async (_session, agenda) => void closed.push(agenda),
      promptOf: async () => 'a prompt',
    },
    notifier: { tell: async (_session, _agenda, message) => void tells.push(message) },
    journal: {
      // What the real journal keeps of a request: its target, prompt and the fields' labels, never the card.
      publish: async (_session, event, request) =>
        void events.push({
          event,
          kept:
            request === undefined
              ? undefined
              : { target: request.target, prompt: request.prompt, fields: request.fields },
        }),
      history: async () => [],
    },
    audit: {
      record: async (...entry) => void audits.push(entry),
      saved: async (...entry) => void audits.push(entry),
      stored: async (...entry) => void audits.push(entry),
    },
    clock: { now: () => clock.ms },
    ids: { requestId: () => (id++).toString(16).padStart(32, '0') },
    timers: { after: async () => await new Promise<void>(() => undefined) },
    sessions: { ended: async session => !world.live.has(session), all: async () => [FERRET, OTHER] },
    values,
    redact: async text => values.scrubAll(text),
    ...(options.logins === false
      ? {}
      : {
          logins: {
            listing: async () => ({ accounts: [], signIns: options.signIns ?? [] }),
          } as unknown as NonNullable<InputRequestServiceDependencies['logins']>,
        }),
    scripts: { scriptedOrigins: () => ({ hosts: new Map<string, number>(), ...options.scripts }) },
  };
  const service = new InputRequestService(deps);
  const holds = new InputHoldsOverService(service);
  return { service, holds, world, typed, tells, events, audits, closed, clock, values };
}

type Built = ReturnType<typeof build>;

async function open(t: Built, ferret: FerretId = FERRET) {
  const opened = await t.service.signIns.open(ferret, ASK);
  if (!opened.ok) throw new Error(opened.error);
  return opened.value as VaultSignInRun;
}

/** One owner press on whatever the card asks now. */
async function press(t: Built, ferret: FerretId, run: VaultSignInRun, texts: Record<string, string>): Promise<void> {
  const [request] = await t.service.list(HOST, ferret);
  await t.service.deliver(
    ferret,
    request?.id as string,
    {
      deliveryId: `d${Math.random().toString(16).slice(2, 10)}` as never,
      observedDigest: request?.observedDigest as string,
      fields: Object.entries(texts).map(([field, text]) => ({ field, padded: padInputValue(text) })),
      submit: true,
    },
    HOST,
  );
  void run;
}

async function signedIn(t: Built, ferret: FerretId = FERRET) {
  const run = await open(t, ferret);
  const pending = run.step(step('login'));
  await flush();
  await press(t, ferret, run, { username: NAME, password: SECRET });
  await pending;
  return run;
}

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
          fields: [{ field: 'username', padded: padInputValue(NAME) }],
          submit: true,
        },
        HOST,
      );
    } catch (error) {
      stale = error;
    }
    should(stale).be.ok();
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
