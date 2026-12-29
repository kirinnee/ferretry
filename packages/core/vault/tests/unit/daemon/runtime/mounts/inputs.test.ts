import { describe, it } from 'bun:test';
import type { CallerGovernance } from '@ferretry/core-gate/contract';
import { deviceStanding, ferretStanding, ownerStanding } from '@ferretry/core-gate/contract/testing';
import type { ApiResponse, CallContext } from '@ferretry/kernel/contract';
import should from 'should';
import { InputRequestError } from '../../../../../daemon/lib/inputs/errors.ts';
import type { InputRequestService } from '../../../../../daemon/lib/inputs/service.ts';
import { padInputValue } from '../../../../../daemon/lib/inputs/wire.ts';
import { inputRequestRoutes } from '../../../../../daemon/lib/runtime/mounts/inputs.ts';

const FERRET = 'ferret-1';
const REQUEST_ID = 'a'.repeat(32);
const DIGEST = 'b'.repeat(64);
const LIST = 'GET /v1/input-requests';
const SHOT = 'GET /v1/ferrets/:ferretId/input-requests/:requestId/shot';
const DELIVER = 'POST /v1/ferrets/:ferretId/input-requests/:requestId/deliver';
const CANCEL = 'POST /v1/ferrets/:ferretId/input-requests/:requestId/cancel';
const SAVE = 'POST /v1/ferrets/:ferretId/input-requests/:requestId/save';
const OBSERVE = 'POST /v1/ferrets/:ferretId/input-requests/:requestId/observe';

type Params = Record<string, string>;

function callOf(standing: object, body: string | object | undefined, params: Params = {}): CallContext {
  return {
    request: {
      method: 'POST',
      path: '/',
      query: new Map(),
      headers: new Map(),
      arrival: { kind: 'remote' },
      text: async () => (typeof body === 'string' ? body : JSON.stringify(body ?? {})),
    },
    params: new Map(Object.entries({ ferretId: FERRET, requestId: REQUEST_ID, ...params })),
    ...standing,
  } as unknown as CallContext;
}

const json = (response: ApiResponse): Record<string, unknown> => JSON.parse(response.body);
const refusal = async (work: Promise<ApiResponse>) =>
  await work.then(
    () => undefined,
    (error: unknown) => error as { status: number; code?: string; message: string },
  );

interface Spent {
  fresh: number;
}

function serviceOf(over: Record<string, unknown> = {}): {
  service: InputRequestService;
  seen: Record<string, unknown[][]>;
} {
  const seen: Record<string, unknown[][]> = { list: [], deliver: [], cancel: [], shot: [], save: [] };
  const service = {
    list: async (caller: unknown, ferret: unknown) => {
      seen.list?.push([caller, ferret]);
      return [{ id: REQUEST_ID }];
    },
    targetOf: () => ({ kind: 'terminal', key: 'dev' }),
    shot: (caller: unknown, ferret: string, id: string) => {
      seen.shot?.push([caller, ferret, id]);
      return { mime: 'image/png', base64: 'AA==' };
    },
    deliver: async (ferret: string, id: string, body: unknown, caller: unknown) => {
      seen.deliver?.push([ferret, id, body, caller]);
      return { id, deliveryId: crypto.randomUUID(), state: 'delivered', submitted: true };
    },
    cancel: async (ferret: string, id: string, caller: unknown) => {
      seen.cancel?.push([ferret, id, caller]);
      return { id, state: 'cancelled' };
    },
    saveSignIn: async (ferret: string, id: string, body: unknown, caller: unknown) => {
      seen.save?.push([ferret, id, body, caller]);
      return { saved: true, sentence: 'Saved.' };
    },
    ...over,
  } as unknown as InputRequestService;
  return { service, seen };
}

const typed = { deliveryId: crypto.randomUUID(), observedDigest: DIGEST, padded: padInputValue('x'), submit: true };

/** A governed device that is allowed everything, spending a fresh step-up proof when a write asks to. */
function governedDevice(decide: CallerGovernance['decide'], spent: Spent) {
  return {
    ...deviceStanding('d1'),
    governance: { governed: true, decide } satisfies CallerGovernance,
    spendFreshStepUp: () => {
      spent.fresh += 1;
    },
  };
}

describe('the input routes: who is asking', () => {
  it('should hand the service the host for the admin token on this machine, and the device for a paired device', async () => {
    const { service, seen } = serviceOf();
    const routes = inputRequestRoutes(service);

    await routes[LIST](callOf(ownerStanding(), undefined));
    await routes[LIST](callOf(deviceStanding('d1'), undefined));

    should(seen.list).eql([
      [{ kind: 'owner', actor: { kind: 'host' }, carrier: 'loopback' }, undefined],
      [{ kind: 'owner', actor: { kind: 'device', deviceId: 'd1' }, carrier: 'direct' }, undefined],
    ]);
  });

  it('should list one ferret’s cards under its id', async () => {
    const { service, seen } = serviceOf();
    const response = await inputRequestRoutes(service)['GET /v1/ferrets/:ferretId/input-requests'](
      callOf(ownerStanding(), undefined),
    );

    should(seen.list?.[0]?.[1]).equal(FERRET);
    should(json(response)).eql({ requests: [{ id: REQUEST_ID }] });
  });

  it('should refuse a ferret id or request id in the path that is not usable, before the service is asked', async () => {
    const { service, seen } = serviceOf();
    const routes = inputRequestRoutes(service);
    const owner = ownerStanding();

    const badFerret = await refusal(routes[SHOT](callOf(owner, undefined, { ferretId: '../etc' })));
    const noFerret = await refusal(routes[SHOT](callOf(owner, undefined, { ferretId: '' })));
    const badRequest = await refusal(routes[SHOT](callOf(owner, undefined, { requestId: 'not-hex' })));

    should([badFerret?.status, badFerret?.code]).eql([400, 'bad_request']);
    should(noFerret?.status).equal(400);
    should([badRequest?.status, badRequest?.code]).eql([400, 'bad_request']);
    should(seen.shot).eql([]);
  });
});

describe('the input routes: what the service says', () => {
  it('should answer the picture of a request, and the service’s refusal as its HTTP status', async () => {
    const ok = inputRequestRoutes(serviceOf().service);
    const gone = inputRequestRoutes(
      serviceOf({
        shot: () => {
          throw new InputRequestError('gone', 'the picture is gone', 'shot_gone');
        },
      }).service,
    );
    const broken = new Error('a genuine bug');
    const bug = inputRequestRoutes(
      serviceOf({
        shot: () => {
          throw broken;
        },
      }).service,
    );

    should(json(await ok[SHOT](callOf(ownerStanding(), undefined)))).eql({ mime: 'image/png', base64: 'AA==' });
    const refused = await refusal(gone[SHOT](callOf(ownerStanding(), undefined)));
    should([refused?.status, refused?.code, refused?.message]).eql([410, 'shot_gone', 'the picture is gone']);
    should(await refusal(bug[SHOT](callOf(ownerStanding(), undefined)))).equal(broken);
  });

  it('should map every service refusal code to its status, falling back to the code as the reason', async () => {
    const statuses: [InputRequestError['code'], number][] = [
      ['bad_request', 400],
      ['not_found', 404],
      ['conflict', 409],
      ['forbidden', 403],
      ['capacity', 429],
      ['unavailable', 503],
      ['gone', 410],
    ];
    for (const [code, status] of statuses) {
      const routes = inputRequestRoutes(
        serviceOf({
          cancel: async () => {
            throw new InputRequestError(code, 'refused');
          },
        }).service,
      );
      const error = await refusal(routes[CANCEL](callOf(ownerStanding(), {})));
      should([error?.status, error?.code]).eql([status, code]);
    }
  });

  it('should cancel a card for the owner, and serve no quarantine routes (they are deleted)', async () => {
    const { service, seen } = serviceOf();
    const routes = inputRequestRoutes(service);

    should(Object.keys(routes).filter(key => key.includes('quarantine'))).eql([]);
    should(json(await routes[CANCEL](callOf(ownerStanding(), {})))).eql({ id: REQUEST_ID, state: 'cancelled' });

    should(seen.cancel?.[0]?.slice(0, 2)).eql([FERRET, REQUEST_ID]);
  });
});

describe('the input routes: reading a body', () => {
  it('should refuse a body that is not JSON, or does not fit its schema, without naming it', async () => {
    const routes = inputRequestRoutes(serviceOf().service);

    const notJson = await refusal(routes[DELIVER](callOf(ownerStanding(), '{ nope: hunter2-UNIQUE')));
    const wrongShape = await refusal(routes[DELIVER](callOf(ownerStanding(), { padded: 'hunter2-UNIQUE' })));
    const extra = await refusal(routes[CANCEL](callOf(ownerStanding(), { surprise: true })));

    should([notJson?.status, notJson?.code]).eql([400, 'bad_request']);
    should(notJson?.message).not.containEql('hunter2');
    should([wrongShape?.status, wrongShape?.code]).eql([400, 'bad_request']);
    should(wrongShape?.message).not.containEql('hunter2');
    should(extra?.status).equal(400);
  });

  it('should read an empty body as an empty object, so a cancel needs none', async () => {
    const routes = inputRequestRoutes(serviceOf().service);

    should(json(await routes[CANCEL](callOf(ownerStanding(), '  ')))).eql({ id: REQUEST_ID, state: 'cancelled' });
  });
});

describe('the input routes: a deliver that needs more than the route’s own permission', () => {
  const allow: CallerGovernance['decide'] = () => ({ allowed: true, refusal: 'granted' });

  it('I43 should refuse a paste into a page when the caller’s grants cannot be told, saying so', async () => {
    const { service, seen } = serviceOf({ targetOf: () => ({ kind: 'page', key: 'app' }) });
    // A device standing with no governance at all: an undetermined document fails closed.
    const response = await inputRequestRoutes(service)[DELIVER](callOf(deviceStanding('d1'), typed));

    should(response.status).equal(403);
    should(json(response).code).equal('forbidden');
    should(String(json(response).error)).containEql('allow a value into a page');
    should(seen.deliver).eql([]);
  });

  it('I43 should ask for a passkey confirmation when the browser grant needs a step-up, and say which demand', async () => {
    const spent = { fresh: 0 };
    const { service, seen } = serviceOf({ targetOf: () => ({ kind: 'page', key: 'app' }) });
    const standing = governedDevice(
      demand =>
        demand.capability === 'browser'
          ? { allowed: false, refusal: 'step-up-required' }
          : { allowed: true, refusal: 'granted' },
      spent,
    );

    const response = await inputRequestRoutes(service)[DELIVER](callOf(standing, typed));

    should(response.status).equal(403);
    should(json(response).code).equal('grant_step_up_required');
    should(json(response).demand).eql({ capability: 'browser', axis: 'use' });
    should(seen.deliver).eql([]);
  });

  it('I43 should refuse a paste into the secret store without secrets.configure, and spend nothing', async () => {
    const spent = { fresh: 0 };
    const { service, seen } = serviceOf({ targetOf: () => ({ kind: 'secret', key: 'TOKEN' }) });
    const standing = governedDevice(
      demand =>
        demand.capability === 'secrets' && demand.axis === 'configure'
          ? { allowed: false, refusal: 'device-not-granted' }
          : { allowed: true, refusal: 'granted' },
      spent,
    );

    const response = await inputRequestRoutes(service)[DELIVER](
      callOf(standing, { ...typed, sealed: true, padded: undefined }),
    );

    should(response.status).equal(403);
    should(json(response).code).equal('grant_device_not_granted');
    should(String(json(response).error)).containEql('allow a paste into the secret store');
    should(seen.deliver).eql([]);
    should(spent.fresh).equal(0);
  });

  it('I43 should spend the caller’s fresh proof once a paste into the secret store, or a saved value, was delivered', async () => {
    const stored = { fresh: 0 };
    const { service } = serviceOf({ targetOf: () => ({ kind: 'secret', key: 'TOKEN' }) });
    await inputRequestRoutes(service)[DELIVER](
      callOf(governedDevice(allow, stored), {
        deliveryId: typed.deliveryId,
        observedDigest: DIGEST,
        sealed: true,
        submit: false,
      }),
    );

    const kept = { fresh: 0 };
    await inputRequestRoutes(serviceOf().service)[DELIVER](
      callOf(governedDevice(allow, kept), { ...typed, save: { entry: 'EXAMPLE', label: 'example' } }),
    );

    const plain = { fresh: 0 };
    await inputRequestRoutes(serviceOf().service)[DELIVER](callOf(governedDevice(allow, plain), typed));

    should([stored.fresh, kept.fresh, plain.fresh]).eql([1, 1, 0]);
  });

  it('I43 should not spend a proof for an owner at the machine, who is not governed', async () => {
    let spent = 0;
    const standing = {
      ...ownerStanding(),
      spendFreshStepUp: () => {
        spent += 1;
      },
    };
    const { service } = serviceOf({ targetOf: () => ({ kind: 'secret', key: 'TOKEN' }) });

    await inputRequestRoutes(service)[DELIVER](
      callOf(standing, { deliveryId: typed.deliveryId, observedDigest: DIGEST, sealed: true, submit: false }),
    );

    should(spent).equal(0);
  });
});

describe('the input routes: a card of many secrets, and the ways its press fails', () => {
  const allow: CallerGovernance['decide'] = () => ({ allowed: true, refusal: 'granted' });
  const VALUE = 'made-up-value-0001';
  const press = {
    deliveryId: typed.deliveryId,
    observedDigest: DIGEST,
    fields: [{ field: 'a', padded: padInputValue(VALUE) }],
    submit: false,
  };
  const setOf = (over: Record<string, unknown> = {}) =>
    serviceOf({ targetOf: () => ({ kind: 'secrets', key: 'set' }), ...over });

  it('should refuse a refused unlock before the service is asked, spend nothing, and say no value', async () => {
    const spent = { fresh: 0 };
    const { service, seen } = setOf();
    const standing = governedDevice(
      demand =>
        demand.capability === 'secrets' && demand.axis === 'configure'
          ? { allowed: false, refusal: 'step-up-required' }
          : { allowed: true, refusal: 'granted' },
      spent,
    );

    const response = await inputRequestRoutes(service)[DELIVER](callOf(standing, press));

    should(response.status).equal(403);
    should(json(response).code).equal('grant_step_up_required');
    should(response.body).not.containEql(VALUE);
    should(seen.deliver).eql([]);
    should(spent.fresh).equal(0);
  });

  it('should answer an expired card in words with no value, once, and not hand the value on', async () => {
    const spent = { fresh: 0 };
    const { service } = setOf({
      deliver: async () => {
        throw new InputRequestError('gone', 'the request is already expired');
      },
    });

    const error = await refusal(inputRequestRoutes(service)[DELIVER](callOf(governedDevice(allow, spent), press)));

    should(error?.status).equal(410);
    should(error?.message).equal('the request is already expired');
    should(JSON.stringify(error)).not.containEql(VALUE);
    should(error?.message).not.containEql(padInputValue(VALUE));
  });

  it('should spend one proof for the whole press of many rows, however many rows it wrote', async () => {
    const spent = { fresh: 0 };
    const { service, seen } = setOf();

    await inputRequestRoutes(service)[DELIVER](
      callOf(governedDevice(allow, spent), {
        ...press,
        fields: [
          { field: 'a', padded: padInputValue(VALUE) },
          { field: 'b', padded: padInputValue(VALUE) },
          { field: 'c', padded: padInputValue(VALUE) },
        ],
      }),
    );

    should(seen.deliver?.length).equal(1);
    should(spent.fresh).equal(1);
  });
});

describe('the input routes: looking at a card’s target again', () => {
  const allow: CallerGovernance['decide'] = () => ({ allowed: true, refusal: 'granted' });

  it('should hand the service the owner, answer the request it returns, and take no body', async () => {
    const seen: unknown[][] = [];
    const { service } = serviceOf({
      reobserve: async (ferret: string, id: string, caller: unknown) => {
        seen.push([ferret, id, caller]);
        return { id, state: 'pending' };
      },
    });
    const response = await inputRequestRoutes(service)[OBSERVE](callOf(ownerStanding(), undefined));

    should(json(response)).eql({ id: REQUEST_ID, state: 'pending' });
    should(seen).eql([[FERRET, REQUEST_ID, { kind: 'owner', actor: { kind: 'host' }, carrier: 'loopback' }]]);
  });

  it('should refuse a ferret before the service is asked, in the owner-only words', async () => {
    const { service } = serviceOf({
      reobserve: async () => {
        throw new Error('the service must not be asked');
      },
    });

    const error = await refusal(inputRequestRoutes(service)[OBSERVE](callOf(ferretStanding('f-1' as never), {})));

    should(error?.status).equal(403);
  });

  it('should carry the service’s refusal as its HTTP status', async () => {
    const { service } = serviceOf({
      reobserve: async () => {
        throw new InputRequestError('gone', 'the request is already cancelled');
      },
    });

    const error = await refusal(inputRequestRoutes(service)[OBSERVE](callOf(ownerStanding(), {})));

    should([error?.status, error?.code]).eql([410, 'gone']);
  });

  it('should need the browser permission to look at a page, and not to look at a terminal', async () => {
    const asked: string[] = [];
    const reobserve = async (_ferret: string, id: string) => {
      asked.push(id);
      return { id, state: 'pending' };
    };
    const deny: CallerGovernance['decide'] = demand =>
      demand.capability === 'browser'
        ? { allowed: false, refusal: 'step-up-required' }
        : { allowed: true, refusal: 'granted' };
    const spent = { fresh: 0 };

    const page = serviceOf({ targetOf: () => ({ kind: 'page', key: 'app' }), reobserve }).service;
    const refused = await inputRequestRoutes(page)[OBSERVE](callOf(governedDevice(deny, spent), {}));
    const terminal = serviceOf({ reobserve }).service;
    const allowed = await inputRequestRoutes(terminal)[OBSERVE](callOf(governedDevice(deny, spent), {}));
    const pageAllowed = await inputRequestRoutes(page)[OBSERVE](callOf(governedDevice(allow, spent), {}));

    should(refused.status).equal(403);
    should(json(refused).demand).eql({ capability: 'browser', axis: 'use' });
    should(allowed.status).equal(200);
    should(pageAllowed.status).equal(200);
    should(asked).eql([REQUEST_ID, REQUEST_ID]);
    should(spent.fresh).equal(0);
  });
});

describe('the input routes: yes to a form’s picture (W1-12c)', () => {
  const APPROVE = 'POST /v1/ferrets/:ferretId/input-requests/:requestId/approve-form';
  const allow: CallerGovernance['decide'] = () => ({ allowed: true, refusal: 'granted' });

  it('should hand the service the owner and answer the request it returns, taking no body', async () => {
    const seen: unknown[][] = [];
    const { service } = serviceOf({
      approveForm: async (ferret: string, id: string, caller: unknown) => {
        seen.push([ferret, id, caller]);
        return { id, state: 'delivered' };
      },
    });

    const response = await inputRequestRoutes(service)[APPROVE](callOf(ownerStanding(), {}));

    should(json(response)).eql({ id: REQUEST_ID, state: 'delivered' });
    should(seen).eql([[FERRET, REQUEST_ID, { kind: 'owner', actor: { kind: 'host' }, carrier: 'loopback' }]]);
  });

  it('should refuse a ferret before the service is asked', async () => {
    const { service } = serviceOf({
      approveForm: async () => {
        throw new Error('the service must not be asked');
      },
    });

    const error = await refusal(inputRequestRoutes(service)[APPROVE](callOf(ferretStanding('f-1' as never), {})));

    should(error?.status).equal(403);
  });

  it('should carry the service’s refusal, and need the browser permission as the page picture does', async () => {
    const deny: CallerGovernance['decide'] = demand =>
      demand.capability === 'browser'
        ? { allowed: false, refusal: 'step-up-required' }
        : { allowed: true, refusal: 'granted' };
    const asked: string[] = [];
    const { service } = serviceOf({
      approveForm: async (_ferret: string, id: string) => {
        asked.push(id);
        throw new InputRequestError('conflict', 'no form is waiting for a yes on this request');
      },
    });

    const refused = await inputRequestRoutes(service)[APPROVE](callOf(governedDevice(deny, { fresh: 0 }), {}));
    const conflict = await refusal(
      inputRequestRoutes(service)[APPROVE](callOf(governedDevice(allow, { fresh: 0 }), {})),
    );

    should(refused.status).equal(403);
    should(json(refused).demand).eql({ capability: 'browser', axis: 'use' });
    should(asked).eql([REQUEST_ID]);
    should([conflict?.status, conflict?.code]).eql([409, 'conflict']);
  });
});

describe("the input routes: the answer to a sign-in's Save question", () => {
  const allow: CallerGovernance['decide'] = () => ({ allowed: true, refusal: 'granted' });
  const save = { choice: 'save', name: 'Work' };

  it("should hand the owner's answer to the service and answer with its sentence", async () => {
    const { service, seen } = serviceOf();
    const response = await inputRequestRoutes(service)[SAVE](callOf(ownerStanding(), save));

    should(json(response)).eql({ saved: true, sentence: 'Saved.' });
    should(seen.save).eql([
      [FERRET, REQUEST_ID, save, { kind: 'owner', actor: { kind: 'host' }, carrier: 'loopback' }],
    ]);
  });

  it('should refuse a keep without secrets.configure, hand nothing on and spend nothing; not now needs no more', async () => {
    const spent = { fresh: 0 };
    const { service, seen } = serviceOf();
    const standing = governedDevice(
      demand =>
        demand.capability === 'secrets' && demand.axis === 'configure'
          ? { allowed: false, refusal: 'device-not-granted' }
          : { allowed: true, refusal: 'granted' },
      spent,
    );
    const routes = inputRequestRoutes(service);

    const refused = await routes[SAVE](callOf(standing, save));
    const notNow = await routes[SAVE](callOf(standing, { choice: 'not_now' }));

    should(refused.status).equal(403);
    should(String(json(refused).error)).containEql('save a sign-in to Accounts');
    should(json(notNow)).eql({ saved: true, sentence: 'Saved.' });
    should(seen.save?.length).equal(1);
    should(spent.fresh).equal(0);
  });

  it('should spend one fresh proof for a keep and none for not now', async () => {
    const kept = { fresh: 0 };
    const skipped = { fresh: 0 };
    const routes = inputRequestRoutes(serviceOf().service);

    await routes[SAVE](callOf(governedDevice(allow, kept), save));
    await routes[SAVE](callOf(governedDevice(allow, skipped), { choice: 'not_now' }));

    should([kept.fresh, skipped.fresh]).eql([1, 0]);
  });

  it('should refuse a body that is not an answer, and say what the service refused in its words', async () => {
    const { service, seen } = serviceOf({
      saveSignIn: async () => {
        throw new InputRequestError('conflict', 'The sign-in is not asking to save anything now.');
      },
    });
    const routes = inputRequestRoutes(service);

    const bad = await refusal(routes[SAVE](callOf(ownerStanding(), { choice: 'maybe' })));
    const gone = await refusal(routes[SAVE](callOf(ownerStanding(), save)));

    should(bad?.status).equal(400);
    should(gone?.status).equal(409);
    should(gone?.message).equal('The sign-in is not asking to save anything now.');
    should(seen.save).eql([]);
  });
});

describe('the input routes: the mark "Save for next time, if the sign-in works"', () => {
  const allow: CallerGovernance['decide'] = () => ({ allowed: true, refusal: 'granted' });
  const marked = {
    deliveryId: typed.deliveryId,
    observedDigest: DIGEST,
    fields: [{ field: 'password', padded: padInputValue('made-up-value-0002') }],
    submit: true,
    keepIfWorked: true,
  };
  const signIn = { targetOf: () => ({ kind: 'sign-in', key: 'run' }) };

  it('should refuse the mark without secrets.configure, as the Save answer is, and take nothing and spend nothing', async () => {
    const spent = { fresh: 0 };
    const { service, seen } = serviceOf(signIn);
    const standing = governedDevice(
      demand =>
        demand.capability === 'secrets' && demand.axis === 'configure'
          ? { allowed: false, refusal: 'device-not-granted' }
          : { allowed: true, refusal: 'granted' },
      spent,
    );

    const response = await inputRequestRoutes(service)[DELIVER](callOf(standing, marked));

    should(response.status).equal(403);
    should(json(response).code).equal('grant_device_not_granted');
    should(String(json(response).error)).containEql('save a value to Accounts');
    should(seen.deliver).eql([]);
    should(spent.fresh).equal(0);
  });

  it('should ask for a passkey confirmation for the mark when the secrets grant needs a step-up', async () => {
    const spent = { fresh: 0 };
    const { service, seen } = serviceOf(signIn);
    const standing = governedDevice(
      demand =>
        demand.capability === 'secrets' && demand.axis === 'configure'
          ? { allowed: false, refusal: 'step-up-required' }
          : { allowed: true, refusal: 'granted' },
      spent,
    );

    const response = await inputRequestRoutes(service)[DELIVER](callOf(standing, marked));

    should(json(response).code).equal('grant_step_up_required');
    should(json(response).demand).eql({ capability: 'secrets', axis: 'configure' });
    should(seen.deliver).eql([]);
  });

  it('should hand a marked press to the service and spend the fresh proof once, as a save does', async () => {
    const spent = { fresh: 0 };
    const { service, seen } = serviceOf(signIn);

    await inputRequestRoutes(service)[DELIVER](callOf(governedDevice(allow, spent), marked));

    should(seen.deliver?.length).equal(1);
    should((seen.deliver?.[0]?.[2] as { keepIfWorked?: true } | undefined)?.keepIfWorked).equal(true);
    should(spent.fresh).equal(1);
  });

  it('should refuse the mark on anything but a sign-in, with nothing taken and nothing spent', async () => {
    const spent = { fresh: 0 };
    const { service, seen } = serviceOf();

    const error = await refusal(inputRequestRoutes(service)[DELIVER](callOf(governedDevice(allow, spent), marked)));

    should([error?.status, error?.code]).eql([400, 'bad_request']);
    should(seen.deliver).eql([]);
    should(spent.fresh).equal(0);
  });
});

describe('the input routes: a sign-in request read by a device without secrets.use', () => {
  const LABEL = 'Work-made-up-label';
  const HANDLE = 'WORK_MADE_UP_HANDLE';
  const USERNAME = 'sam-made-up-user';
  const FERRET_LIST = 'GET /v1/ferrets/:ferretId/input-requests';
  const APPROVE = 'POST /v1/ferrets/:ferretId/input-requests/:requestId/approve-form';
  const origin = 'https://login.example.com';
  const asking = {
    id: REQUEST_ID,
    signIn: {
      start: origin,
      mode: 'all',
      phase: 'ask',
      steps: [{ origin, kind: 'login', state: 'now' }],
      saved: { entry: HANDLE, label: LABEL, username: USERNAME, makesCode: false },
    },
  };
  const saving = {
    id: REQUEST_ID,
    signIn: {
      start: origin,
      mode: 'steps',
      phase: 'save',
      steps: [{ origin, kind: 'login', state: 'done' }],
      save: {
        uses: [{ role: 'password', origin }],
        name: `${USERNAME} on login.example.com`,
        username: USERNAME,
        failed: true,
        askCodeFrom: false,
      },
    },
  };
  const read: CallerGovernance['decide'] = demand =>
    demand.capability === 'secrets' && demand.axis === 'use'
      ? { allowed: false, refusal: 'device-not-granted' }
      : { allowed: true, refusal: 'granted' };
  const all: CallerGovernance['decide'] = () => ({ allowed: true, refusal: 'granted' });
  const answers = (request: object) =>
    serviceOf({
      list: async () => [request],
      reobserve: async () => request,
      approveForm: async () => request,
    }).service;
  const everyAnswer = async (service: InputRequestService, decide: CallerGovernance['decide']) => {
    const routes = inputRequestRoutes(service);
    const standing = governedDevice(decide, { fresh: 0 });
    return [
      JSON.stringify(json(await routes[LIST](callOf(standing, undefined)))),
      JSON.stringify(json(await routes[FERRET_LIST](callOf(standing, undefined)))),
      JSON.stringify(json(await routes[OBSERVE](callOf(standing, {})))),
      JSON.stringify(json(await routes[APPROVE](callOf(standing, {})))),
    ];
  };

  for (const [phase, request] of [
    ['ask, with a saved account', asking],
    ['save, with the username', saving],
  ] as const)
    it(`should name no account, no handle and no username in any answer in phase ${phase}`, async () => {
      for (const text of await everyAnswer(answers(request), read))
        for (const word of [LABEL, HANDLE, USERNAME]) should(text.includes(word)).equal(false);
    });

  it('should take the saved account off the card and name the Save question after the address alone', async () => {
    const [list] = await everyAnswer(answers(asking), read);
    const [kept] = await everyAnswer(answers(saving), read);

    should(JSON.parse(list as string).requests[0].signIn.saved).equal(undefined);
    should(JSON.parse(kept as string).requests[0].signIn.save.name).equal('login.example.com');
    should(JSON.parse(kept as string).requests[0].signIn.save.failed).equal(true);
  });

  it('should still hand the account to a caller that holds secrets.use', async () => {
    const [list] = await everyAnswer(answers(asking), all);
    const [kept] = await everyAnswer(answers(saving), all);

    should(list?.includes(HANDLE)).equal(true);
    should(kept?.includes(USERNAME)).equal(true);
  });
});
