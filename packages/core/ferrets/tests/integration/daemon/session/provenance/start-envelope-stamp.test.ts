import { afterEach, describe, expect, test } from 'bun:test';
import { PERSON_ORIGIN } from '../../../../../contract/index.ts';
import { SessionConfigSchema } from '../../../../../daemon/lib/protocol/session.ts';
import { WARDEN_LABEL } from '../../../../../daemon/lib/session/peers/warden-lifecycle.ts';
import { parseSessionId } from '../../../../../daemon/lib/session-id.ts';
import { liveSession } from '../../../../support/daemon/live-session.ts';
import { record } from '../../../../unit/daemon/ferrets/route-fixture.ts';

/** The shipped start, stop and resume paths persist the stamp and forced label as one decision. */
const worlds: Awaited<ReturnType<typeof liveSession>>[] = [];
afterEach(async () => {
  for (const world of worlds.splice(0)) await world.close();
});
async function built(options: Parameters<typeof liveSession>[0] = {}) {
  const world = await liveSession(options);
  worlds.push(world);
  return world;
}
async function config(world: Awaited<ReturnType<typeof liveSession>>) {
  return SessionConfigSchema.parse(await world.storage.readConfig(parseSessionId(world.id)));
}

describe('a FerretsService start carries its spawn stamp', () => {
  test('a human start persists an unshielded stamp in the readable session document', async () => {
    const world = await built();
    await world.start({ prompt: 'Persist me' });
    const stored = await config(world);
    expect(stored.provenance).toMatchObject({ origin: 'human', wardenLineage: false });
  });
  test('a descendant stores the label the stamper forced beside its Warden lineage', async () => {
    const parent = record('warden-7');
    const world = await built({ records: [parent] });
    await world.storage.updateConfig(parseSessionId(parent.id), current => ({
      ...(current as Record<string, unknown>),
      label: WARDEN_LABEL,
    }));
    await world.start({ parent: parent.id, options: { label: 'team' }, prompt: 'Persist me' });
    const stored = await config(world);
    expect(stored.provenance?.wardenLineage).toBe(true);
    expect(stored.provenance?.warden).toBe(parent.id);
    expect(stored.label).toBe(WARDEN_LABEL);
    expect(world.registry.detailsOf(world.id)?.options?.label).toBe(WARDEN_LABEL);
  });
  test('later stop and resume writes preserve the original stamp', async () => {
    const world = await built();
    await world.start();
    const original = (await config(world)).provenance;
    expect(original).toBeDefined();
    await world.service.stop(world.id, 'now');
    const resumed = await world.service.resume(world.id, undefined, { origin: PERSON_ORIGIN });
    expect(resumed.ok).toBe(true);
    expect((await config(world)).provenance).toEqual(original);
  });
});
