import { afterEach, describe, expect, test } from 'bun:test';
import { PERSON_ORIGIN } from '../../../../contract/index.ts';
import { parseSessionId } from '../../../../daemon/lib/session-id.ts';
import { liveSession } from '../../../support/daemon/live-session.ts';

/** Both halves of an owner's cut-off are exercised through the shipped FerretsService and its real session files. */
const worlds: Awaited<ReturnType<typeof liveSession>>[] = [];
afterEach(async () => {
  for (const world of worlds.splice(0)) await world.close();
});
async function built() {
  const world = await liveSession();
  worlds.push(world);
  await world.start();
  await world.service.stop(world.id, 'now');
  return world;
}
const config = async (world: Awaited<ReturnType<typeof liveSession>>) =>
  (await world.storage.readConfig(parseSessionId(world.id))) as Record<string, unknown>;

describe('a person revoking a credential through FerretsService', () => {
  test('marks the token directory and the session document, and leaves no credential hash', async () => {
    const world = await built();
    await world.service.revokeToken(world.id);
    expect(world.tokens.isCutOff(world.id)).toBe(true);
    expect((await config(world)).credentialRevoked).toBe(true);
    expect((await config(world)).capabilityHash).toBeUndefined();
  });
  test('a directory-only cut-off refuses resume before another pane opens', async () => {
    const world = await built();
    world.tokens.cutOff(world.id, world.ports.now());
    expect((await config(world)).credentialRevoked).toBeUndefined();
    const resumed = await world.service.resume(world.id, undefined, { origin: PERSON_ORIGIN });
    expect(resumed).toEqual({
      ok: false,
      error: { code: 'refused', reason: 'only a confirmed owner resume may restore a cut-off ferret' },
    });
    expect(world.runner.starts).toBe(1);
  });
  test('a confirmed owner restore clears both marks and launches again', async () => {
    const world = await built();
    await world.service.revokeToken(world.id);
    const resumed = await world.service.resume(world.id, undefined, {
      origin: PERSON_ORIGIN,
      confirmRestore: () => {},
    });
    expect(resumed.ok).toBe(true);
    expect(world.tokens.isCutOff(world.id)).toBe(false);
    expect((await config(world)).credentialRevoked).toBeUndefined();
    expect(world.runner.starts).toBe(2);
  });
  test('the session document can record a cut-off independently of the token directory', async () => {
    const world = await built();
    await world.files.cutOffMark.cutOff(world.id);
    expect((await config(world)).credentialRevoked).toBe(true);
    expect(world.tokens.isCutOff(world.id)).toBe(false);
    const resumed = await world.service.resume(world.id, undefined, { origin: PERSON_ORIGIN });
    expect(resumed.ok).toBe(false);
    expect(world.runner.starts).toBe(1);
  });
});
describe('the service view of the session document cut-off', () => {
  test('writes, reads and clears the mark on an existing document', async () => {
    const world = await built();
    expect(await world.files.cutOffMark.isCutOff(world.id)).toBe(false);
    await world.files.cutOffMark.cutOff(world.id);
    expect(await world.files.cutOffMark.isCutOff(world.id)).toBe(true);
    await world.files.cutOffMark.restore(world.id);
    expect(await world.files.cutOffMark.isCutOff(world.id)).toBe(false);
    expect(await config(world)).toBeDefined();
  });
  test('a missing ferret reads not cut off and no document is created for it', async () => {
    const world = await built();
    const nobody = parseSessionId('live-missing');
    await world.files.cutOffMark.cutOff(nobody);
    await world.files.cutOffMark.restore(nobody);
    expect(await world.files.cutOffMark.isCutOff(nobody)).toBe(false);
    expect(await world.storage.readConfig(nobody)).toBeUndefined();
  });
});
