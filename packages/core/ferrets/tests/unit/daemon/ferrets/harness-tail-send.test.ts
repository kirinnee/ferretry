import { expect, test } from 'bun:test';
import type { Harness } from '../../../../contract/index.ts';
import { PERSON_ORIGIN } from '../../../../contract/index.ts';
import { type ActingRunner, additivesFixture } from './additives-fixture.ts';

async function running(busy = false) {
  const fixture = additivesFixture({ queueing: { held: new Set() } });
  await fixture.service.resume(fixture.id, undefined, { origin: PERSON_ORIGIN });
  const harness: Harness = fixture.harness;
  let injected = 0;
  harness.inject = async () => {
    injected += 1;
    return 'handed';
  };
  (fixture.runner as { look?: unknown }).look = async () => ({
    working: busy,
    atPrompt: !busy,
    permission: false,
  });
  return {
    ...fixture,
    seam: (await fixture.service.harness(fixture.id))!,
    injected: () => injected,
  };
}

test('a typed Tail attempt reaches an idle injectable harness once through the guarded pane', async () => {
  const fixture = await running();
  expect(await fixture.seam.deliver({ text: 'invented note', typedOnly: true })).toEqual({
    ok: true,
    value: 'turn-started',
  });
  expect(fixture.injected()).toBe(0);
  expect(fixture.runner.deliveries.map(entry => entry.delivery.text)).toEqual(['invented note']);
  expect((fixture.runner as ActingRunner).typed).toEqual(['load-buffer', 'paste-buffer', 'send-keys']);
  expect(fixture.runner.queued).toEqual([]);
});

test('a typed Tail attempt refuses a working pane without injecting, typing or queueing', async () => {
  const fixture = await running(true);
  expect(await fixture.seam.deliver({ text: 'invented note', typedOnly: true })).toEqual({
    ok: false,
    error: { refused: 'not_ready', why: 'busy' },
  });
  expect(fixture.injected()).toBe(0);
  expect(fixture.runner.deliveries).toEqual([]);
  expect(fixture.runner.queued).toEqual([]);
});

test('ordinary delivery retains the injectable harness busy shortcut', async () => {
  const fixture = await running();
  expect(await fixture.seam.deliver({ text: 'invented note' })).toEqual({
    ok: false,
    error: { refused: 'not_ready', why: 'busy' },
  });
  expect(fixture.injected()).toBe(0);
  expect(fixture.runner.deliveries).toEqual([]);
});
