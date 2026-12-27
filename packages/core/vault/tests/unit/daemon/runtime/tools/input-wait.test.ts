import { describe, it } from 'bun:test';
import { ferretStanding } from '@ferretry/core-gate/contract/testing';
import type { CallContext, FerretId } from '@ferretry/kernel/contract';
import should from 'should';
import { err, ok } from '@ferretry/std';
import {
  PHONE_APPROVAL_UNAVAILABLE,
  type PhoneApprovalAgentView,
  type PhoneApprovalProvider,
} from '../../../../../contract/index.ts';
import { InputRequestError } from '../../../../../daemon/lib/inputs/errors.ts';
import type { InputRequestService } from '../../../../../daemon/lib/inputs/service.ts';
import { RUN_SENTENCES } from '../../../../../daemon/lib/sign-in-run/run.ts';
import type { InputAgentView } from '../../../../../daemon/lib/inputs/wire.ts';
import { inputTools } from '../../../../../daemon/lib/runtime/tools/input-wait.ts';

const FERRET = 'ferret-1' as FerretId;
const callOf = (): CallContext => ({ ...ferretStanding(FERRET) }) as unknown as CallContext;

/** A service whose `agentView` answers `view` (or throws), remembering what the tool asked. */
function serviceAnswering(answer: Partial<InputAgentView> | Error) {
  const asked: { ferret: string; id: string; waitMs: number }[] = [];
  const service = {
    agentView: async (ferret: string, id: string, waitMs: number) => {
      asked.push({ ferret, id, waitMs });
      if (answer instanceof Error) throw answer;
      return { id, ...answer, observed: { thing: 'only the daemon saw' } } as unknown as InputAgentView;
    },
  } as unknown as InputRequestService;
  return { service, asked };
}

const waitFor = async (answer: Partial<InputAgentView>, input: unknown = { id: '^A7' }) => {
  const { service } = serviceAnswering(answer);
  return await inputTools(service).input_wait(callOf(), input);
};

describe('the input_wait tool: where a card stands, in words', () => {
  it('I17 should tell a ferret its card still waits, and that the owner’s value is being typed', async () => {
    should((await waitFor({ state: 'pending' })).text).equal(
      '^A7 is still waiting for the owner. Wait again with input.wait; do not type there yourself.',
    );
    should((await waitFor({ state: 'delivering' })).text).equal(
      "^A7: the owner's value is being typed now. Wait again with input.wait.",
    );
  });

  it('I17 should say what a delivery was and whether Enter was pressed, for a typed value and a secure copy', async () => {
    should((await waitFor({ state: 'delivered', submitted: true })).text).equal(
      '^A7: the owner typed the value and pressed Enter. Read the terminal to see what happened.',
    );
    should((await waitFor({ state: 'delivered', submitted: false })).text).equal(
      '^A7: the owner typed the value. Read the terminal to see what happened.',
    );
    should((await waitFor({ state: 'delivered', source: 'sealed', submitted: true })).text).equal(
      '^A7: the secure copy was pasted and Enter pressed. Read the terminal at once.',
    );
    should((await waitFor({ state: 'delivered', source: 'sealed' })).text).equal(
      '^A7: the secure copy was pasted. Read the terminal at once.',
    );
  });

  it('I17 should say a card was refused, expired or cancelled, with the reason only when there is one', async () => {
    should((await waitFor({ state: 'refused', reason: 'target_changed' })).text).equal(
      '^A7 was refused (target_changed): the value was not typed. Look at the terminal, then raise a new request if it is still needed.',
    );
    should((await waitFor({ state: 'refused' })).text).equal(
      '^A7 was refused: the value was not typed. Look at the terminal, then raise a new request if it is still needed.',
    );
    should((await waitFor({ state: 'expired' })).text).equal('^A7 expired without an answer.');
    should((await waitFor({ state: 'cancelled', reason: 'owner_declined' })).text).equal(
      '^A7 was cancelled (owner_declined).',
    );
    should((await waitFor({ state: 'cancelled' })).text).equal('^A7 was cancelled.');
  });

  it('I17 should never hand a ferret what the daemon observed', async () => {
    const answer = await waitFor({ state: 'pending' });

    should(answer.data).not.have.property('observed');
    should(answer.isError).be.undefined();
  });
});

describe('the input_wait tool: what it asks and refuses', () => {
  it('I17 should accept a card id with or without the bang and wait ten seconds unless told otherwise', async () => {
    const { service, asked } = serviceAnswering({ state: 'pending' });
    const tools = inputTools(service);

    await tools.input_wait(callOf(), { id: '^A7' });
    await tools.input_wait(callOf(), { id: 'A8', timeoutMs: 2_500 });

    should(asked).eql([
      { ferret: FERRET, id: 'A7', waitMs: 10_000 },
      { ferret: FERRET, id: 'A8', waitMs: 2_500 },
    ]);
  });

  it('I17 should refuse a call that is not a ferret’s own', async () => {
    const { service, asked } = serviceAnswering({ state: 'pending' });
    const owner = {
      actor: 'admin-cli',
      credential: { kind: 'authenticated', tokenClass: 'admin' },
    } as unknown as CallContext;

    const answer = await inputTools(service).input_wait(owner, { id: 'A7' });

    should(answer.isError).be.true();
    should(asked).eql([]);
  });

  it('I17 should refuse an id that is not a card, a wait outside the bounds and any unknown field, asking nothing', async () => {
    const { service, asked } = serviceAnswering({ state: 'pending' });
    const tools = inputTools(service);

    for (const input of [
      { id: 'nope' },
      { id: 'A7', timeoutMs: 50 },
      { id: 'A7', timeoutMs: 60_000 },
      { id: 'A7', extra: 1 },
      {},
    ]) {
      const answer = await tools.input_wait(callOf(), input);
      should(answer.isError).be.true();
      should(answer.text).equal(
        'input_wait takes an input id like ^A7 (or its request number) and an optional timeoutMs',
      );
    }
    should(asked).eql([]);
  });

  it('I17 should turn a service refusal into the tool’s refusal, and let any other failure through', async () => {
    const refused = serviceAnswering(new InputRequestError('not_found', 'no such card'));
    const broken = new Error('a genuine bug');

    const answer = await inputTools(refused.service).input_wait(callOf(), { id: 'A7' });
    const thrown = await inputTools(serviceAnswering(broken).service)
      .input_wait(callOf(), { id: 'A7' })
      .then(
        () => undefined,
        (error: unknown) => error,
      );

    should(answer).eql({ text: 'no such card', isError: true });
    should(thrown).equal(broken);
  });
});

describe('the input_wait tool: a phone approval is waited on through the service that provides it', () => {
  const PA = 'pa_0123456789abcdef01234567';

  /** A provider answering `answer` (or refusing), remembering who asked and for how long. */
  function providing(answer: PhoneApprovalAgentView | string) {
    const asked: { ferret: string; id: string; waitMs: number }[] = [];
    const provider: PhoneApprovalProvider = {
      raise: async () => err('not used'),
      agentView: async (ferret, id, waitMs) => {
        asked.push({ ferret, id, waitMs });
        return typeof answer === 'string' ? err(answer) : ok(answer);
      },
    };
    return { provider, asked };
  }
  const waitOn = async (provider: PhoneApprovalProvider | undefined, input: unknown = { id: PA }) => {
    const { service, asked } = serviceAnswering({ state: 'pending' });
    const answer = await inputTools(service, () => provider).input_wait(callOf(), input);
    return { answer, cardAsked: asked };
  };

  it('should hand a pa_ id to the approval service and never to an input card', async () => {
    const { provider, asked } = providing({ id: PA, state: 'waiting' });

    const { answer, cardAsked } = await waitOn(provider, { id: `^${PA}`, timeoutMs: 5_000 });

    should(asked).eql([{ ferret: FERRET, id: PA, waitMs: 5_000 }]);
    should(cardAsked).eql([]);
    should(answer.text).equal(
      `${PA} is still waiting for the owner to approve on their phone. Wait again with input_wait; do not act on that page or terminal meanwhile.`,
    );
  });

  it('should say where each approval stands and carry no number, account or anything else of the card', async () => {
    const said = async (view: PhoneApprovalAgentView) => await waitOn(providing(view).provider);

    should((await said({ id: PA, state: 'moved-on', secondFactor: 'push' })).answer.text).equal(
      `${PA}: the sign-in went through after a push. Read the page or terminal and carry on.`,
    );
    should((await said({ id: PA, state: 'moved-on' })).answer.text).equal(
      `${PA}: the sign-in moved on. Read the page or terminal to see where it is.`,
    );
    should((await said({ id: PA, state: 'timed-out' })).answer.text).equal(
      `${PA} ran out of time without the sign-in moving on. Ask again only if the site sent a new push.`,
    );
    should((await said({ id: PA, state: 'refused' })).answer.text).equal(
      `${PA}: the owner did not expect this sign-in and said "Not me". Stop signing in there and do not ask again.`,
    );
    const gone = await said({ id: PA, state: 'gone' });
    should(gone.answer.text).equal(`${PA} ended: the page or terminal closed.`);
    should(gone.answer.data).eql({ id: PA, state: 'gone' });
  });

  it('should refuse in one fixed sentence while no service provides approvals', async () => {
    const { answer, cardAsked } = await waitOn(undefined);

    should(answer).eql({ text: PHONE_APPROVAL_UNAVAILABLE, isError: true });
    should(cardAsked).eql([]);
  });

  it('should hand the service’s own refusal to the ferret as it is', async () => {
    const { answer } = await waitOn(providing('no phone approval pa_x in this session').provider);

    should(answer).eql({ text: 'no phone approval pa_x in this session', isError: true });
  });

  it('should refuse a pa_ id that is not 24 hex digits as it refuses any other bad id', async () => {
    const { provider, asked } = providing({ id: PA, state: 'waiting' });

    const { answer } = await waitOn(provider, { id: 'pa_short' });

    should(answer.isError).be.true();
    should(answer.text).equal(
      'input_wait takes an input id like ^A7 (or its request number) and an optional timeoutMs',
    );
    should(asked).eql([]);
  });
});

describe('the secret_request tool', () => {
  const ROWS = [
    { id: 'a', kind: 'secret', name: 'DEMO_ALPHA', why: 'the demo alpha service' },
    { id: 'q', kind: 'text', label: 'Anything else?' },
  ];
  const raising = (answer: Partial<InputAgentView> | Error) => {
    const raised: unknown[] = [];
    const service = {
      raise: async (ferret: string, raise: unknown) => {
        raised.push({ ferret, raise });
        if (answer instanceof Error) throw answer;
        return { id: 'A9', ...answer } as unknown as InputAgentView;
      },
    } as unknown as InputRequestService;
    return { service, raised };
  };
  const owner = {
    actor: 'admin-cli',
    credential: { kind: 'authenticated', tokenClass: 'admin' },
  } as unknown as CallContext;

  it('should raise one request with the rows and tell the ferret where to wait, counting the questions', async () => {
    const { service, raised } = raising({ state: 'pending' });
    const answer = await inputTools(service).secret_request(callOf(), { prompt: 'I need these', rows: ROWS });

    should(answer.isError).not.be.true();
    should(answer.text).containEql('^A9 asks the owner for 1 secret and 1 question');
    should(raised.length).equal(1);
  });

  it('should say the plural when there are several secrets and no question', async () => {
    const { service } = raising({ state: 'pending' });
    const more = [...ROWS.slice(0, 1), { id: 'b', kind: 'secret', name: 'DEMO_BRAVO', why: 'the bravo service' }];
    const answer = await inputTools(service).secret_request(callOf(), { prompt: 'I need these', rows: more });

    should(answer.text).containEql('asks the owner for 2 secrets on ONE request');
  });

  it('should refuse a call that is not a ferret’s own, a body that does not parse and a raise the contract refuses, asking nothing', async () => {
    const { service, raised } = raising({ state: 'pending' });
    const tools = inputTools(service);

    should((await tools.secret_request(owner, { prompt: 'x', rows: ROWS })).isError).be.true();
    const bad = await tools.secret_request(callOf(), { prompt: '', rows: ROWS });
    should(bad.isError).be.true();
    should(bad.text).containEql('secret_request:');
    const refused = await tools.secret_request(callOf(), {
      prompt: 'x',
      rows: [{ id: 'q', kind: 'text', label: 'Only a question' }],
    });
    should(refused.isError).be.true();
    should(raised).eql([]);
  });

  it('should hand the service’s refusal to the ferret and let any other failure through', async () => {
    const refusing = raising(new InputRequestError('bad_request', 'the store could not be looked at'));
    const answer = await inputTools(refusing.service).secret_request(callOf(), { prompt: 'x', rows: ROWS });
    should(answer).eql({ text: 'the store could not be looked at', isError: true });

    const failing = raising(new Error('boom'));
    let thrown: unknown;
    await inputTools(failing.service)
      .secret_request(callOf(), { prompt: 'x', rows: ROWS })
      .catch((cause: unknown) => {
        thrown = cause;
      });
    should((thrown as Error).message).equal('boom');
  });

  it('should say a request with some rows saved still waits', async () => {
    const answer = await waitFor({ state: 'pending', results: [{ id: 'a', status: 'saved' }] });

    should(answer.text).containEql('some rows are saved, the rest are not');
  });
});

describe('the input_wait tool: the words of a sign-in and of a page', () => {
  const signIn = (state: InputAgentView['state'], note?: string) =>
    waitFor({ kind: 'sign-in', state, ...(note === undefined ? {} : { note }) });

  it('should say a sign-in that worked is done and the profile is signed in, for either door', async () => {
    should((await signIn('delivered', 'saved a note nobody reads')).text).equal(
      '^A7: the sign-in is done and this browser profile is signed in. Read your page of the site, or open it with browser_open.',
    );
  });

  it('should say every other end of a sign-in in the run’s own sentence', async () => {
    should((await signIn('cancelled', RUN_SENTENCES.stoppedByOwner)).text).equal('^A7: You stopped the sign-in.');
    should((await signIn('cancelled', RUN_SENTENCES.notWorked)).text).equal(
      '^A7: Ferretry could not see whether the sign-in worked. Read the page.',
    );
    should((await signIn('refused', RUN_SENTENCES.refusedThrice)).text).equal(
      '^A7: The site did not take the sign-in three times, so Ferretry stopped.',
    );
    should((await signIn('expired', RUN_SENTENCES.time)).text).equal(
      '^A7: The sign-in took too long, so it stopped and nothing was kept.',
    );
    should((await signIn('cancelled')).text).equal('^A7: the sign-in ended (cancelled).');
  });

  it('should say a sign-in that goes on is waiting, with the sentence of why, never the terminal', async () => {
    should((await signIn('pending', 'The owner is signing in on this tab (A7).')).text).equal(
      '^A7: The owner is signing in on this tab (A7). Wait again with input_wait.',
    );
    should((await signIn('pending', 'Look at the page, then press.')).text).equal(
      '^A7: Look at the page, then press. Wait again with input_wait.',
    );
    should((await signIn('delivering', 'The owner is signing in on this tab (A7).')).text.includes('terminal')).equal(
      false,
    );
  });

  it('should say "the page" for a request on a page, and keep "the terminal" for any other', async () => {
    const page = (answer: Partial<InputAgentView>) => waitFor({ kind: 'page', ...answer });
    should((await page({ state: 'delivered', submitted: true })).text).equal(
      '^A7: the owner typed the value and pressed Enter. Read the page to see what happened.',
    );
    should((await page({ state: 'delivered', source: 'sealed' })).text).equal(
      '^A7: the secure copy was pasted. Read the page at once.',
    );
    should((await page({ state: 'refused' })).text).equal(
      '^A7 was refused: the value was not typed. Look at the page, then raise a new request if it is still needed.',
    );
    should((await waitFor({ state: 'delivered' })).text).equal(
      '^A7: the owner typed the value. Read the terminal to see what happened.',
    );
  });
});
