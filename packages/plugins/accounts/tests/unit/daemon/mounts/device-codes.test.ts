import { describe, it } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { ferretStanding } from '@ferretry/core-gate/contract/testing';
import type { FerretId } from '@ferretry/kernel/contract';
import should from 'should';
import { deviceCodeRoutes } from '../../../../daemon/lib/runtime/mounts/device-codes.ts';
import { DeviceCodeService } from '../../../../daemon/lib/device-codes/service.ts';
import { DeviceCodeAsksAdapter } from '../../../../daemon/lib/sign-in-approval/asks.ts';
import { allowedDevice, driverOf, machine, without } from './driver.ts';

/** The owner's device-code routes: a ferret never reads a code; the account needs `secrets.use`; "Not me" ends a request. */

const AWS = 'Open https://device.sso.us-east-1.amazonaws.com/\nThen enter the code:\n\nQBTH-MWKR\n';
const FERRET = 'mvwxxxhv-11b529cb';

async function world() {
  const store = new StubAsksV2Store();
  const service = new DeviceCodeService({
    looks: { look: async () => ({ program: 'aws', screen: AWS }), tainted: () => true },
    asks: new DeviceCodeAsksAdapter(store.view('accounts')),
    now: () => 1_000_000,
    // The follower waits forever: the request stays waiting for the route to read.
    pause: async () => await new Promise<void>(() => undefined),
    ids: () => '0'.repeat(23).concat('1'),
    nameOf: async () => 'marlow',
  });
  await service.watch(FERRET, { tool: 'aws', terminal: 'dev', account: { id: 'PROD', label: 'Prod AWS' } });
  return { service, call: driverOf(deviceCodeRoutes(service)) };
}

describe('GET /v1/device-codes', () => {
  it('should show the owner the request with its code and account', async () => {
    const { call } = await world();
    const answer = await call('GET', '/v1/device-codes', { standing: machine() });
    should(answer.status).equal(200);
    should((answer.body as { requests: unknown[] }).requests[0]).match({
      code: 'QBTH-MWKR',
      account: { label: 'Prod AWS' },
      terminal: 'dev',
    });
  });

  it('should refuse a ferret, and show a device without secrets.use no account', async () => {
    const { call } = await world();
    const ferret = await call('GET', '/v1/device-codes', { standing: ferretStanding('F1' as FerretId) });
    should(ferret.status).equal(403);
    should(JSON.stringify(ferret.body)).not.containEql('QBTH');
    const plain = await call('GET', '/v1/device-codes', { standing: without(['secrets']) });
    should((plain.body as { requests: { account?: unknown; code: string }[] }).requests[0]?.account).be.undefined();
    should((plain.body as { requests: { code: string }[] }).requests[0]?.code).equal('QBTH-MWKR');
  });
});

describe('POST /v1/ferrets/:ferretId/device-codes/:requestId/dismiss', () => {
  const PATH = '/v1/ferrets/:ferretId/device-codes/:requestId/dismiss';
  const params = { ferretId: FERRET, requestId: `dc_${'0'.repeat(23)}1` };

  it('should end the request, once, for the owner only', async () => {
    const { call, service } = await world();
    const refused = await call('POST', PATH, { params, standing: ferretStanding('F1' as FerretId) });
    should(refused.status).equal(403);
    should(service.list()[0]?.state).equal('waiting');
    const done = await call('POST', PATH, { params, standing: allowedDevice() });
    should(done.status).equal(200);
    should(service.list()[0]?.state).equal('dismissed');
    should((await call('POST', PATH, { params, standing: allowedDevice() })).status).equal(200);
  });

  it('should answer 404 for another ferret’s id and 400 for a bad one', async () => {
    const { call } = await world();
    should((await call('POST', PATH, { params: { ...params, ferretId: 'other' }, standing: machine() })).status).equal(
      404,
    );
    should((await call('POST', PATH, { params: { ...params, requestId: 'nope' }, standing: machine() })).status).equal(
      400,
    );
  });
});
