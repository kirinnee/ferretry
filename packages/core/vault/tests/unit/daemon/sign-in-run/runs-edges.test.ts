import { describe, it } from 'bun:test';
import should from 'should';
import { InputRequestError } from '../../../../daemon/lib/inputs/errors.ts';
import { padInputValue, PageFactsSchema } from '../../../../contract/index.ts';
import { ASK, build, FERRET, flush, HOST, NAME, ONE_TIME, open, pageFacts, press, SECRET, step } from './world.ts';

/** What a call that must be refused said, or `undefined` when it was not refused. */
const refusedWith = async (work: Promise<unknown>): Promise<string | undefined> =>
  await work.then(
    () => undefined,
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );

describe('SignInRuns: the corners of opening', () => {
  it('should tell whether a request is a run of its own', async () => {
    const t = build();
    await open(t);
    const [request] = await t.service.list(HOST, FERRET);

    should(t.service.signIns.has(request?.id as string)).equal(true);
    should(t.service.signIns.has('f'.repeat(32))).equal(false);
  });

  it('should refuse in the words of the rate limit, and pass any other failure on', async () => {
    const limited = build();
    (limited.service as unknown as { guardRate: () => void }).guardRate = () => {
      throw new InputRequestError('conflict', 'three requests are already waiting');
    };
    const refused = await limited.service.signIns.open(FERRET, ASK);

    should(refused.ok).equal(false);
    should(refused.ok ? '' : refused.error).equal('three requests are already waiting');

    const broken = build();
    (broken.service as unknown as { guardRate: () => void }).guardRate = () => {
      throw new Error('the rate book is gone');
    };
    should(await refusedWith(broken.service.signIns.open(FERRET, ASK))).equal('the rate book is gone');
  });

  it('should raise nothing and say so when the request cannot be recorded', async () => {
    const t = build({
      journal: {
        publish: async () => {
          throw new Error('the disk is full');
        },
        history: async () => [],
      },
    });
    const message = await refusedWith(t.service.signIns.open(FERRET, ASK));

    should(message?.includes('could not be recorded') || message?.includes('record')).equal(true);
    should(t.closed.length).equal(1);
    should(t.service.signIns.has('f'.repeat(32))).equal(false);
  });

  it('should treat an address it cannot read as a page script that ran', async () => {
    const t = build({ scripts: { running: false } });
    const run = await open(t);
    t.world.facts = pageFacts(['username', 'password'], 'page-1', 'not an address');
    const pending = run.step(step('login', 'not an address'));
    await flush();

    should(await pending).equal('over');
  });

  it('should end by itself when nobody types for the whole hold time', async () => {
    const fire: Array<{ ms: number; release: () => void }> = [];
    const t = build({
      timers: {
        after: async ms => await new Promise<void>(release => void fire.push({ ms, release })),
      },
    });
    await open(t);
    for (const each of fire) each.release();
    await flush();

    should(await t.service.list(HOST, FERRET)).eql([]);
  });

  it('should end every run at a shutdown with the fixed sentence', async () => {
    const t = build();
    await open(t);
    await t.service.signIns.shutdown();

    should(await t.service.list(HOST, FERRET)).eql([]);
    should(t.tells.some(line => line.includes('restarted'))).equal(true);
  });
});

describe("SignInRuns: the owner's press is refused in words", () => {
  const asking = async (t: ReturnType<typeof build>) => {
    const run = await open(t);
    const pending = run.step(step('login'));
    await flush();
    const [request] = await t.service.list(HOST, FERRET);
    let sent = 0;
    const send = async (over: Record<string, unknown>) => {
      sent += 1;
      return await refusedWith(
        t.service.deliver(
          FERRET,
          request?.id as string,
          {
            deliveryId: `dedge${String(sent).padStart(5, '0')}` as never,
            observedDigest: request?.observedDigest as string,
            submit: true,
            ...over,
          } as never,
          HOST,
        ),
      );
    };
    return { run, pending, send };
  };

  it('should refuse a value that is not one of the boxes, a value in the wrong form and a missing box', async () => {
    const t = build();
    const { run, pending, send } = await asking(t);

    should(await send({ padded: padInputValue('x') })).equal('this request takes only the values it asks for');
    should(await send({ fields: [{ field: 'username', padded: 'not padded' }] })).equal(
      'the value was not sent in the expected form',
    );
    should(await send({ fields: [{ field: 'username', padded: padInputValue(NAME) }] })).equal(
      'send exactly the values the request asks for',
    );
    await press(t, FERRET, run, { username: NAME, password: SECRET });
    should(await pending).equal('typed');
  });

  it('should show a code of six boxes as real page facts, and a request with the boxes and no observed facts', async () => {
    const t = build();
    const base = pageFacts(['code']);
    const template = base.fields[0] as NonNullable<typeof base.fields>[number];
    const facts = {
      ...base,
      fields: Array.from({ length: 6 }, (_, index) => ({
        ...template,
        fieldId: `code_${String(index + 1)}`,
        backendNodeId: index + 1,
      })),
    };
    t.world.facts = facts;
    const codeStep = {
      kind: 'code' as const,
      origin: step('code').origin,
      fields: Array.from({ length: 6 }, (_, index) => ({ role: 'code' as const, selector: `#c${String(index)}` })),
    };
    const opened = await t.service.signIns.open(FERRET, { ...ASK, first: codeStep });
    if (!opened.ok) throw new Error(opened.error);
    const [request] = await t.service.list(HOST, FERRET);

    // The look at six boxes is one the real schema reads, which the run's stand-in does not check on its own.
    should(PageFactsSchema.safeParse(facts).success).equal(true);
    should((request?.fields.length ?? 0) > 0).equal(true);
    should(request?.observed).equal(undefined);
  });

  it('should say how many digits a code has when another count is sent', async () => {
    const t = build();
    const base = pageFacts(['code']);
    const template = base.fields[0] as NonNullable<typeof base.fields>[number];
    t.world.facts = {
      ...base,
      fields: Array.from({ length: 6 }, (_, index) => ({
        ...template,
        fieldId: `code_${String(index + 1)}`,
        backendNodeId: index + 1,
      })),
    };
    const codeStep = {
      kind: 'code' as const,
      origin: step('code').origin,
      fields: Array.from({ length: 6 }, (_, index) => ({ role: 'code' as const, selector: `#c${String(index)}` })),
    };
    const opened = await t.service.signIns.open(FERRET, { ...ASK, first: codeStep });
    if (!opened.ok) throw new Error(opened.error);
    const run = opened.value as unknown as { step: (at: typeof codeStep) => Promise<string> };
    const pending = run.step(codeStep);
    await flush();
    const [request] = await t.service.list(HOST, FERRET);
    const message = await refusedWith(
      t.service.deliver(
        FERRET,
        request?.id as string,
        {
          deliveryId: 'dedge00002' as never,
          observedDigest: request?.observedDigest as string,
          fields: [{ field: 'code', padded: padInputValue('48291') }],
          submit: true,
        } as never,
        HOST,
      ),
    );

    should(message).equal('The site asks for 6 digits.');
    await press(t, FERRET, run as never, { code: ONE_TIME });
    should(await pending).equal('typed');
  });
});

describe('SignInRuns: the card after a press', () => {
  it('should hand the app a card that says typing, and refuse a second press, while a slow site writes', async () => {
    let release: () => void = () => undefined;
    const typeGate = new Promise<void>(resolve => {
      release = resolve;
    });
    const t = build({ typeGate });
    const run = await open(t);
    const pending = run.step(step('login'));
    await flush();
    await press(t, FERRET, run, { username: NAME, password: SECRET });
    // Read the moment the press is answered: the card the app reads then already says typing.
    const [request] = await t.service.list(HOST, FERRET);
    const second = await refusedWith(press(t, FERRET, run, { username: NAME, password: SECRET }));

    should(request?.signIn?.phase).equal('typing');
    should(second).equal('The sign-in is not asking for anything now. Look at the request again.');
    release();
    should(await pending).equal('typed');
  });
});

describe('SignInRuns: saving corners', () => {
  it('should keep a password typed with no username as a new account with no username', async () => {
    const t = build();
    t.world.facts = pageFacts(['password']);
    const opened = await t.service.signIns.open(FERRET, { ...ASK, first: step('password') });
    if (!opened.ok) throw new Error(opened.error);
    const run = opened.value as unknown as Awaited<ReturnType<typeof open>>;
    const pending = run.step(step('password'));
    await flush();
    await press(t, FERRET, run, { password: SECRET });
    await pending;
    await run.end('worked');
    const [request] = await t.service.list(HOST, FERRET);
    const result = await t.service.saveSignIn(FERRET, request?.id as string, { choice: 'save' }, HOST);

    should(result.saved).equal(true);
    should(t.saves.map(save => [save.mode, Object.keys(save.fields as object)])).eql([['new', ['password']]]);
  });

  it('should say nothing was saved when the store is not there for the first address', async () => {
    const t = build({ failFirstSave: true });
    const run = await open(t);
    const pending = run.step(step('login'));
    await flush();
    await press(t, FERRET, run, { username: NAME, password: SECRET });
    await pending;
    await run.end('worked');
    const [request] = await t.service.list(HOST, FERRET);
    const result = await t.service.saveSignIn(FERRET, request?.id as string, { choice: 'save' }, HOST);

    should(result.saved).equal(false);
    should(result.sentence).equal('Ferretry could not save it, so nothing was saved.');
  });

  it('should clear the typed boxes as unknown when the page throws', async () => {
    const t = build({
      clear: async () => {
        throw new Error('the page did not answer');
      },
    });
    const run = await open(t);
    const pending = run.step(step('login'));
    await flush();
    await press(t, FERRET, run, { username: NAME, password: SECRET });
    await pending;

    should(await run.yours('The page needs a press.')).equal('closed');
  });
});

describe('SignInRuns: what the ferret reads names the request as a sign-in', () => {
  it('should tell the ferret the kind of a run, and of a request on a page', async () => {
    const t = build();
    await open(t);
    const [request] = await t.service.list(HOST, FERRET);
    const view = await t.service.agentView(FERRET, request?.agendaItemId as never, 0);

    should(view.kind).equal('sign-in');
    should(view.state).equal('pending');
  });
});
