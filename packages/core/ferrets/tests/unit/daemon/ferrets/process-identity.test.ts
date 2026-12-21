import { expect, test } from 'bun:test';
import { PERSON_ORIGIN } from '../../../../contract/index.ts';
import { paneIdentityKey } from '../../../../daemon/lib/moves/pane-identity.ts';
import { additivesFixture } from './additives-fixture.ts';

test('the bound identity reads the current runner process, including after stop and resume', async () => {
  const f = additivesFixture();
  await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  const seam = (await f.service.harness(f.id))!;
  const handle = (await f.service.handle(f.id))!;
  const first = paneIdentityKey(await f.runner.identify(handle, f.id));
  expect(first).toBeDefined();
  expect(await seam.processIdentity?.()).toBe(first);
  // Opening another facade adopts the same process; it does not manufacture a new generation.
  expect(await (await f.service.harness(f.id))!.processIdentity?.()).toBe(first);
  await f.service.stop(f.id, 'now');
  expect(await seam.processIdentity?.()).toBeUndefined();
  await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  const next = await seam.processIdentity?.();
  expect(next).toBeDefined();
  expect(next).not.toBe(first);
  expect(next).toBe(paneIdentityKey(await f.runner.identify((await f.service.handle(f.id))!, f.id)));
});

test('an unreadable identity retains the capability and a later read can succeed', async () => {
  const f = additivesFixture();
  await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  const seam = (await f.service.harness(f.id))!;
  expect(seam.processIdentity).toBeFunction();
  f.runner.identity = undefined;
  expect(await seam.processIdentity?.()).toBeUndefined();
  f.runner.identity = 'gone';
  expect(await seam.processIdentity?.()).toBeUndefined();
  f.runner.identity = 'live';
  expect(await seam.processIdentity?.()).toBeDefined();
  f.runner.identify = async () => {
    throw new Error('invented process-list failure');
  };
  expect(await seam.processIdentity?.()).toBeUndefined();
});

test('a runner without an identity source offers no processIdentity capability', async () => {
  const f = additivesFixture();
  Object.defineProperty(f.runner, 'identify', { value: undefined });
  expect((await f.service.harness(f.id))!.processIdentity).toBeUndefined();
});
