import { describe, expect, it } from 'bun:test';
import {
  blockPublisher,
  listPulls,
  reportWithdrawals,
  unblockPublisher,
} from '../../../../app/features/registries/registry-pulls-api.ts';
import { fakeClient } from '../support/registry-client.ts';
import { sharedItemFixture } from '../support/shared-screens.ts';

const PUBLISHER = `fy_daemon_${'q'.repeat(43)}`;

describe('the pulled-item routes, from the browser', () => {
  it('reads the blocked list', async () => {
    const fake = fakeClient({ 'GET /v1/registry-pulls': () => ({ blocked: [] }) });
    await listPulls(fake.client);
    expect(fake.calls).toEqual([{ method: 'GET', path: '/v1/registry-pulls', body: undefined }]);
  });

  it('hands a machine the signed list as it was read', async () => {
    const { opened } = await sharedItemFixture();
    const signedManifest = opened.file.signedManifest;
    const fake = fakeClient({ 'POST /v1/registry-pulls/withdrawn': () => ({ withdrawn: [], parked: 0 }) });
    await reportWithdrawals(fake.client, signedManifest);
    expect(fake.calls[0]?.body).toEqual({ signedManifest });
  });

  it('blocks and unblocks a publisher by its id', async () => {
    const fake = fakeClient({
      'POST /v1/registry-pulls/blocked': () => ({ blocked: [] }),
      [`DELETE /v1/registry-pulls/blocked/${encodeURIComponent(PUBLISHER)}`]: () => ({ blocked: [] }),
    });
    await blockPublisher(fake.client, { publisher: PUBLISHER, name: 'kirin-box' });
    await unblockPublisher(fake.client, PUBLISHER);
    expect(fake.calls.map(call => `${call.method} ${call.path}`)).toEqual([
      'POST /v1/registry-pulls/blocked',
      `DELETE /v1/registry-pulls/blocked/${encodeURIComponent(PUBLISHER)}`,
    ]);
    expect(fake.calls[0]?.body).toEqual({ publisher: PUBLISHER, name: 'kirin-box' });
  });
});
