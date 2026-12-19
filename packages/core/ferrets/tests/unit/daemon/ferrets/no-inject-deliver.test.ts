import { expect, test } from 'bun:test';
import { PERSON_ORIGIN } from '../../../../contract/index.ts';
import { additivesFixture } from './additives-fixture.ts';

/**
 * A harness with NO `inject` member (Antigravity: its sends are typed into the pane, or are the ACP runner's own) is delivered
 * by the runner and answers `turn-started`. The facade answers "busy" and hands a message over only for a harness that HAS an
 * `inject`, so no setting or route may make a pane harness look like one.
 */
test('a harness with no inject: deliver goes to the runner and answers turn-started, never busy, handed or looked at first', async () => {
  const f = additivesFixture({ queueing: { held: new Set() } });
  await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  const seam = await f.service.harness(f.id);
  expect(f.harness.inject).toBeUndefined();
  expect(await seam?.deliver({ text: 'hello there' })).toEqual({ ok: true, value: 'turn-started' });
  expect(f.runner.deliveries.map(entry => entry.delivery.text)).toEqual(['hello there']);
  expect(f.runner.queued).toEqual([]);
});
